# How IndexClause uses Arc and USDC

Rent and supply contracts are stablecoin payments that recur for years. IndexClause keeps the signed terms on Arc and moves USDC, or EURC for a euro contract, from the payer's wallet to the payee when each payment is due.

**Money stays with the payer.** The payer approves Permit2 for an exact total and then gives one agreement's purse a limited, expiring allowance. The purse is a contract of about 840 bytes that can move one token between two fixed addresses, on the seat's word. The seat never holds funds, so there is no pool to drain and no deposit to refund.

**One asset.** Gas on Arc is USDC. A tenant who holds USDC can sign, revoke and pay without another coin. The code never mixes the 18 decimals of native gas with the 6 decimals of the token.

**Final blocks.** GenLayer validators read an agreement at one fixed Arc block. The block cannot change, so all of them see the same terms, and they must match exactly.

**The blocklist is respected.** A transfer to or from a blocked address reverts. Each payment is its own transaction between two parties, so a blocked address stops only its own agreement.

**A route from GenLayer.** The public Hyperlane registry has no Arc Testnet entry, so the project deploys an unmodified Mailbox and a multisig security module there. Other projects can reuse them: the addresses are in `arc-hyperlane.json` after deployment.

What Arc makes possible is a contract whose price is adjusted by a public number, whose limits both sides can read, and whose payments need no bank mandate. The payer can stop at any moment, and a change can never exceed the agreed cap.
