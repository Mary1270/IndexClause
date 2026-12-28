import { connect, keeperFor } from "./connect.mjs";
import { ARC, GEN, NETWORK, PROOF_FILE, arcChain, feesFor, loadJson, log, mainKey, saveJson, secondKey, send, sleep, walletOf } from "./net.mjs";
import { runProof } from "./proof.mjs";
import { generatePrivateKey } from "viem/accounts";

const ctx = await connect();
const proof = loadJson(PROOF_FILE, {});
if (proof.finishedAt) { log("The proof is already finished", proof.finishedAt); process.exit(0); }
const { d } = ctx;
Object.assign(proof, {
  label: "Test networks. The index values are real and past, the payment clock is short so that a proof fits in hours.",
  network: NETWORK, arcExplorer: ARC.explorer, genlayerExplorer: GEN.explorer,
  contracts: { seat: d.seat.address, court: d.court.address, outbox: d.outbox.address, mailbox: d.mailbox.address, ism: d.ism.address, permit2: ARC.permit2 },
});
const payer = walletOf(mainKey(), arcChain);
const stop = Date.now() + Number(process.env.PROVE_MINUTES || 320) * 60_000;
const problem = await runProof({
  ...ctx, payer, payee: walletOf(secondKey(), arcChain), stranger: walletOf(generatePrivateKey(), arcChain), send, proof, log, sleep,
  fund: async (to, value) => {
    const hash = await payer.sendTransaction({ to, value, ...(await feesFor(ctx.arc)) });
    await ctx.arc.waitForTransactionReceipt({ hash });
    return hash;
  },
  makeKeeper: (state, extra) => keeperFor(ctx, state, { ...extra, limits: { asksPerPayer: 5 } }),
  save: () => saveJson(PROOF_FILE, proof),
  outOfTime: () => Date.now() > stop,
});
log(problem ?? "The proof is finished");
if (problem && !problem.startsWith("Not finished")) process.exit(1);
