# The author's own attack review

This is not an audit. A finding counts only with a failing test or a line in the source. `S` is `contracts/IndexClause.sol`, `R` is `contracts/ClauseRules.sol`, `C` is `contracts/indexclause_court.py`.

## Found and fixed

| # | Finding | Fix and test |
|---|---|---|
| 1 | One Permit2 spender for all agreements would let one agreement use another's allowance | One purse per agreement. "the allowance of one agreement cannot pay another" |
| 2 | One shared slot for series offers let a payer block the payee's offer for seven days | One slot per side in S `offerSeries`. "an offered series expires, and one side's offer does not touch the other's" |
| 3 | The keeper could ask before a successor was named. The proof's unclear case could then end for the wrong reason | The proof opens the round, names the successor and only then asks. It also checks the reason. "the live proof, step by step" |
| 4 | The page showed "0.00 held by the contract" as fixed text | It now reads the balances |
| 5 | After an adjustment the page put the old index value next to the new month | It shows the value of the month in force |
| 6 | The page kept one agreement's allowance on screen for the next one | The value is local to each view |
| 7 | Five deliberate breaks passed the first test run: a cut list, an unread quote, an unchecked chain, a series with three slashes, extra fields | Four got new tests. The fifth is caught by the exact comparison of all fields and was removed as a duplicate |
| 8 | The seat was larger than the 24,576 byte limit | The rules moved to a contract without state |

## The attacks named in the brief

| Attack | What happens | Where |
|---|---|---|
| The payee asks at the best moment | Date and index month are fixed in the terms. With revised values a small choice remains, see below | S `stepAt`, "nobody can choose the date" |
| A flash estimate taken as final | The court stops without a ruling and can be asked again | C `usable`, `test_flash_estimate_is_not_final`, `test_flash_is_never_mixed_in` |
| Wrong country or category | UNCLEAR | C `successor`, `test_wrong_category_and_country`, `test_same_code_other_meaning` |
| A falling index | The payment falls, down to the floor | R `compute`, "a falling index lowers the payment" |
| Two adjustments in one period | The second ruling is ignored | "nobody can choose the date", random sequences |
| A revised value | The terms fix first published or revised | C `series_url`, `test_first_and_revised_value_differ` |
| Allowance expires in the middle, empty wallet | The payment fails and stays collectable until its window ends, then it is missed | "an allowance that expires in the middle" |
| Payee on the blocklist | Only that agreement stops | "a blocked payee stops only its own agreement" |
| Clause text changed after signing | Another id, which nobody signed | S `idOf`, "both sides must sign the same words" |
| 6 against 18 decimals | Contracts use only the token. The page checks the decimals before an allowance | `index.html` `ACT.allow` |

## The 35 earlier bugs

| # | Result | Where |
|---|---|---|
| 1 | Prevented | The only free host is the RPC in the constructor, lowercase ASCII. C `__init__`, `test_rpc_must_be_plain_https` |
| 2 | Prevented | Same pattern and test: no raw IP, port or userinfo |
| 3 | Does not apply | The only source is Eurostat's API, fixed in C |
| 4 | Does not apply | Nobody supplies a page address. Series have one spelling, `contracts/ClauseText.sol` `series` |
| 5 | Does not apply | No requested link is echoed. The notice is the office's own dataset text |
| 6 | Prevented | C `fenced`, `test_no_text_can_write_a_marker_or_a_line` |
| 7 | Prevented | C `plain`, `ClauseText.printable`, same test |
| 8 | Prevented | C `build_prompt`, `test_model_gets_every_fact` |
| 9 | Prevented | R `compute`. The model returns a verdict and a quote only |
| 10 | Prevented | C `well_formed` and `validator_fn`, `test_validator_refuses_each_changed_field`, `test_extra_field_is_refused` |
| 11 | Prevented | Values must be equal, `test_values_that_differ_by_one_hundredth_disagree` |
| 12 | Prevented | C `NOTICE_TOO_LONG`, `test_notice_must_exist_and_name_the_dataset` |
| 13 | Prevented | An outage stores nothing, `test_maintenance`. The keeper limits its own tries |
| 14 | Does not apply | No party supplies evidence. Values and quote are stored on chain |
| 15 | Does not apply | Token names are never read by the court |
| 16 | Prevented | R `check`, "every parameter has limits" |
| 17 | Prevented | S `_page` returns the full count, "lists are newest first" |
| 18 | Prevented | Three tries per side, one objection per side. "each side has its own three tries" |
| 19 | Prevented | `keeper/index.mjs` `askAll`, "strangers cannot use up the budget" |
| 20 | Prevented | S `idOf` and `caseHashOf`, "a ruling about one agreement cannot reach another" |
| 21 | Prevented | Every ruling opens a window of at least ten minutes. "none by surprise at its last second" |
| 22 | Prevented | S `_ripe` is one switch for objecting and settling. "no objection after the window" |
| 23 | Prevented | Only finalized messages reach S `handle`. Nothing on Arc reads a provisional ruling |
| 24 | Decided | Late but before the next date: it still counts, for later payments. After the next date: the next question replaces it. "a ruling that arrives after the next adjustment date" |
| 25 | Prevented | Offers, series offers, allowances, back pay and payment windows all expire |
| 26 | Prevented | R `MIN_AMOUNT` is 0.01 |
| 27 | Prevented | S `paid` per agreement and period. "one payment per period" |
| 28 | Does not apply | There are no deposits or forfeits |
| 29 | Prevented | Every payment is its own call between two parties |
| 30 | Partly open | Delivery refuses value. What GenLayer does with an external message that lacks GEN is not tested live. C `resend` is the way back |
| 31 | Prevented | `tests/evm/sequence.test.mjs` compares books and balances after every step |
| 32 | Prevented | `tests/page.test.mjs`, "no link or stored value can choose a contract" |
| 33 | Prevented | `ACT.allow` reads the decimals and stops if they are not 6 |
| 34 | Prevented | Exact amounts, shown before signing, with "Remove the allowance" |
| 35 | Prevented | `tests/page.test.mjs` compares the encoder with genlayer-js 2.2.0 and the ABIs with the build |

## Looked at and rejected

- **Letting an objection block a change.** Then every payer would object. An objection only asks again.
- **Letting the court send the new amount.** The seat computes it, so a wrong message cannot skip the cap.
- **Making up later for a change the cap cut off.** The cap would then not be a cap.
- **A notice page chosen by a party.** The office's own dataset text is enough and cannot be chosen.

## Still open

- One Hyperlane validator key can forge a ruling, within the caps and only after an agreed date.
- All validators read Arc through one public endpoint. The case hash stops a ruling about another state, but not a lying endpoint that sends the right hash with other facts.
- With revised values, whoever asks first picks the day of the reading. First published values avoid this.
- An objection can delay a change by up to three days, in either direction.
- The Mailbox on Arc has an owner, the deployer. The owner can change its default module and hooks. The seat uses neither.
- Any flag from Eurostat other than an estimate ends as UNCLEAR. For some countries a permanent flag could make a series unusable.
- Nothing here has run on a live network yet. See `STATUS.md`.
