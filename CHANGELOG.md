# qsafewallet changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- The app creates wallets itself: 24 words and a passphrase, a fee wallet derived from them, and an on chain deploy from the browser. Import needs only the words and the passphrase.
- Animated infographics on the landing page and in the app, and a key lifeline per agent.
- Docker images, a compose file, `make` as a one command deployment test, and `DOKPLOY.md`.
- The site serves the ENS gateway under `/ens/`. `qsafewallet.eth` is registered on Sepolia with its resolver set.
- `owner resume` in the command line.

### Fixed

- A finished owner action was never recognised on Hedera, because the relay returns no logs for a topic filter of all zeros.

### Changed

- Renamed the product to `qsafewallet` and its ENS name to `qsafewallet.eth` in every document, `.env.example` and the design tokens. Package names (`@rkw/*`), the `RotatingAccount` contract, file paths and commands are unchanged.

## [0.1.0] - 2026-12-06

### Added

- Bun workspace with packages `@rkw/core`, `@rkw/agent`, `@rkw/cli`, `@rkw/names` and `@rkw/ui`, plus the shared interface `IRotatingAccount.sol`.
- `RotatingAccount` contract for Hedera testnet: commit, wait and reveal, one time signer keys, per agent policy with limits per action and per day, owner approval of swaps over the limit, and six action types (swap, transfer, add agent, remove agent, approve, associate).
- Foundry tests with mocks for the account, including attack cases, return data, nested reveal and gas bounds. Local end to end script on Anvil.
- `@rkw/core`: key derivation, action encoding, digest, signing, commit hash, file, browser and memory stores, chain reads and history, the submit and resume client, and testnet constants.
- Trading agent: one tick loop, a language model decision through a single swap or hold tool, slippage from the router quote, and audit entries on a Hedera Consensus Service topic.
- CLI: deploy, status, owner actions (send, swap, associate, add agent, remove agent, approve), audit topic creation and the replay attack.
- ENS CCIP-Read gateway and offchain resolver contracts that resolve the wallet and each signer name to the current key address.
- Wallet UI scaffold and mock, keyless testnet preflight check, testnet runbook, pitch and video script.
- `.env.example`, `SPEC.md`, `CONTEXT.md`, `DEVELOPER.md`.

### Security

- Every signer key signs once and is retired by the transaction that reveals it. The account stores only the address of the next key.
- The commit hides key, signature and trade until the wait has passed, which stops a race against a key seen in flight.
- Signature check hardened (low s, v 27 or 28) and the contract targets the Shanghai EVM for Hedera.
- A refused or failing action still retires its key. After the retiring step a reveal never reverts.
- Secrets (`.env`, `*.seed.json`) are ignored by git. Seed files are written with mode 0600.
- Review findings in the agent, CLI and gateway fixed before release.
- Known limits are listed in `README.md`. This is a testnet build only.
