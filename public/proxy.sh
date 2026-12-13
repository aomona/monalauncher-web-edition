#!/bin/sh
# MonaLauncher Web Edition - One-command WS<->TCP custom proxy launcher (macOS / Linux)
# Usage:
#   curl -fsSL https://monalauncher-web.lolipop-now.app/proxy.sh | sh
#   curl -fsSL https://monalauncher-web.lolipop-now.app/proxy.sh | sh -s -- --tunnel
#   curl -fsSL https://monalauncher-web.lolipop-now.app/proxy.sh | sh -s -- --token <secret>
set -eu

main() {
  BASE_URL="${MONA_PROXY_BASE_URL:-https://monalauncher-web.lolipop-now.app}"
  BASE_URL="${BASE_URL%/}"
  PROXY_URL="${BASE_URL}/ws-tcp-proxy.mjs"

  if ! command -v node >/dev/null 2>&1; then
    printf '\n[MonaLauncher Proxy] Error: Node.js 18+ is required, but "node" was not found.\n' >&2
    printf '  macOS:   brew install node\n' >&2
    printf '  Linux:   https://nodejs.org/  (or your package manager)\n\n' >&2
    exit 1
  fi

  NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -lt 18 ]; then
    NODE_VER="$(node -v 2>/dev/null || echo unknown)"
    printf '\n[MonaLauncher Proxy] Error: Node.js 18+ is required (found %s).\n' "$NODE_VER" >&2
    printf '  Update Node.js at https://nodejs.org/\n\n' >&2
    exit 1
  fi

  CACHE_BASE="${XDG_CACHE_HOME:-${HOME:-/tmp}/.cache}"
  CACHE_DIR="${CACHE_BASE}/monalauncher-proxy"
  if ! mkdir -p "$CACHE_DIR" 2>/dev/null; then
    CACHE_DIR="${TMPDIR:-/tmp}/monalauncher-proxy"
    mkdir -p "$CACHE_DIR"
  fi

  PROXY_FILE="${CACHE_DIR}/ws-tcp-proxy.mjs"
  TMP_FILE="${PROXY_FILE}.tmp.$$"
  cleanup_tmp() {
    rm -f "$TMP_FILE"
  }
  trap cleanup_tmp EXIT INT TERM

  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$PROXY_URL" -o "$TMP_FILE"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$TMP_FILE" "$PROXY_URL"
  else
    printf '\n[MonaLauncher Proxy] Error: curl or wget is required to download ws-tcp-proxy.mjs.\n\n' >&2
    exit 1
  fi

  mv -f "$TMP_FILE" "$PROXY_FILE"
  trap - EXIT INT TERM

  if [ -z "${MINEWEB_APP_URL:-}" ]; then
    export MINEWEB_APP_URL="$BASE_URL"
  fi

  exec node "$PROXY_FILE" "$@"
}

main "$@"
