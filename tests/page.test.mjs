// The page has its own small encoder and its own copy of the arithmetic. Both must agree with the real ones.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { abi } from "genlayer-js";
import { bytesToHex, hexToBytes, toRlp } from "viem";
import { ROOT, compile } from "../scripts/compile.mjs";
import { start } from "./evm/world.mjs";

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
const own = html.replace(/<!-- lib -->[\s\S]*<!-- \/recorded -->/, "");
let w;
before(async () => { w = await start(18625); });
after(() => (w ? w.stop() : process.exit(1)));

test("court reads are encoded and decoded like the SDK does it", () => {
  const { glEncode, glText, glCall } = new Function("V", `${cut("function glEncode", "async function courtRead")} return { glEncode, glText, glCall }`)({ hexToBytes });
  for (const [method, args] of [["list_rulings", [0, 50]], ["get_ruling", [`0x${"ab".repeat(32)}`, 300, 1]], ["get_config", []]]) {
    const mine = new Uint8Array(glEncode(glCall(method, args)));
    const theirs = abi.calldata.encode(abi.calldata.makeCalldataObject(method, args, undefined));
    assert.deepEqual([...mine], [...theirs]);
    assert.equal(toRlp([bytesToHex(mine), "0x00"]), abi.transactions.serialize([theirs, false]));
  }
  const text = JSON.stringify({ quote: "\u201cx\u201d".repeat(400) });
  assert.equal(glText(bytesToHex(abi.calldata.encode(text))), text);
});

test("the ABIs in the page are the ones of the compiled contracts", () => {
  const page = JSON.parse(cut("const ABI=", ";</script>").slice("const ABI=".length));
  const built = compile();
  for (const name of ["seat", "rules", "permit2"]) {
    const all = new Set(built[name].abi.map((x) => JSON.stringify(x)));
    for (const item of page[name]) assert.ok(all.has(JSON.stringify(item)), `${name}.${item.name} is out of date, run npm run page`);
  }
});

test("the calculator gives what the contract gives", async () => {
  const { compute, units, thousandths } = new Function(`${cut("const units=", "const exact=")}${cut("const thousandths=", "const idx=")}${cut("function compute", "/* Eurostat */")} return { compute, units, thousandths }`)();
  const rules = { address: await w.read(w.seat, "rules"), abi: w.built.rules.abi };
  let x = 7;
  const r = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; };
  for (let i = 0; i < 150; i++) {
    const a = 10_000 + r(10 ** 9), args = [a, 80_000 + r(60_000), 80_000 + r(60_000), r(1000), 1 + r(10_000), 1 + r(5000), Math.floor(a / (1 + r(3))), a + r(a)];
    const mine = compute(...args);
    assert.deepEqual([mine.amount, mine.reached, mine.capped], await w.read(rules, "compute", args.map(BigInt)), String(args));
  }
  assert.equal(units("950.5"), 950_500_000n);
  for (const bad of ["", "-1", "1e3", "1,5", "0.0000001"]) assert.throws(() => units(bad));
  assert.equal(thousandths(129.3), 129_300);
});

test("no link or stored value can choose a contract that gets an allowance or money", () => {
  assert.ok(!/Q\.get\("(?!rpc)/.test(own), "only the local test address is read from the link");
  assert.ok(!/C\.\w+\s*=\s*(?:Q|store)/.test(own));
  assert.ok(own.includes('["127.0.0.1","localhost"].includes(location.hostname)'));
  assert.ok(!/maxUint|2n\*\*(160|256)n|MAX160|f{40}/i.test(own), "no unlimited approval");
  assert.ok(html.includes("0x000000000022D473030F116dDEE9F6B43aC78BA3"));
});

test("no em dashes, no CDN and no placeholder data in the page", () => {
  assert.ok(!/\u2014|[Ll]orem|TODO/.test(own));
  assert.ok(!/<script[^>]+src=|<link[^>]+href="http|@import/i.test(own));
});
