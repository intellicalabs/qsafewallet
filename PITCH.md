# qsafewallet: pitch and video script

Working name: qsafewallet. Headline word: quantum safe. Items marked `[fill after testnet run]` need real values from a testnet run before submission.

## 1. Tagline and description

**Tagline:** qsafewallet, the quantum safe wallet where every key signs once, so an AI agent never holds a key worth stealing.

**Description (60 words):**

qsafewallet is a quantum safe wallet on Hedera testnet for AI agents. Every signer key signs exactly once, hidden behind a hash until used, then retired by that transaction. Agents may only swap two tokens inside per action and daily limits. Bigger trades wait for the owner. Each decision is logged on Hedera Consensus Service. ENS names track every key.

## 2. Short description (280 characters)

qsafewallet: a quantum safe wallet for AI agents on Hedera. Every key signs once, then is retired. Agents swap only inside policy limits, big trades wait for the owner, each decision lands on HCS, and ENS names always resolve to the current key. Live on Hedera testnet.

## 3. How it is made

The core is `RotatingAccount`, a Solidity smart contract account on Hedera testnet, built and tested with Foundry, including attack cases. Each signer key is a secp256k1 key used once. The account stores only the address of the next key, a hash of a public key never published. Every action is two transactions: a commit of one hash, then after a short wait a reveal that retires the key, installs the next one, checks the agent policy and executes. Swaps go straight to the SaucerSwap V1 router. The TypeScript core library (`viem`, `@noble/curves`, `@noble/hashes`) derives keys and runs commit then reveal in Bun and in the browser. Each agent is one Bun process: it reads pool prices from the router and the Chainlink HBAR/USD feed, then makes one language model call (Anthropic Messages API) with a plain words strategy in `agent/strategy.md`. The model can only answer `swap` or `hold`. Every finished action is one message on a Hedera Consensus Service topic, sent with `@hiero-ledger/sdk`. Names run on ENSv2 on Sepolia: an `OffchainResolver` and a small TypeScript gateway that reads the Hedera contract and answers by CCIP-Read, so a rotation needs no ENS transaction. The wallet UI is a static Vite app.

## 4. Video script (4 minutes 30 seconds at most)

All on Hedera testnet. Waits are real and are cut in the edit. Commands are from `DEMO.md`.

| Time | On screen | Say |
|---|---|---|
| 0:00 to 0:20 | Title card, then a crossed out key icon | "AI agents need keys to trade. A key that signs again and again is a key that can be stolen, and one day broken. Give an agent a normal wallet and one leaked key empties it. We built qsafewallet, a quantum safe wallet where every key signs exactly once." |
| 0:20 to 0:50 | Diagram from the README: commit, wait, reveal | "Every action is two transactions. First a commit, one hash that shows no key, no signature and no trade. After a short wait, the reveal. The account checks the signer, retires that key, installs the next one, checks the agent's policy and executes. No key whose public key is on the ledger controls the account." |
| 0:50 to 1:20 | Wallet UI opened by its ENS name `[fill after testnet run]` | "This is the wallet, opened by its ENS name. Balances, one agent with its own name and policy: HBAR, 5 per action and 30 per day, USDC, 10 per action and 60 per day. The owner is on key number zero, and no keys are retired yet." |
| 1:20 to 2:00 | Terminal: `SEED_PATH=.secrets/agent1.json bun run agent/src/index.ts once`, the readings and the model's reason | "The agent reads the pool price and the Chainlink HBAR/USD feed, then asks a language model. Here is its reason: the USDC share is below the band, so it wants to rebalance. The trade is over the limit per action, so the contract parks it as pending." |
| 2:00 to 2:30 | UI Queue, Approve pressed, Signed, Committed, Revealed. Terminal: `bun run cli/src/index.ts owner approve <pendingId>` | "The owner stays in control. I press Approve. The UI steps through Signed, Committed, Revealed, and the swap executes. The agent's daily spent total does not change." |
| 2:30 to 3:00 | Deposit of a few HBAR, second `agent once`, HashScan commit and reveal pages | "Now I deposit a few HBAR. The agent rebalances by itself, inside its limit. On HashScan the commit carries one hash. The reveal carries the action. The agent has moved to its next key." |
| 3:00 to 3:25 | `bun run names/src/resolve.ts` before and after, two address lines | "Here is the agent's ENS name before and after that trade. A different key address each time. The gateway reads the chain, so no app changed and no ENS transaction was sent." |
| 3:25 to 3:55 | `bun run cli/src/index.ts attack replay`, then the forced swap with `once --force` | "Now the attacks. We replay an old reveal: it reverts with BadIndex `[fill after testnet run]`, because that key is retired. Then a forced swap into SAUCE, a token with no rule. The contract refuses it, and still retires the key. A refused action still costs the attacker the key." |
| 3:55 to 4:15 | HashScan audit topic `0.0.11764423` | "Every finished action is one Hedera Consensus Service message with the agent's reason, so the decision trail is public and ordered." |
| 4:15 to 4:30 | Deployed addresses table | "What is real: the contract, the swaps, the audit topic and the ENS name are live on Hedera testnet and Sepolia. Account `0.0.11764413`, live UI `[fill after testnet run]`. The signatures are ECDSA, so our claim is narrow: no key is reused. qsafewallet." |

## 5. Why it qualifies

### Hedera: Smartest DeFi Agent

Requirement: "An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet, such as a trade, order, deposit, repayment or vote."
- The agent calls a language model each tick and acts through `swap`. The swap runs through the SaucerSwap V1 router from the account. Tx hash `[fill after testnet run]`.

Requirement: "Public GitHub repo with a README covering setup, architecture and how the agent makes its decisions."
- `README.md` has Setup and run, Architecture and How the agent decides. `agent/strategy.md` is the decision rule in plain words.

Requirement: "Demo video of five minutes or less showing the agent making a decision and acting on it."
- Section 4 runs 4:30 and shows the model's reason, then the executed swap.

Extra points:
- "Reacts to live data such as oracle prices, news or onchain events": each tick reads the router quote (last 20 samples) and the Chainlink HBAR/USD feed. Trade size shrinks when the pool price moves more than 2 and 5 percent.
- "Guardrails like spending limits or human approval for large moves": the contract enforces the token pair, a limit per action and per day, and parks larger swaps for owner approval. The model cannot override it.
- "Useful decision audit trail on HCS": one message per finished action with the reason, the pool and oracle prices, the outcome and both transaction hashes.
- "Multiple agents coordinating or competing": the contract holds many agents, each with its own key chain, policy and ENS name, and one process per agent id. The demo runs one agent. Say so, do not claim a fleet on screen.
- Not claimed: x402 payment for data, ERC-8004 or HCS-14 identity.

### ENS: Best Integration of AI Agents with ENSv2

Requirement: "It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on."
- An agent's key changes after every action. Its ENS name is the one stable handle: it always resolves to the current key address, with `policy` and `spent` text records.

Requirement: "Your agents' names must be registered on Sepolia or Mainnet and resolve."
- The name `qsafewallet.eth` is registered on Sepolia in the ENSv2 app, with an `OffchainResolver`. `owner.qsafewallet.eth` and `agent<id>.qsafewallet.eth` resolve through it. Name `[fill after testnet run]`. Mainnet is not used.

Requirement: "Demo must be functional (no hard-coded values)."
- The UI and the agent resolve names live. The gateway keeps no table and reads signers and policy from the Hedera contract on every lookup.

Requirement: "Submit with a link to a working live demo, as a video alone won't qualify."
- The wallet UI is static files at a public link `[fill after testnet run]`.

Stretch, only if built: register each agent as a real ENSv2 subname. Not claimed for now.

## 6. Likely judge questions

**1. Why not post quantum signatures today?**
Hedera accounts and the EVM only verify ECDSA, so a contract cannot check a post quantum signature at a sane gas cost today. qsafewallet instead makes sure no public key is ever on the ledger before its one use is spent, which is a narrow claim, not a new signature scheme.

**2. What stops a relay from withholding a reveal?**
Nothing fully. A relay or node that holds back a reveal past the wait is a risk in every commit then reveal scheme. The client retries every 3 seconds and raises an alarm, and a second submission path is a named later step. A relay can delay a reveal but cannot change it, because the commit binds the signed action.

**3. Is this really quantum safe if the signatures are ECDSA?**
Our claim is about exposure: a key is hidden behind a hash until used and retired by the same transaction, and Hedera has no public mempool, so an attacker has no window to break a key and race it. It is not safe against Hedera's own node keys, a token's admin key, the exchange, the fee payer or the name gateway, which the README lists.

**4. What stops a stolen agent seed from draining the wallet?**
The agent cannot transfer anything out. It can only swap the two tokens in its policy, inside the limits per action and per day, and the owner can remove it. A thief can still force bad price swaps: up to the daily limit of each token per day, because the agent chooses `minAmountOut`.

**5. Is this a first, and does it run on mainnet?**
No claim of a first: the commit then reveal pattern is Fawkescoin's, and the README cites Riva Labs, Finlow-Bates, Jakobsson and Siadati, and arXiv 2605.06853. We found no smart account that combines one time ECDSA keys per action with a binding commit, wait and reveal, none on Hedera and none with agent policies. It is a testnet build only: the UI keeps seeds in browser storage and testnet pool prices bear no relation to market prices.
