# qsafewallet: a quantum safe wallet for AI agents on Hedera

qsafewallet was built for ETHGlobal Agentic Markets. Target prizes: Hedera "Smartest DeFi Agent" and ENS "Best Integration of AI Agents with ENSv2".

## What it is

- A smart contract account on Hedera testnet that holds funds for one owner and lets AI agents trade them.
- Every signer key is a secp256k1 key that signs exactly once.
- The account stores only the address of each signer's current key, a hash of a public key that has never been published.
- An agent can only swap, only between the two tokens in its policy, inside a limit per action and a limit per day.
- The wallet and each of its signers has an ENS name that always resolves to the current key address.

How it is quantum safe:

- Every key signs once.
- A key is hidden behind a hash until it is used, and retired by the transaction that reveals it.
- No key whose public key is on the ledger controls the account.
- The commit stops a race against a key seen in flight.
- Hedera has no public mempool.

The signatures are ECDSA. The novelty claim is narrow: we found no smart account that combines one time ECDSA keys per action with a binding commit, wait and reveal, none on Hedera, and none with agent policies.

## How it works

Every action takes two transactions.

1. **Commit.** A hash of the signed action. It shows no key, no signature and no trade.
2. **Reveal.** After a short wait, the signed action. The account checks the signer, retires the key, installs the address of the next key, checks the agent's policy and executes.

```
signer            chain
  |  commit(c)      |   c = hash(digest, signature). Shows nothing.
  |---------------->|
  |   wait (10 s)   |
  |  reveal(...)    |   key revealed, key retired, next key installed,
  |---------------->|   policy checked, action executed
```

- A refused action still retires its key.
- A swap over the limit per action waits for the owner, who approves it with an owner action.
- Anyone may call `commit` or `reveal`. The caller has no authority.
- After the retiring step, a reveal never reverts. Bad data, a hostile exchange or a failing token end in an event with the key retired.

## Architecture

| Part | What |
|---|---|
| `RotatingAccount` contract | Commit, reveal, key rotation, agent policy, pending approval. Six action types: Swap, Transfer, AddAgent, RemoveAgent, Approve, Associate |
| Exchange | The SaucerSwap V1 router on testnet, called directly by the account and pinned at deployment |
| Core library (TypeScript) | Key derivation, action encoding, digest, commit hash, the commit then reveal client. Runs in Bun and in the browser |
| Agent | One process per agent. A language model decides from live prices and acts through one tool |
| Names | ENS names for the wallet, the owner and every agent, resolving live to the current key address |
| Wallet UI | A web app for the owner, hosted as static files at a public link |
| CLI | Deploy, owner actions, audit topic, the replay attack |
| Audit | One Hedera Consensus Service message per finished agent action |
| Tests | Foundry tests of the contract, including the attack cases |

Repository layout:

```
quantum-wallet/
  SPEC.md
  contracts/        RotatingAccount.sol, test/, script/
  packages/core/    keys, action, client (submit), store, abi, networks
  agent/            tick, decide, prices, audit, strategy.md
  names/            the ENS resolver and gateway
  cli/              deploy, owner <action>, topic create, attack replay
  ui/               the wallet
```

One Bun workspace. Contracts are built and tested with Foundry. Libraries: `viem`, `@noble/curves`, `@noble/hashes`, `@hiero-ledger/sdk`.

## How the agent decides

One Bun process per agent. Every `AGENT_TICK_SECONDS` (default 60) it runs one tick:

1. **Read.** Balances, its own policy and spent totals from the chain. Pool price from the router's `getAmountsOut`, with the last 20 samples kept, and the Chainlink HBAR/USD feed as outside context.
2. **Decide.** One call to a language model. The system prompt is [`agent/strategy.md`](agent/strategy.md), the strategy in plain words. The model answers by calling `swap` or `hold`. No tool call counts as hold.
3. **Act.** For a swap, `minAmountOut` is the quote less `SLIPPAGE_BPS` (default 100). The agent calls `submit`. The model never sees the seed and can cause no action other than a swap.
4. **Record.** One audit entry on the Hedera Consensus Service topic, and the same line in a local file.

The agent does not filter the model's choice against the policy. The contract does that. Default strategy: a treasury rebalancer that holds a target share of the account's value in USDC.

## Names

One ENS name for the wallet and one subname per signer. An app resolves a name with any standard ENS library and gets the current key address. Nothing changes in the app when a key rotates.

| Name | `addr` |
|---|---|
| `qsafewallet.eth` | The account address |
| `owner.qsafewallet.eth` | The owner's current key address |
| `agent<id>.qsafewallet.eth` | That agent's current key address. Empty once the agent is removed |

- The name `qsafewallet.eth` is registered on Sepolia through the ENSv2 app. The ENS `OffchainResolver` is deployed on Sepolia and set as its resolver, so subnames resolve through it.
- The gateway is one HTTPS handler. For each lookup it reads the Hedera contract through the JSON-RPC relay and returns a signed answer (CCIP-Read, ERC-3668). No transaction is sent when a key rotates.
- The gateway's signer is an ordinary key kept out of the repository. It can forge answers for the name and can move no funds. An app that needs certainty reads the Hedera contract itself.

## Try it

Live on Hedera testnet: https://qsafewallet.dokploy.anshudhar.dev

1. Press "Open wallet", then "Create a wallet".
2. Choose a passphrase and write down the 24 words the app shows. The words and the passphrase together restore the wallet on any device. Neither is stored.
3. Add fee credit: send at least 12 HBAR to the address shown (the Hedera faucet gives 100).
4. The app creates your wallet on chain and opens it. Add an agent, set its limits, and approve what goes over them.

"I already have a wallet" imports a wallet from its 24 words and passphrase. Nothing else is needed: the wallet address follows from the words.

## Run with Docker

```sh
make          # builds the images, starts the site and the ENS gateway, smoke tests both
make down
```

The site answers on `http://localhost:8080/`, the app on `/app/`, the ENS gateway on `/ens/`. `DOKPLOY.md` has the values for a Dokploy deployment.

## Setup and run from source

Requires Bun and Foundry. Every process reads `.env` at the repository root.

The tool assigns its own fee wallet. `bun run cli/src/index.ts fee-wallet` creates `.env` from `.env.example` (mode 0600), generates the fee payer key, and prints only the wallet's EVM address and balance. Send HBAR to that address (the faucet at `https://portal.hedera.com/faucet` accepts it), then run `bun run cli/src/index.ts fee-wallet --wait`. It waits for the balance and writes the Hedera account id. The tool also writes `ACCOUNT` (deploy) and `AUDIT_TOPIC_ID` (topic create). You supply only `LLM_API_KEY` and the plain settings. See `DEMO.md` step 0 for the HBAR budget.

```
bun install
cd contracts && forge build
forge test
forge test --match-test <name>
```

Then, in this order:

1. **Deploy.** The CLI `deploy` command creates the owner seed, deploys the account, and runs the admin key and association checks.
2. **Enroll the agent.** `agent enroll` takes the id from `AGENT_ID`, creates the seed and prints the address of key 0.
3. **Add the agent.** The owner adds the agent with that id, that address and a policy: CLI `owner add-agent`, or Add agent in the UI.
4. **Run the agent.** The agent starts once the chain holds its key. It runs one tick every `AGENT_TICK_SECONDS`.
5. **Gateway.** Run the name gateway of `names/` at a public HTTPS address.
6. **UI.** Build and host the Vite app in `ui/` as static files.

Other CLI commands: `fee-wallet [--wait]`, `owner send | swap | associate | add-agent | remove-agent | approve`, `topic create`, `attack replay`. Other agent command: `agent once --force '<swap as JSON>'`.

The spec names these commands but does not fix the exact entry file of each. Check each package for its script before running.

## Demo script

A video of five minutes or less, all on Hedera testnet, plus the live UI link. Waits are real and are cut in the edit.

| Step | Presenter does | Screen shows |
|---|---|---|
| 1 | Opens the wallet by its ENS name | Balances, one agent with its name and policy, the owner's key number, keys retired |
| 2 | Lets the agent tick on the fresh account | Readings and the model's decision with its reason. The trade is over the limit per action, so it sits in the Queue. The owner presses Approve and the UI steps through Signed, Committed, Revealed. It executes |
| 3 | Deposits a few HBAR | The agent rebalances by itself, inside its limit. On HashScan the commit carries one hash and the reveal carries the action |
| 4 | Resolves the agent's ENS name before and after step 3 | A different key address each time. No app changed |
| 5 | Runs `attack replay`, then the forced off policy swap | The replay reverts with `BadIndex`. A swap into a token with no rule is refused and still retires its key |
| 6 | Opens the audit topic on HashScan | One entry per action, each with the agent's reason |

## Deployed addresses

| Item | Value |
|---|---|
| Account (Hedera testnet) | `0x908a3861e75c88ea5390d3e14c0f08f8f17011e5`, Hedera id `0.0.11764413` ([HashScan](https://hashscan.io/testnet/contract/0.0.11764413)) |
| Audit topic | `0.0.11764423` ([HashScan](https://hashscan.io/testnet/topic/0.0.11764423)) |
| Fee wallet | `0x02879244F780bA6b416f34559d1E4d2A74275908`, Hedera id `0.0.11764390` |
| ENS name | `qsafewallet.eth` on Sepolia (ENS v2). `owner.qsafewallet.eth` and `agent1.qsafewallet.eth` resolve to the live keys through resolver `0x87E30c1181963e139A284B7045017c2bE7015707` ([register transaction](https://sepolia.etherscan.io/tx/0x4826bbaf5c168270ab3f9d09f224f4917fc7b9d054bf73f412ed909b65a743d5)) |
| Live UI | https://qsafewallet.dokploy.anshudhar.dev |

## Testnet run

Every row is a real transaction on Hedera testnet, sent on 6 December 2026. Each action used one key and retired it.

| Action | Commit | Reveal | Result |
|---|---|---|---|
| Owner adds agent 1 with limits | [`0x74c28e12…`](https://hashscan.io/testnet/transaction/0x74c28e12d44186caec5f8d05bb5b666a8b98b00154ef42f493fcb9eea1ae181c) | [`0xa585db8e…`](https://hashscan.io/testnet/transaction/0xa585db8e6117f6e4664e68a7ead94a1a39477b06c22bae52c59645d505344831) | Executed. Owner key 0 retired |
| Owner swaps 1 HBAR to USDC | [`0xc7499554…`](https://hashscan.io/testnet/transaction/0xc7499554a1f143aced6c8eb3d1fce33b4abb0f79812deeecd15634cab3b382df) | [`0xfb38fb4f…`](https://hashscan.io/testnet/transaction/0xfb38fb4fa98bcfad8f460e1d57a07adc32665623b2d4a510a61abf917e4175eb) | Executed. Received 2.351057 USDC |
| Owner sends 0.1 HBAR | [`0x1982989d…`](https://hashscan.io/testnet/transaction/0x1982989dcfd7bd07d1a074b06102a3d757e7101d2c649c963cd7e2eb717efe89) | [`0x3b2fd3ab…`](https://hashscan.io/testnet/transaction/0x3b2fd3ab7bed59407337c3b4cf871682dc5f6641bcb4d514998782304edaad81) | Executed |
| Agent 1 proposes a 2.95 HBAR rebalance, above its 0.5 HBAR limit | [`0x2cd985bc…`](https://hashscan.io/testnet/transaction/0x2cd985bcd81e2d6d7abe60ffc81fd02817bfa4db4d55eb53c0cb9af821af4884) | [`0xded92cc8…`](https://hashscan.io/testnet/transaction/0xded92cc8955c067224c85c71db8c613ba5203304c670d64c7f3ec3e08596b673) | Held for approval as pending swap 1. Agent key 0 retired. Reason written to the audit topic |
| Owner approves pending swap 1 | [`0xe75448b2…`](https://hashscan.io/testnet/transaction/0xe75448b2be9601b359ab01d185f72473aef40489c9f3e346155bf7c17de12151) | [`0x13494c8b…`](https://hashscan.io/testnet/transaction/0x13494c8bdeb03b04b65fc19989d1fdad2882483b68dd52cf08da2f4c6620708b) | Executed. Received 6.931246 USDC |
| Replay of the approve reveal by an attacker | | [`0xf16b0ce0…`](https://hashscan.io/testnet/transaction/0xf16b0ce0d2587e000a1b9ed7d68ea669528ecd00878153ebb48b7be61c225d79) | Reverted with `BadIndex`. A used signature is worthless |

Testnet dependencies named in the spec: SaucerSwap V1 router `0.0.19264`, WHBAR token `0.0.15058`, USDC `0.0.5449`, SAUCE (fallback token) `0.0.1183558`.

## Prior art

- Riva Labs: rotating ECDSA owners, no commit.
- Finlow-Bates.
- Jakobsson and Siadati.
- arXiv 2605.06853: commit, reveal and rotate with hash preimages.
- ethresear.ch thread 4042.
- Fawkescoin: the commit then reveal pattern is theirs.

## Keys outside the design

Hedera's node signatures, the admin keys of any token held, the exchange, the fee payer and the name gateway.

## Known limits

- **Withheld reveal.** A reveal withheld past the wait by the JSON-RPC relay operator or the receiving node is a risk in every commit then reveal scheme. The client retries every 3 seconds and raises an alarm. A second submission path is a later step.
- **Policy window.** The window is fixed, so an agent can spend up to twice `perDay` across a window edge.
- **Bad price swaps.** The agent chooses `minAmountOut`, so a thief holding an agent's seed can lose up to the daily limit of each token per day through swaps at a bad price. It cannot transfer anything out.
- **Approved swaps.** An approved swap does not count against the agent's daily limit.
- **Exchange path unproven.** No contract has been seen calling SaucerSwap. The account to router path is unproven until swaps run on testnet. Fallback: a small constant price pool of our own.
- **Name inheritance.** That the ENSv2 Universal Resolver passes a full subname to the parent's resolver is inferred from the docs. Fallback: register `owner` and each agent as real subnames.
- **Storage.** Commits are never deleted, so anyone can fill storage. Out of the MVP.
- **Gas cost.** Fees are charged on gas used at 169 tinybars per gas. The deploy cost 3.79 HBAR. The fee wallet must hold more than about 7.1 HBAR, because the relay refuses a reveal unless the balance covers its full gas limit.
- **Relay limits.** The public relay's rate limits are not published.
- **One store per seed.** A seed used from two stores at once is bounded by the salt: at worst one of the two signed actions lands.
- **Testnet only.** The app keeps the wallet seed and the fee wallet key derived from your 24 words in browser storage. The words and the passphrase are never stored. This is a demonstration build for testnet only. Testnet pool prices bear no relation to market prices.
- **Name display only.** A name gives the address to look up and display. A one time key signs nothing off chain, so an app cannot check a signed message against it.

The full design is in [`SPEC.md`](SPEC.md).
