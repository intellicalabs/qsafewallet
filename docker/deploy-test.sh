#!/usr/bin/env bash
# Builds the qsafewallet images, starts web and gateway with Docker Compose,
# waits for health and smoke tests both. Exits non zero on any failure.
# Run through `make deploy-test` from the repository root.
set -uo pipefail

cd "$(dirname "$0")/.."

COMPOSE=${COMPOSE:-docker compose}
export WEB_PORT=${WEB_PORT:-8080}
export GATEWAY_PORT=${GATEWAY_PORT:-8787}
WEB="http://localhost:${WEB_PORT}"
GW="http://localhost:${GATEWAY_PORT}"

# True when NAME has a non empty value in .env. Reads presence only, never prints the value.
in_dotenv() {
  [ -f .env ] && grep -Eqs "^[[:space:]]*(export[[:space:]]+)?$1=[\"']?[^\"'[:space:]#]" .env
}

# The gateway refuses to start without these. For a local test only, fill gaps with
# throwaway values. Nothing is written to .env.
if [ -z "${GATEWAY_SIGNER_KEY:-}" ] && ! in_dotenv GATEWAY_SIGNER_KEY; then
  GATEWAY_SIGNER_KEY="0x$(openssl rand -hex 32)"
  export GATEWAY_SIGNER_KEY
  echo "note: GATEWAY_SIGNER_KEY not set; using a throwaway key for this local test only (not saved)"
fi
if [ -z "${RESOLVER_ADDRESS:-}" ] && ! in_dotenv RESOLVER_ADDRESS; then
  export RESOLVER_ADDRESS=0x000000000000000000000000000000000000dEaD
  echo "note: RESOLVER_ADDRESS not set; using placeholder $RESOLVER_ADDRESS for this local test"
fi
if [ -z "${ACCOUNT:-}" ] && ! in_dotenv ACCOUNT; then
  export ACCOUNT=0x0000000000000000000000000000000000000001
  echo "note: ACCOUNT not set; using placeholder $ACCOUNT for this local test"
fi
if [ -z "${ENS_NAME:-}" ] && ! in_dotenv ENS_NAME; then
  export ENS_NAME=example.eth
  echo "note: ENS_NAME not set; using placeholder $ENS_NAME for this local test"
fi

fail_logs() {
  for svc in "$@"; do
    echo
    echo "---- last log lines of $svc ----"
    $COMPOSE logs --no-color --tail 40 "$svc" 2>&1 || true
  done
}

echo "==> building images"
if ! $COMPOSE build web gateway; then
  echo "FAIL: image build"
  exit 1
fi

echo "==> starting web and gateway"
if ! $COMPOSE up -d --wait --wait-timeout 120 web gateway; then
  echo "FAIL: services did not become healthy"
  $COMPOSE ps
  fail_logs web gateway
  exit 1
fi

ROWS=()
FAILED_SVCS=()
record() { # service check result
  ROWS+=("$(printf '%-8s %-44s %s' "$1" "$2" "$3")")
  if [ "$3" != PASS ]; then
    case " ${FAILED_SVCS[*]:-} " in *" $1 "*) ;; *) FAILED_SVCS+=("$1") ;; esac
  fi
}
status_of() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || echo 000; }

# web: landing
body=$(curl -s --max-time 10 "$WEB/" || true)
code=$(status_of "$WEB/")
if [ "$code" = 200 ] && grep -q qsafewallet <<<"$body"; then record web "GET / is 200 and names qsafewallet" PASS
else record web "GET / is 200 and names qsafewallet" "FAIL ($code)"; fi

# web: app shell and its script asset
app=$(curl -s --max-time 10 "$WEB/app/" || true)
code=$(status_of "$WEB/app/")
[ "$code" = 200 ] && record web "GET /app/ is 200" PASS || record web "GET /app/ is 200" "FAIL ($code)"
src=$(grep -oE '<script[^>]+src="[^"]+\.js"' <<<"$app" | head -1 | sed -E 's/.*src="([^"]+)"/\1/')
if [ -n "$src" ]; then
  case "$src" in
    /*) asset="$WEB$src" ;;
    *) asset="$WEB/app/${src#./}" ;;
  esac
  code=$(status_of "$asset")
  [ "$code" = 200 ] && record web "app script ${src##*/} is 200" PASS || record web "app script ${src##*/} is 200" "FAIL ($code)"
else
  record web "app script found in /app/" "FAIL (no script tag)"
fi

# web: unknown path under /app/ falls back to the app shell
code=$(status_of "$WEB/app/some/route")
[ "$code" = 200 ] && record web "GET /app/some/route falls back (200)" PASS || record web "GET /app/some/route falls back (200)" "FAIL ($code)"

# web: health
code=$(status_of "$WEB/healthz")
[ "$code" = 200 ] && record web "GET /healthz is 200" PASS || record web "GET /healthz is 200" "FAIL ($code)"

# gateway: CORS preflight is its liveness answer
code=$(status_of -X OPTIONS "$GW/")
[ "$code" = 204 ] && record gateway "OPTIONS / is 204" PASS || record gateway "OPTIONS / is 204" "FAIL ($code)"

# gateway: bad request gets a well formed 4xx JSON error
resp=$(curl -s --max-time 10 -w '\n%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "$GW/" || echo 000)
code=${resp##*$'\n'}
if [ "$code" = 400 ] && grep -q '"message"' <<<"${resp%$'\n'*}"; then record gateway "POST {} is 400 with JSON message" PASS
else record gateway "POST {} is 400 with JSON message" "FAIL ($code)"; fi

echo
printf '%-8s %-44s %s\n' SERVICE CHECK RESULT
printf '%s\n' "${ROWS[@]}"
echo

if [ ${#FAILED_SVCS[@]} -gt 0 ]; then
  echo "deploy-test: FAIL"
  fail_logs "${FAILED_SVCS[@]}"
  exit 1
fi

echo "deploy-test: PASS"
echo "  site     $WEB/"
echo "  app      $WEB/app/"
echo "  gateway  $GW/"
echo "Stop with: make down"
