#!/usr/bin/env bash
# Probe: how long fees/recommended answers 503 after a restart, with and
# without the disk mempool cache. A tool run (workflow_dispatch), not a test.
#
# Runs the backend built in ./dist against the slot's regtest bitcoind,
# electrs and MariaDB (ordpool-sdk consumer-environment, slot env vars set),
# fills the mempool with N wallet transactions, then:
#   1. start with the disk cache on, wait until fees answer 200
#   2. stop with SIGTERM (as systemd does), list the cache files it wrote
#   3. start again: time until fees answer 200 (cache present)
#   4. stop, delete the cache, start again: time until fees answer 200 (no cache)
set -euo pipefail

N_TXS="${N_TXS:-2000}"
PORT="${E2E_ORDPOOL_BACKEND_HOST_PORT:?run inside a stack slot}"
CACHE_DIR="$PWD/probe-cache"
LOG_DIR="$PWD/probe-logs"
mkdir -p "$CACHE_DIR" "$LOG_DIR"
BTC=(docker exec "$REGTEST_BITCOIND_CONTAINER" bitcoin-cli -regtest -rpcuser=ordpool -rpcpassword=ordpool)
WALLET=(-rpcwallet=ordpool-e2e)

# However the script ends, the backend it started must not outlive it. Only what this
# run started counts: a probe.pid left by another run may name a foreign process.
BACKEND_PID=""
cleanup() {
  local status=$?
  if [ -n "$BACKEND_PID" ] && kill -TERM "$BACKEND_PID" 2>/dev/null; then
    for _ in $(seq 1 100); do kill -0 "$BACKEND_PID" 2>/dev/null || break; sleep 0.1; done
    kill -KILL "$BACKEND_PID" 2>/dev/null || true
    echo "stopped the backend that was still running (pid $BACKEND_PID)"
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cat > probe.config.json <<EOF
{
  "MEMPOOL": { "NETWORK": "mainnet", "BACKEND": "esplora", "HTTP_PORT": ${PORT}, "SPAWN_CLUSTER_PROCS": 0,
    "INDEXING_BLOCKS_AMOUNT": 0, "CACHE_ENABLED": true, "CACHE_DIR": "${CACHE_DIR}", "AUTOMATIC_POOLS_UPDATE": false,
    "AUDIT": false, "RUST_GBT": false, "STDOUT_LOG_MIN_PRIORITY": "info" },
  "CORE_RPC": { "HOST": "127.0.0.1", "PORT": ${E2E_BITCOIND_RPC_HOST_PORT}, "USERNAME": "ordpool", "PASSWORD": "ordpool" },
  "ESPLORA": { "REST_API_URL": "http://127.0.0.1:${E2E_ELECTRS_HOST_PORT}" },
  "DATABASE": { "ENABLED": true, "HOST": "127.0.0.1", "PORT": ${E2E_MARIADB_HOST_PORT}, "DATABASE": "mempool", "USERNAME": "mempool", "PASSWORD": "mempool" },
  "REDIS": { "ENABLED": false },
  "STATISTICS": { "ENABLED": false },
  "FIAT_PRICE": { "ENABLED": false }
}
EOF

echo "--- filling the mempool with ${N_TXS} wallet transactions"
# Fan out first, so each payment spends its own confirmed coin and no
# unconfirmed-chain limit applies; then one payment per coin.
docker exec -i "$REGTEST_BITCOIND_CONTAINER" sh -s "$N_TXS" <<'EOS'
set -e
N="$1"
cli() { bitcoin-cli -regtest -rpcuser=ordpool -rpcpassword=ordpool -rpcwallet=ordpool-e2e "$@"; }
outs=""
for i in $(seq 1 "$N"); do outs="$outs\"$(cli getnewaddress)\":0.001,"; done
cli -named sendmany amounts="{${outs%,}}" fee_rate=2 >/dev/null
cli -generate 1 >/dev/null
dest=$(cli getnewaddress)
for i in $(seq 1 "$N"); do cli -named send outputs="{\"$dest\":0.0005}" fee_rate=2 >/dev/null || true; done
EOS
echo "bitcoind mempool size: $("${BTC[@]}" getmempoolinfo | python3 -c 'import sys,json; print(json.load(sys.stdin)["size"])')"

start_backend() {  # $1 = log name; prints seconds until fees/recommended answers 200
  local log="$LOG_DIR/$1.log"
  local t0; t0=$(date +%s.%N)
  MEMPOOL_CONFIG_FILE="$PWD/probe.config.json" nohup node dist/index.js > "$log" 2>&1 &
  BACKEND_PID=$!
  echo "$BACKEND_PID" > probe.pid
  local up="" code
  for i in $(seq 1 1200); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:${PORT}/api/v1/fees/recommended" || true)
    if [ -z "$up" ] && [ "$code" != "000" ]; then up=$(python3 -c "print(round($(date +%s.%N)-$t0,1))"); fi
    if [ "$code" = "200" ]; then
      echo "$1: http up after ${up}s, fees 200 after $(python3 -c "print(round($(date +%s.%N)-$t0,1))")s"
      grep -E "Restoring mempool|Loaded mempool from disk cache|Re-saving cache|now in sync|Missing .* mempool transactions|Indexing block|blocks since tip" "$log" | sed 's/^/    /' || true
      return 0
    fi
    sleep 0.5
  done
  echo "$1: fees never answered 200"; tail -50 "$log"; return 1
}

stop_backend() {  # SIGTERM, as systemd stops the service; prints how long the stop took
  local pid="$BACKEND_PID"
  local t0; t0=$(date +%s.%N)
  kill -TERM "$pid"
  while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done
  BACKEND_PID=""
  echo "stop took $(python3 -c "print(round($(date +%s.%N)-$t0,2))")s"
}

echo "--- 1. first start (no cache yet)"
start_backend first
sleep 5
echo "backend mempool count: $(curl -s "http://localhost:${PORT}/api/mempool" | python3 -c 'import sys,json; print(json.load(sys.stdin)["count"])')"

echo "--- 2. SIGTERM: the cache it writes"
stop_backend
ls -la "$CACHE_DIR"
echo "cache size: $(du -sh "$CACHE_DIR" | cut -f1)"

echo "--- 3. restart with the cache"
start_backend with-cache
stop_backend

echo "--- 4. restart without the cache"
rm -f "$CACHE_DIR"/*
start_backend without-cache
stop_backend
