# IndexClause

**Rent and supply contracts that follow the official price index by themselves, with a cap both sides can see.**

Many contracts say "adjusted yearly by the consumer price index". People then use the wrong month, compute it wrongly, or argue when the statistics office changes the series. IndexClause lets both sides sign the clause once. GenLayer validators read the index from Eurostat, a contract on Arc does the arithmetic, and each payment leaves the payer's own wallet through Permit2 when it is due.

| | |
|---|---|
| **The real protocol and the seat** | [Permit2](https://github.com/Uniswap/permit2), unmodified, at its canonical address on Arc. Each agreement has its own spender that can only move one token from one payer to one payee |
| **Why GenLayer** | When a series is replaced, someone has to read the office's notice and decide whether the successor is what the clause means. Validators do that, and they must agree exactly on every number |
| **Why Arc** | Rent is a stablecoin payment. Arc has USDC and EURC, final blocks, and gas in USDC, so the payer needs one asset |
| **Live proof** | `results/proof.json` and the page link every transaction once **2 Prove** has run. [docs/STATUS.md](docs/STATUS.md) says what has run and what has not |
| **Trust limits** | The route from GenLayer to Arc rests on **one** Hyperlane validator key on testnet. Whoever holds it could forge a ruling. Hyperlane on Arc Testnet is our own deployment, because the public registry lists none. Testnet only |

This is not legal advice. Rules on index-linked rent differ by country, and some limit or forbid it.

## The case it is built around

From January 2026 the European consumer price index uses a new classification and the base 2025 = 100. The old dataset `prc_hicp_midx` ends in December 2025 and says it is replaced by `prc_hicp_minr`. A contract signed in 2024 on the old series faces this in 2026:

| | June 2024 | June 2026 | Result for a rent of 1,000 |
|---|---|---|---|
| Old series, 2015 = 100 | 129.3 | none | cannot be computed |
| Old value against new value | 129.3 | 102.32 | 791, a fifth less, **wrong** |
| Both from the successor, 2025 = 100 | 98.03 | 102.32 | 1,043.76 |

The mistake in the middle row is not possible here. The court takes both values from one answer for one series, and the seat accepts only such a pair. Tests: `test_bases_are_never_mixed` and "old base against new base would have cut the rent by a fifth".

The codes hide a second trap. `CP12` meant "Miscellaneous goods and services" and now means "Insurance and financial services". IndexClause compares the two series over the months they share, finds that they moved differently, and answers UNCLEAR.

## How it works

1. **Both sign the same terms**: amounts, dates, series, base month, threshold, share passed on, floor, cap per adjustment, ceiling, and the clause in words. The id is a hash of all of it.
2. **The payer sets a limited, expiring Permit2 allowance** for this agreement. It can be revoked at Permit2 at any time.
3. **On the agreed date** anyone may ask the court. Nobody can choose the date or the index month.
4. **The court** reads the case from Arc and two values from Eurostat. Only if the series no longer has the month is a model asked, and it may answer only `CONTINUES`, `REPLACED_BY` or `UNCLEAR`, with a word-for-word quote. It never writes a number.
5. **After finality** the ruling goes through GenLayer's outbox and Hyperlane to the seat, which has its own security module.
6. **The seat computes** the new amount and opens an objection window. An objection asks for a second reading. It is not a veto.
7. **The new amount applies to later payments only.** Back pay exists only if the terms say so, with a cap.

`UNCLEAR` keeps the old amount until both sides sign another series. A payment that was not collected in its window is shown as missed, and nothing more is claimed about it.

## What is in here

| Path | What it is |
|---|---|
| `contracts/IndexClause.sol` | The seat on Arc: terms, payments, rounds, delivery. No owner, no upgrade, never holds money |
| `contracts/ClauseRules.sol` | Limits on every term, and the arithmetic |
| `contracts/ClausePurse.sol` | The Permit2 spender of one agreement |
| `contracts/indexclause_court.py` | The Intelligent Contract |
| `keeper/` | Collects, asks, relays and settles. It has no special right |
| `scripts/` | Preflight, deployment, proof, verification |
| `vendor/` | Permit2, Hyperlane, GenLayerOutbox and their libraries, byte for byte, with git object ids |
| `index.html` | The page and the calculator, one file |

## Run it

GitHub Actions, in this order: **0 Preflight**, **1 Deploy**, **2 Prove**. Deploy and Prove continue where they stopped when started again. They need the secret `INDEXCLAUSE_PRIVATE_KEY`, the key of a new wallet that holds only test USDC on Arc and test GEN.

Locally, with Node 22, Python 3.12 and Foundry's `anvil`:

```
npm install --ignore-scripts
npm run test:court    # 49 tests of the court on an offline SDK stand-in
npm run test:evm      # 52 tests: seat, keeper, proof steps, random sequences, page
npm run test:breaks   # 71 deliberate breaks that the tests must catch
npm run vendor        # third-party sources against their original commits
npm run verify        # the live deployment and the proof, no key needed
```

Anyone can relay a ruling with the official CLI:

```
npx -y @hyperlane-xyz/cli@46.0.0 status --relay --registry ./hyperlane \
  --origin genlayertestnet --destination arctestnet --dispatch-tx TRANSACTION
```

## Limits

- **One validator key.** A forged ruling can reach only an agreement whose adjustment date has passed. It can move the amount by at most the agreed cap, within floor and ceiling, after a window in which either side can object or the payer can revoke.
- **One Arc endpoint.** Validators read Arc through the public RPC. A lying endpoint could mislead all of them about the clause text or the months.
- **Revised values.** With "as revised", the value is the one on the day of the ruling, so the moment of asking can matter a little. "First published" removes that.
- **Delay.** A side that objects can put off a change by up to three days.
- **Eurostat only.** The US BLS allows too few requests without a key to serve all validators.
- **ASCII clauses.** The clause text accepts printable ASCII, so other scripts must be transliterated.
- **Short overlaps end as UNCLEAR.** A successor is accepted only if both series share at least twelve months and moved within half a percent of each other.

## Related projects

- `inoske1994/genlayer-inflation-index-witness` and `gqzy999/index-folio-genlayer` record or quote index values. IndexClause moves recurring money and decides what happens when a series changes.
- `JspIIV/remit` uses Permit2 for a single conditional payment. IndexClause pulls many payments whose amount changes over time.
- InstallPact judges whether fixed installments were paid. IndexClause never judges payment. It sets the next amount.

MIT. Third-party code keeps its own licences in `vendor/licenses`.
