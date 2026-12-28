// Deployment steps shared by the live scripts and the tests, and the demo agreements of the live proof.
import { parseAbi } from "viem";
import { ARC, GEN, create, same, send } from "./net.mjs";

export const month = (text) => Number(text.slice(0, 4)) * 12 + Number(text.slice(5)) - 1;
export const monthName = (n) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
export const erc20 = parseAbi([
  "function approve(address spender, uint256 value) returns (bool)", "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address who) view returns (uint256)", "function transfer(address to, uint256 value) returns (bool)", "function decimals() view returns (uint8)",
]);

/** An unmodified Mailbox with a message-ID multisig ISM that trusts one validator set. `step` makes it resumable. */
export async function deployHyperlane(pub, wallet, built, step, validators = [GEN.validator], threshold = 1) {
  const me = wallet.account.address;
  const mailbox = await step("mailbox", () => create(pub, wallet, built.mailbox, [ARC.id]));
  const factory = await step("ismFactory", () => create(pub, wallet, built.ismFactory));
  const merkle = await step("merkleHook", () => create(pub, wallet, built.merkleHook, [mailbox.address]));
  const required = await step("requiredHook", () => create(pub, wallet, built.pausableHook));
  const f = { address: factory.address, abi: built.ismFactory.abi };
  const ism = await step("ism", async () => {
    const address = await pub.readContract({ ...f, functionName: "getAddress", args: [validators, threshold] });
    if (await pub.getCode({ address })) return { address };
    return { address, tx: (await send(pub, wallet, { ...f, functionName: "deploy", args: [validators, threshold] })).hash };
  });
  const m = { address: mailbox.address, abi: built.mailbox.abi };
  await step("mailboxInit", async () => {
    // A stranger could initialize first. Then this Mailbox is not ours and must not be used.
    const owner = await pub.readContract({ ...m, functionName: "owner" });
    if (same(owner, me)) return { tx: "done before" };
    return { tx: (await send(pub, wallet, { ...m, functionName: "initialize", args: [me, ism.address, merkle.address, required.address] })).hash };
  });
  return { mailbox: m, ism: ism.address };
}

export async function checkHyperlane(pub, built, sameRuntime, { mailbox, ism }, validators = [GEN.validator]) {
  const m = { address: mailbox, abi: built.mailbox.abi };
  const [code, domain, set] = await Promise.all([
    pub.getCode({ address: mailbox }),
    pub.readContract({ ...m, functionName: "localDomain" }),
    pub.readContract({ address: ism, abi: built.ism.abi, functionName: "validatorsAndThreshold", args: ["0x"] }),
  ]);
  if (!sameRuntime(built.mailbox, code)) throw new Error("The Mailbox on Arc is not the unmodified contract");
  if (domain !== ARC.id) throw new Error(`The Mailbox has domain ${domain}`);
  if (set[0].length !== validators.length || !set[0].every((v, i) => same(v, validators[i])) || set[1] !== 1) throw new Error("The ISM trusts someone else");
}

const HOUR = 3600;
/** Sensible terms for a demo. The clock is short and the index months are past, and the page says so. */
export function demoTerms({ payer, payee, token, now, ...change }) {
  const start = Number(now) + 20 * 60;
  return {
    payer, payee, token,
    amount: 100_000n, floorAmount: 50_000n, maxAmount: 150_000n,
    firstPaymentAt: start, interval: 30 * 60, payments: 12, collectWindow: 3 * HOUR,
    firstAdjustAt: start, adjustEvery: 7 * 24 * HOUR, adjustments: 1,
    baseMonth: month("2024-06"), firstTargetMonth: month("2025-06"), monthStep: 12,
    thresholdBps: 100, passBps: 10_000, capBps: 1000, release: 1,
    objectionWindow: 10 * 60, noticePeriod: HOUR,
    backPayPeriods: 0, backPayCap: 0n, signBy: start, salt: `0x${"00".repeat(32)}`,
    series: "prc_hicp_minr/I25/TOTAL/DE",
    clause: "The rent follows the all-items consumer price index for Germany published by Eurostat.",
    ...change,
  };
}

/** The five agreements of the live proof. Every value is a real published one. */
export const SCENARIOS = {
  yearly: { title: "A normal yearly adjustment", expect: { phase: 5, reached: true, capped: false, amount: 101_978n, outcome: "SAME_SERIES" }, terms: {} },
  below: { title: "A change below the threshold", expect: { phase: 5, reached: false, capped: false, amount: 100_000n, outcome: "SAME_SERIES" }, terms: { thresholdBps: 500, clause: "The rent follows the all-items index for Germany once it has moved by five percent." } },
  capped: { title: "A change that hits the cap", expect: { phase: 5, reached: true, capped: true, amount: 103_000n, outcome: "SAME_SERIES" }, terms: { capBps: 300, baseMonth: month("2024-01"), firstTargetMonth: month("2026-09"), clause: "The rent follows the all-items index for Germany, by at most three percent at a time." } },
  replaced: {
    title: "A 2024 contract on the archived series", candidate: "prc_hicp_minr/I25/TOTAL/DE",
    expect: { phase: 5, reached: true, capped: false, amount: 104_376n, outcome: "REPLACED_BY" },
    terms: { series: "prc_hicp_midx/I15/CP00/DE", firstTargetMonth: month("2026-06"), clause: "The rent follows the all-items harmonised consumer price index for Germany, base 2015 = 100." },
  },
  unclear: {
    title: "The same code with another meaning", candidate: "prc_hicp_minr/I25/CP12/DE",
    expect: { phase: 4, reached: false, capped: false, amount: 100_000n, outcome: "UNCLEAR", reason: "OVERLAP_DIFFERS" },
    terms: { series: "prc_hicp_midx/I15/CP12/DE", firstTargetMonth: month("2026-06"), clause: "The service fee follows the index for miscellaneous goods and services in Germany." },
  },
};

