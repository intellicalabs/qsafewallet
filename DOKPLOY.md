# Deploying qsafewallet with Dokploy

One compose service, one domain. The site, the app and the ENS gateway all answer on `qsafewallet.dokploy.anshudhar.dev`.

| Path | Served by | What |
|---|---|---|
| `/` | `web` | Landing page |
| `/app/` | `web` | The wallet |
| `/ens/{sender}/{data}.json` | `web`, forwarded to `gateway` inside the stack | ENS gateway. The resolver on Sepolia already points here |
| `/healthz` | `web` | Health check |

## 1. DNS

| Type | Name | Value |
|---|---|---|
| A | `qsafewallet.dokploy.anshudhar.dev` | the public IP of the Dokploy server |

## 2. Create the service

| Field | Value |
|---|---|
| Type | Compose (Docker Compose) |
| Provider | GitHub |
| Repository | `intellicalabs/qsafewallet` |
| Branch | `main` |
| Compose path | `./docker-compose.dokploy.yml` |

## 3. Environment

Open `.env` on your machine and paste its first block, the one headed "Paste this block into Dokploy", into the service's Environment tab. Secrets are not written in this file on purpose.

| Variable | Value | Secret |
|---|---|---|
| `ACCOUNT` | `0x908a3861e75c88ea5390d3e14c0f08f8f17011e5` | no |
| `RPC_URL` | `https://testnet.hashio.io/api` | no |
| `MIRROR_URL` | `https://testnet.mirrornode.hedera.com` | no |
| `AUDIT_TOPIC_ID` | `0.0.11764423` | no |
| `ENS_NAME` | `qsafewallet.eth` | no |
| `SEPOLIA_RPC_URL` | `https://ethereum-sepolia-rpc.publicnode.com` | no |
| `RESOLVER_ADDRESS` | `0x87E30c1181963e139A284B7045017c2bE7015707` | no |
| `GATEWAY_SIGNER_KEY` | copy from `.env` | yes |

`docker-compose.dokploy.yml` publishes no port on the server. The proxy reaches the `web` container on port 8080 over the Docker network, so nothing can collide with other services. `docker-compose.yml` is the local variant with host ports, used by `make`.

Do not paste the block headed "Local only": `SEPOLIA_DEPLOYER_KEY`, `SEED_PATH` and `GATEWAY_URL` stay on your machine.

## 4. Domain

Add one domain, on the service `web`. In the Dokploy domain form:

| Field | Value |
|---|---|
| Service Name | `web` |
| Host | `qsafewallet.dokploy.anshudhar.dev` |
| Path | `/` |
| Internal Path | `/` |
| Strip Path | off |
| Container Port | `8080` |
| Custom Entrypoint | off |
| HTTPS | on |
| Certificate provider | Let's Encrypt |
| Middlewares | none |

The services `gateway` and `agent` get no domain. The gateway is reached through `/ens/` on the site.

Dokploy applies domain changes on the next deploy, so add the domain first and deploy after.

## 5. Deploy and check

Press Deploy, then from any machine:

```sh
curl -s https://qsafewallet.dokploy.anshudhar.dev/healthz
# ok

curl -s https://qsafewallet.dokploy.anshudhar.dev/ens/0x0000000000000000000000000000000000000001/0x00.json
# {"message":"sender is not the configured resolver"}   the gateway answers through the site

bun run names/script/check-name.ts
# qsafewallet.eth, owner.qsafewallet.eth and agent1.qsafewallet.eth resolve to the live keys
```

Then open `https://qsafewallet.dokploy.anshudhar.dev/` and press "Open wallet".

## 6. Optional: run the trading agent on the server

The agent is off by default. To turn it on:

1. Add the block headed "Agent service" from `.env` to the Environment tab (`AGENT_ID`, `AGENT_TICK_SECONDS`, `SLIPPAGE_BPS`, `LLM_MODEL`, `LLM_API_KEY`, `FEE_PAYER_KEY`, `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY`, `AGENT_SEED_FILE`).
2. Add `COMPOSE_PROFILES=agent`.
3. Put the agent's seed file on the server in a directory of its own, for example `/opt/qsafewallet/agent/agent1.seed.json`, readable by user id 1000, and add `AGENT_DATA=/opt/qsafewallet/agent`.
4. Deploy again.

The seed file is a private key. Copy it over an encrypted channel and never commit it. Run the agent in one place only: the same agent on your machine and on the server at once would race for the same key.

## If something fails

| Symptom | Cause | Fix |
|---|---|---|
| Certificate error or 404 from the proxy | DNS not pointing at the server yet, or the domain was added after the last deploy | Wait for DNS, then deploy again |
| `/ens/...` returns 502 | `gateway` is not running | Check its logs. It refuses to start without `GATEWAY_SIGNER_KEY`, `RESOLVER_ADDRESS`, `ACCOUNT` and `ENS_NAME` |
| Names do not resolve | The gateway key on the server differs from the one the resolver trusts | `GATEWAY_SIGNER_KEY` must be the value from `.env`. Its address is `0x4d0E6679a10e784f86326B0611aBF56326E000A9` |
| Port already allocated | The service uses `docker-compose.yml`, which publishes host ports | Set the Compose path to `./docker-compose.dokploy.yml` and deploy again |
