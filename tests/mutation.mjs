// Breaks the project on purpose, one line at a time. Every break must make at least one test fail.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OWN_UNIT, ROOT, compileUnit } from "../scripts/compile.mjs";

const S = "contracts/IndexClause.sol", R = "contracts/ClauseRules.sol", P = "contracts/ClausePurse.sol", T = "contracts/ClauseText.sol", C = "contracts/indexclause_court.py";
export const MUTANTS = [
  ["anyone may call the purse", P, "if (msg.sender != seat) revert NotSeat();", ""],
  ["the court can be replaced", S, "if (court != address(0)) revert CourtAlreadySet();", ""],
  ["anyone sets the court", S, "if (msg.sender != deployer) revert NotParty();", ""],
  ["anyone may deliver", S, "if (msg.sender != mailbox) revert NotMailbox();", ""],
  ["any sender on the origin chain counts", S, " || sender != outbox", ""],
  ["any contract behind the outbox counts", S, " || source != court", ""],
  ["the case hash is not compared", S, "caseHash != caseHashOf(id) || ", ""],
  ["one side signs for both", S, "if (msg.sender != (a.offeredBy == t.payer ? t.payee : t.payer)) revert NotParty();", ""],
  ["an offer never expires", S, "if (block.timestamp > t.signBy) revert NotNow();", ""],
  ["a stranger makes offers", S, "if (msg.sender != t.payer && msg.sender != t.payee) revert NotParty();", ""],
  ["a period is paid twice", S, "paid[id][period] = true;", ""],
  ["a missed payment can still be pulled", S, "block.timestamp < due + t.collectWindow ? PaymentState.Due : PaymentState.Missed", "PaymentState.Due"],
  ["payments are pulled early", S, "if (block.timestamp < due) return PaymentState.Future;", ""],
  ["payments go on after the end", S, "if (a.endAt != 0 && due >= a.endAt) return PaymentState.Cancelled;", ""],
  ["a late payment takes the new amount", S, "if (period >= s[i - 1].fromPeriod) return", "if (true) return"],
  ["the new amount starts one period early", S, "return (at - t.firstPaymentAt) / t.interval + 1;", "return (at - t.firstPaymentAt) / t.interval;"],
  ["collect forgets a ripe proposal", S, "function collect(uint256 id, uint256 period) external {\n        _sync(id);", "function collect(uint256 id, uint256 period) external {"],
  ["no objection window", S, "(confirmed || lastWord ? 0 : t.objectionWindow)", "0"],
  ["an objection is a veto", S, "r.effectiveAt = uint40(block.timestamp) + RECHECK_TIME;", "r.effectiveAt = type(uint40).max;"],
  ["objections without limit", S, "if (isPayer ? r.payerObjected : r.payeeObjected) revert TooManyTries();", ""],
  ["the first ruling answers the second question", S, "        ++r.round;\n        r.phase = Phase.Recheck;", "        r.phase = Phase.Recheck;"],
  ["the sides share their tries", S, "if (isPayer) ++r.payerTries;\n        else ++r.payeeTries;", "++r.payerTries;\n        ++r.payeeTries;"],
  ["tries without limit", S, "if ((isPayer ? r.payerTries : r.payeeTries) >= MAX_TRIES) revert TooManyTries();", ""],
  ["a successor nobody named", S, "|| (successor && bytes(r.candidate).length == 0)", ""],
  ["an unclear ruling changes the amount", S, "            r.phase = Phase.Unclear;\n            r.adopt = false;\n            r.reached = false;\n            return;", "            r.phase = Phase.Unclear;"],
  ["one side changes the series", S, "SeriesOffer storage o = _seriesOffers[id][isPayer ? 1 : 0];", "SeriesOffer storage o = _seriesOffers[id][isPayer ? 0 : 1];"],
  ["series offers never expire", S, "block.timestamp >= o.expires || ", ""],
  ["the other text is accepted", S, "!_equal(series, o.series)", "false"],
  ["the successor is not kept", S, "            a.series = r.candidate;\n", ""],
  ["the month in force does not move", S, "            a.refMonth = r.targetMonth;\n", ""],
  ["the month moves without a change", S, "        if (r.reached) {\n            a.refMonth", "        a.refMonth = r.targetMonth;\n        if (r.reached) {\n            a.refMonth"],
  ["back pay nobody agreed to", S, "if (t.backPayPeriods == 0 || old == r.newAmount) return;", "if (old == r.newAmount) return;\n        if (t.backPayPeriods == 0) { a.backPay = 1; return; }"],
  ["back pay without a cap", S, "if (total > t.backPayCap) total = t.backPayCap;", ""],
  ["back pay twice", S, "        a.backPay = 0;\n", ""],
  ["back pay never expires", S, "if (block.timestamp >= a.backPayUntil) revert NotNow();", ""],
  ["credit is never used up", S, "a.credit -= uint96(credit);", ""],
  ["the adjustment date is ignored", S, "if (t.firstAdjustAt == 0 || at < t.firstAdjustAt) return 0;", "if (at < t.firstAdjustAt) return 1;"],
  ["absurd values are taken", S, "refValue <= MAX_INDEX && targetValue <= MAX_INDEX", "true"],
  ["counting drifts", S, "        --_count[uint256(a.status)];\n", ""],
  ["lists are cut in silence", S, "        total = list.length;\n        ids", "        total = list.length > MAX_PAGE ? MAX_PAGE : list.length;\n        ids"],
  ["a stale question can be ruled", S, "if (r.phase == Phase.Awaiting && stepAt(id, block.timestamp) > r.step) revert WrongState();", ""],
  ["the cap is ignored", R, "if (change > ceiling) (change, capped) = (ceiling, true);", ""],
  ["the maximum is ignored", R, "if (newAmount > maxAmount) (newAmount, capped) = (maxAmount, true);", ""],
  ["the floor is ignored", R, "if (newAmount < floorAmount) (newAmount, capped) = (floorAmount, true);", ""],
  ["the threshold is not included", R, "move * 10_000 >= thresholdBps * refValue", "move * 10_000 > thresholdBps * refValue"],
  ["the share is ignored", R, "amount * move * passBps / (refValue * 10_000)", "amount * move / refValue"],
  ["any clause text", R, "if (!t.clause.printable(20, 1000)) revert BadTerms(\"clause\");", ""],
  ["any window", R, "if (t.objectionWindow < MIN_WINDOW || t.objectionWindow > MAX_WINDOW) revert BadTerms(\"objection window\");", ""],
  ["archived data as first release", R, " || bytes(t.series)[12] != \"r\"", ""],
  ["angle brackets in a clause", T, " || b[i] == \"<\" || b[i] == \">\"", ""],
  ["a series with three slashes", T, "if (slash != 0 || run < 2) return false;", "if (run < 2) return false;"],
  ["the validator trusts the values", C, "!= {k: v for k, v in mine.items() if k != \"quote\"}", "!= {k: v for k, v in theirs.items() if k != \"quote\"}"],
  ["the validator does not look for the quote", C, "quote_counts(theirs[\"quote\"], context[\"notice\"]) and quote_supports", "quote_supports"],
  ["any quote will do", C, "and quote_supports(context, theirs[\"quote\"])", ""],
  ["an estimate counts as final", C, "raise Stop(\"NOT_FINAL_YET\")", "pass"],
  ["flash and final together", C, "query += \"&release=FIN\"", "query += \"\""],
  ["first release is ignored", C, "        dataset = \"prc_hicp_fpd\"\n    query", "        pass\n    query"],
  ["another country is fine", C, "if a[3] != b[3]:", "if False:"],
  ["the overlap is not compared", C, "raise Unclear(\"OVERLAP_DIFFERS\")", "pass"],
  ["a short overlap is enough", C, "if len(months) < MIN_OVERLAP:", "if False:"],
  ["base value from the old series", C, "ref_value, target_value = usable(new, ref), usable(new, target)", "ref_value, target_value = usable(old or new, ref), usable(new, target)"],
  ["the notice need not name the dataset", C, "if not rebased and b[0] not in old[\"raw_notice\"]:", "if False:"],
  ["a long notice is cut in silence", C, "if len(notice) > MAX_NOTICE:", "if False:"],
  ["the model decides alone", C, "or not quote_counts(plain(quote), notice)", ""],
  ["instructions count as evidence", C, "return not ADDRESSES_THE_JUDGE.search(quote) and quote in notice", "return quote in notice"],
  ["the answer may be another series", C, "if list(dims[key][\"category\"][\"index\"]) != [code]:", "if False:"],
  ["an outage is a ruling", C, "    if status != 200:\n        raise Stop(\"EUROSTAT_UNREACHABLE\")", "    if status != 200:\n        return None"],
  ["a round is ruled twice", C, "if key in self.rulings:\n            raise gl.vm.UserError(\"ALREADY_RULED\")", "pass"],
  ["the chain is not checked", C, "if int(rpc(config[\"rpc\"], \"eth_chainId\", []), 16) != ARC_CHAIN_ID:", "if False:"],
  ["any block will do", C, "if not latest - MAX_BLOCK_AGE <= block <= latest:", "if False:"],
  ["the notice can write a marker", C, "re.sub(r\"[<>]+\", \" \", plain(text))", "plain(text)"],
];

const tmp = path.join(ROOT, "build", "mutant");
fs.mkdirSync(tmp, { recursive: true });
const run = (cmd, args, env) => new Promise((done) => {
  const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: "ignore", timeout: 400_000 });
  child.on("close", (code) => done(code));
});
const only = process.argv[2];
const list = MUTANTS.filter(([name]) => !only || name.includes(only));
let survived = 0, at = 0;
async function worker(lane) {
  while (at < list.length) {
    const [name, file, from, to] = list[at++];
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    if (source.split(from).length !== 2) throw new Error(`"${name}" must match exactly one place in ${file}`);
    const broken = source.replace(from, () => to);
    let code;
    if (file === C) {
      const copy = path.join(tmp, `court${lane}.py`);
      fs.writeFileSync(copy, broken);
      code = await run("python3", ["-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], { COURT_FILE: copy });
    } else {
      const copy = path.join(tmp, `own${lane}.json`);
      fs.writeFileSync(copy, JSON.stringify(compileUnit(OWN_UNIT, { [file]: broken })));
      code = await run("node", ["--test", "tests/evm/seat.test.mjs"], { MUTANT: copy, TEST_PORT: String(18700 + lane * 10) });
    }
    if (code === 0) survived++;
    console.log(code === 0 ? "SURVIVED" : "caught  ", name);
  }
}
await Promise.all([0, 1].map(worker));
console.log(survived ? `${survived} of ${list.length} breaks were not caught` : `all ${list.length} breaks were caught`);
process.exit(survived ? 1 : 0);
