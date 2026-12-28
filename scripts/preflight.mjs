// Needs no key and sends nothing. Checks every network assumption that can be checked before a deployment.
import fs from "node:fs";
import path from "node:path";
import { abi as gl } from "genlayer-js";
import { encodeAbiParameters, encodeDeployData, encodeFunctionData, formatEther, formatGwei, parseAbi, parseAbiItem, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ROOT, compile, sameRuntime } from "./compile.mjs";
import { Court, PUBLISH } from "./court.mjs";
import { ARC, GEN, NETWORK, NODE_RPC, arcClient, assertChains, genClient, json } from "./net.mjs";
import { DISPATCH_ABI, storageUrl } from "./relay.mjs";
import { erc20 } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const [arc, gen] = [arcClient(), genClient()];
const key = generatePrivateKey();
const account = privateKeyToAccount(key).address;
const lines = [];
let failed = 0;
const say = (t) => { console.log(t); lines.push(t); };
const check = async (name, run) => {
  try { say(`PASS ${name}: ${(await run()) ?? "ok"}`); } catch (e) { failed++; say(`FAIL ${name}: ${String(e.shortMessage ?? e.message).slice(0, 500)}`); }
};
const must = (ok, text) => { if (!ok) throw new Error(text); };

await check("both chain ids", async () => { await assertChains(arc, gen); return `${ARC.id} and ${GEN.id}`; });
await check("third-party sources are unmodified", () => { const { count, problems } = checkVendor(); must(!problems.length, problems.join("; ")); return `${count} files`; });
let built;
await check("contracts compile", () => { built = compile(); return Object.entries(built).map(([n, a]) => `${n} ${a.runtimeBytes}`).join(", "); });
if (!built) process.exit(1);

await check("Arc gas price", async () => `base fee ${formatGwei((await arc.getBlock()).baseFeePerGas ?? 0n)} gwei`);
await check("Permit2 on Arc is the unmodified contract", async () => must(sameRuntime(built.permit2, await arc.getCode({ address: ARC.permit2 })), "different code"));
for (const [name, address] of [["USDC", ARC.usdc], ["EURC", ARC.eurc]]) {
  await check(`${name} on Arc has 6 decimals`, async () => { const n = await arc.readContract({ address, abi: erc20, functionName: "decimals" }); must(n === 6, `${n} decimals`); });
}
await check("Arc answers eth_call at a past block, as the validators ask it", async () => {
  const block = (await arc.getBlockNumber()) - 1000n;
  await arc.readContract({ address: ARC.usdc, abi: erc20, functionName: "balanceOf", args: [ARC.permit2], blockNumber: block });
  return `block ${block}`;
});
// The real creation code in a simulated call.
const runs = (name, pub, artifact, args) => check(`${name} can be created`, async () => {
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args });
  const size = (((await pub.call({ account, data })).data?.length ?? 2) - 2) / 2;
  must(size === artifact.runtimeBytes, `${size} bytes instead of ${artifact.runtimeBytes}`);
  return `${size} bytes`;
});
await runs("the Mailbox on Arc", arc, built.mailbox, [ARC.id]);
await runs("the ISM factory on Arc", arc, built.ismFactory, []);
await runs("the seat on Arc", arc, built.seat, [ARC.permit2, ARC.usdc, ARC.eurc, ARC.permit2, ARC.permit2, GEN.id, account]);
await runs("the outbox on GenLayer Chain", gen, built.outbox, [GEN.mailbox]);

await check("Hyperlane quote for domain 5042002", async () => {
  const fee = await gen.readContract({ address: GEN.mailbox, abi: parseAbi(["function quoteDispatch(uint32, bytes32, bytes) view returns (uint256)"]), functionName: "quoteDispatch", args: [ARC.id, `0x${"00".repeat(31)}01`, "0x1234"] });
  return `${formatEther(fee)} GEN`;
});
await check("the announced Hyperlane validator publishes signatures", async () => {
  const [locations] = await gen.readContract({ address: GEN.validatorAnnounce, abi: DISPATCH_ABI, functionName: "getAnnouncedStorageLocations", args: [[GEN.validator]] });
  const url = storageUrl(locations.at(-1) ?? "");
  must(url, `cannot read ${locations}`);
  const res = await fetch(`${url}checkpoint_latest_index.json`);
  must(res.ok, `${url} answered ${res.status}`);
  return `${locations.at(-1)}, latest index ${(await res.text()).trim()}`;
});

const node = async (method, params) => (await fetch(NODE_RPC[NETWORK], { method: "POST", headers: { "content-type": "application/json" }, body: json({ jsonrpc: "2.0", id: 1, method, params }) })).json();
const court = new Court({ key, pub: gen, outbox: account });
await check("fee estimate for a ruling with its external message", async () => `${formatEther((await court.fees(true)).feeValue)} GEN`);
const code = fs.readFileSync(path.join(ROOT, "contracts", "indexclause_court.py"), "utf8");
await check("the court loads in the live GenVM", async () => {
  const { result, error } = await node("gen_getContractSchema", [{ code: Buffer.from(code).toString("base64") }]);
  must(result, error?.message);
  return Object.keys(result.methods).join(", ");
});
const simulate = (body) => {
  const source = `${code.slice(0, code.indexOf("class IndexClauseCourt"))}${body}`;
  const args = gl.calldata.encode(gl.calldata.makeCalldataObject(undefined, [], undefined));
  return node("gen_call", [{ type: "deploy", from: account, to: zeroAddress, data: gl.transactions.serialize([source, args, false]), value: "0x0", transaction_hash_variant: "latest-nonfinal" }]);
};
const answer = (error) => Buffer.from(error?.data ?? "", "hex").toString("latin1");
await check("the court's message is encoded as the outbox and the seat expect", async () => {
  const seat = "0x00000000000000000000000000000000000000aa";
  const { result, error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        payload = b"".join(int(w).to_bytes(32, "big") for w in (7, 8, 1, 98030, 99970))
        Outbox(Address("${GEN.mailbox}")).emit(value=0).publish(ARC_CHAIN_ID, Address("${seat}"), payload, Address("${seat}"))
`);
  must(result, `${error?.message} ${answer(error)}`);
  const payload = encodeAbiParameters(["uint256", "bytes32", "uint256", "uint256", "uint256"].map((type) => ({ type })), [7n, `0x${"0".repeat(63)}8`, 1n, 98030n, 99970n]);
  const expected = encodeFunctionData({ abi: [parseAbiItem(PUBLISH)], functionName: "publish", args: [ARC.id, seat, payload, seat] });
  must(result.messages?.[0]?.data?.toLowerCase() === expected.toLowerCase(), json(result.messages));
});
// One request per simulated deployment, so that one refusal cannot hide the next. The contract reports the cause itself.
const probe = async (request) => {
  const { error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        def look():
            try:
                res = ${request}
                status, text = response_of(res)
                return "answer " + str(status) + " " + text[:160]
            except Exception as e:
                causes, ctx = getattr(e, "causes", None), getattr(e, "ctx", None)
                return "refused " + type(e).__name__ + " " + str(causes or e)[:120] + " " + str(ctx)[:400]
        raise gl.vm.UserError("probe=" + gl.vm.run_nondet(look, lambda r: True))
`);
  const text = answer(error);
  return text.includes("probe=") ? text.slice(text.indexOf("probe=") + 6).replace(/[^\x20-\x7e]+/g, " ") : `no answer: ${error?.message?.slice(-400)} ${text.slice(0, 200)}`;
};
const RPCS = [...new Set([ARC.rpc, "https://rpc.drpc.testnet.arc.io", "https://rpc.blockdaemon.testnet.arc.io", "https://rpc.quicknode.testnet.arc.io", "https://rpc.testnet.arc.network", "https://rpc.drpc.testnet.arc.network"])];
const usable = [];
const chainCall = 'body=\'{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}\'';
for (const url of RPCS) {
  const out = await probe(`gl.nondet.web.request("${url}", method="POST", ${chainCall}, headers={"Content-Type": "application/json"})`);
  const ok = out.startsWith("answer 200") && out.includes("0x4cef52");
  if (ok) usable.push(url);
  say(`${ok ? "PASS" : "INFO"} GenVM asks ${url}: ${out}`);
}
if (!usable.includes(ARC.rpc)) {
  say(`INFO the same with a user agent: ${await probe(`gl.nondet.web.request("${ARC.rpc}", method="POST", ${chainCall}, headers={"Content-Type": "application/json", "User-Agent": "IndexClause/1.0", "Accept": "application/json"})`)}`);
  say(`INFO a plain GET to the same host: ${await probe(`gl.nondet.web.request("${ARC.rpc}", method="GET")`)}`);
  say(`INFO a POST to another host: ${await probe(`gl.nondet.web.request("${GEN.rpc}", method="POST", ${chainCall}, headers={"Content-Type": "application/json"})`)}`);
}
await check("GenVM reads Arc", () => { must(usable.length, "no endpoint answered"); return usable.join(", "); });
await check("GenVM reads Eurostat", async () => {
  const out = await probe('gl.nondet.web.request(series_url("prc_hicp_minr/I25/TOTAL/DE", 1, 2026 * 12), method="GET", headers={"Accept": "application/json"})');
  must(out.startsWith("answer 200"), out);
  return out.slice(0, 60);
});
for (const [title, series] of [["archived series", "prc_hicp_midx?format=JSON&lang=EN&geo=DE&unit=I15&coicop=CP00"], ["series in force", "prc_hicp_minr?format=JSON&lang=EN&geo=DE&unit=I25&coicop18=TOTAL"], ["first releases", "prc_hicp_fpd?format=JSON&lang=EN&geo=DE&unit=I25&coicop18=TOTAL&release=FIN"]]) {
  await check(`Eurostat, ${title}`, async () => {
    const res = await fetch(`https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/${series}&sinceTimePeriod=2025-11`);
    const j = await res.json();
    must(res.ok && j.value, `status ${res.status}`);
    return `${Object.keys(j.dimension.time.category.index).at(-1)}, browsers allowed: ${res.headers.get("access-control-allow-origin") ?? "no"}${/discontinued/i.test(j.extension?.description ?? "") ? ", notice: discontinued" : ""}`;
  });
}
say(failed ? `${failed} checks failed` : "all checks passed");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
