# Facts checked on 27 December 2026

| Fact | Result |
|---|---|
| Hyperlane on Arc Testnet | Not in the public registry. Only Arc mainnet is. We deploy our own |
| Permit2 | The repository's source, its settings and its deployment salt give the canonical address. `0 Preflight` compares the code on Arc |
| `prc_hicp_midx` | Archived, last month 2025-12. Its API answer says: "Please note that this dataset is discontinued and replaced by dataset prc_hicp_minr" |
| `prc_hicp_minr` | In force, dimension `coicop18`, units I15 and I25 |
| `prc_hicp_fpd` | First published values, with flash (FLS) and final (FIN) kept apart |
| Flash is not final | Germany, October 2026: flash 103.80, final 103.84 |
| Values are revised | Germany, September 2026: first published 103.93, now 103.95 |
| CP12 | Old label "Miscellaneous goods and services", new label "Insurance and financial services" |
| US BLS | Its limits for requests without a key cannot carry all validators, so it is not used |

Recorded values are in `data/eurostat-recorded.json`. The live API is the source; the copy serves the tests and the calculator's fallback.
