// The live proof, written so that the tests can run the same steps on local chains. Everything it did is saved in
// `proof`, and a step that an earlier run finished is not repeated.
import { parseEther } from "viem";
import { ARC, hex32, json, same } from "./net.mjs";
import { messagesIn } from "./relay.mjs";
import { SCENARIOS, demoTerms, erc20 } from "./stack.mjs";

const PHASES = ["None", "Awaiting", "Pending", "Recheck", "Unclear", "Closed"];
const num = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
const big = (t) => ({ ...t, ...Object.fromEntries(["amount", "floorAmount", "maxAmount", "backPayCap"].map((k) => [k, BigInt(t[k])])) });

export async function runProof(ctx) {
  const { arc, gen, seat, permit2, payer, payee, stranger, send, makeKeeper, proof, save, log, sleep, outOfTime, court } = ctx;
  proof.scenarios ??= {};
  proof.keeper ??= {};
  proof.checks ??= {};
  proof.expired ??= [];
  const read = (functionName, args = [], c = seat) => arc.readContract({ ...c, functionName, args });
  const now = async () => Number((await arc.getBlock()).timestamp);
  const usdc = { address: ARC.usdc, abi: erc20 };
  const check = (name, ok, detail = "") => {
    proof.checks[name] = { ok: Boolean(ok), detail: String(detail) };
    save();
    log(ok ? "PASS" : "FAIL", name, detail);
  };
  const act = async (s, name, who, c, functionName, args) => {
    if (s.tx[name]) return;
    s.tx[name] = (await send(arc, who, { ...c, functionName, args })).hash;
    save();
    log(name, s.tx[name]);
  };

  if (!proof.fundPayee) {
    const have = await arc.getBalance({ address: payee.account.address });
    if (have < parseEther("0.5")) {
      const hash = await ctx.fund(payee.account.address, parseEther("1"));
      proof.fundPayee = hash;
    } else proof.fundPayee = "not needed";
    save();
  }

  // 1. Five agreements, signed by both sides, each with its own limited allowance at Permit2.
  let count = 0n;
  for (const [name, plan] of Object.entries(SCENARIOS)) {
    count++;
    let s = proof.scenarios[name];
    if (s && !s.done && (await now()) > s.terms.firstPaymentAt + (s.terms.payments - 3) * s.terms.interval) {
      proof.expired.push({ name, ...s });
      s = null;
    }
    if (!s) {
      const t = demoTerms({ payer: payer.account.address, payee: payee.account.address, token: ARC.usdc, now: await now(), salt: hex32(BigInt(await now()) * 16n + count), ...plan.terms });
      s = proof.scenarios[name] = { title: plan.title, id: hex32(await read("idOf", [t])), terms: num(t), tx: {} };
      save();
    }
    const id = BigInt(s.id);
    const [{ status }] = await read("getState", [id]);
    if (status === 0) await act(s, "offer", payer, seat, "offer", [big(s.terms)]);
    if (status < 2) await act(s, "sign", payee, seat, "sign", [id]);
    s.purse = await read("purseOf", [id]);
    const most = BigInt(s.terms.maxAmount) * BigInt(s.terms.payments);
    const total = most * BigInt(Object.keys(SCENARIOS).length);
    if (!s.tx.permit2 && (await read("allowance", [payer.account.address, ARC.permit2], usdc)) < total) await act(s, "approve", payer, usdc, "approve", [ARC.permit2, total]);
    await act(s, "permit2", payer, permit2, "approve", [ARC.usdc, s.purse, most, s.terms.firstPaymentAt + (s.terms.payments + 1) * s.terms.interval]);
  }

  // 2. Attacks that must fail, simulated against the live contracts.
  const refused = async (name, expected, who, functionName, args) => {
    if (proof.checks[name]?.ok) return;
    try {
      await arc.simulateContract({ ...seat, functionName, args, account: who.account });
      check(name, false, "was accepted");
    } catch (e) {
      check(name, json({ m: e.message, c: e.cause?.data?.errorName }).includes(expected), expected);
    }
  };
  const first = BigInt(proof.scenarios.yearly.id);
  await refused("a ruling sent by a wallet", "NotMailbox", stranger, "handle", [4221, hex32(1n), "0x"]);
  await refused("a second court", "NotParty", stranger, "setCourt", [stranger.account.address]);
  await refused("notice by a stranger", "NotParty", stranger, "giveNotice", [first]);
  await refused("the same agreement twice", "WrongState", payer, "offer", [big(proof.scenarios.yearly.terms)]);

  // 3. The keeper carries all five to their end.
  const ids = Object.values(proof.scenarios).map((s) => BigInt(s.id));
  const keeper = makeKeeper(proof.keeper, { only: ids });
  for (;;) {
    let open = 0;
    for (const [name, plan] of Object.entries(SCENARIOS)) {
      const s = proof.scenarios[name];
      if (s.done) continue;
      const id = BigInt(s.id);
      let [, r, steps, , current] = await read("getState", [id]);
      // The successor is named before the court is asked, so the ruling is about it.
      if (plan.candidate && current > BigInt(r.step)) {
        await act(s, "open", payee, seat, "open", [id]);
        [, r, steps] = await read("getState", [id]);
      }
      const phase = PHASES[r.phase];
      const again = phase === "Unclear" && plan.expect.phase !== 4 && r.payeeTries < 3;
      if (plan.candidate && ((phase === "Awaiting" && !r.candidate) || again)) {
        await act(s, `suggest${r.payeeTries + 1}`, payee, seat, "suggestSuccessor", [id, plan.candidate]);
        open++;
        continue;
      }
      if (r.phase !== 4 && r.phase !== 5) { open++; continue; }
      // Done after a payment that fell due after the ruling took effect.
      const from = r.phase === 5 && r.reached ? steps.at(-1).fromPeriod : null;
      const paid = Object.values(s.payments ?? {}).find((p) => (from === null ? p.due > s.closedAt : p.period >= from));
      s.closedAt ??= r.phase === 5 ? Number(r.effectiveAt) : await now();
      if (!paid) { open++; continue; }
      s.done = true;
      save();
    }
    if (!open) break;
    if (outOfTime()) return "Not finished yet. Run 2 Prove again to continue.";
    const report = await keeper.tick();
    for (const r of report) {
      log(json(r).replace(/\s+/g, " "));
      const s = Object.values(proof.scenarios).find((x) => BigInt(x.id) === r.id);
      if (!s || !r.hash) continue;
      if (r.step === "collect") {
        const receipt = await arc.getTransactionReceipt({ hash: r.hash });
        const moved = receipt.logs.find((l) => same(l.address, ARC.usdc) && l.topics.length === 3 && BigInt(l.topics[2]) === BigInt(payee.account.address));
        (s.payments ??= {})[r.period] = { period: r.period, due: s.terms.firstPaymentAt + r.period * s.terms.interval, amount: BigInt(moved?.data ?? 0).toString(), tx: r.hash };
      } else if (r.step === "asked") (s.court ??= []).push(r.hash);
      else s.tx[r.step] ??= r.hash;
    }
    save();
    const dead = Object.entries(proof.keeper.asked).filter(([, x]) => x.times >= 3 && !x.ok);
    if (dead.length) return `The court did not accept a question after three tries: ${dead.map(([k, x]) => `${k} ${x.outcome ?? ""}`).join("; ")}. Stopping.`;
    await sleep(60_000);
  }

  // 4. What both chains say now.
  for (const [name, plan] of Object.entries(SCENARIOS)) {
    const s = proof.scenarios[name];
    const id = BigInt(s.id);
    const [a, r, steps] = await read("getState", [id]);
    s.ruling = await court.ruling(id, r.step, r.round);
    s.result = { phase: PHASES[r.phase], refValue: r.refValue, targetValue: r.targetValue, reached: r.reached, capped: r.capped, effectiveAt: Number(r.effectiveAt), series: a.series, steps: steps.map((x) => ({ ...x, amount: x.amount.toString(), at: Number(x.at) })) };
    s.messages = [];
    for (const [mid, m] of Object.entries(proof.keeper.messages)) {
      const msg = messagesIn(await gen.getTransactionReceipt({ hash: m.tx })).find((x) => x.id === mid);
      if (msg?.message.includes(s.id.slice(2))) s.messages.push({ id: mid, dispatched: m.tx, delivered: m.delivered, via: m.via });
    }
    const e = plan.expect;
    const last = Object.values(s.payments ?? {}).at(-1);
    check(`${name}: ${plan.title}`, r.phase === e.phase && r.reached === e.reached && r.capped === e.capped && s.ruling?.outcome_name === e.outcome && (!e.reason || s.ruling.reason === e.reason), `${s.ruling?.outcome_name}, ${s.ruling?.reason}, ${PHASES[r.phase]}`);
    check(`${name}: the next payment`, BigInt(last?.amount ?? 0) === e.amount, `${last?.amount} of a 6-decimal token`);
  }
  await refused("the same payment twice", "AlreadyPaid", stranger, "collect", [first, BigInt(Object.keys(proof.scenarios.yearly.payments)[0])]);
  check("the seat holds no USDC", (await read("balanceOf", [seat.address], usdc)) === 0n);
  check("the accounting view balances", (await read("accounting"))[4]);
  const bad = Object.entries(proof.checks).filter(([, c]) => !c.ok).map(([n]) => n);
  if (bad.length) return `Finished with failed checks: ${bad.join("; ")}`;
  proof.finishedAt = new Date().toISOString();
  save();
  return null;
}
