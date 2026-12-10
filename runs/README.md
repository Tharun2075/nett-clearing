# Live run receipts (Aevum testnet, chain 44005)

Each folder is one `nett-agent <command>` run: `receipt.json` (every step, userOpHash, txHash, explorer link) and
`audit.csv` (the same steps as rows). No keys are stored here, only public addresses and hashes.
Explorer: https://explorer-test.qday.info/tx/<txHash>

| Folder | Command | Proves | Key hashes |
|---|---|---|---|
| 2026-12-10T03-53-43-723Z-status | `status` | contracts and bundler reachable | - |
| 2026-12-10T03-55-20-804Z-seed | `seed` | setup: 3 accounts created, owner UserOps register + link + grant session key, 3 invoices | setup northwind tx 0xfc13ace4...423f |
| 2026-12-10T03-58-46-800Z-seed | `seed` | 3 invoices that are due now (input to the T3 run) | invoices 0xe44969d3..., 0x6b92e324..., 0xe2bb632d... |
| 2026-12-10T03-59-29-113Z-run | `run` | **T3 + T4**: session-key UserOp settles the cycle, 0.40 moved instead of 2.40 | userOp 0xf7b540a8097e614bb311786b26587bc9ea5cee7da90cca0b4bc547da1731dc64, tx [0x21909c7b...cbd3b3](https://explorer-test.qday.info/tx/0x21909c7b6108baaa551eb24c26b3614ecbe07db14e33d5ca4b5b3ecfb4cbd3b3) |
| 2026-12-10T04-02-05-457Z-seed | `seed` | fresh invoices for the attack run | - |
| 2026-12-10T04-03-32-194Z-attack | `attack` | **T5 attack**: transfer -> `WrongTarget`, 0.90 cap -> `CapExceeded`, balances unchanged | no tx (refused at validation) |
| 2026-12-10T04-04-05-055Z-seed | `seed` | fresh invoices for the revoke run | - |
| 2026-12-10T04-04-53-210Z-revoke | `revoke` | earlier T5 revoke (superseded by 04-43-14): owner revokes, a fresh session op is refused `SessionRevoked` | userOp 0x8b7e2747...e1ea26, tx [0x7911cae7...1e1576](https://explorer-test.qday.info/tx/0x7911cae77bfc801e47f2454056355e9fb5435c4f88dad54bc61e1db8438e1576) |
| 2026-12-10T04-05-00-067Z-seed | `seed` | session key granted again after the revoke | setup northwind tx 0xecc9a411...4315 |
| 2026-12-10T04-06-01-670Z-retry-demo | `retry-demo` | **T6**: short balance -> "needs 0.10 more, nothing sent"; owner tops up 0.10; retry settles; a second retry is refused as already settled | retry userOp 0x137941c0...e99cc, tx [0x207fcfac...54173c](https://explorer-test.qday.info/tx/0x207fcfac4fbd080c1001bd053fddd9251733270e1108ce192796db83ea54173c) |
| 2026-12-10T04-42-25-796Z-seed | `seed` | session key granted again, 3 more due invoices | setup northwind tx 0x5d4a7eaf...44f7c6; invoices 0x9299680a..., 0x2aa42828..., 0x9e919a4c... |
| 2026-12-10T04-43-14-539Z-revoke | `revoke` | **T5 revoke** (the web app shows this one): the agent signs a settle op while the key is live (validation accepts it); the owner revokes; the SAME signed op is replayed and refused `SessionRevoked`. The op uses its own EntryPoint nonce lane (key 0x5e55), so the owner's revoke does not use up its nonce | revoke userOp 0x94c3353fc2a144d654fcf6480036fb34a76da596ede7ee95d4fc7c2f1d7133e2, tx [0xa275958a...62199c](https://explorer-test.qday.info/tx/0xa275958adebb9f11e18a30913a3ed2d693b89efff7f6a9649b23253d3862199c) |

After the 04-43-14 revoke the session key stays revoked on chain until the next `seed` (`make demo` runs `seed` first).

The web app (`web/scripts/prebuild-data.mjs`) picks, by folder-name sort, the newest run of each kind whose receipt finished its story step, and the newest `seed` before that `run` as the invoices.

Verified with cast (`cast receipt <tx> --rpc-url https://rpc-test.qday.info`): both settle txs emit `NettingSettled`
and exactly two tUSD8 transfers of 0.20 from Northwind's account (0xEb0E...433f) to Printhouse (0x6107...f87d) and CargoCo (0x3f65...0CD5).

The retry-demo receipt ends with step `error` because that run predates the fix that logs the final refusal as
`refused (AlreadySettled)`; the outcome (nothing sent twice) is the same.
