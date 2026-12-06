# qsafewallet: developer guide

Goal: build, test and find your way in ten minutes. Design lives in `SPEC.md`, shared build rules in `CONTEXT.md`, the testnet runbook in `DEMO.md`.

## Prerequisites

- Bun (workspace, TypeScript runner, test runner).
- Foundry (`forge`, `anvil`). Solidity 0.8.24, `via_ir`, EVM target Shanghai.
- Network access only for the testnet preflight and the live demo.

## Install

```
bun install
cd contracts && forge build
```

Copy `.env.example` to `.env` at the repository root only when you run the agent, the CLI against testnet or the gateway. The checks below need no `.env`.

## Layout

| Path | Package | What |
|---|---|---|
| `contracts/` | none (Foundry) | `src/IRotatingAccount.sol` interface, `src/RotatingAccount.sol` account, `test/` Foundry tests and `test/mocks/` |
| `packages/core/` | `@rkw/core` | keys, action encoding, digest, commit and reveal client, store, chain reads, ABIs, network constants |
| `agent/` | `@rkw/agent` | trading agent: tick, model decision, prices, audit topic. `strategy.md` is the system prompt |
| `cli/` | `@rkw/cli` | deploy, owner actions, audit topic, replay attack. `test/` holds the end to end scripts |
| `names/` | `@rkw/names` | ENS CCIP-Read gateway (`src/`) and the offchain resolver contracts (`contracts/`) |
| `ui/` | `@rkw/ui` | Vite and React wallet, `mock/` for design |

Other root files: `SPEC.md` full design, `DEMO.md` runbook, `PITCH.md` pitch.

## Checks

Run from the repository root unless noted.

| Command | Proves |
|---|---|
| `cd contracts && forge test` | Contract behaviour: commit, reveal, rotation, policy, pending approval, attack cases, return data, nested reveal, gas bounds. 18 tests, under a second. |
| `bun test packages/core/test/core.test.ts` | Key derivation, action encode and decode, digest, signature and commit hash. 11 tests. |
| `bun test names/test/gateway.test.ts` | Gateway answers and signatures for name lookups. 11 tests. |
| `bun run cli/test/e2e.local.ts` | Contract, core and client together on a local Anvil node it starts itself: add agent, swap in limit, swap over limit then owner approve, off policy swap, raw resend. Needs `anvil` on the path and a prior `forge build`. Real waits make it run longer than a minute. No keys, no network. |
| `bun run cli/test/preflight.testnet.ts` | Read only check of live Hedera testnet: router, tokens, mirror node ids, quote. Sends no transaction, needs no key. Needs network. |
| `bunx tsc --noEmit -p .` | Type check of the whole workspace. Known state: errors exist in `ui/src` (for example `Transactions.tsx` props), none outside `ui/`. |

Run one Foundry test with `forge test --match-test <name>`.

## ABI source of truth

`contracts/src/IRotatingAccount.sol` is the source. `packages/core/src/abi.ts` holds `rotatingAccountAbi`, a hand written `parseAbi` copy of every item of that interface. Nothing generates it, so keep them equal by hand.

Flow of a change:

1. Edit `IRotatingAccount.sol` (errors, events, functions, structs). The interface is shared, so change it only on purpose.
2. Edit `RotatingAccount.sol` to match, then `cd contracts && forge build && forge test`.
3. Mirror the change in `packages/core/src/abi.ts`, same names and types.
4. Update `packages/core/src/action.ts` if an action layout changed.
5. Run the core test, the e2e script and `bunx tsc --noEmit -p .`.

## Units

Tinybars everywhere: contract state, every `Action`, balances, limits, CLI arguments. HBAR has 8 decimals in tinybars. Wei appears only in the transaction `value` field. Convert there with `tinybarToWei` (times 10^10) from `@rkw/core`, and back with `weiToTinybar`. Do not convert anywhere else.

## Secrets

- `.env` at the repository root holds the fee payer key, Hedera operator key, model API key and gateway signer key.
- Seed files (path in `SEED_PATH`, written by `fileStore` with mode 0600, pattern `*.seed.json`) hold signer seeds.
- Both are ignored by git (`.gitignore`). Never commit them, never paste them into issues or logs. `.env.example` is the only committed template and must stay empty of real values.
- A leaked seed lets a thief act within the signer's policy. Rotate by removing the signer on chain.

## Adding an action type

1. `contracts/src/RotatingAccount.sol`: add the type number to the payload size check (around line 145), the execution branch (around line 163) and the data validation (around line 226). Add events or errors to `IRotatingAccount.sol` if needed.
2. `packages/core/src/abi.ts`: mirror new interface items.
3. `packages/core/src/action.ts`: add the variant to `Action`, an entry in `ACTION_TYPE`, and cases in `encodeAction` and `decodeAction`.
4. `packages/core/src/index.ts`: only if you add a new module.
5. `cli/src/args.ts`: add an `owner <name>` command and its usage line.
6. `ui/src/lib/describe.ts` and `ui/src/state/actions.tsx`: show and submit the action.
7. Agent: `agent/src/decide.ts` exposes only `swap` and `hold` to the model. Leave it so unless the spec says otherwise.
8. Tests: a Foundry test in `contracts/test/`, a case in `packages/core/test/core.test.ts`, a step in `cli/test/e2e.local.ts`.
9. Update `SPEC.md` sections 4.2 and 4.4 and the table in `CONTEXT.md`.

## Docker and Dokploy

The exact values for a Dokploy deployment on one domain are in `DOKPLOY.md`. The site also forwards `/ens/` to the gateway, so one domain on the `web` service is enough.

One command builds the images, starts the site and the gateway, waits for health and smoke tests them:

```
make
```

`make` is `make deploy-test`. It prints a pass or fail table and the local URLs, and exits non zero with the failing service's last log lines. `make logs` follows the logs, `make down` stops everything. Files: `Dockerfile` (targets `web`, `gateway`, `agent`), `docker-compose.yml`, `.dockerignore`, `docker/deploy-test.sh`.

Compose reads values from the shell or from `.env` next to the compose file. The local test fills a missing `GATEWAY_SIGNER_KEY` with a throwaway key, and a missing `RESOLVER_ADDRESS`, `ACCOUNT` or `ENS_NAME` with a placeholder. It says so and writes nothing to `.env`.

| Service | Container port | Host port variable | Domain in Dokploy |
|---|---|---|---|
| `web` | 8080 | `WEB_PORT` (default 8080) | the site domain, for example `qsafewallet.example`. Landing at `/`, app at `/app/`, health at `/healthz` |
| `gateway` | 8787 | `GATEWAY_PORT` (default 8787) | the gateway domain, for example `gateway.qsafewallet.example`. Its HTTPS URL is the one the ENS resolver holds |
| `agent` | none | none | none |

Variables to set in Dokploy, names only:

- Site build args (public, baked into the static site): `ACCOUNT`, `RPC_URL`, `MIRROR_URL`, `ENS_NAME`, `AUDIT_TOPIC_ID`, `SEPOLIA_RPC_URL`. A change needs a rebuild of `web`.
- Gateway runtime: `ACCOUNT`, `RPC_URL`, `ENS_NAME`, `RESOLVER_ADDRESS`, `GATEWAY_SIGNER_KEY` (secret).
- Agent runtime: `ACCOUNT`, `RPC_URL`, `MIRROR_URL`, `AGENT_ID`, `AGENT_TICK_SECONDS`, `SLIPPAGE_BPS`, `FEE_PAYER_KEY` (secret), `LLM_API_KEY` (secret), `LLM_MODEL`, `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY` (secret), `AUDIT_TOPIC_ID`, `ENS_NAME`, `SEPOLIA_RPC_URL`, optional `AGENT_DATA` and `AGENT_SEED_FILE`.
- Optional: `WEB_PORT`, `GATEWAY_PORT`, `IMAGE_TAG`.

Secrets reach only the service that uses them, as runtime environment. None is a build arg, so none is in an image layer. Behind the Dokploy proxy, route each domain to the service name and container port above; the host ports are then optional.

The agent sits behind the compose profile `agent` and does not start by default. Its seed file lives in `/data` inside the container: the named volume `agent-data` by default, or a host directory given by `AGENT_DATA`. The file name is `AGENT_SEED_FILE` (default `agent.seed.json`); the host `SEED_PATH` of `.env` is not used. Enroll once, then run:

```
docker compose --profile agent run --rm agent enroll
docker compose --profile agent up -d agent
```

In Dokploy, add `--profile agent` to the compose command, or set `COMPOSE_PROFILES=agent`.
