// Checks the live deployment and every claim of results/proof.json from the chains alone. Needs no key.
import { sameRuntime } from "./compile.mjs";
import { connect } from "./connect.mjs";
import { ARC, GEN, PROOF_FILE, loadJson, same } from "./net.mjs";
import { checkHyperlane } from "./stack.mjs";

const { arc, gen, d, built, seat, court } = await connect({ readOnly: true });
let failed = 0;
const check = async (name, run) => {
  try { console.log("PASS", name, (await run()) ?? ""); } catch (e) { failed++; console.log("FAIL", name, String(e.shortMessage ?? e.message).slice(0, 300)); }
};
const must = (ok, text) => { if (!ok) throw new Error(text); };
const read = (functionName, args = []) => arc.readContract({ ...seat, functionName, args });

await check("the seat is this source", async () => must(sameRuntime(built.seat, await arc.getCode({ address: d.seat.address })), "different code"));
await check("Permit2 is the unmodified contract", async () => must(sameRuntime(built.permit2, await arc.getCode({ address: ARC.permit2 })), "different code"));
await check("the outbox is the unmodified contract", async () => must(sameRuntime(built.outbox, await gen.getCode({ address: d.outbox.address })), "different code"));
await check("Mailbox and ISM", () => checkHyperlane(arc, built, sameRuntime, { mailbox: d.mailbox.address, ism: d.ism.address }));
await check("the seat is wired as published", async () => {
  const [mailbox, ism, domain, courtAddress, permit2, outbox] = await Promise.all(["mailbox", "interchainSecurityModule", "originDomain", "court", "permit2", "outbox"].map((n) => read(n)));
  must(same(mailbox, d.mailbox.address) && same(ism, d.ism.address) && domain === GEN.id && same(courtAddress, d.court.address) && same(permit2, ARC.permit2) && same(`0x${outbox.slice(26)}`, d.outbox.address), "wiring differs");
});
await check("the court points back", async () => { const c = await court.waitReadable(2); must(same(c.seat, d.seat.address) && c.balanced, "court differs"); });
const proof = loadJson(PROOF_FILE, {});
for (const [name, s] of Object.entries(proof.scenarios ?? {})) {
  if (!s.result) continue;
  await check(`proof, ${name}`, async () => {
    const [a, r, steps] = await read("getState", [BigInt(s.id)]);
    must(a.series === s.result.series && steps.length === s.result.steps.length, "state differs");
    steps.forEach((x, i) => must(x.amount.toString() === s.result.steps[i].amount, "amounts differ"));
    for (const p of Object.values(s.payments)) {
      const receipt = await arc.getTransactionReceipt({ hash: p.tx });
      must(receipt.status === "success" && receipt.logs.some((l) => same(l.address, ARC.usdc) && BigInt(l.data) === BigInt(p.amount)), `payment ${p.period} differs`);
    }
    const ruling = await court.ruling(BigInt(s.id), r.step, r.round);
    must(ruling.outcome_name === s.ruling.outcome_name && ruling.ref_value === s.ruling.ref_value && ruling.target_value === s.ruling.target_value, "ruling differs");
    return `${ruling.outcome_name}, ${Object.keys(s.payments).length} payments`;
  });
}
process.exit(failed ? 1 : 0);
