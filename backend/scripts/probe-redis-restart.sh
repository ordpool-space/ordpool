#!/usr/bin/env bash
# Probe: the backend with the Redis mempool cache (CACHE_ENABLED false,
# REDIS.ENABLED true) across restarts. A tool run (workflow_dispatch), not a test.
#
# Runs the backend built in ./dist against the slot's regtest bitcoind,
# electrs, MariaDB and Redis (ordpool-sdk consumer-environment --with-redis),
# fills the mempool with N wallet transactions and bumps the fee of K of them
# (so the RBF cache has trees), then for each restart:
#   - stops the backend (SIGTERM as systemd does, or kill -9 as an OOM kill does)
#   - confirms a block and adds transactions while it is down
#   - starts it again and times http-up, fees 200 and "in sync"
#   - compares the Redis keys with bitcoind's mempool: mempool:tx keys whose tx
#     is no longer in the mempool are stale, rbf:exp keys without their rbf:tx
#     are orphans
# Then two runs against a second Redis that only listens on a unix socket,
# with a small maxmemory: noeviction (what the backend does when writes fail)
# and allkeys-lru (what a restore does with evicted keys).
set -euo pipefail

N_TXS="${N_TXS:-2000}"
N_BUMPS="${N_BUMPS:-200}"
PORT="${E2E_ORDPOOL_BACKEND_HOST_PORT:?run inside a stack slot}"
REDIS_PORT="${E2E_REDIS_HOST_PORT:?run the consumer-environment with --with-redis}"
REDIS_CONTAINER="${E2E_PREFIX:?}-consumer-redis"
LOG_DIR="$PWD/probe-logs"
SOCK_DIR="$PWD/probe-redis-sock"
mkdir -p "$LOG_DIR" "$SOCK_DIR"
chmod 777 "$SOCK_DIR"
BTC=(docker exec "$REGTEST_BITCOIND_CONTAINER" bitcoin-cli -regtest -rpcuser=ordpool -rpcpassword=ordpool)
WALLET=(-rpcwallet=ordpool-e2e)
RCLI=(docker exec "$REDIS_CONTAINER" redis-cli)

# However the script ends, the backend and the second Redis it started must not outlive it. Only what this
# run started counts: a probe.pid left by another run may name a foreign process.
BACKEND_PID=""
SOCK_CONTAINER=""
cleanup() {
  local status=$?
  if [ -n "$BACKEND_PID" ] && kill -TERM "$BACKEND_PID" 2>/dev/null; then
    for _ in $(seq 1 100); do kill -0 "$BACKEND_PID" 2>/dev/null || break; sleep 0.1; done
    kill -KILL "$BACKEND_PID" 2>/dev/null || true
    echo "stopped the backend that was still running (pid $BACKEND_PID)"
  fi
  if [ -n "$SOCK_CONTAINER" ]; then docker rm -f "$SOCK_CONTAINER" >/dev/null || true; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

write_config() {  # $1 = file, $2 = REDIS json object
  cat > "$1" <<EOF
{
  "MEMPOOL": { "NETWORK": "mainnet", "BACKEND": "esplora", "HTTP_PORT": ${PORT}, "SPAWN_CLUSTER_PROCS": 0,
    "INDEXING_BLOCKS_AMOUNT": 0, "CACHE_ENABLED": false, "AUTOMATIC_POOLS_UPDATE": false,
    "AUDIT": false, "RUST_GBT": false, "STDOUT_LOG_MIN_PRIORITY": "debug" },
  "CORE_RPC": { "HOST": "127.0.0.1", "PORT": ${E2E_BITCOIND_RPC_HOST_PORT}, "USERNAME": "ordpool", "PASSWORD": "ordpool" },
  "ESPLORA": { "REST_API_URL": "http://127.0.0.1:${E2E_ELECTRS_HOST_PORT}" },
  "DATABASE": { "ENABLED": true, "HOST": "127.0.0.1", "PORT": ${E2E_MARIADB_HOST_PORT}, "DATABASE": "mempool", "USERNAME": "mempool", "PASSWORD": "mempool" },
  "REDIS": $2,
  "STATISTICS": { "ENABLED": false },
  "FIAT_PRICE": { "ENABLED": false }
}
EOF
}
write_config probe-redis-tcp.config.json "{ \"ENABLED\": true, \"HOST\": \"127.0.0.1\", \"PORT\": ${REDIS_PORT} }"
write_config probe-redis-sock.config.json "{ \"ENABLED\": true, \"UNIX_SOCKET_PATH\": \"${SOCK_DIR}/redis.sock\" }"

fill() {  # $1 = transactions, $2 = how many of them get a fee bump
  docker exec -i "$REGTEST_BITCOIND_CONTAINER" sh -s "$1" "$2" <<'EOS'
set -e
N="$1"; B="$2"
cli() { bitcoin-cli -regtest -rpcuser=ordpool -rpcpassword=ordpool -rpcwallet=ordpool-e2e "$@"; }
outs=""
for i in $(seq 1 "$N"); do outs="$outs\"$(cli getnewaddress)\":0.001,"; done
cli -named sendmany amounts="{${outs%,}}" fee_rate=2 >/dev/null
cli -generate 1 >/dev/null
dest=$(cli getnewaddress)
: > /tmp/probe-txids
for i in $(seq 1 "$N"); do
  cli -named send outputs="{\"$dest\":0.0005}" fee_rate=2 2>/dev/null | sed -n 's/.*"txid": "\([0-9a-f]*\)".*/\1/p' >> /tmp/probe-txids || true
done
head -n "$B" /tmp/probe-txids | while read -r t; do cli -named bumpfee "$t" fee_rate=5 >/dev/null 2>&1 || true; done
EOS
}

counts() {  # $1 = label, rest = redis-cli prefix; prints key counts against bitcoind's mempool
  local label="$1"; shift
  local r=("$@")
  "${r[@]}" --scan --pattern 'mempool:tx:*' | sed 's/^mempool:tx://' | sort > "$LOG_DIR/redis-mempool.txt"
  "${r[@]}" --scan --pattern 'rbf:tx:*' | sed 's/^rbf:tx://' | sort > "$LOG_DIR/redis-rbf-tx.txt"
  "${r[@]}" --scan --pattern 'rbf:exp:*' | sed 's/^rbf:exp://' | sort > "$LOG_DIR/redis-rbf-exp.txt"
  local trees; trees=$("${r[@]}" --scan --pattern 'rbf:tree:*' | wc -l)
  "${BTC[@]}" getrawmempool | python3 -c 'import sys,json; print("\n".join(sorted(json.load(sys.stdin))))' > "$LOG_DIR/node-mempool.txt"
  local backend; backend=$(curl -s "http://localhost:${PORT}/api/mempool" | python3 -c 'import sys,json; print(json.load(sys.stdin)["count"])' 2>/dev/null || echo "down")
  echo "$label: node mempool $(wc -l < "$LOG_DIR/node-mempool.txt"), backend mempool $backend," \
    "redis mempool:tx $(wc -l < "$LOG_DIR/redis-mempool.txt")" \
    "(stale $(comm -23 "$LOG_DIR/redis-mempool.txt" "$LOG_DIR/node-mempool.txt" | wc -l)," \
    "missing $(comm -13 "$LOG_DIR/redis-mempool.txt" "$LOG_DIR/node-mempool.txt" | wc -l))," \
    "rbf:tx $(wc -l < "$LOG_DIR/redis-rbf-tx.txt"), rbf:tree $trees, rbf:exp $(wc -l < "$LOG_DIR/redis-rbf-exp.txt")" \
    "(orphan exp $(comm -23 "$LOG_DIR/redis-rbf-exp.txt" "$LOG_DIR/redis-rbf-tx.txt" | wc -l))," \
    "used_memory $("${r[@]}" info memory | sed -n 's/^used_memory_human:\(.*\)\r$/\1/p')"
}

start_backend() {  # $1 = log name, $2 = config file; prints seconds until http up, fees 200 and in sync
  local log="$LOG_DIR/$1.log"
  local t0; t0=$(date +%s.%N)
  MEMPOOL_CONFIG_FILE="$PWD/$2" nohup node dist/index.js > "$log" 2>&1 &
  BACKEND_PID=$!
  echo "$BACKEND_PID" > probe.pid
  local up="" fees="" code
  for i in $(seq 1 1200); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:${PORT}/api/v1/fees/recommended" || true)
    if [ -z "$up" ] && [ "$code" != "000" ]; then up=$(python3 -c "print(round($(date +%s.%N)-$t0,1))"); fi
    if [ -z "$fees" ] && [ "$code" = "200" ]; then fees=$(python3 -c "print(round($(date +%s.%N)-$t0,1))"); fi
    if [ -n "$fees" ] && grep -q "The mempool is now in sync" "$log"; then
      echo "$1: http up after ${up}s, fees 200 after ${fees}s, in sync after $(python3 -c "print(round($(date +%s.%N)-$t0,1))")s"
      grep -E "Redis client connected|Restoring mempool|Loaded mempool from Redis|loaded [0-9]+ entries|loaded [0-9]+ txs, [0-9]+ trees|Missing .* mempool transactions|Failed to .*Redis|now in sync" "$log" | sed 's/^/    /' | head -30 || true
      return 0
    fi
    sleep 0.5
  done
  echo "$1: never in sync (fees: ${fees:-never 200})"; tail -50 "$log"; return 1
}

stop_backend() {  # $1 = TERM or KILL
  local pid="$BACKEND_PID"
  kill "-$1" "$pid"
  while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done
  BACKEND_PID=""
  echo "stopped with SIG$1"
}

bump_live() {  # $1 = how many mempool wallet transactions get a fee bump while the backend sees it
  local done
  done=$(docker exec -i "$REGTEST_BITCOIND_CONTAINER" sh -s "$1" <<'EOS'
cli() { bitcoin-cli -regtest -rpcuser=ordpool -rpcpassword=ordpool -rpcwallet=ordpool-e2e "$@"; }
n=0
for t in $(cli listtransactions '*' 1000 | sed -n 's/.*"txid": "\([0-9a-f]*\)".*/\1/p' | sort -u); do
  [ "$n" -ge "$1" ] && break
  cli -named bumpfee "$t" fee_rate=10 >/dev/null 2>&1 && n=$((n+1))
done
echo "$n"
EOS
)
  echo "live: bumped $done transactions"
}

while_down() {  # a confirmed block and new transactions while the backend is down
  "${BTC[@]}" "${WALLET[@]}" -generate 1 >/dev/null
  fill 300 30
  echo "while down: mined 2 blocks (the second confirms the fan-out), added 300 transactions, bumped 30"
}

echo "--- filling the mempool with ${N_TXS} wallet transactions, ${N_BUMPS} fee bumps"
fill "$N_TXS" "$N_BUMPS"

echo "--- 1. first start (Redis empty)"
"${RCLI[@]}" flushall >/dev/null
start_backend first probe-redis-tcp.config.json
sleep 10
counts "after first start" "${RCLI[@]}"

for round in 1 2 3; do
  sig=TERM; [ "$round" = 2 ] && sig=KILL
  echo "--- 2.$round replacements and a block while the backend runs, then SIG$sig and a block while down"
  bump_live 30
  sleep 10
  counts "after live bumps" "${RCLI[@]}"
  "${BTC[@]}" "${WALLET[@]}" -generate 1 >/dev/null
  sleep 10
  counts "after a block mined live" "${RCLI[@]}"
  stop_backend "$sig"
  counts "after stop" "${RCLI[@]}"
  while_down
  start_backend "restart-$round" probe-redis-tcp.config.json
  sleep 10
  counts "after restart $round" "${RCLI[@]}"
done
stop_backend TERM

echo "--- 3. a Redis that only listens on a unix socket, maxmemory small"
SOCK_CONTAINER="${E2E_PREFIX}-probe-redis-sock"
docker run -d --rm --name "$SOCK_CONTAINER" -v "$SOCK_DIR:/run/redis" redis:7-alpine \
  redis-server --port 0 --unixsocket /run/redis/redis.sock --unixsocketperm 777 --save '' --appendonly no >/dev/null
SOCK_CLI=(docker exec "$SOCK_CONTAINER" redis-cli -s /run/redis/redis.sock)
for i in $(seq 1 50); do "${SOCK_CLI[@]}" ping >/dev/null 2>&1 && break; sleep 0.2; done

echo "--- 3a. noeviction at 2 MB: the writes that fail"
"${SOCK_CLI[@]}" config set maxmemory 2mb >/dev/null
"${SOCK_CLI[@]}" config set maxmemory-policy noeviction >/dev/null
start_backend sock-noeviction probe-redis-sock.config.json
sleep 20
counts "noeviction" "${SOCK_CLI[@]}"
echo "    warnings: $(grep -c 'Failed to .*Redis' "$LOG_DIR/sock-noeviction.log" || true), first: $(grep -m1 'Failed to .*Redis' "$LOG_DIR/sock-noeviction.log" || true)"
echo "    backend rss: $(ps -o rss= -p "$(cat probe.pid)") KiB"
stop_backend TERM

echo "--- 3b. allkeys-lru at 2 MB: a restore with evicted keys"
"${SOCK_CLI[@]}" flushall >/dev/null
"${SOCK_CLI[@]}" config set maxmemory-policy allkeys-lru >/dev/null
start_backend sock-lru-first probe-redis-sock.config.json
sleep 10
stop_backend TERM
counts "lru after stop" "${SOCK_CLI[@]}"
while_down
start_backend sock-lru-restore probe-redis-sock.config.json
sleep 10
counts "lru after restore" "${SOCK_CLI[@]}"
echo "    evicted_keys: $("${SOCK_CLI[@]}" info stats | sed -n 's/^evicted_keys:\(.*\)\r$/\1/p')"
stop_backend TERM
docker rm -f "$SOCK_CONTAINER" >/dev/null
SOCK_CONTAINER=""
