// Runs the official Hyperlane CLI with a registry that knows our Arc Testnet deployment. Anyone can do the same.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./compile.mjs";
import { ARC, log } from "./net.mjs";

const CLI = (process.env.HYP_CLI || "npx -y @hyperlane-xyz/cli@46.0.0").split(" ");
export const REGISTRY = path.join(ROOT, "hyperlane");

export function writeRegistry(d) {
  const dir = path.join(REGISTRY, "chains", "arctestnet");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "metadata.yaml"), `blockExplorers:
  - apiUrl: ${ARC.explorer}/api
    family: blockscout
    name: ArcScan
    url: ${ARC.explorer}
blocks:
  confirmations: 1
  estimateBlockTime: 1
  reorgPeriod: 0
chainId: ${ARC.id}
displayName: Arc Testnet
domainId: ${ARC.id}
isTestnet: true
name: arctestnet
nativeToken:
  decimals: 18
  name: USDC
  symbol: USDC
protocol: ethereum
rpcUrls:
  - http: ${ARC.rpc}
technicalStack: other
transactionOverrides:
  maxFeePerGas: 60000000000
  maxPriorityFeePerGas: 1000000000
`);
  fs.writeFileSync(path.join(dir, "addresses.yaml"), `interchainSecurityModule: "${d.ism.address}"
mailbox: "${d.mailbox.address}"
merkleTreeHook: "${d.merkleHook.address}"
staticMessageIdMultisigIsmFactory: "${d.ismFactory.address}"
`);
}

export function cliRelay(dispatchTx, key) {
  const args = [...CLI.slice(1), "status", "--relay", "--registry", REGISTRY, "--origin", "genlayertestnet", "--destination", "arctestnet", "--dispatch-tx", dispatchTx, "--yes"];
  const out = spawnSync(CLI[0], args, { encoding: "utf8", timeout: 300_000, env: { ...process.env, HYP_KEY: key } });
  const text = `${out.stdout ?? ""}${out.stderr ?? ""}`.replaceAll(key, "[key]");
  log("hyperlane cli", out.status === 0 ? "finished" : `failed (${out.status ?? out.error?.code})`, text.trim().split("\n").slice(-4).join(" | ").slice(0, 600));
  return out.status === 0;
}
