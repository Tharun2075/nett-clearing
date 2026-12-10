# Third-party notices

Nett is MIT licensed (see [LICENSE](LICENSE)). It started from the MIT-licensed
[qday-io/aevum-starter-kit](https://github.com/qday-io/aevum-starter-kit) and builds on the open-source projects below.
None of their code is copied into this repository: the Solidity libraries are git submodules that keep
their own LICENSE files, and the JavaScript packages are installed from npm.

Versions below are what the repository actually pins: the submodule tags (`git describe --tags` in `contracts/lib/*`)
and the resolved versions in `pnpm-lock.yaml` (`pnpm licenses list --json`), checked 2026-12-10.

## Solidity libraries (`contracts/lib`, git submodules)

| Project | Version | License | Source |
|---|---|---|---|
| forge-std | v1.9.4 | MIT or Apache-2.0 | https://github.com/foundry-rs/forge-std |
| OpenZeppelin Contracts | v5.2.0 | MIT | https://github.com/OpenZeppelin/openzeppelin-contracts |

## JavaScript packages (direct dependencies)

| Package | Version | License | Used in |
|---|---|---|---|
| next | 16.4.6 | MIT | web |
| react, react-dom | 19.2.0 | MIT | web |
| wagmi | 2.19.5 | MIT | web |
| @tanstack/react-query | 5.90.2 | MIT | web |
| viem | 2.57.12 | MIT | web, examples, packages/agent (peer of packages/aevum) |
| permissionless | 0.3.7 | MIT | packages/agent (bundler client for UserOps) |
| tsx | 4.23.15 | MIT | examples, packages/agent (dev) |
| vitest | 3.2.7 | MIT | packages/agent (dev) |
| @types/node, @types/react, @types/react-dom | 22.20.5, 19.3.0, 19.3.0 | MIT | all (dev) |
| typescript | 5.9.3 | Apache-2.0 | all (dev) |

Their own dependencies carry their own licenses. To list them all, run `pnpm licenses list` in the repo root.
