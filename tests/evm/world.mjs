// Two local chains. "Arc" has the unmodified Permit2 at its canonical address, the unmodified Hyperlane Mailbox and
// ISM, and a token with USDC's blocklist at USDC's address. "GenLayer" has the unmodified Mailbox and GenLayerOutbox.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createTestClient, createWalletClient, concatHex, defineChain, encodeAbiParameters, encodeFunctionData, http, parseAbi, parseEther } from "viem";
import { mnemonicToAccount, privateKeyToAccount, sign } from "viem/accounts";
import { ROOT, compile } from "../../scripts/compile.mjs";
import { ARC, GEN, create, hex32, send } from "../../scripts/net.mjs";
import { checkpointDigest, deliver, envelopeOf, messagesIn } from "../../scripts/relay.mjs";
import { SCENARIOS, demoTerms, deployHyperlane, erc20 } from "../../scripts/stack.mjs";

export const VALIDATOR_KEY = `0x${"77".repeat(32)}`;
const CREATE2 = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const CREATE2_CODE = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const PERMIT2_SALT = "0x0000000000000000000000000000000000000000d3af2663da51c10215000000";
const WORDS = "test test test test test test test test test test test junk";

async function node(id, port, bin = "anvil") {
  const [command, ...flags] = bin.split(" ");
  const child = spawn(command, [...flags, "--port", String(port), "--chain-id", String(id), "--silent"], { stdio: ["ignore", "inherit", "inherit"] });
  process.on("exit", () => child.kill());
  const chain = defineChain({ id, name: `local ${id}`, nativeCurrency: { name: "G", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [`http://127.0.0.1:${port}`] } } });
  const transport = http(chain.rpcUrls.default.http[0]);
  const pub = createPublicClient({ chain, transport, pollingInterval: 10, cacheTime: 0 });
  const test = createTestClient({ chain, mode: "anvil", transport });
  for (let i = 0; ; i++) {
    try { await pub.getBlockNumber(); break; } catch (e) {
      if (i > 150) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const wallet = (i) => createWalletClient({ account: mnemonicToAccount(WORDS, { addressIndex: i }), chain, transport });
  return { child, chain, pub, test, wallet, transport };
}

const MAX160 = (1n << 160n) - 1n;

export async function start(port) {
  const mutant = process.env.MUTANT ? JSON.parse(fs.readFileSync(process.env.MUTANT, "utf8")) : {};
  const built = { ...compile(), ...mutant };
  // CI also tries Arc's own node: ARC_ANVIL="arc-anvil --network arc".
  const arc = await node(ARC.id, port, process.env.ARC_ANVIL || "anvil");
  const gen = await node(GEN.id, port + 1);
  const { pub } = arc;
  const [deployer, payer, payee, stranger, other] = [0, 1, 2, 3, 4].map(arc.wallet);
  const w = { arc, gen, built, pub, deployer, payer, payee, stranger, other };
  w.stop = () => { arc.child.kill(); gen.child.kill(); };

  if (!(await pub.getCode({ address: CREATE2 }))) await arc.test.setCode({ address: CREATE2, bytecode: CREATE2_CODE });
  if (!(await pub.getCode({ address: ARC.permit2 }))) {
    const hash = await deployer.sendTransaction({ to: CREATE2, data: concatHex([PERMIT2_SALT, built.permit2.bytecode]), gas: 5_000_000n });
    await pub.waitForTransactionReceipt({ hash });
  }
  assert.ok(await pub.getCode({ address: ARC.permit2 }), "Permit2 is at its canonical address");
  for (const address of [ARC.usdc, ARC.eurc]) await arc.test.setCode({ address, bytecode: built.token.runtime });

  const validator = privateKeyToAccount(VALIDATOR_KEY).address;
  const plain = (_, run) => run();
  const hl = await deployHyperlane(pub, deployer, built, plain, [validator]);
  // The origin side: the same Mailbox, with the merkle tree hook the validator signs, and GenLayer's own outbox.
  const g = gen.wallet(0);
  const gm = await create(gen.pub, g, built.mailbox, [GEN.id]);
  const hook = await create(gen.pub, g, built.merkleHook, [gm.address]);
  const free = await create(gen.pub, g, built.pausableHook);
  await send(gen.pub, g, { address: gm.address, abi: built.mailbox.abi, functionName: "initialize", args: [g.account.address, hook.address, hook.address, free.address] });
  const box = await create(gen.pub, g, built.outbox, [gm.address]);
  const outbox = { address: box.address, abi: built.outbox.abi };
  w.court = "0x00000000000000000000000000000000c0c0c0c0";
  await gen.test.setBalance({ address: w.court, value: parseEther("10") });
  await gen.test.impersonateAccount({ address: w.court });

  const s = await create(pub, deployer, built.seat, [ARC.permit2, ARC.usdc, ARC.eurc, hl.mailbox.address, hl.ism, GEN.id, outbox.address]);
  const seat = { address: s.address, abi: built.seat.abi };
  Object.assign(w, { hl, outbox, seat, hook: hook.address, usdc: { address: ARC.usdc, abi: built.token.abi }, eurc: { address: ARC.eurc, abi: built.token.abi } });
  w.permit2 = { address: ARC.permit2, abi: built.permit2.abi };

  const all = [built.seat, built.rules, built.permit2, built.purse].flatMap((c) => c.abi).filter((x) => x.type === "error");
  const errors = all.filter((e, i) => all.findIndex((x) => x.name === e.name) === i);
  const named = (c) => ({ ...c, abi: [...c.abi.filter((x) => x.type !== "error"), ...errors] });
  w.read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
  w.run = (who, functionName, args = [], c = seat) => send(pub, who, { ...named(c), functionName, args });
  w.refuses = (promise, name) => assert.rejects(promise, (e) => {
    const text = `${e.message} ${e.cause?.data?.errorName ?? ""} ${e.cause?.data?.args ?? ""}`;
    assert.ok(text.includes(name), `expected ${name}, got ${text.slice(0, 600)}`);
    return true;
  });
  w.now = async () => (await pub.getBlock()).timestamp;
  w.pass = async (seconds) => { await arc.test.setNextBlockTimestamp({ timestamp: (await w.now()) + BigInt(seconds) }); await arc.test.mine({ blocks: 1 }); };
  w.passTo = async (at) => { const now = await w.now(); if (BigInt(at) > now) await w.pass(BigInt(at) - now); };
  let salt = 0;
  w.terms = async (change = {}) => demoTerms({ payer: payer.account.address, payee: payee.account.address, token: ARC.usdc, now: await w.now(), salt: hex32(++salt), ...change });
  w.allow = async (id, { amount = 100_000_000n, until, who = payer, token = w.usdc } = {}) => {
    const purse = await w.read(seat, "purseOf", [id]);
    await w.run(who, "mint", [who.account.address, 100_000_000n], token);
    await w.run(who, "approve", [ARC.permit2, MAX160], token);
    await w.run(who, "approve", [token.address, purse, amount, until ?? Number(await w.now()) + 400 * 86400], w.permit2);
    return purse;
  };
  w.make = async (change = {}, allowance = {}) => {
    const t = await w.terms(change);
    const id = await w.read(seat, "idOf", [t]);
    await w.run(payer, "offer", [t]);
    await w.run(payee, "sign", [id]);
    if (allowance) await w.allow(id, allowance);
    return { id, t };
  };
  w.state = async (id) => { const [a, r, steps, offers, current] = await w.read(seat, "getState", [id]); return { a, r, steps, offers, current }; };
  w.balance = (who, token = w.usdc) => w.read(token, "balanceOf", [who.account?.address ?? who]);

  /** Sends a payload the way the court's ghost does, signs it like the Hyperlane validator, and delivers it. */
  w.publish = async (payload, { from = w.court, recipient = seat.address, destination = ARC.id, value = 0n } = {}) => {
    await gen.test.setBalance({ address: from, value: parseEther("10") });
    await gen.test.impersonateAccount({ address: from });
    const hash = await gen.test.request({ method: "eth_sendTransaction", params: [{ from, to: outbox.address, value: `0x${value.toString(16)}`, gas: "0x2dc6c0", data: encodeFunctionData({ ...outbox, functionName: "publish", args: [destination, recipient, payload, from] }) }] });
    const receipt = await gen.pub.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");
    return { ...messagesIn(receipt)[0], tx: hash };
  };
  w.checkpoint = async (msg, key = VALIDATOR_KEY) => {
    const root = await gen.pub.readContract({ address: hook.address, abi: built.merkleHook.abi, functionName: "root" });
    const c = { hook: hook.address, root, index: msg.index };
    return { ...c, signature: await sign({ hash: checkpointDigest({ ...c, id: msg.id }), privateKey: key, to: "hex" }) };
  };
  w.deliver = async (msg, opts = {}) => deliver({ arc: pub, wallet: opts.who ?? stranger, mailbox: named(hl.mailbox), msg, send, checkpoint: opts.checkpoint ?? (await w.checkpoint(msg)) });
  w.payload = async (id, { outcome = 1, ref = 98030, target = 99970, caseHash } = {}) =>
    encodeAbiParameters(["uint256", "bytes32", "uint256", "uint256", "uint256"].map((type) => ({ type })), [id, caseHash ?? (await w.read(seat, "caseHashOf", [id])), BigInt(outcome), BigInt(ref), BigInt(target)]);
  w.rule = async (id, ruling = {}) => w.deliver(await w.publish(await w.payload(id, ruling)));
  /** To the adjustment date, with the round opened. */
  w.openRound = async (id, t, k = 1) => { await w.passTo(BigInt(t.firstAdjustAt) + BigInt(k - 1) * BigInt(t.adjustEvery) + 1n); await w.run(stranger, "open", [id]); };
  w.closeWindow = async (id) => { const { r } = await w.state(id); await w.passTo(BigInt(r.effectiveAt) + 1n); await w.run(stranger, "settle", [id]); };

  /** The real court code on what the seat really answers. Its message is published but not delivered. */
  w.ask = async (id) => {
    const data = encodeFunctionData({ ...seat, functionName: "courtCase", args: [id] });
    const result = await pub.call({ to: seat.address, data }).then((r) => r.data, () => null);
    const job = { id: hex32(id), seat: seat.address, outbox: outbox.address, data, result, block: Number(await pub.getBlockNumber()) };
    const out = JSON.parse(execFileSync("python3", [path.join(ROOT, "tests", "run_court.py")], { input: JSON.stringify(job) }).toString());
    if (out.error) throw new Error(out.error);
    assert.equal(out.destination, ARC.id);
    return { ...out, msg: await w.publish(out.payload, { recipient: out.recipient }) };
  };
  w.localCourt = async (id) => {
    const { ruling, msg } = await w.ask(id);
    await w.deliver(msg);
    return ruling;
  };
  /** The same interface as scripts/court.mjs. */
  w.courtClient = () => {
    const rulings = new Map(), key = (...k) => k.map(String).join(":");
    return {
      rulings, asks: 0,
      async ruling(id, step, round) { return rulings.get(key(BigInt(id), step, round))?.ruling ?? null; },
      async assess(id) {
        this.asks++;
        const out = await w.ask(id);
        rulings.set(key(BigInt(id), out.ruling.step, out.ruling.round), out);
        return { hash: out.msg.tx, ok: true, outcome: "ok" };
      },
      async resend(id, step, round) { const m = await w.publish(rulings.get(key(BigInt(id), step, round)).payload); return { hash: m.tx, ok: true, outcome: "ok" }; },
    };
  };
  w.checkMoney = async () => {
    assert.equal(await w.balance(seat.address), 0n, "the seat never holds money");
    assert.ok((await w.read(seat, "accounting"))[4], "the accounting view balances");
  };
  await w.refuses(w.run(payer, "offer", [await w.terms()]), "WrongState");
  await w.refuses(w.run(payer, "setCourt", [w.court]), "NotParty");
  await w.run(deployer, "setCourt", [w.court]);
  await w.refuses(w.run(deployer, "setCourt", [w.court]), "CourtAlreadySet");
  return w;
}

export { ARC, GEN, SCENARIOS, envelopeOf, erc20, hex32 };
