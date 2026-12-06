# syntax=docker/dockerfile:1.7
#
# qsafewallet images. Targets:
#   web      static site (landing at /, wallet app at /app/) served by nginx on 8080
#   gateway  ENS CCIP-Read gateway (names/src/gateway.ts) on 8787
#   agent    trading agent (agent/src/index.ts)
#
# Only public VITE_ values enter as build args. Secrets are runtime environment only.

ARG BUN_VERSION=1.3.11
ARG NGINX_VERSION=1.27.5

# ---- dependencies (full, for the site build) ----
FROM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/core/package.json packages/core/
COPY agent/package.json agent/
COPY cli/package.json cli/
COPY names/package.json names/
COPY ui/package.json ui/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# ---- dependencies (production, agent only) ----
FROM oven/bun:${BUN_VERSION}-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/core/package.json packages/core/
COPY agent/package.json agent/
COPY cli/package.json cli/
COPY names/package.json names/
COPY ui/package.json ui/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter @rkw/agent

# ---- dependencies (production, gateway only: names needs viem and core) ----
FROM prod-deps AS gateway-deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    rm -rf node_modules */node_modules packages/*/node_modules \
    && bun install --frozen-lockfile --production --filter @rkw/names

# ---- static site build ----
FROM deps AS site
ARG VITE_ACCOUNT=""
ARG VITE_RPC_URL=""
ARG VITE_MIRROR_URL=""
ARG VITE_ENS_NAME=""
ARG VITE_AUDIT_TOPIC_ID=""
ARG VITE_SEPOLIA_RPC_URL=""
COPY packages/core packages/core
COPY ui ui
RUN cd ui && bun run site

# ---- web: static server ----
FROM nginx:${NGINX_VERSION}-alpine AS web
COPY <<'EOF' /etc/nginx/conf.d/default.conf
server {
    listen 8080;
    server_name _;
    root /usr/share/nginx/html;
    server_tokens off;
    absolute_redirect off;

    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "ok\n";
    }

    location = /app {
        return 301 /app/;
    }

    # Vite assets carry a content hash in the file name.
    location /app/assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
        add_header X-Content-Type-Options nosniff;
        try_files $uri =404;
    }

    # The app routes with the URL hash, so any other path under /app/ gets the app shell.
    location /app/ {
        add_header Cache-Control "no-cache";
        add_header X-Content-Type-Options nosniff;
        try_files $uri $uri/ /app/index.html;
    }

    # ENS gateway under the same domain: /ens/{sender}/{data}.json. The name is resolved per request
    # through Docker's DNS, so the site still starts when the gateway is down.
    location /ens/ {
        resolver 127.0.0.11 valid=10s ipv6=off;
        set $gateway http://gateway:8787;
        rewrite ^/ens/(.*)$ /$1 break;
        proxy_pass $gateway;
        proxy_set_header Host $host;
        proxy_connect_timeout 5s;
        proxy_read_timeout 20s;
    }

    location / {
        add_header Cache-Control "no-cache";
        add_header X-Content-Type-Options nosniff;
        try_files $uri $uri/ =404;
    }
}
EOF
COPY --from=site /app/ui/site /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1

# ---- gateway: ENS CCIP-Read gateway ----
FROM oven/bun:${BUN_VERSION}-slim AS gateway
WORKDIR /app
ENV NODE_ENV=production PORT=8787
COPY --from=gateway-deps /app /app
COPY packages/core packages/core
COPY names/src names/src
USER bun
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
    CMD ["bun", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/',{method:'OPTIONS'}).then(r=>process.exit(r.status===204?0:1),()=>process.exit(1))"]
CMD ["bun", "run", "names/src/gateway.ts"]

# ---- agent: trading agent ----
FROM oven/bun:${BUN_VERSION}-slim AS agent
WORKDIR /app
ENV NODE_ENV=production SEED_PATH=/data/agent.seed.json AUDIT_LOG_PATH=/data/audit.jsonl
COPY --from=prod-deps /app /app
COPY packages/core packages/core
COPY agent/src agent/src
COPY agent/strategy.md agent/strategy.md
RUN mkdir -p /data && chown bun:bun /data
USER bun
VOLUME ["/data"]
ENTRYPOINT ["bun", "run", "agent/src/index.ts"]
CMD ["run"]
