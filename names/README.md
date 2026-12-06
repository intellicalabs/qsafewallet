# qsafewallet: names gateway (@rkw/names)

The qsafewallet names gateway is a CCIP-Read (ERC-3668) service that makes an ENS name on Sepolia resolve live to the key addresses held in the Hedera account contract. See SPEC.md section 8.

| Name | `addr` | Text records |
|---|---|---|
| `qsafewallet.eth` | The account address | `description`, `url`, `key.retired` |
| `owner.qsafewallet.eth` | Current key of signer 0 | `signer.id`, `key.index` |
| `agent<id>.qsafewallet.eth` | Current key of signer `<id>`. Empty once removed | `signer.id`, `key.index`, `policy`, `spent`, `description` |

The gateway holds no table. The label gives the signer id and the chain gives everything else. An unknown or removed signer gets an empty answer: the zero address for `addr(bytes32)`, empty bytes for `addr(bytes32,uint256)`, and an empty string for `text`. The same 20 bytes are served for coin type 60 and `0x80000128` (chain id 296). Other coin types get empty bytes.

`policy` is JSON: `[{"token","perAction","perDay"}, ...]` for the two rules. `spent` is JSON: `[{"token","amount","windowStart"}, ...]` per rule token, with `amount` shown as 0 once the 24 hour window has lapsed. Numbers are decimal strings.

Note: coin type 60 means "Ethereum mainnet". The wallet name serves the Hedera account address under it as a convenience. That address holds no contract on Ethereum. Send nothing there on any chain other than Hedera testnet.

## Files

- `src/gateway.ts`: the HTTP handler (`Bun.serve`), GET and POST forms, open CORS.
- `src/resolve.ts`: resolves the names on Sepolia with viem and prints each address and `key.index`.
- `test/gateway.test.ts`: calls the handler against a stubbed chain and checks the signature and answers.
- `script/deploy-resolver.ts`: deploys `contracts/OffchainResolver.sol` on Sepolia.
- `script/register-name.ts`: registers `ENS_NAME` through the ENSv2 `ETHRegistrar` (commit, wait, register).
- `script/set-resolver.ts`: sets the resolver of `ENS_NAME` in the ENSv2 `ETHRegistry`.
- `script/check-name.ts`: read only. Prints owner and resolver and resolves the wallet, `owner` and `agent1` names.
- `script/sepolia-ens.ts`: addresses, ABIs and helpers shared by the three scripts above.
- `test/e2e.local.ts`: proves gateway, resolver and CCIP-Read together on Anvil.

## Environment

| Variable | Used by | Meaning |
|---|---|---|
| `ACCOUNT` | gateway, resolve | The account contract on Hedera testnet |
| `RPC_URL` | gateway, resolve | Hedera JSON-RPC relay, for example `https://testnet.hashio.io/api` |
| `GATEWAY_SIGNER_KEY` | gateway | 32 byte hex private key that signs answers. Keep it out of the repository |
| `RESOLVER_ADDRESS` | gateway | The `OffchainResolver` on Sepolia. Requests from any other sender are refused |
| `ENS_NAME` | gateway, resolve | The wallet name, for example `qsafewallet.eth` |
| `PORT` | gateway | Listen port |
| `SEPOLIA_RPC_URL` | resolve, scripts | A Sepolia JSON-RPC endpoint. The name scripts default to `https://ethereum-sepolia-rpc.publicnode.com` |
| `SEPOLIA_DEPLOYER_KEY` | scripts | 32 byte hex key of the Sepolia wallet that owns the name and pays gas |

`resolve.ts` reads `ACCOUNT` and `RPC_URL` only when no agent ids are given on the command line.

## Setup

Steps marked **(unverified)** were taken from documentation and have not been run by this project yet. Steps marked **(dry run only)** were simulated against live Sepolia contracts on 2026-12-06 but no transaction was sent. Check each one when you do it, and remove the mark once it works.

### 1. Make the gateway signer key

```sh
bun -e 'import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"; const k = generatePrivateKey(); console.log(k, privateKeyToAccount(k).address)'
```

Put the key in `.env` as `GATEWAY_SIGNER_KEY`. Keep the address: it is the signer you give to the resolver. This key can forge answers for the name. It cannot move funds.

### 2. Register the name on Sepolia **(dry run only)**

Everything runs from the command line with one Sepolia wallet. No browser wallet is needed. Each script takes `--dry-run`, which does every read and simulates every write with `eth_call` and sends nothing. Run that first.

New `.eth` names on Sepolia go through the ENSv2 `ETHRegistrar` at `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`, which writes to the ENSv2 `ETHRegistry` at `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` (https://docs.ens.domains/learn/deployments, section "Sepolia (ENSv2)"). The ENSv1 controller there is legacy. The registration fee is paid in `MockUSDC` (`0x240b0316df57887dbbe58b586508b19e633a14aa`), not ETH. Its `mint` has no access control, and the script mints what it needs. ETH pays gas only.

1. Make or pick a Sepolia key, and fund its address with Sepolia ETH from a faucet. Print the address with `bun -e 'import { privateKeyToAccount } from "viem/accounts"; console.log(privateKeyToAccount(process.env.SEPOLIA_DEPLOYER_KEY).address)'`.
2. Check and simulate, then register:

```sh
export SEPOLIA_DEPLOYER_KEY=<0x 32 byte key> ENS_NAME=qsafewallet.eth
bun run names/script/register-name.ts --dry-run
bun run names/script/register-name.ts
```

The script checks availability, prints the fee, the ETH balance and a gas estimate, mints `MockUSDC` if short, approves the registrar, commits, waits the minimum commitment age (60 seconds, read from the contract), and registers for one year with the deployer as owner. If `RESOLVER_ADDRESS` is already set, the resolver is set in the same `register` call and step 6 can be skipped.

The commitment hash covers label, owner, secret, subregistry, resolver, duration and referrer, so the resolver cannot change between commit and register. If the run stops after the commit, run it again: it makes a new commitment.

### 3. Choose the gateway host **(unverified)**

Browsers and viem call the gateway directly, so it must be public HTTPS. A localhost URL fails for anyone else. Pick a stable host name now, because step 4 writes it into the resolver contract. Any host that runs Bun behind HTTPS works: a small VPS behind Caddy, Fly.io or Railway. A quick tunnel such as `cloudflared tunnel --url http://localhost:$PORT` gives a random name that changes on restart, so it suits a test only.

### 4. Deploy the `OffchainResolver` on Sepolia **(unverified)**

The resolver URL template is `https://<gateway-host>/{sender}/{data}.json`. With `{data}` in the URL, clients use the GET form. Without it they POST `{ "sender", "data" }` to the URL. The gateway answers both. This wire format was checked against the ERC-3668 text: `sender` is substituted as lowercase 0x hex, `data` as 0x hex, the reply is `{"data": "0x..."}` as `application/json`, and errors carry `{"message"}`. A request for any sender other than `RESOLVER_ADDRESS` gets 404, as ERC-3668 suggests for an unsupported sender.

The signed answer was checked against `OffchainResolver.sol` and `SignatureVerifier.sol` in both `ensdomains/offchain-resolver` and `ensdomains/ccip-tools`, which agree. The response is `abi.encode(bytes result, uint64 expires, bytes sig)`. The signed hash is `keccak256(abi.encodePacked(hex"1900", resolver, expires, keccak256(callData), keccak256(result)))`, where `callData` is the full `resolve(bytes name, bytes data)` call data from `OffchainLookup`, not the inner record call. The signature is 65 bytes `(r, s, v)`, which OpenZeppelin `ECDSA.recover` accepts in every version.

The repository vendors the resolver unchanged in `names/contracts/` and deploys it with its own script. Build first, then run from the repository root:

```sh
(cd names && forge build)
SEPOLIA_RPC_URL=<sepolia rpc> \
SEPOLIA_DEPLOYER_KEY=<0x 32 byte key that pays for the deploy> \
GATEWAY_URL=https://<gateway-host> \
GATEWAY_SIGNER_KEY=<key from step 1> \
bun run names/script/deploy-resolver.ts
```

| Variable | Meaning |
|---|---|
| `SEPOLIA_RPC_URL` | Sepolia JSON-RPC endpoint. The script refuses any other chain id |
| `SEPOLIA_DEPLOYER_KEY` | 32 byte hex key of a funded Sepolia wallet |
| `GATEWAY_URL` | Public HTTPS base URL of the gateway. `/{sender}/{data}.json` is appended unless the URL already holds `{sender}` |
| `GATEWAY_SIGNER_KEY` | The gateway signing key from step 1. Only its address goes on chain |

The script deploys with constructor arguments `(string url, address[] signers)` and prints the resolver address. The same contract, URL template and signer wiring are proven on Anvil by `names/test/e2e.local.ts` (see Test); the Sepolia deploy itself has not been run.

Alternative, the ccip-tools deploy page **(unverified)**: open `https://ccip-tools.pages.dev` with the Sepolia wallet and deploy `OffchainResolver` with the URL template above and the gateway signer address from step 1. The ccip-tools contract is a clone set up with `initialize(string url, address[] signers)`, called by `OffchainResolverFactory.createOffchainResolver(string url, address[] signers)` (confirmed from source; the page itself was not used).

Set `RESOLVER_ADDRESS` to the deployed address.

### 5. Start the gateway

On the host from step 3, with every variable of the Environment table set:

```sh
bun run names/src/gateway.ts
```

It refuses to start if a variable is missing. Check from outside:

```sh
curl -i -X OPTIONS https://<gateway-host>/
```

Expect `204` and `Access-Control-Allow-Origin: *`.

### 6. Set it as the name's resolver **(dry run only)**

```sh
export RESOLVER_ADDRESS=<address from step 4>
bun run names/script/set-resolver.ts --dry-run
bun run names/script/set-resolver.ts
```

It calls `setResolver(tokenId, resolver)` on the ENSv2 `ETHRegistry`, after checking that the resolver has code, reports `IExtendedResolver`, and that the deployer holds `ROLE_SET_RESOLVER` on the name (the registrar grants it at registration). ENSv2 has no NameWrapper. A name from the legacy ENSv1 contracts is reported and left alone.

Under ENSv2 a name with no resolver of its own inherits the resolver of its closest ancestor, so `owner.qsafewallet.eth` and every `agent<id>.qsafewallet.eth` resolve through this resolver with no registration. The resolver must support `IExtendedResolver` (`resolve(bytes,bytes)`, interface id `0x9061b923`, confirmed from ENSIP-10). Both resolver versions above do: their `supportsInterface` returns true for `type(IExtendedResolver).interfaceId`.

### 7. Check resolution

```sh
bun run names/script/check-name.ts  # owner, resolver, and the wallet, owner and agent1 names through the Universal Resolver

bun run names/src/resolve.ts        # agent ids read from the account
bun run names/src/resolve.ts 1 2    # or given explicitly
```

Each line prints the name, the address and `key.index`. Run an action that rotates a key, then run it again: `key.index` rises and the address changes with no Sepolia transaction.

`check-name.ts` calls `getEnsAddress` with `strict: true`, so a resolver or gateway failure prints its decoded error, for example `ResolverError(HttpError(405, "HTTP request failed."))`, instead of an empty result.

Sanity checks of the resolution path, run on 2026-12-06. With `ENS_NAME=ur.integration-tests.eth`, `check-name.ts` printed `0x2222222222222222222222222222222222222222` for the name and for `owner.` and `agent1.` under it, which have no registry entry: subnames fall back to the parent's resolver. `test.offchaindemo.eth` resolves to `0x779981590E7Ccc0CFAe8040Ce7151324747cDb97` on mainnet, but on Sepolia its gateway answers HTTP 405, so it is no longer a working CCIP-Read check there.

## Test

```sh
bun test names/test/gateway.test.ts
bun run names/test/e2e.local.ts
```

`e2e.local.ts` needs `anvil` and `forge` and a prior `cd contracts && forge build`. It builds `names/`, starts Anvil, deploys the mocks, a `RotatingAccount` and the `OffchainResolver` with a throwaway signer, and runs `src/gateway.ts` as its own process. It then calls `resolve(bytes,bytes)` on the resolver through viem with CCIP-Read on, so the resolver itself checks the gateway signature in `resolveWithProof`. It checks the owner, `agent1` and wallet names for `addr`, both served coin types and the text records, rotates the owner key with one owner action and checks the owner name follows, and checks that a gateway signing with an untrusted key is rejected on chain. No ENS registry runs on Anvil, so the test name is never registered.

The test runs the handler against a stubbed chain read. It recomputes `keccak256(abi.encodePacked(hex"1900", resolver, expires, keccak256(callData), keccak256(result)))`, recovers the signer from the returned signature, and checks the decoded answers. One case replays `SignatureVerifier.verify` step by step: it builds `extraData` as `abi.encode(callData, resolver)` the way `OffchainResolver.resolve` does, decodes both sides, and recovers the signer from that.

## Trust

The answer is as good as the gateway signer key and the Hedera relay. Hedera exposes no storage proofs, so no trustless verifier exists. An app that needs certainty reads `signers(id)` from the Hedera contract itself. A name gives an address to look up and show. A one time key signs nothing off chain, so do not use it to check signed messages.
