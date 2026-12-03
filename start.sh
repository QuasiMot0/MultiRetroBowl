#!/usr/bin/env bash
# Start Gridiron Duel: checks Node, installs dependencies on first run, picks a free
# port, opens the game in your browser, and prints the LAN address for phones.
#
#   ./start.sh                 serve on port 3000 (or the next free port) and open the browser
#   ./start.sh 4000            serve on port 4000
#   PORT=4000 ./start.sh       same, using the environment
#   ./start.sh --no-open       do not open a browser tab
#   ./start.sh --test          run the test suite instead of starting the server
#   ./start.sh --help
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

PORT="${PORT:-}"
OPEN=1
RUN_TESTS=0

for arg in "$@"; do
  case "$arg" in
    --no-open) OPEN=0 ;;
    --test) RUN_TESTS=1 ;;
    -h|--help) sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    ''|*[!0-9]*) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
    *) PORT="$arg" ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is required but was not found." >&2
  echo "Install it from https://nodejs.org or with: brew install node" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node.js 18 or newer is required (found $(node -v))." >&2
  exit 1
fi

# Install dependencies the first time, or whenever the lockfile changes.
if [ ! -d node_modules/ws ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "Installing dependencies..."
  if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
fi

if [ "$RUN_TESTS" -eq 1 ]; then
  exec npm test
fi

port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

PORT="${PORT:-3000}"
START_PORT="$PORT"
while port_in_use "$PORT"; do
  PORT=$((PORT + 1))
  if [ "$PORT" -gt $((START_PORT + 20)) ]; then
    echo "No free port found between $START_PORT and $((START_PORT + 20))." >&2
    exit 1
  fi
done
if [ "$PORT" != "$START_PORT" ]; then
  echo "Port $START_PORT is busy, using $PORT instead."
fi

open_browser() {
  local url="http://localhost:$PORT" opener=""
  if command -v open >/dev/null 2>&1; then opener=open
  elif command -v xdg-open >/dev/null 2>&1; then opener=xdg-open
  else return 0; fi
  # wait (up to ~10 s) for the server to answer before opening the tab
  for _ in $(seq 1 50); do
    if curl -fs "$url/health" >/dev/null 2>&1; then "$opener" "$url" >/dev/null 2>&1 || true; return 0; fi
    sleep 0.2
  done
}

if [ "$OPEN" -eq 1 ] && command -v curl >/dev/null 2>&1; then
  open_browser &
fi

# exec so Ctrl-C reaches the server directly and it shuts down cleanly
exec node server/index.js "$PORT"
