# Status

Written on 27 December 2026, before the first push. Update the lists after each run.

## Ran here, while building

- 51 court tests with the real `indexclause_court.py` on an offline stand-in of the GenLayer SDK.
- 53 EVM and page tests on two local chains, with the unmodified Permit2 at its canonical address, the unmodified Hyperlane Mailbox, ISM and hooks, and the unmodified GenLayerOutbox. The local node was a small one built on the ethereumjs EVM, because Foundry could not be installed here.
- The live proof's own code (`scripts/proof.mjs`) on those local chains, with a stop and restart in the middle.
- 71 deliberate breaks, all caught.
- All third-party files against their git object ids.
- The Permit2 build: its creation code gives the canonical address `0x000000000022D473030F116dDEE9F6B43aC78BA3`.
- The page in Chrome at 320, 360, 390, 768, 1024 and 1440 px, light and dark, with a real signing flow on the local chain.

## Ran in CI

- Commit `75ba8a7`: the whole Tests job, with the 52 EVM and page tests on Foundry's `anvil` and all 71 deliberate breaks.
- Commit `75ba8a7`: the same 52 tests on Arc Foundry. 51 passed. One test assumed that two blocks never share a second. The contract followed its rule. The test was corrected and the exact second got its own test.
- `0 Preflight` on Bradbury at commit `5430d40`: Permit2 on Arc is the unmodified contract, every contract can be created, the court loads in the live GenVM, and its message has the right encoding.

## Never ran

- Any deployment, proof or keeper run on a live network.
- Reading Arc and Eurostat from inside GenVM. The public read-only node reaches no website at all in simulation, not even GenLayer's own RPC. `1 Deploy` lets the real validators try it first and stops if they cannot.
- The Hyperlane CLI against our Arc deployment. If it fails, the keeper delivers the same signature with its own call, which was tested only locally.
- The calculator's live read from Eurostat in a browser. This build environment blocks that host. The API's answers were read separately on 27 December 2026.
- What GenLayer does with a ruling whose external message lacks pooled GEN. The court has `resend` for that case, and the keeper uses it after three hours.
- An audit. `docs/REVIEW.md` is the author's own review.
