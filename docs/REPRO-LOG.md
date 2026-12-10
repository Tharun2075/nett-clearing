# Clean-clone reproduction log

A timed run of the README's "Run it yourself" steps in a fresh temporary directory (`mktemp -d`), on a machine that
already had the prerequisites installed. The clone was deleted afterwards.

- Date: 2026-12-10, times in UTC
- Commit cloned: `1b68bf37e4e61e32c10347cb1fc7ade9a66fc96a` (`main` on https://github.com/Tharun2075/nett-clearing)
- Machine: macOS 26.4.1, arm64. Tools: forge 1.10.0, node v26.13.1, pnpm 10.8.1
- RPC for the fork suite: `https://rpc-test.qday.info` (the Makefile default)

| Start (UTC) | Step | Command | Result | Elapsed |
|---|---|---|---|---|
| 08:28:05 | Clone with submodules | `git clone --recurse-submodules https://github.com/Tharun2075/nett-clearing` | rc 0 | 10 s |
| 08:28:15 | Install | `make install` | rc 0, "Done in 12.2s using pnpm v10.8.1" | 13 s |
| 08:28:28 | Contract unit tests | `make test` | rc 0, "Ran 4 test suites: 65 tests passed, 0 failed, 0 skipped (65 total tests)" | 4 s |
| 08:28:32 | Fork tests against live Aevum + real tUSD8 | `make test-fork` | rc 0, "2 passed; 0 failed; 0 skipped" | 11 s |
| 08:28:43 | Agent unit tests | `pnpm --filter @nett/agent test` | rc 0, "Tests 10 passed (10)" | 3 s |
| 08:28:46 | End | | all steps rc 0 | **41 s total (0.7 min)** |

Notes:

- The cloned commit predates the watcher-normalisation tests. In the working tree that adds them, the agent suite is
  17 tests (`pnpm --filter @nett/agent test`: "Tests 17 passed (17)").
- Without Foundry, also run `curl -L https://foundry.paradigm.xyz | bash && foundryup` first (not timed here).
  Without pnpm, `corepack enable` is enough. A cold npm cache makes `make install` slower than the 13 s above.
- The read-only web app needs no setup at all: https://nett-clearing.vercel.app
- Running the live agent (`seed`, `run`, `attack`, `revoke`) needs funded testnet keys. See the README's
  "Environment variables" section.
