#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PORT="${LH_PORT:-3000}"
HTTPS_PORT="${LH_TAILSCALE_HTTPS_PORT:-8443}"
TOKEN_FILE="$ROOT_DIR/.remote-token"

if [ ! -f "$TOKEN_FILE" ]; then
	node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("base64url"))' > "$TOKEN_FILE"
	chmod 600 "$TOKEN_FILE"
fi
LH_ACCESS_TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")"

TS_BIN=""
TS_SOCK=""
if [ -x "$HOME/.local/share/learnharness/tailscale/tailscale" ] && [ -S "/run/user/$(id -u)/learnharness-tailscale.sock" ]; then
	TS_BIN="$HOME/.local/share/learnharness/tailscale/tailscale"
	TS_SOCK="/run/user/$(id -u)/learnharness-tailscale.sock"
elif command -v tailscale >/dev/null 2>&1; then
	TS_BIN="$(command -v tailscale)"
fi

TS_DNS=""
if [ -n "$TS_BIN" ]; then
	if [ -n "$TS_SOCK" ]; then
		TS_DNS="$("$TS_BIN" --socket="$TS_SOCK" status --json 2>/dev/null | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log((d.Self?.DNSName || "").replace(/\.$/, ""));' || true)"
		if [ -n "$TS_DNS" ]; then
			"$TS_BIN" --socket="$TS_SOCK" serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PORT" >/dev/null
		fi
	else
		TS_DNS="$("$TS_BIN" status --json 2>/dev/null | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log((d.Self?.DNSName || "").replace(/\.$/, ""));' || true)"
		if [ -n "$TS_DNS" ]; then
			"$TS_BIN" serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PORT" >/dev/null
		fi
	fi
fi

export LH_DATA_DIR="${LH_DATA_DIR:-$ROOT_DIR/data}"
export LH_AUTH_FILE="${LH_AUTH_FILE:-$ROOT_DIR/auth.json}"
export LH_ACCESS_TOKEN
export CHROME_PATH="${CHROME_PATH:-/usr/bin/chromium}"
if [ -n "$TS_DNS" ]; then
	export LH_ALLOWED_HOSTS="${LH_ALLOWED_HOSTS:-$TS_DNS}"
	export LH_REMOTE_URL="https://${TS_DNS}:${HTTPS_PORT}"
	echo "[LearnHarness Remote] HTTPS PWA: $LH_REMOTE_URL"
fi

exec npx next start -p "$PORT" -H 127.0.0.1
