# qsafewallet: testnet demo runbook

This runbook takes qsafewallet through a full run. Run from the repository root. All commands use Bun. Hedera testnet only. HashScan base: `https://hashscan.io/testnet`.

## 0. Fee wallet and HBAR

The tool creates its own fee wallet. Nobody pastes a key.

1. Install: `bun install`
2. Create the fee wallet:
   ```sh
   bun run cli/src/index.ts fee-wallet
   ```
   It creates `.env` from `.env.example` if absent (mode 0600), writes a new key as `FEE_PAYER_KEY` and `HEDERA_OPERATOR_KEY`, and prints the EVM address and its balance. It never prints the key. A second run reuses the key.
3. Fund the printed address: paste it at `https://portal.hedera.com/faucet` (100 HBAR per address per day), or send HBAR to it from any Hedera account. The first transfer creates a hollow Hedera account for the address.
4. Wait for the HBAR:
   ```sh
   bun run cli/src/index.ts fee-wallet --wait
   ```
   It checks every 3 seconds, prints the balance once it is above zero, then the Hedera account id (`0.0.x`) and writes it as `HEDERA_OPERATOR_ID`.
5. Fill the rest of `.env`:
   - `SEED_PATH`: a fresh path for the owner store, for example `owner.seed.json` at the repository root (names ending in `.seed.json` are ignored by git)
   - `LLM_API_KEY` (the only value you supply), `LLM_MODEL`
   - `AGENT_ID=1`, `AGENT_TICK_SECONDS=60`, `SLIPPAGE_BPS=100`
   - `RPC_URL` and `MIRROR_URL` may stay empty: the tool then uses `https://testnet.hashio.io/api` and `https://testnet.mirrornode.hedera.com`.
   - `ACCOUNT` and `AUDIT_TOPIC_ID` stay empty. Steps 2 and 4 write them.

Every command that pays fees stops with `FeePayerError` naming `bun run cli/src/index.ts fee-wallet` when the key is missing or the balance is zero.

Expect: the address shows its HBAR balance. Look: `/account/<address>`.

### HBAR budget

Fees are charged on gas used, at 169 tinybars per gas, not on the gas limit (HIP-1249). The deploy used 2243033 gas and cost 3.79 HBAR. A per action cost (one commit plus one reveal) is `[fill after first action]`. A commit is sent with 150000 gas and a reveal with 4000000 gas. The relay still refuses a transaction unless the fee wallet balance covers gas limit times gas price, which for a reveal at 4000000 gas is about 7.1 HBAR. The fee wallet must therefore always hold more than 7.1 HBAR, even though the fee actually charged is lower. Add whatever is deposited into the wallet.

Respect the relay limit of about 100 `eth_call` per minute per IP (relay default tier; Hashio's own number is not published).

Fund 150 HBAR when possible. The steps below deposit 60 HBAR in step 3 and 5 HBAR in step 9. Fees depend on gas used, so the total is `[fill after first action]`. Keep the fee wallet above 7.1 HBAR at all times. With exactly 150 HBAR, skip step 10b if the balance gets close to that floor.

With only the 100 HBAR of one faucet claim, cut as follows:
- Skip step 10b (the second agent, two actions).
- Deposit 10 HBAR instead of 60, a factor of 1/6, and scale every amount below by the same factor:
  - Step 3: `fund 1000000000`.
  - Step 6, agent 1: HBAR 83333333 per action and 500000000 per day, USDC 1666666 per action and 10000000 per day.
  - Step 9: `fund 83333333`.
  - Step 10b, if run anyway: HBAR 33333333 per action and 166666666 per day, USDC 666666 per action and 3333333 per day.

This leaves about 10 actions, the deploy (3.79 HBAR), two funding transfers and the 10.8 HBAR deposited. Keep the fee wallet above 7.1 HBAR throughout.

## 1. Build and test contracts
```sh
cd contracts && forge build && forge test && cd ..
```
Expect: build succeeds, all tests pass. `deploy` reads `contracts/out/RotatingAccount.sol/RotatingAccount.json`, so the build is required. Look: nothing on HashScan yet.

## 2. Deploy
```sh
bun run cli/src/index.ts deploy
```
Expect: a line `Deployment transaction 0x...` on stderr, then `max_automatic_token_associations=N`, `Wrote ACCOUNT to .env`, then the contract address. The deploy writes the address into `.env` as `ACCOUNT` once the admin key and association checks pass. It is also the fee wallet's first signed EVM transaction, which completes the hollow account and gives it its key. Deploy refuses a `SEED_PATH` that already holds a seed. Look: `/contract/<ACCOUNT>`, check the admin key is empty and the association count.

## 3. Fund the account

Send 60 HBAR (6000000000 tinybars, the amount the policy in SPEC section 7 assumes) from the fee payer to `ACCOUNT`. The USDC associate step is optional: the account has unlimited automatic token association (-1), so the first swap associates USDC by itself. To associate by hand anyway, run the first command below.
```sh
# optional
bun run cli/src/index.ts owner associate 0x0000000000000000000000000000000000001549
bun run cli/src/index.ts fund 6000000000
```
Expect: `Funding transaction 0x...` on stderr, then JSON with `fundTx` and `tinybars`. Check:
```sh
bun run cli/src/index.ts status
```
Expect: JSON with the account's HBAR, USDC and SAUCE balances, its signers, and the pending swaps (each with a `pendingId`, none yet). Look: `/contract/<ACCOUNT>` balance.

## 4. Create the audit topic
```sh
bun run cli/src/index.ts topic create
```
Expect: `Wrote AUDIT_TOPIC_ID to .env` on stderr, then one line, the topic id (`0.0.n`). Run it after step 2: a hollow account has no key until it sends one EVM transaction, and topic create refuses until then. Look: `/topic/<AUDIT_TOPIC_ID>`, empty for now.

## 5. Enroll the agent

Use a separate store for the agent. Set the second path in `.env` as `SEED_PATH`, or override per command. The owner store from step 2 must stay for owner commands.
```sh
SEED_PATH=$PWD/agent1.seed.json bun run agent/src/index.ts enroll
```
Expect: `agent 1 key 0: 0x...`. Copy the address. Look: nothing on chain yet.

## 6. Add the agent with the demo policy

Units: HBAR has 8 decimals, USDC has 6. HBAR is the zero address. USDC is `0x0000000000000000000000000000000000001549`.
HBAR 5 per action = 500000000, 30 per day = 3000000000. USDC 10 per action = 10000000, 60 per day = 60000000.
```sh
bun run cli/src/index.ts owner add-agent 1 <agent key 0 address> \
  0x0000000000000000000000000000000000000000 500000000 3000000000 \
  0x0000000000000000000000000000000000001549 10000000 60000000
```
Expect: JSON of the owner action (commit and reveal, about 10 seconds wait). Look: `/contract/<ACCOUNT>` events and the reveal under `/transaction/<hash>`.

## 7. First agent tick
```sh
SEED_PATH=$PWD/agent1.seed.json bun run agent/src/index.ts once
```
Expect: log lines `signer: ...`, then `tick: {...}` with the model's decision. A first rebalance is over the HBAR limit per action, so the outcome is `pending` with a `pendingId`. Note the id (it is also in the audit entry, and `status` lists it as `pendingId`). Look: `/transaction/<revealTx>` and `/topic/<AUDIT_TOPIC_ID>` for the new message.

## 8. Approve the pending swap
Run `bun run cli/src/index.ts status` and copy the `pendingId` of the pending swap.
```sh
bun run cli/src/index.ts owner approve <pendingId>
```
Expect: JSON of the owner action. The swap executes, the agent's spent total stays unchanged. Look: `/transaction/<revealTx>`, the swap internal calls, and `status` again.

## 9. Deposit

Send 5 HBAR (500000000 tinybars) from the fee payer to `ACCOUNT`:
```sh
bun run cli/src/index.ts fund 500000000
```
Expect: JSON with `fundTx` and `tinybars`. Balances rise in `bun run cli/src/index.ts status`. Look: `/contract/<ACCOUNT>`.

## 10. Second tick
```sh
SEED_PATH=$PWD/agent1.seed.json bun run agent/src/index.ts once
```
Expect: a swap inside the limit, outcome `executed`, and the signer moved to its next key. Look: the commit carries one hash, the reveal carries the action, at `/transaction/<commitTx>` and `/transaction/<revealTx>`.

To run continuously instead: `SEED_PATH=$PWD/agent1.seed.json bun run agent/src/index.ts run`.

## 10b. Second agent (optional)

Shows several agents on one account, each with its own seed store, id and limits. The agent id comes from `AGENT_ID` and the store from `SEED_PATH`, so override both per command. Limits: HBAR 2 per action = 200000000, 10 per day = 1000000000. USDC 4 per action = 4000000, 20 per day = 20000000.
```sh
AGENT_ID=2 SEED_PATH=$PWD/agent2.seed.json bun run agent/src/index.ts enroll
bun run cli/src/index.ts owner add-agent 2 <agent 2 key 0 address> \
  0x0000000000000000000000000000000000000000 200000000 1000000000 \
  0x0000000000000000000000000000000000001549 4000000 20000000
AGENT_ID=2 SEED_PATH=$PWD/agent2.seed.json bun run agent/src/index.ts once
```
Expect: `agent 2 key 0: 0x...`, then the owner action JSON (the owner store is the `SEED_PATH` from `.env`, so run `owner add-agent` without the override), then `tick: {...}` for agent 2 under its tighter limits. The audit entry names agent 2. Look: `/contract/<ACCOUNT>` for both agents and `/topic/<AUDIT_TOPIC_ID>`.

## 11. Replay attack
```sh
bun run cli/src/index.ts attack replay
```
The command takes the newest landed reveal from the mirror node and checks that a simulation reverts. If the simulation would succeed it refuses to send. Otherwise it resends the same reveal input from the fee payer.

Expect: `Simulated revert BadIndex. Sending the replay.` on stderr, then JSON with `originalTx`, `signerId`, `revealIndex`, `simulatedRevert`, `replayTx`, `replayStatus` and `onChainRevert`. `simulatedRevert` and `onChainRevert` are `BadIndex`, and `replayStatus` is `reverted`. If the replay lands, the command exits with `VerificationError`. Look: `/transaction/<originalTx>` for the original reveal and `/transaction/<replayTx>` for the reverted replay.

## 12. Forced off policy swap

A swap into a token with no rule, signed with the agent's own seed. The token field takes `HBAR`, `USDC` or an EVM address. SAUCE is `0x0000000000000000000000000000000000120f46`.
```sh
SEED_PATH=$PWD/agent1.seed.json bun run agent/src/index.ts once --force \
  '{"tokenIn":"HBAR","tokenOut":"0x0000000000000000000000000000000000120f46","amountIn":"100000000","why":"forced off policy demo"}'
```
Expect: `forced swap index N: refused (...)` and exit code 0 or 2. The key is still retired. Look: the reveal at `/transaction/<revealTx>`, no balance change.

## 13. Audit topic

Open `https://hashscan.io/testnet/topic/<AUDIT_TOPIC_ID>`.

Expect: one message per finished action, each with the agent's reason. Raw JSON: `curl "$MIRROR_URL/api/v1/topics/$AUDIT_TOPIC_ID/messages"` (messages are base64).

## 14. Gateway

Needs a Sepolia ENS name and an `OffchainResolver`, see `names/README.md` steps 1 to 6. Set in `.env`: `GATEWAY_SIGNER_KEY`, `RESOLVER_ADDRESS`, `ENS_NAME`, `SEPOLIA_RPC_URL`, `PORT`. The gateway also reads `ACCOUNT` and `RPC_URL`.
```sh
bun run names/src/gateway.ts
```
Expect: it starts, or refuses with a missing variable. Check CORS: `curl -i -X OPTIONS https://<gateway-host>/` returns `204`. Resolve names:
```sh
bun run names/src/resolve.ts
```
Expect: one line per name with address and `key.index`. After step 10 the agent address differs. Look: the printed address at `/account/<address>`.

## 15. UI

Optional in `.env`: `VITE_RPC_URL`, `VITE_MIRROR_URL`, `VITE_SEPOLIA_RPC_URL`, `VITE_ENS_NAME`, `VITE_AUDIT_TOPIC_ID`. The app no longer takes a fixed account: create a wallet in it, or import the command line wallet through "I already have a wallet", then "Advanced: import from a file".
```sh
bun run --cwd ui dev
```
Expect: Vite prints a local URL. The page shows balances, the agent with its policy, the queue. Look: `/contract/<ACCOUNT>` to cross check.

## If it fails

- Reveal withheld by the relay: the client retries every 3 seconds. Wait, or retry the command.
- SaucerSwap call fails (never proven from a contract): fall back to a small constant price pool of our own and a plain ERC-20.
- `ecrecover` on one time keys: step 6 proves it in a real transaction. A revert there means check the mirror node EVM.
- Gas or faucet limit (100 HBAR per address per day): send more HBAR to the fee wallet address from another Hedera account, or follow the 100 HBAR cuts in step 0.
- Relay rate limits (about 100 `eth_call` per address per minute): slow polling, pause the UI, retry.
- ENS subname does not inherit the resolver: register `owner` and each agent as real subnames.
- Same seed used from two stores: use one store per seed.
- Deploy says `SEED_PATH already contains signer data`: use a fresh path.
- Commit storage fills: out of scope for the MVP.
