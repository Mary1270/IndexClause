import { compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { ARC, arcChain, arcClient, assertChains, genClient, loadDeployment, log, mainKey, send, walletOf } from "./net.mjs";
import { Keeper } from "../keeper/index.mjs";
import { cliRelay } from "./hyperlane-cli.mjs";

export async function connect({ readOnly = false } = {}) {
  const [arc, gen] = [arcClient(), genClient()];
  await assertChains(arc, gen);
  const d = loadDeployment();
  if (!d.complete) throw new Error("Run 1 Deploy first; the deployment file is not complete");
  const built = compile();
  const seat = { address: d.seat.address, abi: [...built.seat.abi, ...built.permit2.abi.filter((x) => x.type === "error"), ...built.rules.abi.filter((x) => x.type === "error" && x.name !== "BadTerms")] };
  const mailbox = { address: d.mailbox.address, abi: built.mailbox.abi };
  const court = new Court({ key: readOnly ? null : mainKey(), address: d.court.address, pub: gen, outbox: d.outbox.address });
  return { arc, gen, d, built, seat, mailbox, court, permit2: { address: ARC.permit2, abi: built.permit2.abi } };
}

export function keeperFor({ arc, gen, d, seat, mailbox, court }, state, extra = {}) {
  const useCli = process.env.USE_HYPERLANE_CLI !== "false";
  return new Keeper({
    arc, gen, seat, mailbox, court, state, send, log,
    outbox: d.outbox.address, courtAddress: d.court.address, fromBlock: d.outbox.block,
    wallet: walletOf(mainKey(), arcChain),
    cli: useCli ? (tx) => cliRelay(tx, mainKey()) : null,
    ...extra,
  });
}
