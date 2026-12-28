import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, defineChain, http, keccak256, parseGwei } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT } from "./compile.mjs";

export const NETWORK = process.env.GENLAYER_NETWORK || "bradbury";
export const NODE_RPC = { bradbury: "https://rpc.bradbury.genlayer.com", clarke: "https://rpc.clarke.genlayer.com" };
if (!NODE_RPC[NETWORK]) throw new Error(`Unknown network ${NETWORK}`);

export const ARC = {
  id: 5042002,
  rpc: process.env.ARC_RPC || "https://rpc.testnet.arc.io",
  explorer: "https://testnet.arcscan.app",
  usdc: "0x3600000000000000000000000000000000000000",
  eurc: "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
};
export const GEN = {
  id: 4221,
  rpc: process.env.GENLAYER_CHAIN_RPC || "https://rpc.testnet-chain.genlayer.com",
  explorer: "https://scan.testnet-chain.genlayer.com",
  mailbox: "0x6Ee210B4c78D03cE422da56ccfA7f89e7bCfDc38",
  merkleHook: "0x667DE0814C8f9B8e25a10182933dD573A6C21bbE",
  validatorAnnounce: "0xD9f49f81e03521cF3B258BeED26aDaDAbDA370D4",
  validator: "0xDdbA11D7654D35750294515f6a708cF2E1A115EF",
};
export const DEPLOYMENT_FILE = path.join(ROOT, "deployments", "testnet.json");
export const PROOF_FILE = path.join(ROOT, "results", "proof.json");

export const arcChain = defineChain({
  id: ARC.id, name: "Arc Testnet", nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 }, rpcUrls: { default: { http: [ARC.rpc] } },
});
export const genChain = defineChain({
  id: GEN.id, name: "GenLayer Chain Testnet", nativeCurrency: { name: "GEN", symbol: "GEN", decimals: 18 }, rpcUrls: { default: { http: [GEN.rpc] } },
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
export const json = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
export const hex32 = (id) => `0x${BigInt(id).toString(16).padStart(64, "0")}`;

const client = (chain, url) => createPublicClient({ chain, transport: http(url, { retryCount: 5, timeout: 60_000 }) });
export const arcClient = () => client(arcChain, ARC.rpc);
export const genClient = () => client(genChain, GEN.rpc);

export async function assertChains(arc, gen) {
  const [a, g] = await Promise.all([arc.getChainId(), gen.getChainId()]);
  if (a !== ARC.id || g !== GEN.id) throw new Error(`Wrong chains: ${a} and ${g}`);
}

export function mainKey() {
  const raw = (process.env.INDEXCLAUSE_PRIVATE_KEY || "").trim();
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set the repository secret INDEXCLAUSE_PRIVATE_KEY to the key of a new, test-only wallet");
  return key;
}
/** The proof needs two parties but only one secret, so the payee's test key is derived from the payer's. */
export const secondKey = () => keccak256(mainKey());

export const walletOf = (key, chain) =>
  createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(chain.rpcUrls.default.http[0], { retryCount: 0, timeout: 60_000 }) });

export const loadJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
export function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${json(value)}\n`);
}
export const loadDeployment = () => loadJson(DEPLOYMENT_FILE, {});
export const saveDeployment = (d) => saveJson(DEPLOYMENT_FILE, d);

/** Arc drops transactions under 20 gwei without a receipt, so the fee is always set. */
export async function feesFor(pub) {
  if (pub.chain?.id !== ARC.id) return {};
  const { baseFeePerGas } = await pub.getBlock();
  const floor = parseGwei("40");
  const max = (baseFeePerGas ?? 0n) * 2n + parseGwei("1");
  return { maxFeePerGas: max > floor ? max : floor, maxPriorityFeePerGas: parseGwei("1") };
}

async function mined(pub, hash, what) {
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success") throw new Error(`${what} reverted: ${hash}`);
  return { hash, receipt };
}

export async function send(pub, wallet, request) {
  const { request: ready } = await pub.simulateContract({ ...request, account: wallet.account });
  return mined(pub, await wallet.writeContract({ ...ready, ...(await feesFor(pub)) }), request.functionName);
}

export async function create(pub, wallet, artifact, args = []) {
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args, ...(await feesFor(pub)) });
  const { receipt } = await mined(pub, hash, "deployment");
  return { address: receipt.contractAddress, tx: hash, block: receipt.blockNumber.toString() };
}
