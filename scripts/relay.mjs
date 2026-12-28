// Hyperlane delivery without a trusted key: the validator's public signature goes to the Mailbox on Arc, whose call
// to the seat's own ISM checks it. Whoever pays the gas has no say in the content.
import { concatHex, encodeAbiParameters, encodePacked, hashMessage, keccak256, padHex, parseAbi, parseEventLogs, recoverAddress, toHex } from "viem";
import { ARC, GEN, same } from "./net.mjs";

export const DISPATCH_ABI = parseAbi([
  "event Dispatch(address indexed sender, uint32 indexed destination, bytes32 indexed recipient, bytes message)",
  "event InsertedIntoTree(bytes32 messageId, uint32 index)",
  "event Published(uint64 indexed sequence, address indexed source, uint32 indexed destination, bytes32 recipient, bytes32 messageId)",
  "event Deferred(uint64 indexed sequence, address indexed source, uint32 indexed destination, bytes32 recipient)",
  "function getAnnouncedStorageLocations(address[] validators) view returns (string[][])",
]);

/** The messages in one receipt on GenLayer Chain, with their place in the origin's merkle tree. */
export function messagesIn(receipt) {
  const logs = parseEventLogs({ abi: DISPATCH_ABI, logs: receipt.logs });
  const index = new Map(logs.filter((l) => l.eventName === "InsertedIntoTree").map((l) => [l.args.messageId, l.args.index]));
  return logs.filter((l) => l.eventName === "Dispatch").map((l) => {
    const id = keccak256(l.args.message);
    return { id, message: l.args.message, index: index.get(id), destination: l.args.destination };
  });
}

export function checkpointDigest({ hook, root, index, id, origin = GEN.id }) {
  const domain = keccak256(encodePacked(["uint32", "bytes32", "string"], [origin, padHex(hook, { size: 32 }), "HYPERLANE"]));
  return hashMessage({ raw: keccak256(encodePacked(["bytes32", "bytes32", "uint32", "bytes32"], [domain, root, index, id])) });
}

/** Metadata of a message-ID multisig ISM: hook, root, index, then the signatures. */
export const metadataOf = ({ hook, root, index, signature }) => concatHex([padHex(hook, { size: 32 }), root, toHex(index, { size: 4 }), signature]);

/** s3://bucket/region or s3://bucket/region/folder, gs://bucket/folder */
export function storageUrl(location) {
  let m = location.match(/^s3:\/\/([a-z0-9.-]+)\/([a-z0-9-]+)(?:\/(.+?))?\/?$/);
  if (m) return `https://${m[1]}.s3.${m[2]}.amazonaws.com/${m[3] ? `${m[3]}/` : ""}`;
  m = location.match(/^gs:\/\/([a-z0-9._-]+)(?:\/(.+?))?\/?$/);
  if (m) return `https://storage.googleapis.com/${m[1]}/${m[2] ? `${m[2]}/` : ""}`;
  return null;
}

/** Reads the signed checkpoint of one message. Returns null while the validator has not signed yet. */
export async function signedCheckpoint(gen, msg, { fetcher = fetch, validator = GEN.validator } = {}) {
  const [locations] = await gen.readContract({ address: GEN.validatorAnnounce, abi: DISPATCH_ABI, functionName: "getAnnouncedStorageLocations", args: [[validator]] });
  for (const location of [...locations].reverse()) {
    const base = storageUrl(location);
    if (!base) continue;
    const res = await fetcher(`${base}checkpoint_${msg.index}_with_id.json`);
    if (!res.ok) continue;
    const { value, signature, serialized_signature } = await res.json();
    const c = value.checkpoint;
    const sig = serialized_signature ?? concatHex([padHex(signature.r, { size: 32 }), padHex(signature.s, { size: 32 }), toHex(Number(signature.v), { size: 1 })]);
    const out = { hook: `0x${c.merkle_tree_hook_address.slice(-40)}`, root: c.root, index: c.index, signature: sig };
    if (!same(value.message_id, msg.id) || c.index !== msg.index) throw new Error("The checkpoint is about another message");
    const signer = await recoverAddress({ hash: checkpointDigest({ ...out, id: msg.id }), signature: sig });
    if (!same(signer, validator)) throw new Error(`Signed by ${signer}, not by the announced validator`);
    return out;
  }
  return null;
}

export async function deliver({ arc, send, wallet, mailbox, msg, checkpoint }) {
  if (msg.destination !== ARC.id) throw new Error("Not a message to Arc Testnet");
  if (await arc.readContract({ ...mailbox, functionName: "delivered", args: [msg.id] })) return null;
  return send(arc, wallet, { ...mailbox, functionName: "process", args: [metadataOf(checkpoint), msg.message] });
}

export const envelopeOf = (source, sequence, payload) => encodeAbiParameters(
  ["uint8", "address", "uint64", "uint32", "bytes"].map((type) => ({ type })), [1, source, sequence, GEN.id, payload]);
