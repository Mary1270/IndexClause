// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ClausePurse, IPermit2} from "./ClausePurse.sol";
import {ClauseRules, Terms} from "./ClauseRules.sol";

/// @title IndexClause
/// @notice Rent and supply agreements whose price follows an official index. The seat on Arc: it keeps the signed
/// terms, does all arithmetic, and pulls each payment once from the payer's own wallet through Permit2.
///
/// The court on GenLayer only reports two index values from one series, or says which official successor the clause
/// means. It never sends an amount. Its messages arrive through Hyperlane and are checked by this contract's own ISM.
/// The contract holds no money, has no owner after setup and cannot be upgraded. ClauseRules, created in the
/// constructor, holds the limits on terms and the arithmetic. It has no state.
contract IndexClause {
    enum Status { None, Offered, Active, Withdrawn }
    enum Phase { None, Awaiting, Pending, Recheck, Unclear, Closed }
    enum PaymentState { Future, Due, Paid, Missed, Cancelled }

    struct Agreement {
        Status status;
        address offeredBy;
        address purse;
        uint40 endAt; // 0 while nobody has given notice
        uint16 refMonth; // the month the amount in force belongs to
        uint16 paidCount;
        uint128 paidTotal;
        uint96 credit; // back pay in the payer's favour, taken off the next payments
        uint96 backPay; // back pay in the payee's favour, collected once
        uint40 backPayUntil;
        string series; // the series in force
    }

    struct Round {
        uint8 step; // number of the adjustment
        uint16 round;
        Phase phase;
        bool payerObjected;
        bool payeeObjected;
        uint8 payerTries;
        uint8 payeeTries;
        bool adopt; // the successor takes over when this settles
        bool reached; // the threshold was reached
        bool capped;
        uint16 targetMonth;
        uint40 effectiveAt;
        uint96 newAmount;
        uint32 refValue; // index values in thousandths
        uint32 targetValue;
        string candidate;
    }

    struct Step {
        uint16 fromPeriod;
        uint8 adjustment;
        uint96 amount;
        uint40 at;
    }

    struct SeriesOffer {
        uint40 expires; // 0 = no offer
        string series;
    }

    uint8 public constant SAME = 1;
    uint8 public constant CONTINUES = 2;
    uint8 public constant REPLACED = 3;
    uint8 public constant UNCLEAR = 4;

    uint32 public constant RECHECK_TIME = 3 days;
    uint32 public constant SERIES_OFFER_TIME = 7 days;
    uint8 public constant MAX_TRIES = 3;
    uint256 public constant MAX_INDEX = 100_000_000; // 100,000.000
    uint256 public constant MAX_PAGE = 50;

    ClauseRules public immutable rules;
    IPermit2 public immutable permit2;
    address public immutable usdc;
    address public immutable eurc;
    address public immutable mailbox;
    address public immutable interchainSecurityModule;
    uint32 public immutable originDomain;
    bytes32 public immutable outbox;
    address public immutable deployer;
    address public court; // set once

    mapping(uint256 => Terms) private _terms;
    mapping(uint256 => Agreement) private _agreements;
    mapping(uint256 => Round) private _rounds;
    mapping(uint256 => Step[]) private _steps;
    mapping(uint256 => SeriesOffer[2]) private _seriesOffers; // [0] by the payer, [1] by the payee
    mapping(uint256 => mapping(uint256 => bool)) public paid;
    mapping(address => uint256) public movedTotal;
    mapping(address => uint256[]) private _ofParty;
    uint256[] private _active;
    uint256[5] private _count; // by Status, [4] = every offer ever made

    event CourtSet(address court);
    event Offered(uint256 indexed id, address indexed payer, address indexed payee, address by);
    event Signed(uint256 indexed id, address purse);
    event Withdrawn(uint256 indexed id);
    event Paid(uint256 indexed id, uint256 indexed period, uint256 amount, uint256 creditUsed);
    event BackPaid(uint256 indexed id, uint256 amount);
    event Ruled(uint256 indexed id, uint8 step, uint16 round, uint8 outcome, uint32 refValue, uint32 targetValue);
    event RulingIgnored(uint256 indexed id, bytes32 caseHash);
    event AmountProposed(uint256 indexed id, uint8 step, uint96 oldAmount, uint96 newAmount, uint40 effectiveAt);
    event Settled(uint256 indexed id, uint8 step, uint96 amount, uint16 fromPeriod, bool changed);
    event Objected(uint256 indexed id, uint8 step, address by);
    event SuccessorSuggested(uint256 indexed id, uint8 step, address by, string series);
    event SeriesOffered(uint256 indexed id, address by, string series);
    event SeriesAgreed(uint256 indexed id, string series);
    event NoticeGiven(uint256 indexed id, address by, uint40 endAt);

    error BadTerms(string what);
    error NotParty();
    error WrongState();
    error NotNow();
    error AlreadyPaid();
    error NothingToDo();
    error TooManyTries();
    error NotMailbox();
    error WrongRoute();
    error CourtAlreadySet();

    constructor(
        IPermit2 permit2_,
        address usdc_,
        address eurc_,
        address mailbox_,
        address ism_,
        uint32 originDomain_,
        address outbox_
    ) {
        if (address(permit2_).code.length == 0 || mailbox_.code.length == 0 || ism_.code.length == 0) {
            revert BadTerms("no code");
        }
        if (originDomain_ == 0 || outbox_ == address(0) || usdc_ == address(0)) revert BadTerms("route");
        rules = new ClauseRules(usdc_, eurc_);
        permit2 = permit2_;
        usdc = usdc_;
        eurc = eurc_;
        mailbox = mailbox_;
        interchainSecurityModule = ism_;
        originDomain = originDomain_;
        outbox = bytes32(uint256(uint160(outbox_)));
        deployer = msg.sender;
    }

    /// The court's address is known only after it is deployed with this address. It can be set once.
    function setCourt(address court_) external {
        if (msg.sender != deployer) revert NotParty();
        if (court != address(0)) revert CourtAlreadySet();
        if (court_ == address(0)) revert BadTerms("court");
        court = court_;
        emit CourtSet(court_);
    }

    // ---------------------------------------------------------------- signing

    /// The id is a hash of every term, the clause text included, on this chain and in this contract.
    function idOf(Terms memory t) public view returns (uint256) {
        return uint256(keccak256(abi.encode("IndexClause", block.chainid, address(this), t)));
    }

    function purseOf(uint256 id) public view returns (address) {
        Terms storage t = _terms[id];
        bytes32 code = keccak256(
            abi.encodePacked(type(ClausePurse).creationCode, abi.encode(permit2, t.payer, t.payee, t.token))
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", address(this), id, code)))));
    }

    /// First signature. The sender must be one of the two parties.
    function offer(Terms calldata t) external returns (uint256 id) {
        if (court == address(0)) revert WrongState();
        if (msg.sender != t.payer && msg.sender != t.payee) revert NotParty();
        rules.check(t);
        id = idOf(t);
        if (_agreements[id].status != Status.None) revert WrongState();
        _terms[id] = t;
        Agreement storage a = _agreements[id];
        a.status = Status.Offered;
        a.offeredBy = msg.sender;
        a.refMonth = t.baseMonth;
        a.series = t.series;
        _ofParty[t.payer].push(id);
        _ofParty[t.payee].push(id);
        ++_count[uint256(Status.Offered)];
        ++_count[4];
        emit Offered(id, t.payer, t.payee, msg.sender);
    }

    /// Second signature, by the other party, before `signBy`.
    function sign(uint256 id) external {
        Agreement storage a = _agreements[id];
        Terms storage t = _terms[id];
        if (a.status != Status.Offered) revert WrongState();
        if (msg.sender != (a.offeredBy == t.payer ? t.payee : t.payer)) revert NotParty();
        if (block.timestamp > t.signBy) revert NotNow();
        _move(a, Status.Active);
        _active.push(id);
        _steps[id].push(Step(0, 0, t.amount, uint40(block.timestamp)));
        a.purse = address(new ClausePurse{salt: bytes32(id)}(permit2, t.payer, t.payee, t.token));
        emit Signed(id, a.purse);
    }

    function withdraw(uint256 id) external {
        Agreement storage a = _agreements[id];
        if (a.status != Status.Offered) revert WrongState();
        if (msg.sender != a.offeredBy) revert NotParty();
        _move(a, Status.Withdrawn);
        emit Withdrawn(id);
    }

    function _move(Agreement storage a, Status to) private {
        --_count[uint256(a.status)];
        ++_count[uint256(to)];
        a.status = to;
    }

    // --------------------------------------------------------------- payments

    function dueAt(uint256 id, uint256 period) public view returns (uint256) {
        Terms storage t = _terms[id];
        return uint256(t.firstPaymentAt) + period * t.interval;
    }

    /// Anyone may call. The money can only go from the payer to the payee, once per period, at the amount that was in
    /// force when the payment became due.
    function collect(uint256 id, uint256 period) external {
        _sync(id);
        PaymentState s = paymentState(id, period);
        if (s == PaymentState.Paid) revert AlreadyPaid();
        if (s != PaymentState.Due) revert NotNow();
        Agreement storage a = _agreements[id];
        uint256 due = amountFor(id, period);
        uint256 credit = a.credit < due ? a.credit : due;
        a.credit -= uint96(credit);
        paid[id][period] = true;
        ++a.paidCount;
        _pull(id, a, due - credit);
        emit Paid(id, period, due - credit, credit);
    }

    function collectBackPay(uint256 id) external {
        _sync(id);
        Agreement storage a = _agreements[id];
        uint256 amount = a.backPay;
        if (amount == 0) revert NothingToDo();
        if (block.timestamp >= a.backPayUntil) revert NotNow();
        a.backPay = 0;
        _pull(id, a, amount);
        emit BackPaid(id, amount);
    }

    function _pull(uint256 id, Agreement storage a, uint256 amount) private {
        if (amount == 0) return;
        a.paidTotal += uint128(amount);
        movedTotal[_terms[id].token] += amount;
        ClausePurse(a.purse).pull(uint160(amount));
    }

    function paymentState(uint256 id, uint256 period) public view returns (PaymentState) {
        Terms storage t = _terms[id];
        Agreement storage a = _agreements[id];
        if (a.status != Status.Active || period >= t.payments) return PaymentState.Cancelled;
        if (paid[id][period]) return PaymentState.Paid;
        uint256 due = dueAt(id, period);
        if (a.endAt != 0 && due >= a.endAt) return PaymentState.Cancelled;
        if (block.timestamp < due) return PaymentState.Future;
        return block.timestamp < due + t.collectWindow ? PaymentState.Due : PaymentState.Missed;
    }

    /// The amount of one payment, counting a proposal whose window has passed even if nobody has settled it yet.
    function amountFor(uint256 id, uint256 period) public view returns (uint256) {
        Round storage r = _rounds[id];
        if (_ripe(r) && r.reached && period >= _firstPeriodAfter(id, r.effectiveAt)) return r.newAmount;
        Step[] storage s = _steps[id];
        for (uint256 i = s.length; i > 0; --i) {
            if (period >= s[i - 1].fromPeriod) return s[i - 1].amount;
        }
        return 0;
    }

    function _firstPeriodAfter(uint256 id, uint256 at) private view returns (uint256) {
        Terms storage t = _terms[id];
        if (at < t.firstPaymentAt) return 0;
        return (at - t.firstPaymentAt) / t.interval + 1;
    }

    // ------------------------------------------------------------ adjustments

    /// The adjustment whose date has passed most recently. Nobody can move these dates.
    function stepAt(uint256 id, uint256 at) public view returns (uint256) {
        Terms storage t = _terms[id];
        if (t.firstAdjustAt == 0 || at < t.firstAdjustAt) return 0;
        uint256 k = (at - t.firstAdjustAt) / t.adjustEvery + 1;
        return k > t.adjustments ? t.adjustments : k;
    }

    function _ripe(Round storage r) private view returns (bool) {
        return (r.phase == Phase.Pending || r.phase == Phase.Recheck) && block.timestamp >= r.effectiveAt;
    }

    function _alive(Agreement storage a) private view returns (bool) {
        return a.status == Status.Active && (a.endAt == 0 || block.timestamp < a.endAt);
    }

    function settle(uint256 id) external {
        if (!_ripe(_rounds[id])) revert NothingToDo();
        _sync(id);
    }

    /// Closes a proposal whose window has passed, then opens the round of the current adjustment date.
    function _sync(uint256 id) private {
        Round storage r = _rounds[id];
        if (_ripe(r)) _settle(id, r);
        if (r.phase == Phase.Pending || r.phase == Phase.Recheck || !_alive(_agreements[id])) return;
        uint256 k = stepAt(id, block.timestamp);
        if (k > r.step) _open(id, r, k);
    }

    function _open(uint256 id, Round storage r, uint256 k) private {
        Terms storage t = _terms[id];
        delete _rounds[id];
        r.step = uint8(k);
        r.round = 1;
        r.phase = Phase.Awaiting;
        r.targetMonth = uint16(t.firstTargetMonth + (k - 1) * t.monthStep);
    }

    function _settle(uint256 id, Round storage r) private {
        Agreement storage a = _agreements[id];
        Step[] storage s = _steps[id];
        uint96 old = s[s.length - 1].amount;
        uint256 from = _firstPeriodAfter(id, r.effectiveAt);
        r.phase = Phase.Closed;
        if (r.adopt) {
            a.series = r.candidate;
            emit SeriesAgreed(id, r.candidate);
        }
        if (r.reached) {
            a.refMonth = r.targetMonth;
            s.push(Step(uint16(from > type(uint16).max ? type(uint16).max : from), r.step, r.newAmount, r.effectiveAt));
            _backPay(id, a, r, old, from);
        }
        emit Settled(id, r.step, r.reached ? r.newAmount : old, uint16(from > type(uint16).max ? type(uint16).max : from), r.reached);
    }

    /// Only if the agreement says so: the difference for payments that were already made between the adjustment date
    /// and the day the new amount took effect, up to the agreed number of payments and the agreed cap.
    function _backPay(uint256 id, Agreement storage a, Round storage r, uint96 old, uint256 from) private {
        Terms storage t = _terms[id];
        if (t.backPayPeriods == 0 || old == r.newAmount) return;
        uint256 date = uint256(t.firstAdjustAt) + (uint256(r.step) - 1) * t.adjustEvery;
        uint256 n;
        for (uint256 p = from; p > 0 && from - p < t.backPayPeriods;) {
            --p;
            if (dueAt(id, p) < date) break;
            if (paid[id][p]) ++n;
        }
        uint256 total = n * (r.newAmount > old ? r.newAmount - old : old - r.newAmount);
        if (total > t.backPayCap) total = t.backPayCap;
        if (total == 0) return;
        if (r.newAmount > old) {
            // An older claim that ran out is not revived.
            a.backPay = uint96(total) + (block.timestamp < a.backPayUntil ? a.backPay : 0);
            a.backPayUntil = r.effectiveAt + t.collectWindow;
        } else {
            a.credit += uint96(total);
        }
    }

    // ------------------------------------------------------------- the court

    /// What the court is asked about. A ruling counts only while this hash is unchanged.
    function caseHashOf(uint256 id) public view returns (bytes32) {
        Round storage r = _rounds[id];
        Agreement storage a = _agreements[id];
        Step[] storage s = _steps[id];
        return keccak256(
            abi.encode(id, r.step, r.round, a.refMonth, r.targetMonth, s[s.length - 1].amount, a.series, r.candidate)
        );
    }

    /// Opens the round of the adjustment date that has passed, so the court has something to read.
    function open(uint256 id) external {
        uint8 before = _rounds[id].step;
        _sync(id);
        if (_rounds[id].step == before) revert NothingToDo();
    }

    /// Everything the validators read, in one call at one block. Reverts unless a ruling is wanted.
    function courtCase(uint256 id)
        external
        view
        returns (uint256[12] memory n, string memory series, string memory candidate, string memory clause)
    {
        Round storage r = _rounds[id];
        Agreement storage a = _agreements[id];
        if (!_alive(a) || _ripe(r) || (r.phase != Phase.Awaiting && r.phase != Phase.Recheck)) revert WrongState();
        // A newer adjustment date replaces an unanswered one.
        if (r.phase == Phase.Awaiting && stepAt(id, block.timestamp) > r.step) revert WrongState();
        Terms storage t = _terms[id];
        n[0] = uint256(caseHashOf(id));
        n[1] = r.step;
        n[2] = r.round;
        n[3] = a.refMonth;
        n[4] = r.targetMonth;
        n[5] = _steps[id][_steps[id].length - 1].amount;
        n[6] = t.thresholdBps;
        n[7] = t.capBps;
        n[8] = t.release;
        n[9] = block.timestamp;
        n[10] = t.baseMonth;
        n[11] = block.chainid;
        return (n, a.series, r.candidate, t.clause);
    }

    /// Hyperlane delivery. The Mailbox has already run this contract's own ISM.
    function handle(uint32 origin, bytes32 sender, bytes calldata message) external payable {
        if (msg.sender != mailbox) revert NotMailbox();
        if (msg.value != 0 || origin != originDomain || sender != outbox) revert WrongRoute();
        (uint8 version, address source,, uint32 chain, bytes memory payload) =
            abi.decode(message, (uint8, address, uint64, uint32, bytes));
        if (version != 1 || chain != originDomain || court == address(0) || source != court) revert WrongRoute();
        (uint256 id, bytes32 caseHash, uint256 outcome, uint256 refValue, uint256 targetValue) =
            abi.decode(payload, (uint256, bytes32, uint256, uint256, uint256));
        _rule(id, caseHash, outcome, refValue, targetValue);
    }

    function _rule(uint256 id, bytes32 caseHash, uint256 outcome, uint256 refValue, uint256 targetValue) private {
        Agreement storage a = _agreements[id];
        Round storage r = _rounds[id];
        if (!_alive(a)) {
            emit RulingIgnored(id, caseHash);
            return;
        }
        _sync(id);
        bool wanted = r.phase == Phase.Awaiting || r.phase == Phase.Recheck;
        bool values = refValue != 0 && targetValue != 0 && refValue <= MAX_INDEX && targetValue <= MAX_INDEX;
        bool successor = outcome == CONTINUES || outcome == REPLACED;
        if (
            !wanted || caseHash != caseHashOf(id) || !(outcome == UNCLEAR || (values && (outcome == SAME || successor)))
                || (successor && bytes(r.candidate).length == 0)
        ) {
            emit RulingIgnored(id, caseHash);
            return;
        }
        emit Ruled(id, r.step, r.round, uint8(outcome), uint32(refValue), uint32(targetValue));
        if (outcome == UNCLEAR) {
            r.phase = Phase.Unclear;
            r.adopt = false;
            r.reached = false;
            return;
        }
        Terms storage t = _terms[id];
        uint96 amount = _steps[id][_steps[id].length - 1].amount;
        (uint256 next, bool reached, bool capped) =
            rules.compute(amount, refValue, targetValue, t.thresholdBps, t.passBps, t.capBps, t.floorAmount, t.maxAmount);
        bool confirmed = r.phase == Phase.Recheck && next == r.newAmount && reached == r.reached && successor == r.adopt;
        bool lastWord = r.payerObjected && r.payeeObjected;
        r.newAmount = uint96(next);
        r.reached = reached;
        r.capped = capped;
        r.adopt = successor;
        r.refValue = uint32(refValue);
        r.targetValue = uint32(targetValue);
        r.phase = Phase.Pending;
        r.effectiveAt = uint40(block.timestamp) + (confirmed || lastWord ? 0 : t.objectionWindow);
        emit AmountProposed(id, r.step, amount, uint96(next), r.effectiveAt);
        if (confirmed || lastWord) _settle(id, r);
    }

    /// An objection asks the court to read everything again. It is not a veto: without a second ruling in three days
    /// the first proposal stands. Each side has one per adjustment.
    function object(uint256 id) external {
        (bool isPayer,) = _party(id);
        _sync(id);
        Round storage r = _rounds[id];
        if (r.phase != Phase.Pending || !_alive(_agreements[id])) revert WrongState();
        if (isPayer ? r.payerObjected : r.payeeObjected) revert TooManyTries();
        if (isPayer) r.payerObjected = true;
        else r.payeeObjected = true;
        ++r.round;
        r.phase = Phase.Recheck;
        r.effectiveAt = uint40(block.timestamp) + RECHECK_TIME;
        emit Objected(id, r.step, msg.sender);
    }

    /// Names the official series that a party believes took over. The court decides whether the clause means it.
    function suggestSuccessor(uint256 id, string calldata series) external {
        (bool isPayer, Agreement storage a) = _party(id);
        _sync(id);
        Round storage r = _rounds[id];
        bool first = r.phase == Phase.Awaiting && bytes(r.candidate).length == 0;
        if (!_alive(a) || (!first && r.phase != Phase.Unclear)) revert WrongState();
        if (!rules.validSeries(series) || _equal(series, a.series)) revert BadTerms("series");
        if ((isPayer ? r.payerTries : r.payeeTries) >= MAX_TRIES) revert TooManyTries();
        if (isPayer) ++r.payerTries;
        else ++r.payeeTries;
        r.candidate = series;
        ++r.round;
        r.phase = Phase.Awaiting;
        emit SuccessorSuggested(id, r.step, msg.sender, series);
    }

    /// Both sides can always agree on another series themselves. One offers, the other accepts the same text.
    function offerSeries(uint256 id, string calldata series) external {
        (bool isPayer, Agreement storage a) = _party(id);
        if (!_alive(a)) revert WrongState();
        if (!rules.validSeries(series) || _equal(series, a.series)) revert BadTerms("series");
        _seriesOffers[id][isPayer ? 0 : 1] = SeriesOffer(uint40(block.timestamp) + SERIES_OFFER_TIME, series);
        emit SeriesOffered(id, msg.sender, series);
    }

    function acceptSeries(uint256 id, string calldata series) external {
        (bool isPayer, Agreement storage a) = _party(id);
        _sync(id);
        Round storage r = _rounds[id];
        SeriesOffer storage o = _seriesOffers[id][isPayer ? 1 : 0];
        if (block.timestamp >= o.expires || !_equal(series, o.series)) revert NotNow();
        if (!_alive(a) || r.phase == Phase.Pending || r.phase == Phase.Recheck) revert WrongState();
        a.series = series;
        delete _seriesOffers[id];
        if (r.phase == Phase.Awaiting || r.phase == Phase.Unclear) {
            r.candidate = "";
            ++r.round;
            r.phase = Phase.Awaiting;
        }
        emit SeriesAgreed(id, series);
    }

    /// Either side can end the agreement. Payments due before the end stay due, later ones are cancelled.
    function giveNotice(uint256 id) external {
        (, Agreement storage a) = _party(id);
        if (a.endAt != 0) revert WrongState();
        a.endAt = uint40(block.timestamp) + _terms[id].noticePeriod;
        emit NoticeGiven(id, msg.sender, a.endAt);
    }

    function _party(uint256 id) private view returns (bool isPayer, Agreement storage a) {
        a = _agreements[id];
        Terms storage t = _terms[id];
        if (a.status != Status.Active) revert WrongState();
        isPayer = msg.sender == t.payer;
        if (!isPayer && msg.sender != t.payee) revert NotParty();
    }

    function _equal(string memory x, string memory y) private pure returns (bool) {
        return keccak256(bytes(x)) == keccak256(bytes(y));
    }

    // ----------------------------------------------------------------- views

    function getTerms(uint256 id) external view returns (Terms memory) {
        return _terms[id];
    }

    function getState(uint256 id)
        external
        view
        returns (Agreement memory a, Round memory r, Step[] memory steps, SeriesOffer[2] memory offers, uint256 currentStep)
    {
        return (_agreements[id], _rounds[id], _steps[id], _seriesOffers[id], stepAt(id, block.timestamp));
    }

    /// Payment states and amounts, at most MAX_PAGE per call.
    function getPayments(uint256 id, uint256 from, uint256 limit)
        external
        view
        returns (uint256 total, uint256[] memory due, uint256[] memory amounts, uint8[] memory states)
    {
        total = _terms[id].payments;
        uint256 n = _pageSize(total, from, limit);
        due = new uint256[](n);
        amounts = new uint256[](n);
        states = new uint8[](n);
        for (uint256 i; i < n; ++i) {
            due[i] = dueAt(id, from + i);
            amounts[i] = amountFor(id, from + i);
            states[i] = uint8(paymentState(id, from + i));
        }
    }

    /// Newest first, with the full count, so nothing drops off the list unseen.
    function activeIds(uint256 offset, uint256 limit) external view returns (uint256 total, uint256[] memory ids) {
        return _page(_active, offset, limit);
    }

    function idsOf(address party, uint256 offset, uint256 limit)
        external
        view
        returns (uint256 total, uint256[] memory ids)
    {
        return _page(_ofParty[party], offset, limit);
    }

    function accounting()
        external
        view
        returns (uint256 offers, uint256 open_, uint256 active, uint256 withdrawn, bool balanced)
    {
        (offers, open_, active, withdrawn) = (_count[4], _count[1], _count[2], _count[3]);
        balanced = offers == open_ + active + withdrawn && active == _active.length;
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256 n) {
        if (offset >= total) return 0;
        n = total - offset;
        if (n > limit) n = limit;
        if (n > MAX_PAGE) n = MAX_PAGE;
    }

    function _page(uint256[] storage list, uint256 offset, uint256 limit)
        private
        view
        returns (uint256 total, uint256[] memory ids)
    {
        total = list.length;
        ids = new uint256[](_pageSize(total, offset, limit));
        for (uint256 i; i < ids.length; ++i) ids[i] = list[total - 1 - offset - i];
    }
}
