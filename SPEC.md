# qsafewallet: MVP spec

Status: draft for build. Date: 2026-12-06. Event: ETHGlobal Agentic Markets. Target prizes: Hedera "Smartest DeFi Agent" and ENS "Best Integration of AI Agents with ENSv2".

This is the cut down build. The full design is `../finalized_idea/rotating-key-wallet/SPEC.md`, called "the full draft" below. Anything not written here is out of the MVP. Research behind the choices is in `research_notes/Rotating key wallet MVP feasibility/` and `reports/Rotating key wallet MVP feasibility.md`.

## 1. What it is

qsafewallet is a quantum safe wallet for AI agents: a smart contract account on Hedera testnet that holds funds for one owner and lets AI agents trade them. Every signer key is a secp256k1 key that signs exactly once. The account stores only the address of each signer's current key, which is a hash of a public key that has never been published. Every action takes two transactions:

1. **Commit.** A hash of the signed action. It shows no key, no signature and no trade.
2. **Reveal.** After a short wait, the signed action. The account checks the signer, retires the key, installs the address of the next key, checks the agent's policy and executes.

An agent can only swap, only between the two tokens in its policy, inside a limit per action and a limit per day. A swap over the limit per action waits for the owner. A refused action still retires its key.

The wallet and each of its signers has an ENS name that always resolves to the current key address, so apps never change when a key rotates.

## 2. Scope

### In

| Part | What |
|---|---|
| `RotatingAccount` contract | Commit, reveal, key rotation, agent policy, pending approval. Six action types |
| Exchange | The SaucerSwap V1 router on testnet, called directly by the account and pinned at deployment |
| Core library (TypeScript) | Key derivation, action encoding, digest, commit hash, the commit then reveal client. Runs in Bun and in the browser |
| Agent | One process per agent. A language model decides from live prices and acts through one tool |
| Names | ENS names for the wallet, the owner and every agent, resolving live to the current key address (section 8) |
| Wallet UI | A web app for the owner, modelled on Safe, hosted at a public link (section 9) |
| CLI | Deploy, funding, status, owner actions, audit topic, the replay attack |
| Audit | One Hedera Consensus Service message per finished agent action |
| Tests | 18 Foundry tests of the contract in two suites, including the attack cases of section 11, a local Anvil end to end script and a keyless testnet preflight |

### Out, and why

| Cut from the full draft | Reason |
|---|---|
| Simulated chain, TypeScript account model, vector files | The contract is the only place a rule lives. Foundry tests replace the simulation |
| `relay` service, SQLite, status API | Each signer submits its own two transactions with a fee payer key |
| Exchange adapter contract | An HTS `approve` costs about 705,000 gas. An adapter adds a second one to every token sale |
| Tauri desktop build, `sim` and `real` adapter pairs | The web UI is enough, and nothing is simulated |
| `SetPolicy`, `Cancel`, `SetWait` actions | A wrong policy is fixed by removing the agent and adding a new one |
| Agent transfers and the recipient list | Agents only swap, and a swap always pays the account |
| Dropping a signed action | Unsafe as written in the full draft (section 6) |
| Hedera Agent Kit, rule based deciders | The prize asks for an agent that decides, and does not require the kit |

### Anti-goals

- A policy check that lives only in the agent.
- A reveal that can revert after the signer check has passed. That would publish a key and leave it in control.
- A real unsigned action sent to any outside service before its commit.

## 3. Positioning and claims

The headline is **quantum safe**. That is the product's goal and the word the pitch, the README and the UI use.

How it is quantum safe, in the words to use:

- Every key signs once.
- A key is hidden behind a hash until it is used, and retired by the transaction that reveals it.
- No key whose public key is on the ledger controls the account.
- The commit stops a race against a key seen in flight.
- Hedera has no public mempool.

Two phrases to avoid, because the code contradicts them on sight: "post-quantum signatures" (the signatures are ECDSA) and "first ever" (the commit then reveal pattern is Fawkescoin's). The accurate novelty line is: we found no smart account that combines one time ECDSA keys per action with a binding commit, wait and reveal, none on Hedera, and none with agent policies.

The README cites prior art: Riva Labs (rotating ECDSA owners, no commit), Finlow-Bates, Jakobsson and Siadati, arXiv 2605.06853 (commit, reveal and rotate with hash preimages), ethresear.ch thread 4042, Fawkescoin. It also names the keys outside the design in one line: Hedera's node signatures, the admin keys of any token held, the exchange, the fee payer and the name gateway.

## 4. The contract

### 4.1 State

| Field | Type | Meaning |
|---|---|---|
| `wait` | `uint64` | Seconds a commit must age. Set in the constructor. No setter |
| `router`, `whbar` | `address` | The exchange router and the wrapped HBAR token used in swap paths. Set in the constructor. No setter |
| `signers[id]` | `{ address key, uint64 index, bool active, bool everExisted }` | `key` is the address of the signer's current, unused key. Id 0 is the owner |
| `commits[c]` | `uint64` | `block.timestamp` of the first commit of `c`. Zero means none |
| `policy[id]` | `Rule[2]` | For agents only (section 4.3) |
| `spent[id][token]` | `{ uint256 amount, uint64 windowStart }` | An agent's running total per token |
| `pending[pendingId]` | `{ uint32 signerId, uint64 createdAt, bytes actionData }` | Swaps waiting for the owner |
| `nextPendingId` | `uint64` | Starts at 1 |
| `retired` | `uint64` | Total keys retired, all signers |
| `agentIds` | `uint32[]` | Every agent id ever added |

HBAR is the zero address wherever a token address is expected. Amounts are in base units. HBAR amounts inside the contract are in tinybars (8 decimals).

### 4.2 Actions

`actionType` is a `uint8`. Numbers match the full draft. `actionData` is `abi.encode` of the fields and has a fixed length.

| Type | Name | Who | Fields | Bytes |
|---|---|---|---|---|
| 1 | `Swap` | Owner or agent | `(address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut)` | 128 |
| 2 | `Transfer` | Owner | `(address token, address to, uint256 amount)` | 96 |
| 3 | `AddAgent` | Owner | `(uint32 id, address firstKey, Rule a, Rule b)` | 256 |
| 4 | `RemoveAgent` | Owner | `(uint32 id)` | 32 |
| 6 | `Approve` | Owner | `(uint64 pendingId)` | 32 |
| 9 | `Associate` | Owner | `(address token)` | 32 |

A swap has HBAR on exactly one side and always pays its output to the account. There is no recipient field.

### 4.3 Policy

```solidity
struct Rule {
    address token;      // address(0) is HBAR
    uint256 perAction;  // most one swap may spend, in base units
    uint256 perDay;     // most the agent may spend in one window, in base units
}
```

- An agent has exactly two rules: one for HBAR and one for a token. It may swap only between those two.
- The limits of a rule apply to the token spent, which is `tokenIn`.
- A token whose limits are both zero can be received but every spend of it needs the owner.
- The owner has no policy.
- **The window.** The total in effect is `spent.amount` if `block.timestamp < windowStart + 86400`, otherwise zero. When an agent's own swap executes and the window has lapsed, `windowStart` becomes `block.timestamp` and `amount` becomes the swap's amount. Otherwise the amount is added. Nothing is written when a swap is refused, fails or goes to pending. An approved swap adds nothing.
- The daily check is written so it cannot overflow: `amount > perDay || spentInEffect > perDay - amount`.

Two stated limits of the policy. The window is fixed, so an agent can spend up to twice `perDay` across a window edge. And the agent chooses `minAmountOut`, so a thief holding an agent's seed can lose up to the daily limit of each token per day through swaps at a bad price. It cannot transfer anything out.

### 4.4 Digest, signature, commit

```
DOMAIN_TAG = keccak256("rkw/v1")
domain     = keccak256(abi.encode(bytes32 DOMAIN_TAG, uint256 chainId, address account))
digest     = keccak256(abi.encode(bytes32 domain, uint32 signerId, uint64 index, address nextKey,
                                  uint8 actionType, bytes32 salt, bytes actionData))
c          = keccak256(abi.encode(bytes32 digest, bytes signature))
```

`nextKey` is the address of the signer's key `index + 1`. `salt` is 32 random bytes, fresh for every signature. The key signs `digest` directly, with no message prefix. The signature is 65 bytes, `r ‖ s ‖ v`, with `v` of 27 or 28.

A signature is valid when its length is 65, `v` is 27 or 28, `s` is at most half the group order (`0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0`), and `ecrecover(digest, v, r, s)` is not the zero address and equals `signers[signerId].key`.

`commit(bytes32 c)`: if `commits[c]` is zero it stores `block.timestamp` and emits `Committed(c, time)`. Otherwise it does nothing and does not revert. Anyone may call it. A commit never expires.

The signature is inside `c` so that only someone who already held the signature could have made the commit. Someone who learns the key from a reveal can only make a commit that is younger. The salt is there for one case: a signed action that was committed and then abandoned. Its commit stays old enough for ever, and signing is deterministic, so without a salt an attacker who later learns the key could rebuild that action and land it with no wait. With a salt it cannot be rebuilt.

### 4.5 Reveal

```solidity
function reveal(uint32 signerId, uint64 index, address nextKey, uint8 actionType,
                bytes calldata actionData, bytes32 salt, bytes calldata signature) external;
```

Anyone may call it. The caller has no authority.

**Stage A. Reverting checks, in order.** A revert changes no state.

| Condition | Error |
|---|---|
| `gasleft()` is at least `EXEC_GAS + RESERVE_GAS` | `GasTooLow()` |
| `actionData` is at most 256 bytes | `DataTooLong()` |
| No reveal of this account is already running. A guard only: a nested reveal gets at most `EXEC_GAS` and fails `GasTooLow` first | `Reentered()` |
| `commits[c]` is not zero, with `c` rebuilt from the arguments | `CommitMissing()` |
| `block.timestamp >= commits[c] + wait` | `CommitTooYoung(readyAt)` |
| The signer exists, is active, and `index == signers[signerId].index` | `BadIndex()` |
| `nextKey` is neither the zero address nor `signers[signerId].key` | `BadNextKey()` |
| The signature is valid (section 4.4) | `BadSigner()` |

**Stage B. Rotate.** `signers[signerId].key` becomes `nextKey`, `index` and `retired` rise by one, and `KeyRetired(signerId, index, retiredKey, nextKey)` is emitted with the old index.

**Stage C. Handle.** The rest runs as one call from the account to itself with `EXEC_GAS`:

```solidity
(bool ok, ) = address(this).call{gas: EXEC_GAS}(abi.encodeCall(this.handle, (signerId, index, actionType, actionData)));
// if !ok: read at most the first 4 bytes of the return data, in assembly.
//   InsufficientFunds() => ActionRefused(..., "insufficient_funds")
//   anything else       => ActionFailed(..., "execution_failed")
```

`handle` reverts with `OnlySelf()` unless the caller is the account. Everything inside it is atomic. This one call is how the rule "a reveal never reverts after stage B" is kept: malformed data, a reverting token, a reverting or reentrant exchange and an out of gas swap all end in an event with the key retired. The return data is never copied in full, since a large blob from a hostile callee could otherwise run the reveal out of gas. `RESERVE_GAS` must exceed the gas the reveal uses outside the self call plus `EXEC_GAS / 63`.

Inside `handle`, the first failing row decides. A refusal emits `ActionRefused(signerId, index, actionType, actionData, reason)` and returns normally.

| Order | Applies to | Condition | Result if it fails |
|---|---|---|---|
| C1 | All | `actionType` is 1, 2, 3, 4, 6 or 9 | Refused, `unknown_action` |
| C2 | All | Every type but 1 comes from signer 0 | Refused, `not_owner` |
| C3 | All | The data has the exact length of section 4.2, and every address or id word fits its type. `Swap`: exactly one of `tokenIn` and `tokenOut` is HBAR, `amountIn` above zero. `Transfer`: `amount` above zero, `to` neither zero nor the account. `AddAgent`: `firstKey` not zero, exactly one of the two rule tokens is HBAR | Refused, `bad_action_data` |
| C4 | Agent swap | `tokenIn` and `tokenOut` both have a rule | Refused, `not_allowed_token` |
| C5 | Agent swap | `amountIn` is at most `perAction` | Stored as pending. Emits `ApprovalNeeded(pendingId, signerId, index, actionData, expiresAt)`. Not a refusal |
| C6 | Agent swap | The total in effect plus `amountIn` is at most `perDay` | Refused, `over_day_limit` |

C5 comes before C6 on purpose: a swap over the limit per action goes to the owner whatever the daily total is.

Owner actions:

| Type | Check | Reason if it fails | Effect |
|---|---|---|---|
| `AddAgent` | `id` is at least 1 and has never existed | `agent_exists` | Creates the signer at index 0. Emits `AgentAdded(id, firstKey)` |
| `RemoveAgent` | `id` is at least 1 and an active agent | `unknown_agent` | Sets `active = false`. Emits `AgentRemoved(id)` |
| `Approve` | The entry exists | `unknown_pending` | |
| `Approve` | `block.timestamp <= createdAt + 3600` | `approval_expired` | Deletes the entry |
| `Approve` | The agent that made it is still active | `agent_removed` | Deletes the entry |
| `Approve` | | | Deletes the entry and runs the stored swap. If the swap fails, the whole of `handle` is undone, so the entry stays and the owner may approve again |
| `Associate` | | | Calls `IHRC719(token).associate()` and requires response code 22 |

An agent id is never used twice: a reused id would restart at index 0 and sign with a key that is already public. A removed agent's own reveal reverts with `BadIndex`.

Every action that completes emits `ActionExecuted(signerId, index, actionType, actionData, result)`. For a swap, `result` is `abi.encode(uint256 received)`. For an `Approve` it is the `received` of the stored swap, and readers join it to the agent through `pendingId` and the earlier `ApprovalNeeded`.

### 4.6 Execution and the exchange

The exchange is the SaucerSwap V1 router, a Uniswap V2 style router. The account calls it directly. `path` is `[whbar, tokenOut]` or `[tokenIn, whbar]`, `to` is `address(this)`, and `deadline` is `block.timestamp`.

| Action | Steps |
|---|---|
| `Transfer` | Revert `InsufficientFunds()` if the balance is below `amount`. HBAR: send with an empty call. Token: `transfer(to, amount)` and require success |
| `Swap`, HBAR in | Revert `InsufficientFunds()` if short. Note the balance of `tokenOut`. Call `router.swapExactETHForTokens{value: amountIn}(minAmountOut, path, address(this), deadline)`. Require that the balance of `tokenOut` rose by at least `minAmountOut` |
| `Swap`, token in | Revert `InsufficientFunds()` if short. Note the HBAR balance. `approve(router, amountIn)`, then `router.swapExactTokensForETH(amountIn, minAmountOut, path, address(this), deadline)`. Require that the HBAR balance rose by at least `minAmountOut`. Set the allowance back to zero only if any is left |

- `received` is measured by the account from its own balance. The number the router returns is not trusted.
- `receive() external payable {}` must stay empty. The router pays HBAR out with 2,300 gas, so a storage write or an event there reverts the swap.
- `to` is always `address(this)`. A hand built long zero address fails for a contract that has its own EVM address.
- Every outside call requires code at the target. A failed call, a short return or a wrong return value reverts `ExecutionFailed()`, which ends as `ActionFailed`. HTS tokens pass the code check: inside the EVM they report 23 bytes of code.

Testnet values, confirmed on the mirror node on 2026-12-06. Each EVM address is fixed in `packages/core/src/networks.ts` (tokens in their long zero form), and the preflight checks it against the mirror node.

| Item | Hedera id | Note |
|---|---|---|
| SaucerSwap V1 router | `0.0.19264` | Quotes: `getAmountsOut`, a view, by `eth_call` |
| WHBAR token | `0.0.15058` | Goes in the path. 8 decimals. The WHBAR contract `0.0.15057` is never called directly |
| USDC | `0.0.5449` | 6 decimals. V1 pool with HBAR: `0.0.2661044` |
| SAUCE (fallback token) | `0.0.1183558` | 6 decimals. V1 pool with HBAR: `0.0.2656382` |

Testnet pool prices bear no relation to market prices. The HBAR to USDC pool price was about 47 times the Chainlink price when measured.

**Token association.** The account must be associated with USDC before it can receive it. A contract deployed through the JSON-RPC relay copies its automatic association setting from the account that deployed it, and a faucet created account has unlimited slots. If the mirror node shows `max_automatic_token_associations = -1` for the account, nothing more is needed. Otherwise the owner sends `Associate{USDC}` once. No HTS call sits in the constructor, because Foundry's local simulation has no HTS system contracts.

### 4.7 Constants

| Constant | Value | Note |
|---|---|---|
| Default `wait` | 10 seconds | `block.timestamp` on Hedera is the start second of the block, and blocks last about 2 seconds. The real wait lies within 2 seconds of `wait` either way |
| `MIN_WAIT`, `MAX_WAIT` | 8 and 600 seconds | The constructor reverts `InvalidConfiguration()` outside this range or for a zero owner key. `deploy` uses 10 |
| Approval lifetime | 3,600 seconds | |
| Window | 86,400 seconds | |
| `EXEC_GAS` | 3,000,000 | A token sale uses about 871,000 gas plus about 705,000 for its HTS `approve`. A sale of HBAR uses about 144,000 |
| `RESERVE_GAS` | 400,000 | See the invariant in section 4.5 |
| Gas limit sent | 150,000 for a commit, 4,000,000 for a reveal | Only gas used is charged, at 170 tinybars per gas. The cap is 15 million per transaction |

### 4.8 Interface

```solidity
error GasTooLow(); error DataTooLong(); error Reentered(); error CommitMissing();
error CommitTooYoung(uint64 readyAt); error BadIndex(); error BadNextKey(); error BadSigner();
error OnlySelf(); error InsufficientFunds();
error InvalidConfiguration(); error ExecutionFailed();   // in RotatingAccount only, not in IRotatingAccount

event Committed(bytes32 indexed c, uint64 time);
event KeyRetired(uint32 indexed signerId, uint64 index, address retiredKey, address nextKey);
event ActionExecuted(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, bytes result);
event ActionRefused(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, string reason);
event ActionFailed(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, string reason);
event ApprovalNeeded(uint64 indexed pendingId, uint32 indexed signerId, uint64 index, bytes actionData, uint64 expiresAt);
event AgentAdded(uint32 indexed id, address firstKey);
event AgentRemoved(uint32 indexed id);

constructor(address ownerFirstKey, uint64 wait_, address router_, address whbar_);
function commit(bytes32 c) external;
function reveal(uint32 signerId, uint64 index, address nextKey, uint8 actionType,
                bytes calldata actionData, bytes32 salt, bytes calldata signature) external;
function handle(uint32 signerId, uint64 index, uint8 actionType, bytes calldata actionData) external;

// views
wait(), router(), whbar(), domain(), retired(), signers(id), commits(c), policyOf(id),
spentOf(id, token), pending(pendingId), nextPendingId(), agentIds(),
digestOf(signerId, index, nextKey, actionType, salt, actionData)
```

Event order within one reveal: `KeyRetired` first, then exactly one of `ActionExecuted`, `ActionRefused`, `ActionFailed` or `ApprovalNeeded`, with `AgentAdded` or `AgentRemoved` just before `ActionExecuted`.

**Immutability.** The contract has no upgrade path and is deployed straight from an account, not through a factory. On Hedera a contract deployed through the JSON-RPC relay does not show an empty admin key: the mirror node shows a key that decodes to the contract's own id. No person can sign as that key, and the bytecode cannot be replaced. The deploy script fetches `/api/v1/contracts/{id}`, decodes `admin_key`, and fails unless it is the contract's own id.

## 5. Keys

One 32 byte seed per signer per account. Every key is derived by hashing the seed. There is no public derivation, so one broken key says nothing about another.

```
okm_i = HKDF-SHA256(ikm = seed, salt = none, info = info_i, length = 32)
```

`info_i` is 47 bytes: the ASCII text `rkw/v1` (6), `chainId` big endian (8), `account` (20), `signerId` big endian (4), the key number `i` big endian (8), a counter byte starting at zero (1). `okm_i` read as a big endian number `k` is the private key if `1 <= k < n`. Otherwise the counter rises and the derivation runs again.

The owner's key 0 must exist before the account does, so for that one key the `account` field is 20 zero bytes. Every other key uses the real account address. Because of this, the deploy command creates a fresh owner seed for every deployment and never reuses one.

A signer stores two things: its seed, and its outstanding action (section 6). The store is one small interface, `get`, `set`, `delete`, with three adapters: a file with mode 0600 for the agent and the CLI, browser storage for the UI, and memory for tests. A seed lives in one store at a time. The owner's seed starts in the CLI's file and moves to the UI when the UI imports it. The current index is always read from the chain.

## 6. The client

One function, `submit(action)`, used by the UI, the CLI and the agent.

1. **One outstanding action per signer.** No second action is signed until the first is finished.
2. **A signed action always goes to reveal.** There is no drop. The full draft let a committed action be dropped and its key reused, which lets an attacker land the dropped action later. The salt of section 4.4 closes that on chain. This rule keeps "every key signs once" true in normal operation.
3. **Record first.** The action, its salt, its signature and its state are written to the store before anything is sent.
4. **Nothing leaks before the commit.** No real unsigned action is sent to any outside service. The client proves its digest code against `digestOf` once at start, with a fixed dummy action.
5. **Commit, then check.** After `commit(c)`, the client itself reads `commits(c)` from the chain.
6. **Never reveal early.** The client waits until it has seen a block whose timestamp is at least `commits(c) + wait`, then simulates the reveal with `eth_call` and broadcasts only if it would not revert. The exposure clock starts at that simulation.
7. **Retry until finished.** The reveal is sent again every 3 seconds, as a new transaction from the fee payer, until one of the endings below. A duplicate that lands second reverts with `BadIndex` and costs gas only. On restart the client resumes from the recorded state.
8. **Alarm.** If the reveal has not landed `wait - 2` seconds after the first simulation, the client raises `reveal_stalled` and keeps retrying. The agent waits for that reveal to finish and decides nothing meanwhile. The UI shows a banner.

Endings, each of which clears the record:

| Ending | How the client sees it | Outcome |
|---|---|---|
| The signer's index has passed and `KeyRetired` for that index carries the `nextKey` the client signed | The event after `KeyRetired` | `executed`, `pending`, `refused` or `failed` |
| The index has passed with a different `nextKey` | `KeyRetired` | `superseded`. The client raises `key_compromised` and stops for good |
| The signer is no longer active | `signers(id)` | `removed`. The client stops |

Before signing, the client derives key `i` and key `i + 1` and checks that the address of key `i` equals `signers(id).key` on chain (`seed_mismatch` if not). It refuses to sign a digest whose `nextKey` is zero or equals the signing key's address.

`submit` returns `{ index, commitTx, revealTx, outcome, reason?, pendingId?, received? }`.

**Why a failed reveal is survivable.** A reveal that is shown to the network and does not land has published the signature. An attacker who derives the key must still commit a competing action after that moment and wait. So an honest reveal that lands within `wait - 2` seconds of first being shown cannot be beaten. After that it is a race. This rests on the submission path not withholding a reveal, and section 15 lists it as the main risk.

**The fee payer.** An ordinary funded ECDSA account on Hedera testnet. It sends every commit and reveal and has no authority over the account. One time keys never send a transaction and never need funds.

**Units.** The JSON-RPC relay takes and returns HBAR values with 18 decimals. The contract sees tinybars, with 8. The client converts in one place.

## 7. The agent

One Bun process per agent. Every `AGENT_TICK_SECONDS` (default 60) it runs one tick:

0. **Resume.** An outstanding action or an unwritten audit entry left by an earlier run is finished first, and that ends the tick. An agent that is not active on chain waits.
1. **Read.** From the chain: the account's balances, its own policy, its spent totals, its pending swaps that have not expired. Prices: the pool price from the router's `getAmountsOut` (the price it would trade at), sampled every tick with the last 20 samples kept, and the Chainlink HBAR/USD feed on testnet (`0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, 8 decimals). The readings carry precomputed numbers: the USDC share of the account's value at the pool price, the trade that brings it to 50 percent as `full`, `half` and `quarter` in base units, the largest pool move across the samples, and per token `perAction`, `perDay`, `spentToday` and `leftToday`.
2. **Decide.** One call to a language model. The system prompt is `agent/strategy.md`, the strategy in plain words. The input is the readings as JSON. The model answers by calling one of two tools: `swap { tokenIn, tokenOut, amountIn, why }` or `hold { why }`. The tool choice is left on automatic with a strict schema and no parallel calls, since some models reject a forced tool choice. An answer with no tool call, or a call cut off before it ends, counts as hold. The default provider is the Anthropic Messages API, with the model named in `LLM_MODEL` (default `claude-sonnet-5-5`).
3. **Act.** For a swap, the agent sets `minAmountOut` to the quote less `SLIPPAGE_BPS` (default 100) and calls `submit`. The model never sees the seed and can cause no action other than a swap.
4. **Record.** One audit entry.

The oracle price is context only and never gates a trade: the testnet pool price is about 47 times the oracle, so the strategy trades at the pool price and may only mention the gap. The oracle read must still succeed, or the tick fails and the next one retries.

An outcome of `superseded` or `removed` stops the process for good. `agent run` ticks in a loop and `agent once` runs one tick.

The agent does not filter the model's choice against the policy. The contract does that. The strategy tells the model its limits, and that a trade over the limit per action is allowed and goes to the owner.

Default strategy: a treasury rebalancer. Hold 50 percent of the account's value in USDC, trade when the share leaves the band of 40 to 60 percent, and size the trade by the pool move: `full` under 2 percent, `half` from 2 to 5, `quarter` above 5. Keep 2 HBAR for fees. Hold while a swap of its own waits for the owner, or when the daily limit is used up.

Example policy for the demo, tuned in build step 4: HBAR 5 per action and 30 per day, USDC 10 per action and 60 per day, on an account funded with 60 HBAR. The first rebalance of a fresh account is then over the limit per action and goes to the owner. A later small deposit produces a trade inside the limit.

**Enrolment.** The owner's UI shows the next free agent id. `agent enroll` takes that id from `AGENT_ID`, creates the seed and prints the address of key 0. The owner adds the agent with that id, that address and a policy. The agent starts once the chain holds its key.

**Forced action.** `agent once --force '<swap as JSON>'` finishes any outstanding action, then signs the given swap through `submit` and the agent's own store, with the tick loop stopped. `minAmountOut` is optional. The demo uses it for the off policy attack.

**Audit.** The settings `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY` and `AUDIT_TOPIC_ID` are required at startup. Before `submit` the agent stores a draft of the entry, so a restart still writes it. After an action is finished, the agent appends one JSON line to a local file (`AUDIT_LOG_PATH`, default `agent/audit-<id>.jsonl`) and submits the same line to the Hedera Consensus Service topic, using `@hiero-ledger/sdk`. Nothing about an action is published before its reveal. The entry stays under 1,024 bytes, the size of one message chunk:

```ts
type AuditEntry = {
  v: 1, agentId: number, account: Address, index: string,
  action: { tokenIn: Address, tokenOut: Address, amountIn: string, minAmountOut: string },
  why: string,                                  // at most 400 characters
  inputs: { poolPrice: string, oraclePrice: string },
  outcome: "executed" | "pending" | "refused" | "failed" | "superseded" | "removed",
  reason?: string, pendingId?: string, commitTx: Hex, revealTx: Hex, time: string
}
```

A swap that goes to pending gets one entry, with its `pendingId`. The owner's later approval is on chain and is not a second entry. A hold is written to the local file only. Readers fetch the topic from the mirror node at `/api/v1/topics/{id}/messages`.

## 8. Names

One ENS name for the wallet and one subname per signer. An app resolves a name with any standard ENS library and always gets the current key address. Nothing in the app changes when a key rotates, and adding an agent on chain makes its name resolve at once.

| Name | `addr` | Text records |
|---|---|---|
| `qsafewallet.eth` | The account address | `description`, `url` (the HashScan page), `key.retired` |
| `owner.qsafewallet.eth` | The owner's current key address | `signer.id`, `key.index` |
| `agent<id>.qsafewallet.eth` | That agent's current key address. Empty once the agent is removed | `signer.id`, `key.index`, `policy`, `spent`, `description` |

How it works:

1. The name `qsafewallet.eth` is registered on Sepolia through the ENSv2 app at `sepolia.app.ens.domains`.
2. The ENS `OffchainResolver` contract (from `ensdomains/ccip-tools`) is deployed on Sepolia with the gateway's URL and signer address, and set as the name's resolver. Under ENSv2 a name with no resolver inherits the resolver of its closest ancestor, so every subname resolves through it with no registration.
3. The gateway is one HTTPS handler in TypeScript with open CORS, hosted at a public address. For each lookup it decodes `resolve(name, data)`, reads `signers(id)`, `policyOf(id)`, `spentOf(id, token)` and `retired()` from the Hedera contract through the JSON-RPC relay, and returns a signed answer (CCIP-Read, ERC-3668). It answers 404 for a `sender` other than its configured resolver. No transaction is sent when a key rotates.
4. The gateway signs the raw hash `keccak256(abi.encodePacked(hex"1900", resolver, expires, keccak256(callData), keccak256(result)))` and returns `abi.encode(result, uint64 expires, signature)`. `expires` is 30 seconds ahead, because the answer changes with every action.
5. Clients use viem 2.35 or later: `getEnsAddress` on Sepolia follows CCIP-Read by default.

Rules:

- The gateway holds no table. The label gives the signer id (`owner` is 0, `agent<id>` is that id), and existence and status come from the chain. An unknown or removed signer gets an empty answer.
- The same 20 bytes are served for coin type 60, which libraries ask for by default, and for `0x80000128`, the coin type of chain id 296.
- The UI names signers by ENS name and resolves them live. Nothing is hard coded. The agent knows itself by `AGENT_ID` and does not resolve names.
- The gateway's signer is an ordinary key, kept out of the repository. It can forge answers for the name and can move no funds. An app that needs certainty reads the Hedera contract itself.
- A name gives the address to look up and display. A one time key signs nothing off chain, so an app cannot check a signed message against it.

Stretch: when the owner adds an agent, also register `agent<id>` as a real ENSv2 subname with the same resolver, so the fleet shows as a registered subtree.

## 9. The wallet UI

A web app: Vite, React, TypeScript. It has no backend. It reads the chain through viem and the mirror node, resolves names through ENS, and writes through `submit` from the core library. It is hosted as static files at a public link, which the ENS prize requires.

The visual and interaction reference is Safe{Wallet} (safe.global): the same dark theme, the same layout, the same transaction experience. It is a reference only. The product carries its own name and uses no Safe name, logo or copied asset.

| Safe | Here |
|---|---|
| Sidebar: account header, network chip, navigation | The same. The wallet's ENS name and address with a HashScan link, a `Hedera testnet` chip, a `Quantum safe` badge. Navigation: Home, Assets, Transactions, Agents, Settings |
| Home dashboard | Total value, assets, a pending approvals widget, and two counters: the owner's key number and keys retired |
| Assets | HBAR and USDC balances with Send |
| Transactions, Queue | Swaps waiting for the owner, each with Approve and the time left. Actions in flight |
| Transactions, History | Every finished action, newest first, with a chip: Executed, Refused, Failed or Waiting. An open row shows the signer by name, the key number retired, the next key's address, links to the commit and reveal transactions, and the agent's `why` from the audit topic |
| Transaction status steps (created, confirmations, executed) | Signed, Committed with a countdown of the wait, Revealed |
| Owners and spending limits | Agents: one card per agent with its ENS name, its key number, its two rules, spent today against the daily limit as a bar, and Remove |
| New transaction flow with a review step | Send (the owner's `Transfer`), Add agent, Remove agent, Approve. The review step shows the exact action that will be signed |

Behaviour:

- The screen counts keys from 1 and shows `Key {index + 1}`.
- The owner cannot start a second action while one is outstanding.
- `reveal_stalled` and `key_compromised` show as a banner that stays until cleared. A `superseded` action shows under the `key_compromised` banner.
- A refusal reads `Refused: <reason>. Nothing moved.` A replayed key reads `That key is retired. Nothing moved.`
- The chain is polled every 5 seconds. Event logs come from the mirror node.
- On first run the UI imports the owner's seed and a fee payer key and keeps them in browser storage. This is a demonstration build for testnet only, and the Settings page says so.

## 10. Repository and configuration

```
quantum-wallet/
  SPEC.md
  contracts/        RotatingAccount.sol, IRotatingAccount.sol, test/
  packages/core/    keys, action, client (submit), store, chain, abi, networks
  agent/            tick, decide, prices, audit, strategy.md
  names/            the ENS resolver contracts, its deploy script and the gateway of section 8
  cli/              deploy, fund, status, owner <action>, topic create, attack replay
  ui/               the wallet
```

One Bun workspace. Contracts are built and tested with Foundry: solc 0.8.24, via IR, EVM target `shanghai`. Libraries: `viem` (it ships a `hederaTestnet` chain, id 296), `@noble/curves`, `@noble/hashes`, `@hiero-ledger/sdk`. Build caches stay off the system disk and out of `/tmp`.

CLI: `deploy` needs a fresh `SEED_PATH`, creates the owner seed, deploys, and runs the admin key and association checks. `fund <tinybars>` sends HBAR from the fee payer to the account. `status` prints balances, signers and pending swaps with their `pendingId`. `owner send | swap | associate | add-agent | remove-agent | approve` each run one owner action through `submit`. `attack replay` reads the input of the newest landed reveal from the mirror node, simulates it, and resends it from the fee payer only if the simulation reverts. It needs no signer key.

| Setting | Used by | Meaning |
|---|---|---|
| `RPC_URL`, `MIRROR_URL` | All | JSON-RPC relay and mirror node of Hedera testnet |
| `ACCOUNT` | All | The deployed account |
| `FEE_PAYER_KEY` | Agent, CLI | Pays for transactions. The UI keeps its own in browser storage |
| `SEED_PATH` | Agent, CLI | The signer's store file |
| `AGENT_ID`, `AGENT_TICK_SECONDS`, `SLIPPAGE_BPS` | Agent | |
| `LLM_API_KEY`, `LLM_MODEL` | Agent | The decider |
| `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY`, `AUDIT_TOPIC_ID` | Agent, CLI | For the audit topic. Required by the agent |
| `AUDIT_LOG_PATH` | Agent | The local audit file |
| `ENS_NAME`, `SEPOLIA_RPC_URL` | UI, gateway | The wallet's name and where to resolve it. The gateway needs only the name |
| `GATEWAY_SIGNER_KEY`, `RESOLVER_ADDRESS`, `PORT` | Gateway | Signs name answers, the only `sender` served, the listen port |

## 11. Tests

Foundry, 18 tests in two suites, `RotatingAccount.t.sol` (13) and `RotatingAccountEdge.t.sol` (5), against the real contract with a mock router, a mock token and a hostile callee. Keys are made with `vm.sign`, time moves with `vm.warp`. Negative tests come first: each must fail if the forbidden effect happens.

| Test | Pass conditions |
|---|---|
| `retired_key_replay` | A landed reveal submitted again reverts with `BadIndex`. Index, balances and `retired` unchanged |
| `reveal_without_commit` | Reverts with `CommitMissing` |
| `early_reveal` | One second before `commitTime + wait` reverts with `CommitTooYoung`. After the warp the same reveal lands |
| `late_attacker_commit` | The signer commits A. The attacker, holding that index's private key, signs B with its own next key, commits, and reveals at once: `CommitTooYoung`. A lands. After the wait the attacker reveals B: `BadIndex`. The current key is the honest one |
| `abandoned_commit_needs_salt` | A committed action A is abandoned. The attacker, holding the key but not A's salt, cannot produce a reveal that matches A's commit |
| `refused_action_rotates` | An agent swap into a token with no rule: `KeyRetired` then `ActionRefused` with `not_allowed_token`, index up by one, balances unchanged |
| `over_action_limit_needs_owner` | `ApprovalNeeded`, balances unchanged. After `Approve` the swap executes and the agent's `spent` is unchanged. With 3,601 seconds elapsed: `approval_expired`. With the agent removed: `agent_removed`. With a failing swap: `ActionFailed` and the entry stays |
| `over_day_limit` | Swaps execute up to the limit. The next is refused with `over_day_limit` and still retires its key. After 86,400 seconds a swap executes |
| `agent_cannot_act_as_owner` | An agent's `Transfer`, `AddAgent`, `Approve` and `Associate` are each refused with `not_owner` |
| `foreign_key_cannot_move_funds` | A `Transfer` signed by a foreign key as signer 0 reverts with `BadSigner`. A direct call to `handle` reverts with `OnlySelf` |
| `stage_a_reverts` | `GasTooLow`, `DataTooLong`, `BadNextKey`, and `BadIndex` for a removed agent. A high `s`, a `v` of 0 and a length of 64 each revert with `BadSigner` |
| `never_reverts_after_rotation` | Malformed data, a reverting router, a reentrant router, a router that returns a huge revert blob, and a swap that runs out of gas each end in `ActionFailed` or `ActionRefused` with the key retired |
| `refusal_reasons` | `agent_exists`, `unknown_agent`, `unknown_pending`, `insufficient_funds`, `bad_action_data` each arise where section 4.5 says |
| Edge: `huge_return_data_is_not_copied` | A 600 KB revert blob ends in `ActionFailed` and the reveal stays under 1,300,000 gas |
| Edge: `nested_reveal_cannot_land` | A router that reveals inside the owner's swap gets `GasTooLow`. The inner reveal lands alone afterwards |
| Edge: `out_of_gas_inside_handle`, `low_gas_caller_reverts_before_rotation`, `insufficient_funds_reason_is_decoded` | `ActionFailed` with the swap undone. `GasTooLow` with nothing changed, then the same reveal lands. `ActionRefused` with `insufficient_funds`, not `ActionFailed` |

`cli/test/e2e.local.ts` runs the contract, the core library and the client on a local Anvil node: owner and agent actions, an approval, a refusal and a raw resend of a landed reveal, checking keys against `deriveKey` after each step. `cli/test/preflight.testnet.ts` makes read only checks against live testnet with no key: chain id, code at each address, the router quote both ways, the Chainlink feed, the addresses on the mirror node, and a simulated deployment.

## 12. Demo

A video of five minutes or less, all on Hedera testnet, plus the live UI link. Nothing is simulated. Waits are real and are cut in the edit.

| Step | Presenter does | Screen shows |
|---|---|---|
| 1 | Opens the wallet by its ENS name | Balances, one agent with its name and policy, the owner's key number, keys retired |
| 2 | Lets the agent tick on the fresh account | The terminal prints the readings and the model's decision with its reason. The trade is over the limit per action, so it sits in the Queue. The owner presses Approve and the UI steps through Signed, Committed, Revealed. It executes. The agent's spent total is unchanged |
| 3 | Deposits a few HBAR | The agent rebalances by itself, inside its limit. On HashScan the commit carries one hash and the reveal carries the action. The agent moved to its next key |
| 4 | Resolves the agent's ENS name before and after step 3 | The name returns a different key address each time. No app changed |
| 5 | Runs `attack replay`, then the forced off policy swap | The replay reverts with `BadIndex` and no number changes. A swap into a token with no rule, signed with the agent's own seed, is refused and still retires its key |
| 6 | Opens the audit topic on HashScan | One entry per action, each with the agent's reason |

## 13. Build order

| Step | Delivers | Done when |
|---|---|---|
| 1 | The contract and its tests | Every test of section 11 passes |
| 2 | The core library, the CLI | The account is on testnet and an owner `Transfer` lands with its key rotated. Gas, the admin key and `block.timestamp` are measured |
| 3 | Swaps on testnet | The owner swaps HBAR to USDC and back through the account. Association and swap gas are measured |
| 4 | The agent and the audit topic | One swap decided by the model lands, and its entry is on the topic |
| 5 | Names | The wallet, owner and agent names resolve on Sepolia, and an agent's name returns a new address after it acts |
| 6 | The wallet UI, hosted | The demo of section 12 runs from the public link |

Steps 1 to 4 meet the Hedera prize's requirements once a README and a video exist. Steps 5 and 6 add the ENS prize. Steps 5 and 6 can start as soon as step 1 has fixed the contract interface, and run beside steps 2 to 4. The UI is built by Opus 5.5. The contract moves money and checks signatures, so its whole diff is read in review.

The README covers setup, architecture and how the agent decides, and points at `agent/strategy.md`. The event asks that spec files and planning artifacts be in the repository when a spec driven workflow is used, so this file and the full draft go in.

## 14. Open decisions for the owner

1. **The token pair.** This spec uses HBAR and USDC, with SAUCE as the fallback.
2. **Approved swaps and the daily total.** Here an approved swap does not count against the agent's daily limit. Counting it would make the limit a true ceiling.
3. **The product name** shown in the UI and the ENS name to register.
4. **Disclosure.** The event asks for tool use to be disclosed in the submission. The team's rule forbids such attribution in commits. The two do not conflict, but the wording of the submission form is the owner's call.

## 15. Risks and unknowns

| Risk | Status | Handling |
|---|---|---|
| A reveal is withheld past the wait by the JSON-RPC relay operator or the receiving node | Inherent in every commit then reveal scheme | Retry every 3 seconds, alarm, state it in the README. A second submission path is a later step |
| No contract has been seen calling SaucerSwap. Section 4.6 comes from the router source and traces of calls by ordinary accounts | Checked by the preflight: HTS token addresses report 23 bytes of code inside the EVM, the router quote works, the Chainlink feed answers. A real swap from the account is unproven until step 3 | If it fails: a small constant price pool contract of our own with a plain ERC-20 token |
| `ecrecover` for keys that are not Hedera accounts | Confirmed on the mirror node's EVM only | Step 2 proves it in a real transaction |
| A token sale costs about 2.7 HBAR in gas. The faucet gives 100 HBAR per address per day | Confirmed | Fund two or three addresses before the demo |
| The public relay's rate limits are not published. The relay's default is 100 `eth_call` per address per minute | Unknown | The UI polls every 5 seconds with few reads |
| Commits are never deleted, so anyone can fill storage | Hedera's storage cap per contract is unknown | Out of the MVP. Named in the README |
| That the ENSv2 Universal Resolver passes a full subname to the parent's resolver is inferred from the docs, not quoted. The call that sets a custom resolver on an ENSv2 name was not read | Unproven until step 5 | Set the resolver in the ENS app. If subnames do not inherit, register `owner` and each agent as real subnames |
| The ENS prize may read unregistered subnames as too thin | Judgement | The stretch item of section 8 |
| One seed used from two stores at once | Bounded by the salt: at worst one of the two signed actions lands | One store per seed (section 5) |
