// Random sequences on several agreements. After every step the books and the balances are compared with a separate,
// simple model of what should have been paid.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { start } from "./world.mjs";
import { month } from "../../scripts/stack.mjs";

const STEPS = Number(process.env.SEQUENCE_STEPS || 220);
let w;
before(async () => { w = await start(18565); });
after(() => (w ? w.stop() : process.exit(1)));

function random(seed) {
  let x = seed;
  const next = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 2 ** 32; };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

for (const seed of [11, 2027, 90210]) {
  test(`random sequence, seed ${seed}, ${STEPS} steps`, async () => {
    const r = random(seed);
    const payerStart = await w.balance(w.payer);
    const payeeStart = await w.balance(w.payee);
    const movedStart = await w.read(w.seat, "movedTotal", [w.usdc.address]);
    let minted = 0n, expected = 0n, paidCount = 0, applied = 0;
    const deals = [];
    for (let i = 0; i < 4; i++) {
      const d = await w.make({ adjustments: 6, adjustEvery: 2 * 3600, monthStep: 2, firstTargetMonth: month("2024-09"), thresholdBps: r.pick([0, 100, 300]), backPayPeriods: i % 2 ? 2 : 0, backPayCap: i % 2 ? 9000n : 0n, payments: 30 });
      minted += 100_000_000n;
      d.paid = new Set();
      deals.push(d);
    }
    const attempt = async (run) => { try { return (await run()) ?? true; } catch (e) { assert.match(String(e.message), /revert|WrongState|NotNow|NothingToDo|AlreadyPaid|TooManyTries/); return null; } };
    for (let i = 0; i < STEPS; i++) {
      const d = r.pick(deals);
      const who = r.pick([w.payer, w.payee]);
      const act = r.pick(["pass", "pass", "collect", "collect", "collect", "open", "rule", "rule", "rule", "unclear", "settle", "object", "back", "suggest"]);
      if (act === "pass") await w.pass(60 + r.int(1500));
      if (act === "open") await attempt(() => w.run(who, "open", [d.id]));
      if (act === "settle") await attempt(() => w.run(who, "settle", [d.id]));
      if (act === "object") await attempt(() => w.run(who, "object", [d.id]));
      if (act === "suggest") await attempt(() => w.run(who, "suggestSuccessor", [d.id, "prc_hicp_minr/I15/TOTAL/DE"]));
      if (act === "rule") await w.rule(d.id, { outcome: 1, ref: 90_000 + r.int(20_000), target: 90_000 + r.int(20_000) });
      if (act === "unclear") await w.rule(d.id, { outcome: 4, ref: 0, target: 0 });
      if (act === "back") {
        const owed = (await w.state(d.id)).a.backPay;
        const before = await w.balance(w.payee);
        if (await attempt(() => w.run(who, "collectBackPay", [d.id]))) {
          const got = (await w.balance(w.payee)) - before;
          assert.ok(got > 0n && got <= 9000n * 2n && got >= (owed > 0n ? 1n : 0n));
          expected += got;
        }
      }
      if (act === "collect") {
        const now = await w.now();
        const p = Math.max(0, Math.floor((Number(now) - d.t.firstPaymentAt) / d.t.interval) - r.int(3));
        const before = await w.balance(w.payee);
        const receipt = await attempt(() => w.run(who, "collect", [d.id, BigInt(p)]));
        if (receipt) {
          assert.ok(!d.paid.has(p), "a period is paid once");
          d.paid.add(p);
          paidCount++;
          const due = BigInt(d.t.firstPaymentAt + p * d.t.interval);
          // The amount in force when the payment fell due, from the history of the agreement.
          const { steps } = await w.state(d.id);
          const inForce = [...steps].reverse().find((s) => s.adjustment === 0 || BigInt(s.at) < due).amount;
          assert.equal(await w.read(w.seat, "amountFor", [d.id, BigInt(p)]), inForce);
          const got = (await w.balance(w.payee)) - before;
          assert.ok(got <= inForce);
          expected += got;
        }
      }
      const s = await w.state(d.id);
      for (let k = 1; k < s.steps.length; k++) {
        assert.ok(s.steps[k].amount >= 50_000n && s.steps[k].amount <= 150_000n);
        assert.ok(s.steps[k].amount <= s.steps[k - 1].amount * 110n / 100n);
        assert.ok(s.steps[k].adjustment > s.steps[k - 1].adjustment, "one adjustment per date");
        assert.ok(s.steps[k].fromPeriod >= s.steps[k - 1].fromPeriod);
      }
      applied = Math.max(applied, s.steps.length - 1);
      assert.equal((await w.balance(w.payee)) - payeeStart, expected);
      assert.equal(payerStart + minted - (await w.balance(w.payer)), expected);
      assert.equal((await w.read(w.seat, "movedTotal", [w.usdc.address])) - movedStart, expected);
      await w.checkMoney();
    }
    let total = 0n;
    for (const d of deals) { const { a } = await w.state(d.id); total += a.paidTotal; assert.equal(a.paidCount, d.paid.size); }
    assert.equal(total, expected);
    assert.ok(paidCount > 5 && applied > 0, `the sequence did something: ${paidCount} payments, ${applied} adjustments`);
  });
}
