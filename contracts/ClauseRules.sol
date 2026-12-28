// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ClauseText} from "./ClauseText.sol";

struct Terms {
    address payer;
    address payee;
    address token;
    uint96 amount;
    uint96 floorAmount;
    uint96 maxAmount;
    uint40 firstPaymentAt;
    uint32 interval;
    uint16 payments;
    uint32 collectWindow;
    uint40 firstAdjustAt;
    uint32 adjustEvery;
    uint8 adjustments;
    uint16 baseMonth; // months are counted as year * 12 + (month - 1)
    uint16 firstTargetMonth;
    uint8 monthStep;
    uint16 thresholdBps;
    uint16 passBps;
    uint16 capBps;
    uint8 release; // 1 = value as revised, 2 = first published final value
    uint32 objectionWindow;
    uint32 noticePeriod;
    uint8 backPayPeriods;
    uint96 backPayCap;
    uint40 signBy;
    bytes32 salt;
    string series;
    string clause;
}

/// @title ClauseRules
/// @notice The limits on terms and the arithmetic of the clause. No state, no owner.
contract ClauseRules {
    using ClauseText for string;

    uint96 public constant MIN_AMOUNT = 10_000; // 0.01 of a 6-decimal token
    uint96 public constant MAX_AMOUNT = 1_000_000_000_000; // 1,000,000 of a 6-decimal token
    uint32 public constant MIN_WINDOW = 10 minutes;
    uint32 public constant MAX_WINDOW = 90 days;

    address public immutable usdc;
    address public immutable eurc;

    error BadTerms(string what);

    constructor(address usdc_, address eurc_) {
        usdc = usdc_;
        eurc = eurc_;
    }

    function validSeries(string calldata s) external pure returns (bool) {
        return s.series();
    }

    /// Every parameter has a minimum and a maximum.
    function check(Terms calldata t) external view {
        if (t.payer == address(0) || t.payee == address(0) || t.payer == t.payee) revert BadTerms("parties");
        if (t.token == address(0) || (t.token != usdc && t.token != eurc)) revert BadTerms("token");
        if (
            t.floorAmount < MIN_AMOUNT || t.amount < t.floorAmount || t.maxAmount < t.amount
                || t.maxAmount > MAX_AMOUNT || uint256(t.maxAmount) > uint256(t.amount) * 4
        ) revert BadTerms("amounts");
        if (t.signBy <= block.timestamp || t.signBy > block.timestamp + 90 days) revert BadTerms("sign by");
        if (t.firstPaymentAt < t.signBy || t.firstPaymentAt > block.timestamp + 1100 days) revert BadTerms("first payment");
        if (t.interval < MIN_WINDOW || t.interval > 366 days || t.payments == 0 || t.payments > 600) {
            revert BadTerms("payments");
        }
        if (t.collectWindow < MIN_WINDOW || t.collectWindow > MAX_WINDOW) revert BadTerms("collect window");
        if (t.firstAdjustAt < t.signBy || t.firstAdjustAt > block.timestamp + 3700 days) revert BadTerms("adjustment date");
        if (t.adjustEvery < 1 hours || t.adjustEvery > 1830 days || t.adjustments == 0 || t.adjustments > 60) {
            revert BadTerms("adjustments");
        }
        // 1996-01 is the first month Eurostat has.
        if (t.baseMonth < 1996 * 12 || t.firstTargetMonth <= t.baseMonth || t.firstTargetMonth > 2100 * 12) {
            revert BadTerms("months");
        }
        if (t.monthStep == 0 || t.monthStep > 60) revert BadTerms("month step");
        if (t.thresholdBps > 5000 || t.passBps == 0 || t.passBps > 10_000 || t.capBps == 0 || t.capBps > 5000) {
            revert BadTerms("percentages");
        }
        if (!t.series.series()) revert BadTerms("series");
        // First published values exist only for the current classification, not for the archived dataset.
        if (t.release != 1 && (t.release != 2 || bytes(t.series)[12] != "r")) revert BadTerms("release");
        if (t.objectionWindow < MIN_WINDOW || t.objectionWindow > MAX_WINDOW) revert BadTerms("objection window");
        if (t.noticePeriod < MIN_WINDOW || t.noticePeriod > 366 days) revert BadTerms("notice");
        if (t.backPayPeriods > 12 || (t.backPayPeriods == 0) != (t.backPayCap == 0) || t.backPayCap > t.maxAmount) {
            revert BadTerms("back pay");
        }
        if (!t.clause.printable(20, 1000)) revert BadTerms("clause");
    }

    /// The arithmetic of the clause. Integers only. The change is rounded towards zero, so rounding never raises or
    /// lowers a payment by itself.
    function compute(
        uint256 amount,
        uint256 refValue,
        uint256 targetValue,
        uint256 thresholdBps,
        uint256 passBps,
        uint256 capBps,
        uint256 floorAmount,
        uint256 maxAmount
    ) public pure returns (uint256 newAmount, bool reached, bool capped) {
        bool up = targetValue >= refValue;
        uint256 move = up ? targetValue - refValue : refValue - targetValue;
        reached = move != 0 && move * 10_000 >= thresholdBps * refValue;
        if (!reached) return (amount, false, false);
        uint256 change = amount * move * passBps / (refValue * 10_000);
        if (up) {
            uint256 ceiling = amount * capBps / 10_000;
            if (change > ceiling) (change, capped) = (ceiling, true);
            newAmount = amount + change;
            if (newAmount > maxAmount) (newAmount, capped) = (maxAmount, true);
        } else {
            newAmount = change >= amount ? 0 : amount - change;
            if (newAmount < floorAmount) (newAmount, capped) = (floorAmount, true);
        }
    }
}
