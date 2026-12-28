import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ARC, GEN, SCENARIOS, start } from "./world.mjs";
import { month } from "../../scripts/stack.mjs";

let w;
before(async () => { w = await start(Number(process.env.TEST_PORT || 18545)); });
after(() => (w ? w.stop() : process.exit(1)));
const DAY = 86400;
const PENDING = 2, RECHECK = 3, UNCLEAR = 4, CLOSED = 5;
const OLD = "prc_hicp_midx/I15/CP00/DE", NEW = "prc_hicp_minr/I25/TOTAL/DE";

// ------------------------------------------------------------------ the five scenarios, end to end

for (const [name, s] of Object.entries(SCENARIOS)) {
  test(`end to end: ${s.title.toLowerCase()}`, async () => {
    const { id, t } = await w.make(s.terms);
    await w.openRound(id, t);
    await w.run(w.payer, "collect", [id, 0n]);
    if (s.candidate) await w.run(w.payee, "suggestSuccessor", [id, s.candidate]);
    const ruling = await w.localCourt(id);
    assert.equal(ruling.outcome_name, s.expect.outcome);
    if (name !== "unclear") await w.closeWindow(id);
    const { a, r } = await w.state(id);
    assert.equal(r.phase, s.expect.phase);
    assert.equal(r.reached, s.expect.reached);
    assert.equal(r.capped, s.expect.capped);
    assert.equal(a.series, name === "replaced" ? NEW : t.series);
    const before = await w.balance(w.payee);
    await w.passTo(t.firstPaymentAt + t.interval);
    await w.run(w.stranger, "collect", [id, 1n]);
    assert.equal((await w.balance(w.payee)) - before, s.expect.amount);
    assert.equal((await w.read(w.seat, "getPayments", [id, 0n, 1n]))[2][0], 100_000n, "the past payment keeps its amount");
    await w.checkMoney();
  });
}

test("old base against new base would have cut the rent by a fifth, and cannot happen", async () => {
  const [wrong] = await w.read({ address: await w.read(w.seat, "rules"), abi: w.built.rules.abi }, "compute", [100_000n, 129_300n, 102_320n, 100n, 10_000n, 1000n, 50_000n, 150_000n]);
  assert.equal(wrong, 79_134n);
  assert.equal(SCENARIOS.replaced.expect.amount, 104_376n);
});

// ------------------------------------------------------------------ signing

test("both sides must sign the same words", async () => {
  const t = await w.terms();
  const id = await w.read(w.seat, "idOf", [t]);
  await w.refuses(w.run(w.stranger, "offer", [t]), "NotParty");
  await w.run(w.payer, "offer", [t]);
  await w.refuses(w.run(w.payer, "offer", [t]), "WrongState");
  await w.refuses(w.run(w.payer, "sign", [id]), "NotParty");
  await w.refuses(w.run(w.stranger, "sign", [id]), "NotParty");
  const changed = { ...t, clause: t.clause.replace("rent", "Rent") };
  assert.notEqual(await w.read(w.seat, "idOf", [changed]), id);
  await w.refuses(w.run(w.payee, "sign", [await w.read(w.seat, "idOf", [changed])]), "WrongState");
  await w.run(w.payee, "sign", [id]);
  await w.refuses(w.run(w.payee, "sign", [id]), "WrongState");
  await w.refuses(w.run(w.payer, "withdraw", [id]), "WrongState");
  assert.deepEqual((await w.read(w.seat, "getTerms", [id])).clause, t.clause);
});

test("an offer expires and can be withdrawn only by who made it", async () => {
  const t = await w.terms();
  const id = await w.read(w.seat, "idOf", [t]);
  await w.run(w.payee, "offer", [t]);
  await w.refuses(w.run(w.payer, "withdraw", [id]), "NotParty");
  await w.passTo(t.signBy + 1);
  await w.refuses(w.run(w.payer, "sign", [id]), "NotNow");
  await w.run(w.payee, "withdraw", [id]);
  await w.checkMoney();
});

test("every parameter has limits", async () => {
  const ok = await w.terms();
  const now = Number(await w.now());
  const bad = {
    parties: [{ payee: ok.payer }, { payee: `0x${"0".repeat(40)}` }],
    token: [{ token: ARC.permit2 }, { token: `0x${"0".repeat(40)}` }],
    amounts: [{ floorAmount: 9_999n }, { floorAmount: 100_001n }, { maxAmount: 99_999n }, { maxAmount: 400_001n }, { amount: 2n * 10n ** 12n, maxAmount: 2n * 10n ** 12n }],
    "sign by": [{ signBy: now - 5 }, { signBy: now + 91 * DAY }],
    "first payment": [{ firstPaymentAt: ok.signBy - 1 }, { firstPaymentAt: now + 1200 * DAY }],
    payments: [{ interval: 599 }, { interval: 367 * DAY }, { payments: 0 }, { payments: 601 }],
    "collect window": [{ collectWindow: 1 }, { collectWindow: 91 * DAY }],
    "adjustment date": [{ firstAdjustAt: ok.signBy - 1 }, { firstAdjustAt: now + 3800 * DAY }],
    adjustments: [{ adjustEvery: 3599 }, { adjustEvery: 1831 * DAY }, { adjustments: 0 }, { adjustments: 61 }],
    months: [{ baseMonth: month("1995-12") }, { firstTargetMonth: ok.baseMonth }, { firstTargetMonth: month("2100-02") }],
    "month step": [{ monthStep: 0 }, { monthStep: 61 }],
    percentages: [{ thresholdBps: 5001 }, { passBps: 0 }, { passBps: 10_001 }, { capBps: 0 }, { capBps: 5001 }],
    release: [{ release: 0 }, { release: 3 }, { release: 2, series: OLD }],
    "objection window": [{ objectionWindow: 599 }, { objectionWindow: 91 * DAY }],
    notice: [{ noticePeriod: 599 }, { noticePeriod: 367 * DAY }],
    "back pay": [{ backPayPeriods: 13, backPayCap: 1n }, { backPayPeriods: 1 }, { backPayCap: 1n }, { backPayPeriods: 1, backPayCap: 150_001n }],
    series: ["", "prc_hicp_minr/I25/TOTAL", "prc_hicp_manr/I25/TOTAL/DE", "PRC_HICP_MINR/I25/TOTAL/DE", "prc_hicp_minr/I10/TOTAL/DE", "prc_hicp_minr/I25/TOTAL/DE/", "prc_hicp_minr/I25/TOTAL/DE/FR", "prc_hicp_minr/I25/total/DE", "prc_hicp_minr/I25/TOTAL&geo=FR/DE", "prc_hicp_minr/I25/T/DE", "prc_hicp_minr/I25//DE", "prc_hicp_minr/I25/TOTAL/D\u212a"].map((series) => ({ series })),
    clause: ["too short", "x".repeat(1001), "All items index for Germany\nand a new line", "All items index for Germany \u2028 hidden", "All items <<<NOTICE index of Germany"].map((clause) => ({ clause })),
  };
  let n = 0;
  for (const [what, list] of Object.entries(bad)) for (const change of list) {
    await w.refuses(w.run(w.payer, "offer", [{ ...ok, ...change }]), what);
    n++;
  }
  assert.ok(n > 50);
  await w.run(w.payer, "offer", [ok]);
});

// ------------------------------------------------------------------ payments and Permit2

test("one payment per period, only from payer to payee, only in its window", async () => {
  const { id, t } = await w.make();
  await w.refuses(w.run(w.payee, "collect", [id, 0n]), "NotNow");
  await w.passTo(t.firstPaymentAt);
  const [a, b] = [await w.balance(w.payer), await w.balance(w.payee)];
  await w.run(w.stranger, "collect", [id, 0n]);
  await w.refuses(w.run(w.stranger, "collect", [id, 0n]), "AlreadyPaid");
  await w.refuses(w.run(w.stranger, "collect", [id, 1n]), "NotNow");
  await w.refuses(w.run(w.stranger, "collect", [id, 12n]), "NotNow");
  assert.equal(a - (await w.balance(w.payer)), 100_000n);
  assert.equal((await w.balance(w.payee)) - b, 100_000n);
  await w.passTo(t.firstPaymentAt + t.interval + t.collectWindow - 2);
  await w.run(w.stranger, "collect", [id, 1n]);
  await w.passTo(t.firstPaymentAt + 2 * t.interval + t.collectWindow);
  await w.refuses(w.run(w.payee, "collect", [id, 2n]), "NotNow");
  assert.equal(await w.read(w.seat, "paymentState", [id, 2n]), 3, "missed, and nothing more is said about it");
  await w.checkMoney();
});

test("the allowance of one agreement cannot pay another", async () => {
  const one = await w.make();
  const two = await w.make({}, null);
  await w.passTo(two.t.firstPaymentAt);
  await w.refuses(w.run(w.payee, "collect", [two.id, 0n]), "AllowanceExpired");
  await w.run(w.payee, "collect", [one.id, 0n]);
  const purse = { address: (await w.state(one.id)).a.purse, abi: w.built.purse.abi };
  await w.refuses(w.run(w.payee, "pull", [1n], purse), "NotSeat");
  assert.equal(await w.read(w.seat, "purseOf", [one.id]), purse.address);
});

test("the payer can revoke at Permit2 at any time, and a payment is then missed", async () => {
  const { id, t } = await w.make();
  await w.passTo(t.firstPaymentAt);
  const purse = await w.read(w.seat, "purseOf", [id]);
  await w.run(w.payer, "lockdown", [[{ token: ARC.usdc, spender: purse }]], w.permit2);
  await w.refuses(w.run(w.payee, "collect", [id, 0n]), "InsufficientAllowance");
  assert.equal(await w.read(w.seat, "paid", [id, 0n]), false);
});

test("an allowance that expires in the middle, an empty wallet, and recovery inside the window", async () => {
  const t = await w.terms();
  const { id } = await w.make(t, { until: t.firstPaymentAt + 60 });
  await w.passTo(t.firstPaymentAt);
  await w.run(w.payee, "collect", [id, 0n]);
  await w.passTo(t.firstPaymentAt + t.interval);
  await w.refuses(w.run(w.payee, "collect", [id, 1n]), "AllowanceExpired");
  await w.allow(id);
  const all = await w.balance(w.payer);
  await w.run(w.payer, "transfer", [w.other.account.address, all], w.usdc);
  await w.refuses(w.run(w.payee, "collect", [id, 1n]), "TRANSFER_FROM_FAILED");
  await w.run(w.other, "transfer", [w.payer.account.address, all], w.usdc);
  await w.run(w.payee, "collect", [id, 1n]);
  await w.checkMoney();
});

test("a blocked payee stops only its own agreement", async () => {
  const blocked = await w.terms({ payee: w.other.account.address });
  const id = await w.read(w.seat, "idOf", [blocked]);
  await w.run(w.payer, "offer", [blocked]);
  await w.run(w.other, "sign", [id]);
  await w.allow(id);
  const fine = await w.make();
  await w.passTo(fine.t.firstPaymentAt);
  await w.run(w.deployer, "block_", [w.other.account.address, true], w.usdc);
  await w.refuses(w.run(w.stranger, "collect", [id, 0n]), "TRANSFER_FROM_FAILED");
  await w.run(w.stranger, "collect", [fine.id, 0n]);
  await w.run(w.deployer, "block_", [w.other.account.address, false], w.usdc);
  await w.run(w.stranger, "collect", [id, 0n]);
});

test("a euro agreement moves EURC and nothing else", async () => {
  const { id, t } = await w.make({ token: ARC.eurc }, { token: w.eurc });
  await w.passTo(t.firstPaymentAt);
  const before = await w.balance(w.payee);
  await w.run(w.stranger, "collect", [id, 0n]);
  assert.equal(await w.balance(w.payee), before);
  assert.equal(await w.balance(w.payee, w.eurc), 100_000n);
});

// ------------------------------------------------------------------ adjustments

test("nobody can choose the date: no round before it, one per date", async () => {
  const { id, t } = await w.make({ adjustments: 2 });
  await w.refuses(w.run(w.payee, "open", [id]), "NothingToDo");
  await w.refuses(w.read(w.seat, "courtCase", [id]), "WrongState");
  await w.rule(id);
  assert.equal((await w.state(id)).r.phase, 0, "a ruling before the date changes nothing");
  await w.openRound(id, t);
  await w.refuses(w.run(w.payee, "open", [id]), "NothingToDo");
  await w.rule(id);
  await w.closeWindow(id);
  await w.rule(id, { target: 120_000 });
  const { r, steps } = await w.state(id);
  assert.equal(r.phase, CLOSED);
  assert.equal(steps.length, 2, "one adjustment in this period");
  assert.equal(steps[1].amount, 101_978n);
  await w.openRound(id, t, 2);
  assert.equal((await w.state(id)).r.targetMonth, month("2026-06"));
  const [n] = await w.read(w.seat, "courtCase", [id]);
  assert.equal(n[3], BigInt(month("2025-06")), "the next change is counted from the month in force");
});

test("the new amount applies only to payments that fall due after it took effect", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  await w.passTo(t.firstPaymentAt + t.interval - 300);
  await w.rule(id);
  // The window ends after payment 1 is due. Payment 1 keeps the old amount even when it is collected late.
  await w.passTo(t.firstPaymentAt + 2 * t.interval);
  const before = await w.balance(w.payee);
  assert.equal(await w.read(w.seat, "amountFor", [id, 2n]), 101_978n, "the view counts a ripe proposal");
  await w.run(w.payee, "collect", [id, 1n]);
  assert.equal((await w.balance(w.payee)) - before, 100_000n);
  await w.run(w.payee, "collect", [id, 2n]);
  assert.equal((await w.balance(w.payee)) - before, 201_978n);
  assert.equal((await w.state(id)).steps[1].fromPeriod, 2);
});

test("late settling moves no date", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  await w.rule(id);
  const { effectiveAt } = (await w.state(id)).r;
  await w.passTo(t.firstPaymentAt + 5 * t.interval);
  await w.run(w.payer, "settle", [id]);
  const { steps } = await w.state(id);
  assert.equal(steps[1].at, effectiveAt);
  assert.equal(steps[1].fromPeriod, 1);
});

test("arithmetic: threshold, share, cap, floor, maximum and rounding", async () => {
  const rules = { address: await w.read(w.seat, "rules"), abi: w.built.rules.abi };
  const c = (...a) => w.read(rules, "compute", a.map(BigInt));
  const eq = async (args, want) => assert.deepEqual(await c(...args), want, String(args));
  await eq([100_000, 100_000, 101_000, 100, 10_000, 1000, 1, 10 ** 9], [101_000n, true, false]);
  await eq([100_000, 100_000, 100_999, 100, 10_000, 1000, 1, 10 ** 9], [100_000n, false, false]);
  await eq([100_000, 100_000, 99_000, 100, 10_000, 1000, 1, 10 ** 9], [99_000n, true, false]);
  await eq([100_000, 100_000, 99_001, 100, 10_000, 1000, 1, 10 ** 9], [100_000n, false, false]);
  await eq([100_000, 100_000, 104_000, 0, 7500, 1000, 1, 10 ** 9], [103_000n, true, false]);
  await eq([100_000, 100_000, 150_000, 0, 10_000, 1000, 1, 10 ** 9], [110_000n, true, true]);
  await eq([100_000, 100_000, 109_000, 0, 10_000, 1000, 1, 105_000], [105_000n, true, true]);
  await eq([100_000, 100_000, 50_000, 0, 10_000, 1000, 90_000, 105_000], [90_000n, true, true]);
  await eq([100_000, 100_000, 100_000, 0, 10_000, 1000, 1, 10 ** 9], [100_000n, false, false]);
  await eq([100_000, 98_030, 99_970, 0, 10_000, 1000, 1, 10 ** 9], [101_978n, true, false]);
  await eq([100_000, 99_970, 98_030, 0, 10_000, 1000, 1, 10 ** 9], [98_060n, true, false]);
  await eq([10n ** 12n, 1, 100_000_000, 0, 10_000, 5000, 1, 10n ** 12n], [10n ** 12n, true, true]);
});

test("a falling index lowers the payment, down to the floor", async () => {
  const { id, t } = await w.make({ floorAmount: 99_500n, baseMonth: month("2024-10"), firstTargetMonth: month("2024-11"), thresholdBps: 50 });
  await w.openRound(id, t);
  await w.localCourt(id);
  await w.closeWindow(id);
  const { r } = await w.state(id);
  assert.deepEqual([r.newAmount, r.capped], [99_500n, true]);
});

test("the month in force stays when the threshold is not reached, so small changes add up", async () => {
  const { id, t } = await w.make({ thresholdBps: 500, adjustments: 2 });
  await w.openRound(id, t);
  await w.rule(id);
  await w.closeWindow(id);
  assert.equal((await w.state(id)).a.refMonth, month("2024-06"));
  await w.openRound(id, t, 2);
  await w.rule(id, { target: 103_950 });
  await w.closeWindow(id);
  assert.equal((await w.state(id)).a.refMonth, month("2026-06"));
});

test("back pay only if agreed, only for paid periods, and capped", async () => {
  const { id, t } = await w.make({ backPayPeriods: 2, backPayCap: 3000n });
  await w.openRound(id, t);
  await w.run(w.payee, "collect", [id, 0n]);
  await w.passTo(t.firstPaymentAt + t.interval);
  await w.run(w.payee, "collect", [id, 1n]);
  await w.rule(id);
  await w.closeWindow(id);
  assert.equal((await w.state(id)).a.backPay, 3000n, "2 x 1,978 is over the cap");
  const before = await w.balance(w.payee);
  await w.run(w.stranger, "collectBackPay", [id]);
  await w.refuses(w.run(w.stranger, "collectBackPay", [id]), "NothingToDo");
  assert.equal((await w.balance(w.payee)) - before, 3000n);

  const none = await w.make();
  await w.openRound(none.id, none.t);
  await w.run(w.payee, "collect", [none.id, 0n]);
  await w.rule(none.id);
  await w.closeWindow(none.id);
  assert.equal((await w.state(none.id)).a.backPay, 0n);
});

test("back pay in the payer's favour is taken off the next payment, and back pay expires", async () => {
  const down = await w.make({ backPayPeriods: 1, backPayCap: 50_000n });
  await w.openRound(down.id, down.t);
  await w.run(w.payee, "collect", [down.id, 0n]);
  await w.rule(down.id, { ref: 100_000, target: 90_000 });
  await w.closeWindow(down.id);
  await w.passTo(down.t.firstPaymentAt + down.t.interval);
  const before = await w.balance(w.payee);
  await w.run(w.payee, "collect", [down.id, 1n]);
  assert.equal((await w.balance(w.payee)) - before, 80_000n);
  assert.equal((await w.state(down.id)).a.credit, 0n);

  const up = await w.make({ backPayPeriods: 1, backPayCap: 50_000n });
  await w.openRound(up.id, up.t);
  await w.run(w.payee, "collect", [up.id, 0n]);
  await w.rule(up.id);
  await w.closeWindow(up.id);
  await w.pass(up.t.collectWindow + 5);
  await w.refuses(w.run(w.payee, "collectBackPay", [up.id]), "NotNow");
});

// ------------------------------------------------------------------ objections

test("an objection asks again and is not a veto", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  await w.refuses(w.run(w.payer, "object", [id]), "WrongState");
  const stale = await w.payload(id);
  await w.rule(id);
  await w.refuses(w.run(w.stranger, "object", [id]), "NotParty");
  await w.run(w.payer, "object", [id]);
  assert.equal((await w.state(id)).r.phase, RECHECK);
  await w.deliver(await w.publish(stale));
  assert.equal((await w.state(id)).r.phase, RECHECK, "the first ruling cannot answer the second question");
  await w.passTo((await w.state(id)).r.effectiveAt + 1);
  await w.run(w.stranger, "settle", [id]);
  assert.equal((await w.state(id)).r.phase, CLOSED);
  assert.equal((await w.state(id)).steps[1].amount, 101_978n);
});

test("a second ruling that agrees takes effect at once, one that differs opens a window for the other side", async () => {
  const same = await w.make();
  await w.openRound(same.id, same.t);
  await w.rule(same.id);
  await w.run(w.payer, "object", [same.id]);
  await w.rule(same.id);
  assert.equal((await w.state(same.id)).r.phase, CLOSED);

  const { id, t } = await w.make();
  await w.openRound(id, t);
  await w.rule(id);
  await w.run(w.payer, "object", [id]);
  await w.rule(id, { target: 99_500 });
  assert.equal((await w.state(id)).r.phase, PENDING);
  await w.refuses(w.run(w.payer, "object", [id]), "TooManyTries");
  await w.run(w.payee, "object", [id]);
  await w.rule(id, { target: 99_970 });
  assert.equal((await w.state(id)).r.phase, CLOSED, "after both objections the last ruling is final");
  assert.equal((await w.state(id)).steps[1].amount, 101_978n);
});

test("no objection after the window, and none by surprise at its last second", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  await w.rule(id);
  const { r } = await w.state(id);
  assert.ok(BigInt(r.effectiveAt) - (await w.now()) >= 598n);
  await w.passTo(r.effectiveAt);
  await w.refuses(w.run(w.payer, "object", [id]), "WrongState");
});

// ------------------------------------------------------------------ successors

test("an unclear ruling keeps the amount until both sides sign another series", async () => {
  const { id, t } = await w.make({ series: OLD, firstTargetMonth: month("2026-06") });
  await w.openRound(id, t);
  await w.localCourt(id);
  let s = await w.state(id);
  assert.equal(s.r.phase, UNCLEAR);
  await w.refuses(w.run(w.stranger, "settle", [id]), "NothingToDo");
  assert.equal(await w.read(w.seat, "amountFor", [id, 5n]), 100_000n);
  await w.refuses(w.run(w.payee, "acceptSeries", [id, NEW]), "NotNow");
  await w.run(w.payer, "offerSeries", [id, NEW]);
  await w.refuses(w.run(w.payer, "acceptSeries", [id, NEW]), "NotNow");
  await w.refuses(w.run(w.payee, "acceptSeries", [id, NEW.replace("I25", "I15")]), "NotNow");
  await w.run(w.payee, "acceptSeries", [id, NEW]);
  const ruling = await w.localCourt(id);
  assert.equal(ruling.outcome_name, "SAME_SERIES");
  await w.closeWindow(id);
  s = await w.state(id);
  assert.equal(s.a.series, NEW);
  assert.equal(s.steps[1].amount, 104_376n);
});

test("an offered series expires, and one side's offer does not touch the other's", async () => {
  const { id } = await w.make();
  await w.run(w.payer, "offerSeries", [id, "prc_hicp_minr/I15/TOTAL/DE"]);
  await w.run(w.payee, "offerSeries", [id, "prc_hicp_minr/I15/CP12/DE"]);
  assert.equal((await w.state(id)).offers[0].series, "prc_hicp_minr/I15/TOTAL/DE");
  await w.pass(7 * DAY + 5);
  await w.refuses(w.run(w.payee, "acceptSeries", [id, "prc_hicp_minr/I15/TOTAL/DE"]), "NotNow");
});

test("each side has its own three tries to name a successor", async () => {
  const { id, t } = await w.make({ series: OLD, firstTargetMonth: month("2026-06") });
  await w.openRound(id, t);
  const junk = "prc_hicp_minr/I25/CP12/DE";
  for (let i = 0; i < 3; i++) {
    await w.run(w.payer, "suggestSuccessor", [id, junk]);
    await w.refuses(w.run(w.payee, "suggestSuccessor", [id, NEW]), "WrongState");
    await w.rule(id, { outcome: 4, ref: 0, target: 0 });
  }
  await w.refuses(w.run(w.payer, "suggestSuccessor", [id, junk]), "TooManyTries");
  await w.refuses(w.run(w.stranger, "suggestSuccessor", [id, NEW]), "NotParty");
  await w.refuses(w.run(w.payee, "suggestSuccessor", [id, OLD]), "series");
  await w.run(w.payee, "suggestSuccessor", [id, NEW]);
  assert.equal((await w.localCourt(id)).outcome_name, "REPLACED_BY");
});

test("a successor counts only if one was named", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  await w.rule(id, { outcome: 3 });
  assert.equal((await w.state(id)).r.phase, 1);
});

// ------------------------------------------------------------------ the route

test("only the court, through the outbox, through the Mailbox, signed by the validator", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  const payload = await w.payload(id);
  const outboxWord = `0x${w.outbox.address.slice(2).padStart(64, "0")}`;
  await w.refuses(w.run(w.stranger, "handle", [GEN.id, outboxWord, "0x"]), "NotMailbox");
  await w.refuses(w.deliver(await w.publish(payload, { from: w.stranger.account.address })), "WrongRoute");
  const msg = await w.publish(payload);
  await w.refuses(w.deliver(msg, { checkpoint: await w.checkpoint(msg, `0x${"66".repeat(32)}`) }), "!threshold");
  const wrong = await w.publish(await w.payload(id, { target: 150_000 }));
  await w.refuses(w.deliver({ ...msg, message: wrong.message }, { checkpoint: await w.checkpoint(msg) }), "!threshold");
  await w.deliver(msg, { who: w.other });
  assert.equal(await w.deliver(msg), null, "delivered once");
  assert.equal((await w.state(id)).r.phase, PENDING);
  assert.equal(await w.read(w.seat, "interchainSecurityModule"), w.hl.ism);
});

test("a message straight from another sender on the origin chain is refused", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  const { envelopeOf, messagesIn, send } = { ...(await import("../../scripts/relay.mjs")), ...(await import("../../scripts/net.mjs")) };
  const mailbox = await w.gen.pub.readContract({ ...w.outbox, functionName: "mailbox" });
  const { receipt } = await send(w.gen.pub, w.gen.wallet(1), { address: mailbox, abi: w.built.mailbox.abi, functionName: "dispatch", args: [ARC.id, `0x${w.seat.address.slice(2).padStart(64, "0")}`, envelopeOf(w.court, 1n, await w.payload(id))] });
  await w.refuses(w.deliver(messagesIn(receipt)[0]), "WrongRoute");
});

test("a wrong ruling can do little: absurd values are ignored and the cap holds", async () => {
  const { id, t } = await w.make();
  await w.openRound(id, t);
  for (const bad of [{ ref: 0 }, { target: 0 }, { target: 100_000_001 }, { outcome: 9 }, { outcome: 0 }, { caseHash: `0x${"12".repeat(32)}` }]) await w.rule(id, bad);
  assert.equal((await w.state(id)).r.phase, 1);
  await w.rule(id, { target: 100_000_000 });
  assert.equal((await w.state(id)).r.newAmount, 110_000n);
});

test("a ruling about one agreement cannot reach another", async () => {
  const one = await w.make();
  const two = await w.make();
  await w.openRound(two.id, two.t);
  if ((await w.state(one.id)).r.phase === 0) await w.run(w.stranger, "open", [one.id]);
  await w.rule(two.id, { caseHash: await w.read(w.seat, "caseHashOf", [one.id]) });
  assert.equal((await w.state(two.id)).r.phase, 1);
});

test("a ruling that arrives after the next adjustment date is replaced by the next one", async () => {
  const { id, t } = await w.make({ adjustments: 2 });
  await w.openRound(id, t);
  const msg = await w.publish(await w.payload(id));
  await w.passTo(t.firstAdjustAt + t.adjustEvery + 5);
  await w.refuses(w.read(w.seat, "courtCase", [id]), "WrongState");
  await w.deliver(msg);
  const { r, steps } = await w.state(id);
  assert.deepEqual([r.step, r.phase, steps.length], [2, 1, 1]);
});

// ------------------------------------------------------------------ the end

test("notice ends later payments and later rulings, not the ones already due", async () => {
  const { id, t } = await w.make({ noticePeriod: 1860 });
  await w.passTo(t.firstPaymentAt);
  await w.refuses(w.run(w.stranger, "giveNotice", [id]), "NotParty");
  await w.run(w.payer, "giveNotice", [id]);
  await w.refuses(w.run(w.payee, "giveNotice", [id]), "WrongState");
  await w.run(w.stranger, "open", [id]);
  const msg = await w.publish(await w.payload(id));
  await w.passTo(t.firstPaymentAt + 2 * t.interval);
  await w.deliver(msg);
  assert.equal((await w.state(id)).r.phase, 1);
  await w.run(w.payee, "collect", [id, 1n]);
  assert.equal(await w.read(w.seat, "paymentState", [id, 2n]), 4);
  await w.refuses(w.run(w.payee, "collect", [id, 2n]), "NotNow");
});

test("a payment due in the very second the agreement ends is cancelled", async () => {
  const { id, t } = await w.make({ noticePeriod: 1700 });
  await w.passTo(t.firstPaymentAt);
  // Arc can put several blocks in one second, so the exact second is set here and not left to the node.
  await w.arc.test.setNextBlockTimestamp({ timestamp: BigInt(t.firstPaymentAt + 100) });
  await w.run(w.payer, "giveNotice", [id]);
  assert.equal(Number((await w.state(id)).a.endAt), t.firstPaymentAt + t.interval);
  await w.passTo(t.firstPaymentAt + t.interval);
  assert.equal(await w.read(w.seat, "paymentState", [id, 0n]), 1);
  assert.equal(await w.read(w.seat, "paymentState", [id, 1n]), 4);
});

test("lists are newest first and give the full count", async () => {
  while ((await w.read(w.seat, "accounting"))[2] <= 51n) await w.make({}, null);
  const [total, ids] = await w.read(w.seat, "activeIds", [0n, 500n]);
  assert.equal(total, (await w.read(w.seat, "accounting"))[2]);
  assert.equal(ids.length, 50);
  const [, next] = await w.read(w.seat, "activeIds", [1n, 1n]);
  assert.equal(next[0], ids[1]);
  assert.equal((await w.read(w.seat, "activeIds", [total, 10n]))[1].length, 0);
  assert.ok((await w.read(w.seat, "idsOf", [w.payer.account.address, 0n, 1n]))[0] >= total);
  await w.checkMoney();
});
