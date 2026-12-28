// Carries every agreement forward. It holds no special right: each step is open to anyone, and every payment is
// simulated first, so an empty wallet or a stranger's agreement costs nothing.
import { messagesIn, signedCheckpoint, deliver, DISPATCH_ABI } from "../scripts/relay.mjs";
import { ARC } from "../scripts/net.mjs";

const PHASE = { None: 0, Awaiting: 1, Pending: 2, Recheck: 3, Unclear: 4, Closed: 5 };
const HOUR = 3600;

export class Keeper {
  /** `state` is a plain object that the caller saves. `only` limits the keeper to some agreements. */
  constructor({ arc, gen, seat, mailbox, outbox, courtAddress, court, send, wallet, state, fromBlock, log = () => {}, only = null, cli = null, checkpoint = signedCheckpoint, limits = {} }) {
    Object.assign(this, { arc, gen, seat, mailbox, outbox, courtAddress, court, wallet, state, fromBlock, log, only, cli, checkpoint });
    this.limits = { asks: 6, asksPerPayer: 2, collects: 40, relays: 20, asksPerRound: 3, ...limits };
    this.transact = (functionName, args) => send(arc, wallet, { ...seat, functionName, args });
    this.send = send;
    state.asked ??= {};
    state.messages ??= {};
  }

  read(functionName, args = []) { return this.arc.readContract({ ...this.seat, functionName, args }); }

  /** Simulates first. A step the chain would refuse is reported and not sent. */
  async try(name, id, functionName, args) {
    try {
      const { hash } = await this.transact(functionName, args);
      this.log(name, id, hash);
      return { step: name, id, hash };
    } catch (e) {
      return { step: `${name}-refused`, id, reason: String(e.cause?.data?.errorName ?? e.shortMessage ?? e.message).slice(0, 160) };
    }
  }

  async ids() {
    if (this.only) return this.only;
    const out = [];
    for (let offset = 0n; ; offset += 50n) {
      const [total, page] = await this.read("activeIds", [offset, 50n]);
      out.push(...page);
      if (offset + 50n >= total) return out;
    }
  }

  async tick() {
    const report = [];
    this.now = Number((await this.arc.getBlock()).timestamp);
    report.push(...(await this.relayAll()));
    const wanted = [];
    let collects = this.limits.collects;
    for (const id of await this.ids()) {
      try {
        const terms = await this.read("getTerms", [id]);
        let [a, r, , , current] = await this.read("getState", [id]);
        if ((r.phase === PHASE.Pending || r.phase === PHASE.Recheck) && this.now >= r.effectiveAt) report.push(await this.try("settle", id, "settle", [id]));
        else if (current > BigInt(r.step) && r.phase !== PHASE.Pending && r.phase !== PHASE.Recheck && (!a.endAt || this.now < a.endAt)) report.push(await this.try("open", id, "open", [id]));
        [a, r] = await this.read("getState", [id]);
        for (const period of this.duePeriods(terms)) {
          if (collects <= 0) break;
          if ((await this.read("paymentState", [id, BigInt(period)])) !== 1) continue;
          collects--;
          report.push({ ...(await this.try("collect", id, "collect", [id, BigInt(period)])), period });
        }
        if (a.backPay > 0n && this.now < a.backPayUntil) report.push(await this.try("back-pay", id, "collectBackPay", [id]));
        if (r.phase === PHASE.Awaiting || r.phase === PHASE.Recheck) wanted.push({ id, payer: terms.payer, step: r.step, round: r.round, since: Number(terms.firstAdjustAt) + (r.step - 1) * terms.adjustEvery });
      } catch (e) {
        report.push({ step: "error", id, reason: String(e.shortMessage ?? e.message).slice(0, 200) });
      }
    }
    report.push(...(await this.askAll(wanted)));
    return report;
  }

  duePeriods(t) {
    const last = Math.min(t.payments - 1, Math.floor((this.now - Number(t.firstPaymentAt)) / t.interval));
    const first = Math.max(0, Math.floor((this.now - t.collectWindow - Number(t.firstPaymentAt)) / t.interval));
    const out = [];
    for (let p = first; p <= last; p++) out.push(p);
    return out;
  }

  /** Oldest question first, and a limit per payer, so nobody can use up the budget with their own agreements. */
  async askAll(wanted) {
    const report = [];
    const perPayer = new Map();
    let asks = this.limits.asks;
    for (const w of wanted.sort((x, y) => x.since - y.since)) {
      const key = `${w.id}:${w.step}:${w.round}`;
      const before = (this.state.asked[key] ??= { times: 0, at: 0 });
      const used = perPayer.get(w.payer) ?? 0;
      if (before.ok && this.now - before.at < 3 * HOUR) { report.push({ step: "awaiting-finality", id: w.id, hash: before.hash }); continue; }
      if (asks <= 0 || used >= this.limits.asksPerPayer || before.times >= this.limits.asksPerRound) { report.push({ step: "queued", id: w.id }); continue; }
      asks--;
      perPayer.set(w.payer, used + 1);
      try {
        const done = await this.court.ruling(w.id, w.step, w.round);
        const { hash, ok, outcome } = done ? await this.court.resend(w.id, w.step, w.round) : await this.court.assess(w.id);
        Object.assign(before, { times: before.times + 1, at: this.now, ok, hash, outcome });
        report.push({ step: ok ? "asked" : "court-refused", id: w.id, hash, reason: outcome });
      } catch (e) {
        Object.assign(before, { times: before.times + 1, at: this.now, ok: false });
        report.push({ step: "error", id: w.id, reason: String(e.shortMessage ?? e.message).slice(0, 200) });
      }
    }
    return report;
  }

  /** Finds the court's messages on GenLayer Chain and brings each signed one to Arc. */
  async relayAll() {
    const latest = await this.gen.getBlockNumber();
    let from = BigInt(this.state.scanned ?? this.fromBlock);
    while (from <= latest) {
      const to = from + 9_999n > latest ? latest : from + 9_999n;
      const logs = await this.gen.getLogs({ address: this.outbox, event: DISPATCH_ABI[2], args: { source: this.courtAddress }, fromBlock: from, toBlock: to });
      for (const l of logs) this.state.messages[l.args.messageId] ??= { tx: l.transactionHash };
      from = to + 1n;
    }
    // A few blocks are read again next time, in case a node was behind.
    this.state.scanned = (latest > 20n ? latest - 20n : 0n).toString();
    const report = [];
    let relays = this.limits.relays;
    for (const [id, m] of Object.entries(this.state.messages)) {
      if (m.delivered || relays <= 0) continue;
      relays--;
      try {
        const receipt = await this.gen.getTransactionReceipt({ hash: m.tx });
        const msg = messagesIn(receipt).find((x) => x.id === id);
        if (!msg || msg.destination !== ARC.id) { m.delivered = "not for Arc"; continue; }
        const isIn = () => this.arc.readContract({ ...this.mailbox, functionName: "delivered", args: [id] });
        if (await isIn()) { m.delivered ??= "by someone else"; continue; }
        const checkpoint = await this.checkpoint(this.gen, msg);
        if (!checkpoint) { report.push({ step: "awaiting-signature", id }); continue; }
        m.signed = true;
        // The official CLI first. The direct call sends the same signature to the same Mailbox.
        if (this.cli?.(m.tx) && (await isIn())) { m.via = "hyperlane-cli"; m.delivered = "yes"; report.push({ step: "relayed", id }); continue; }
        const sent = await deliver({ arc: this.arc, send: this.send, wallet: this.wallet, mailbox: this.mailbox, msg, checkpoint });
        m.via = "direct";
        m.delivered = sent?.hash ?? "yes";
        report.push({ step: "relayed", id, hash: sent?.hash });
      } catch (e) {
        report.push({ step: "relay-error", id, reason: String(e.shortMessage ?? e.message).slice(0, 200) });
      }
    }
    return report;
  }
}
