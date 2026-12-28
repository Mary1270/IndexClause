import { MessageType, createAccount, createClient, deriveExternalMessageCallKey, encodeExternalMessageFeeParams, isSuccessful } from "genlayer-js";
import { testnetBradbury, testnetClarke } from "genlayer-js/chains";
import { parseAbiItem, toFunctionSelector } from "viem";
import { GEN, NETWORK, NODE_RPC, hex32, log, sleep } from "./net.mjs";

const chain = NETWORK === "clarke" ? testnetClarke : testnetBradbury;
export const PUBLISH = "function publish(uint32 destination, address recipient, bytes payload, address refundTo) payable returns (uint64)";
const PUBLISH_GAS = BigInt(process.env.PUBLISH_GAS || 900_000);

// A larger allocation can be set as a repository variable if the network asks for it.
const units = () => ({
  ...(process.env.LEADER_TIME_UNITS && { leaderTimeunitsAllocation: BigInt(process.env.LEADER_TIME_UNITS) }),
  ...(process.env.VALIDATOR_TIME_UNITS && { validatorTimeunitsAllocation: BigInt(process.env.VALIDATOR_TIME_UNITS) }),
});

/** Writes go to the chain RPC, contract reads to the read-only GenLayer node. */
export class Court {
  constructor({ key, address, pub, outbox }) {
    Object.assign(this, { address, pub, outbox });
    this.node = createClient({ chain, endpoint: NODE_RPC[NETWORK] });
    if (key) this.tx = createClient({ chain, endpoint: GEN.rpc, account: createAccount(key) });
  }

  read(functionName, args = []) {
    return this.node.readContract({ address: this.address, functionName, args });
  }

  async ruling(id, step, round) {
    const raw = await this.read("get_ruling", [hex32(id), Number(step), Number(round)]);
    return raw ? JSON.parse(raw) : null;
  }

  /** The court's message to the outbox runs only if GEN was set aside for it when the call was sent. */
  async fees(withMessage) {
    if (!withMessage) return this.tx.estimateTransactionFees(units());
    const maxGasPrice = (await this.pub.getGasPrice()) * 3n + 1n;
    return this.tx.estimateTransactionFees({
      ...units(),
      messageAllocations: [{
        messageType: MessageType.External,
        recipient: this.outbox,
        callKey: deriveExternalMessageCallKey(toFunctionSelector(parseAbiItem(PUBLISH))),
        budget: PUBLISH_GAS * maxGasPrice,
        feeParams: encodeExternalMessageFeeParams({ gasLimit: PUBLISH_GAS, maxGasPrice }),
      }],
    });
  }

  static fields(estimate) {
    const fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };
    if (estimate.messageAllocations) fees.messageAllocations = estimate.messageAllocations;
    return fees;
  }

  async deploy(code, args) {
    return this.tx.deployContract({ code, args, fees: Court.fields(await this.fees(false)) });
  }

  async addressFromDeploy(hash) {
    const receipt = await this.finalized(hash);
    const address = receipt.txDataDecoded?.contractAddress ?? receipt.recipient;
    if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? "") || /^0x0{40}$/.test(address)) throw new Error(`No contract address in deployment ${hash}`);
    return address;
  }

  /** Sends a write and waits until it is decided. Returns { hash, ok, outcome }; a refusal by the court is not thrown. */
  async write(functionName, args) {
    const hash = await this.tx.writeContract({ address: this.address, functionName, args, value: 0n, fees: Court.fields(await this.fees(true)) });
    log(`court.${functionName}`, hash);
    const receipt = await this.tx.waitForDecision({ hash, interval: 10_000, retries: 180 });
    const outcome = `${receipt.statusName} / ${receipt.txExecutionResultName}`;
    log(`court.${functionName}`, outcome);
    return { hash, ok: receipt.txExecutionResultName === "FINISHED_WITH_RETURN", outcome };
  }

  assess(id) { return this.write("assess", [hex32(id)]); }
  resend(id, step, round) { return this.write("resend", [hex32(id), Number(step), Number(round)]); }

  async finalized(hash) {
    log("waiting for finalization, about half an hour", hash);
    const receipt = await this.tx.waitForFinalization({ hash, interval: 20_000, retries: 540 });
    if (!isSuccessful(receipt)) throw new Error(`Failed: ${receipt.statusName} / ${receipt.txExecutionResultName} ${hash}`);
    return receipt;
  }

  async waitReadable(tries = 30) {
    for (let i = 1; ; i++) {
      try { return JSON.parse(await this.read("get_config")); } catch (e) {
        if (i >= tries) throw e;
        await sleep(10_000);
      }
    }
  }
}
