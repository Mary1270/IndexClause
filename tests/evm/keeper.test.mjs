import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Keeper } from "../../keeper/index.mjs";
import { send } from "../../scripts/net.mjs";
import { runProof } from "../../scripts/proof.mjs";
import { checkpointDigest, signedCheckpoint, storageUrl } from "../../scripts/relay.mjs";
import { privateKeyToAccount } from "viem/accounts";
import { SCENARIOS, VALIDATOR_KEY, start } from "./world.mjs";

let w;
before(async () => { w = await start(18585); });
after(() => (w ? w.stop() : process.exit(1)));

const keeper = (state = {}, extra = {}) => new Keeper({
  arc: w.pub, gen: w.gen.pub, seat: w.seat, mailbox: w.hl.mailbox, outbox: w.outbox.address, courtAddress: w.court, court: extra.court ?? w.courtClient(),
  send, wallet: w.other, state, fromBlock: "0", checkpoint: (_, msg) => w.checkpoint(msg), ...extra,
});
const steps = (report, step) => report.filter((r) => r.step === step);

test("from the adjustment date to the new payment, by a keeper without rights", async () => {
  const { id, t } = await w.make();
  const k = keeper({}, { only: [id] });
  assert.deepEqual(await k.tick(), []);
  await w.passTo(t.firstPaymentAt + 1);
  const one = await k.tick();
  assert.deepEqual(one.map((r) => r.step), ["open", "collect", "asked"]);
  assert.equal(steps(await k.tick(), "relayed").length, 1);
  await w.pass(t.objectionWindow + 1);
  assert.equal(steps(await k.tick(), "settle").length, 1);
  await w.passTo(t.firstPaymentAt + t.interval + 1);
  const before = await w.balance(w.payee);
  assert.equal(steps(await k.tick(), "collect")[0].period, 1);
  assert.equal((await w.balance(w.payee)) - before, 101_978n);
  assert.deepEqual(await k.tick(), [], "nothing left to do, nothing spent");
});

test("a payment the wallet cannot make is not sent and stops nothing else", async () => {
  const poor = await w.make({}, null);
  const fine = await w.make();
  await w.passTo(fine.t.firstPaymentAt + 1);
  const nonce = await w.pub.getTransactionCount({ address: w.other.account.address });
  const k = keeper({}, { only: [poor.id, fine.id], limits: { asks: 0 } });
  const report = await k.tick();
  assert.equal(steps(report, "collect-refused")[0].id, poor.id);
  assert.equal(steps(report, "collect")[0].id, fine.id);
  assert.equal((await w.pub.getTransactionCount({ address: w.other.account.address })) - nonce, 3, "two rounds opened, one payment, no failed transaction");
});

test("strangers cannot use up the budget, and the oldest question goes first", async () => {
  const mine = await w.make();
  await w.pass(60);
  const flood = [];
  for (let i = 0; i < 4; i++) {
    const t = await w.terms({ payer: w.stranger.account.address, payee: w.other.account.address });
    const id = await w.read(w.seat, "idOf", [t]);
    await w.run(w.stranger, "offer", [t]);
    await w.run(w.other, "sign", [id]);
    flood.push(id);
  }
  await w.pass(2 * 3600);
  const court = w.courtClient();
  const asked = steps(await keeper({}, { court, only: [...flood, mine.id], limits: { asks: 3, asksPerPayer: 2 } }).tick(), "asked");
  assert.equal(asked[0].id, mine.id);
  assert.equal(asked.length, 3);
});

test("a lost message is sent again, and a question the court refuses is asked three times at most", async () => {
  const { id, t } = await w.make();
  await w.passTo(t.firstPaymentAt + 1);
  const court = w.courtClient();
  const state = {};
  const deaf = keeper(state, { only: [id], court, checkpoint: async () => null });
  await deaf.tick();
  assert.ok(steps(await deaf.tick(), "awaiting-signature").length >= 1);
  await w.pass(3 * 3600 + 60);
  assert.equal(steps(await deaf.tick(), "asked").length, 1);
  assert.equal(court.asks, 1, "the ruling exists, so it is resent and not judged again");
  const refusing = { ruling: async () => null, assess: async () => ({ hash: "0x1", ok: false, outcome: "ACCEPTED / FINISHED_WITH_ERROR" }) };
  const other = await w.make();
  await w.passTo(other.t.firstPaymentAt + 1);
  const k = keeper({}, { only: [other.id], court: refusing });
  let refused = 0;
  for (let i = 0; i < 6; i++) refused += steps(await k.tick(), "court-refused").length;
  assert.equal(refused, 3);
});

test("if someone else delivered first, nothing is sent", async () => {
  const { id, t } = await w.make();
  await w.passTo(t.firstPaymentAt + 1);
  await w.run(w.stranger, "open", [id]);
  const { msg } = await w.ask(id);
  await w.deliver(msg);
  const state = {};
  await keeper(state, { only: [] }).tick();
  assert.equal(state.messages[msg.id].delivered, "by someone else");
});

test("signatures are read from the announced place and checked before use", async () => {
  assert.equal(storageUrl("s3://some-bucket/eu-west-1"), "https://some-bucket.s3.eu-west-1.amazonaws.com/");
  assert.equal(storageUrl("s3://some-bucket/eu-west-1/a/b"), "https://some-bucket.s3.eu-west-1.amazonaws.com/a/b/");
  assert.equal(storageUrl("gs://bucket_1/folder"), "https://storage.googleapis.com/bucket_1/folder/");
  assert.equal(storageUrl("file:///etc/passwd"), null);
  const { id, t } = await w.make();
  await w.openRound(id, t);
  const { msg } = await w.ask(id);
  const c = await w.checkpoint(msg);
  const validator = privateKeyToAccount(VALIDATOR_KEY).address;
  const gen = { readContract: async () => [["s3://bucket/eu-west-1"]] };
  const body = (change = {}) => ({ value: { checkpoint: { merkle_tree_hook_address: `0x${"0".repeat(24)}${c.hook.slice(2)}`, mailbox_domain: 4221, root: c.root, index: c.index }, message_id: msg.id, ...change }, serialized_signature: c.signature });
  const fetcher = (b) => async (url) => { assert.ok(url.endsWith(`checkpoint_${msg.index}_with_id.json`)); return { ok: Boolean(b), json: async () => b }; };
  const good = await signedCheckpoint(gen, msg, { fetcher: fetcher(body()), validator });
  assert.equal(checkpointDigest({ ...good, id: msg.id }), checkpointDigest({ ...c, id: msg.id }));
  await w.deliver(msg, { checkpoint: good });
  assert.equal(await signedCheckpoint(gen, msg, { fetcher: fetcher(null), validator }), null);
  await assert.rejects(signedCheckpoint(gen, msg, { fetcher: fetcher(body({ message_id: `0x${"1".repeat(64)}` })), validator }), /another message/);
  await assert.rejects(signedCheckpoint(gen, msg, { fetcher: fetcher(body()), validator: w.payer.account.address }), /not by the announced/);
});

test("the live proof, step by step, with a stop in the middle", async () => {
  const court = w.courtClient();
  let proof = {};
  await w.run(w.payer, "mint", [w.payer.account.address, 100_000_000n], w.usdc);
  let ticks = 0;
  const go = (budget) => {
    const end = ticks + budget;
    return runProof({
      arc: w.pub, gen: w.gen.pub, seat: w.seat, permit2: w.permit2, payer: w.payer, payee: w.payee, stranger: w.stranger, send, court, proof,
      makeKeeper: (state, extra) => keeper(state, { ...extra, court, limits: { asksPerPayer: 5 } }),
      save: () => { proof = Object.assign(proof, JSON.parse(JSON.stringify(proof, (_, v) => (typeof v === "bigint" ? v.toString() : v)))); },
      log: () => {}, sleep: async () => { ticks++; await w.pass(300); }, outOfTime: () => ticks >= end,
      fund: async () => "0x",
    });
  };
  assert.match(await go(6), /Run 2 Prove again/);
  const offers = Object.values(proof.scenarios).map((s) => s.tx.offer);
  proof = JSON.parse(JSON.stringify(proof));
  assert.equal(await go(60), null);
  assert.deepEqual(Object.values(proof.scenarios).map((s) => s.tx.offer), offers, "finished steps are not repeated");
  assert.ok(proof.finishedAt);
  assert.equal(court.asks, 5, "one question per agreement");
  assert.ok(Object.values(proof.checks).every((c) => c.ok), JSON.stringify(proof.checks));
  for (const [name, s] of Object.entries(proof.scenarios)) {
    assert.equal(s.ruling.outcome_name, SCENARIOS[name].expect.outcome);
    assert.ok(s.messages.length >= 1 && s.messages.every((m) => m.delivered));
  }
});
