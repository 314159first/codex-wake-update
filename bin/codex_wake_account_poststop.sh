#!/usr/bin/env bash
set -uo pipefail

account_id="${1:-}"
if [[ ! "$account_id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]]; then
  exit 0
fi

case "${EXIT_STATUS:-}" in
  77|78)
    /usr/bin/systemctl disable "codex-wake-account@${account_id}.service" >/dev/null 2>&1 || true
    ;;
esac
