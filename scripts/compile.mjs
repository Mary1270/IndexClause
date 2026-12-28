// Compiles the unmodified third-party sources and this project's own contracts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "build", "contracts.json");

// Import prefixes, longest first.
const REMAP = [
  ["@openzeppelin/contracts-upgradeable/", "vendor/openzeppelin-contracts-upgradeable/contracts/"],
  ["@openzeppelin/contracts/", "vendor/openzeppelin-contracts/contracts/"],
  ["solmate/", "vendor/solmate/"],
];
// Permit2's settings and file names are those of its own repository. With them the creation code hashes to the
// canonical Permit2 address, which proves that this source is the deployed code.
export const UNITS = [
  { solc: "0.8.17", runs: 1000000, evm: "london", rename: (f) => f.replace("vendor/permit2/", "").replace("vendor/solmate/", "lib/solmate/"), entries: { permit2: ["vendor/permit2/src/Permit2.sol", "Permit2"] } },
  {
    solc: "0.8.26", runs: 10000, evm: "cancun",
    entries: {
      mailbox: ["vendor/hyperlane/contracts/Mailbox.sol", "Mailbox"],
      merkleHook: ["vendor/hyperlane/contracts/hooks/MerkleTreeHook.sol", "MerkleTreeHook"],
      pausableHook: ["vendor/hyperlane/contracts/hooks/PausableHook.sol", "PausableHook"],
      ismFactory: ["vendor/hyperlane/contracts/isms/multisig/StaticMultisigIsm.sol", "StaticMessageIdMultisigIsmFactory"],
      ism: ["vendor/hyperlane/contracts/isms/multisig/StaticMultisigIsm.sol", "StaticMessageIdMultisigIsm"],
      outbox: ["vendor/genlayer-hyperlane/contracts/src/GenLayerOutbox.sol", "GenLayerOutbox"],
    },
  },
  {
    solc: "0.8.26", runs: 200, evm: "cancun",
    entries: {
      seat: ["contracts/IndexClause.sol", "IndexClause"],
      rules: ["contracts/ClauseRules.sol", "ClauseRules"],
      purse: ["contracts/ClausePurse.sol", "ClausePurse"],
      token: ["contracts/test/TestStablecoin.sol", "TestStablecoin"],
    },
  },
];
export const OWN_UNIT = UNITS.at(-1);

function resolve(from, spec) {
  if (spec.startsWith(".")) return path.posix.join(path.posix.dirname(from), spec);
  for (const [prefix, to] of REMAP) if (spec.startsWith(prefix)) return to + spec.slice(prefix.length);
  throw new Error(`Unknown import ${spec} in ${from}`);
}

export function sourcesOf(starts, overrides = {}) {
  const sources = {};
  const walk = (file) => {
    if (sources[file]) return;
    const content = overrides[file] ?? fs.readFileSync(path.join(ROOT, file), "utf8");
    sources[file] = { content };
    for (const m of content.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/^\s*import\s+(?:[^;"']*?from\s+)?["']([^"']+)["']\s*;/gm)) walk(resolve(file, m[1]));
  };
  starts.forEach(walk);
  return sources;
}

function solc(version, input) {
  // SOLC_DIR may point at native compilers of the same version. They return the same bytecode.
  if (process.env.SOLC_DIR) {
    const file = fs.readdirSync(process.env.SOLC_DIR).find((f) => f.includes(`v${version}+`));
    return execFileSync(path.join(process.env.SOLC_DIR, file), ["--standard-json"], { input, maxBuffer: 1 << 28 }).toString();
  }
  return require(`solc-${version}`).compile(input);
}

export function compileUnit(unit, overrides = {}) {
  const fileName = unit.rename ?? ((f) => f);
  const sources = sourcesOf(Object.values(unit.entries).map(([f]) => f), overrides);
  const input = {
    language: "Solidity",
    sources: Object.fromEntries(Object.entries(sources).map(([f, s]) => [fileName(f), s])),
    settings: {
      remappings: REMAP.map(([a, b]) => `${a}=${fileName(b)}`),
      optimizer: { enabled: true, runs: unit.runs },
      viaIR: true,
      evmVersion: unit.evm,
      metadata: { bytecodeHash: "none" },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"] } },
    },
  };
  const out = JSON.parse(solc(unit.solc, JSON.stringify(input)));
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  return Object.fromEntries(Object.entries(unit.entries).map(([name, [file, contract]]) => {
    const c = out.contracts[fileName(file)][contract];
    return [name, {
      abi: c.abi,
      bytecode: `0x${c.evm.bytecode.object}`,
      runtime: `0x${c.evm.deployedBytecode.object}`,
      immutables: Object.values(c.evm.deployedBytecode.immutableReferences ?? {}).flat(),
      runtimeBytes: c.evm.deployedBytecode.object.length / 2,
    }];
  }));
}

/** Every vendored file that goes into the build. */
export const vendoredPaths = () => [...new Set(UNITS.flatMap((u) => Object.keys(sourcesOf(Object.values(u.entries).map(([f]) => f))))
  .filter((f) => f.startsWith("vendor/")))].sort();

function newest(dir) {
  return Math.max(...fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => fs.statSync(path.join(ROOT, dir, f)).mtimeMs));
}

export function compile() {
  const changed = Math.max(newest("contracts"), newest("vendor"), fs.statSync(fileURLToPath(import.meta.url)).mtimeMs);
  if (fs.existsSync(CACHE) && fs.statSync(CACHE).mtimeMs > changed) return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  const built = Object.assign({}, ...UNITS.map((u) => compileUnit(u)));
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(built));
  return built;
}

/** Compares code on a chain with a build, ignoring the values of immutables, which differ per deployment. */
export function sameRuntime(artifact, code) {
  if (!code || code.length !== artifact.runtime.length) return false;
  const mask = (hex) => {
    const chars = hex.toLowerCase().slice(2).split("");
    for (const { start, length } of artifact.immutables) chars.fill("0", start * 2, (start + length) * 2);
    return chars.join("");
  };
  return mask(code) === mask(artifact.runtime);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, a] of Object.entries(compile())) {
    console.log(name.padEnd(13), String(a.runtimeBytes).padStart(6), "bytes of runtime code");
    if (a.runtimeBytes > 24576) throw new Error(`${name} is over the 24,576 byte limit`);
  }
}
