// Puts the small viem bundle, the contracts' own ABIs and the recorded index values into index.html.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT, compile } from "./compile.mjs";
import { erc20 } from "./stack.mjs";

const require = createRequire(import.meta.url);
const esbuild = require(process.env.ESBUILD || "esbuild");
const built = compile();
const file = path.join(ROOT, "index.html");
const { outputFiles: [lib] } = await esbuild.build({
  entryPoints: [path.join(ROOT, "web", "lib.mjs")], bundle: true, minify: true, format: "iife", globalName: "V", platform: "browser",
  target: "es2020", write: false, legalComments: "none", nodePaths: [path.join(ROOT, "node_modules")],
});
const pick = (abi, names) => abi.filter((f) => f.type === "error" || (f.type === "function" && names.includes(f.name)));
const abis = {
  seat: pick(built.seat.abi, ["idOf", "purseOf", "offer", "sign", "withdraw", "collect", "collectBackPay", "settle", "open", "object", "suggestSuccessor", "offerSeries", "acceptSeries", "giveNotice", "getTerms", "getState", "getPayments", "activeIds", "idsOf", "accounting", "movedTotal", "court", "dueAt"]),
  rules: pick(built.rules.abi, []),
  permit2: pick(built.permit2.abi, ["approve", "allowance"]),
  token: erc20,
};
const recorded = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "eurostat-recorded.json"), "utf8"));
const put = (html, mark, body) => html.replace(new RegExp(`(<!-- ${mark} -->)[\\s\\S]*?(<!-- /${mark} -->)`), (_, a, b) => `${a}\n${body}\n${b}`);
let html = fs.readFileSync(file, "utf8");
html = put(html, "lib", `<script>${lib.text.trim().replaceAll("</script", "<\\/script")}</script>`);
html = put(html, "abi", `<script>const ABI=${JSON.stringify(abis)};</script>`);
html = put(html, "recorded", `<script>const RECORDED=${JSON.stringify(recorded)};</script>`);
fs.writeFileSync(file, html);
console.log("index.html", (html.length / 1024).toFixed(0), "KB");
