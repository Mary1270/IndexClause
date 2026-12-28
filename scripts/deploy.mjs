import fs from "node:fs";
import path from "node:path";
import { formatEther, formatUnits, parseEther } from "viem";
import { ROOT, compile, sameRuntime } from "./compile.mjs";
import { Court } from "./court.mjs";
import { writeRegistry } from "./hyperlane-cli.mjs";
import { ARC, GEN, NETWORK, arcChain, arcClient, assertChains, create, genChain, genClient, loadDeployment, loadJson, log, mainKey, same, saveDeployment, saveJson, send, walletOf } from "./net.mjs";
import { checkHyperlane, deployHyperlane } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const [arc, gen] = [arcClient(), genClient()];
await assertChains(arc, gen);
const { problems } = checkVendor();
if (problems.length) throw new Error(problems.join("\n"));
const built = compile();
const [onArc, onGen] = [walletOf(mainKey(), arcChain), walletOf(mainKey(), genChain)];
const me = onArc.account.address;
const [usdc, gas] = await Promise.all([arc.getBalance({ address: me }), gen.getBalance({ address: me })]);
log("wallet", me, formatUnits(usdc, 18), "USDC on Arc,", formatEther(gas), "GEN");
const d = loadDeployment();
if (!d.complete && usdc < parseEther("5")) throw new Error(`Send test USDC on Arc Testnet to ${me} from https://faucet.circle.com`);
if (!d.complete && gas < parseEther("5")) throw new Error(`Send test GEN to ${me} from https://testnet-faucet.genlayer.foundation`);

if (!sameRuntime(built.permit2, await arc.getCode({ address: ARC.permit2 }))) throw new Error("The code at Permit2's address on Arc is not Permit2");
log("Permit2 on Arc is the unmodified contract");

// Every finished step is saved at once, so running again continues where the last run stopped.
const step = async (name, run) => {
  if (d[name]) { log(name, "already done"); return d[name]; }
  d[name] = await run();
  saveDeployment(d);
  log(name, d[name].address ?? d[name].tx);
  return d[name];
};
d.network = NETWORK;
const source = fs.readFileSync(path.join(ROOT, "contracts", "indexclause_court.py"), "utf8");
await step("webProbe", () => new Court({ key: mainKey(), pub: gen }).probeWeb(source, ARC.rpc));
// Addresses from another of this owner's projects can be reused, after their code and settings are checked below.
const shared = loadJson(path.join(ROOT, "arc-hyperlane.json"), null);
if (shared && !d.mailbox) for (const name of ["mailbox", "ism", "ismFactory", "merkleHook", "requiredHook", "mailboxInit"]) if (shared[name]) d[name] = shared[name];
const { mailbox, ism } = await deployHyperlane(arc, onArc, built, step);
await checkHyperlane(arc, built, sameRuntime, { mailbox: mailbox.address, ism });
saveJson(path.join(ROOT, "arc-hyperlane.json"), Object.fromEntries(["mailbox", "ism", "ismFactory", "merkleHook", "requiredHook", "mailboxInit"].map((n) => [n, d[n]])));
writeRegistry(d);

await step("outbox", () => create(gen, onGen, built.outbox, [GEN.mailbox]));
await step("seat", () => create(arc, onArc, built.seat, [ARC.permit2, ARC.usdc, ARC.eurc, mailbox.address, ism, GEN.id, d.outbox.address]));

if (!d.court) {
  const court = new Court({ key: mainKey(), pub: gen, outbox: d.outbox.address });
  if (!d.courtTx) {
    d.courtTx = await court.deploy(source, [ARC.rpc, d.seat.address, d.outbox.address]);
    saveDeployment(d);
  }
  // The seat accepts a court only once, so its address is fixed only after finalization.
  try {
    d.court = { address: await court.addressFromDeploy(d.courtTx), tx: d.courtTx };
  } catch (e) {
    if (String(e.message).startsWith("Failed:")) delete d.courtTx;
    saveDeployment(d);
    throw e;
  }
  delete d.courtTx;
  saveDeployment(d);
}
log("court", d.court.address);
const config = await new Court({ address: d.court.address, pub: gen }).waitReadable();
if (!same(config.seat, d.seat.address) || !same(config.outbox, d.outbox.address) || config.arc_rpc !== ARC.rpc) throw new Error("The court is configured for something else");
const seat = { address: d.seat.address, abi: built.seat.abi };
await step("setCourt", async () => ({ tx: (await send(arc, onArc, { ...seat, functionName: "setCourt", args: [d.court.address] })).hash }));
if (!same(await arc.readContract({ ...seat, functionName: "court" }), d.court.address)) throw new Error("The seat has another court");
d.complete = true;
saveDeployment(d);
saveJson(path.join(ROOT, "deployment.json"), { seat: d.seat.address, court: d.court.address, outbox: d.outbox.address, mailbox: d.mailbox.address, ism: d.ism.address, seatBlock: d.seat.block, outboxBlock: d.outbox.block, network: NETWORK });
log("done", `${ARC.explorer}/address/${d.seat.address}`);
