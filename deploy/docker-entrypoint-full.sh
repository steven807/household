#!/usr/bin/env bash
# Entrypoint for the `full` Household container target (OpenClaw gateway + hh-web).
# Keeps OpenClaw on the minimal tool profile and offloads all inference to Gemini.

set -euo pipefail

OPENCLAW_DIR="${HOME:-/home/household}/.openclaw"
OPENCLAW_CFG="${OPENCLAW_DIR}/openclaw.json"
OPENCLAW_ENV="${OPENCLAW_DIR}/.env"

mkdir -p "$OPENCLAW_DIR"

GATEWAY_PID=""
cleanup() {
  if [[ -n "$GATEWAY_PID" ]] && kill -0 "$GATEWAY_PID" 2>/dev/null; then
    kill "$GATEWAY_PID" 2>/dev/null || true
    wait "$GATEWAY_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT TERM INT

if [[ -n "${GEMINI_API_KEY:-}" ]]; then
  umask 077
  printf 'GEMINI_API_KEY=%s\n' "$GEMINI_API_KEY" > "$OPENCLAW_ENV"

  if [[ ! -f "$OPENCLAW_CFG" ]]; then
    PRIMARY_MODEL="${OPENCLAW_MODEL:-google/gemini-4-hydrogen}"
    FALLBACK_MODEL="${OPENCLAW_FALLBACK_MODEL:-google/gemini-4-neon}"
    GW_TOKEN="${OPENCLAW_GATEWAY_TOKEN:-$(python -c 'import secrets; print(secrets.token_hex(24))')}"

    python - "$OPENCLAW_CFG" "$PRIMARY_MODEL" "$FALLBACK_MODEL" "$GW_TOKEN" "${HOUSEHOLD_HOME:-/data}" <<'PY'
import json
import sys
from pathlib import Path

cfg_path, primary, fallback, token, hh_home = sys.argv[1:6]
cfg = {
    "agents": {
        "defaults": {
            "model": {
                "primary": primary,
                "fallbacks": [fallback] if fallback and fallback != primary else [],
            },
            "models": {m: {} for m in dict.fromkeys([primary, fallback]) if m},
            "modelPolicy": {"allow": ["google/*"]},
        }
    },
    "plugins": {
        "entries": {
            "anthropic": {"config": {"sessionCatalog": {"enabled": False}}},
            "codex": {"config": {"sessionCatalog": {"enabled": False}}},
        }
    },
    "tools": {
        "profile": "minimal",
        "alsoAllow": ["household__*", "web_search"],
    },
    "mcp": {
        "servers": {
            "household": {
                "command": "hh-mcp",
                "cwd": "/app",
                "env": {"HOUSEHOLD_HOME": hh_home},
            }
        }
    },
    "gateway": {
        "mode": "local",
        "auth": {"mode": "token", "token": token},
    },
}
Path(cfg_path).write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
PY
    echo "[entrypoint] Wrote minimal OpenClaw config to $OPENCLAW_CFG"
  fi

  echo "[entrypoint] Starting OpenClaw gateway..."
  "${OPENCLAW_BIN:-openclaw}" gateway run >/tmp/openclaw-gateway.log 2>&1 &
  GATEWAY_PID=$!
else
  echo "[entrypoint] GEMINI_API_KEY not set — starting hh-web without OpenClaw gateway."
fi

"$@" &
APP_PID=$!
wait "$APP_PID"
