#!/usr/bin/env bash
set -euo pipefail

account_id="${1:-}"
if [[ ! "$account_id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]]; then
  printf 'invalid Codex Wake account id\n' >&2
  exit 64
fi
shift

accounts_root="${CODEX_ACCOUNTS_ROOT:-/root/.local/share/codex-wake/accounts}"
account_root="$accounts_root/$account_id"
codex_home="$account_root/codex-home"

for required in "$account_root/account.json" "$codex_home/config.toml" "$codex_home/auth.json"; do
  if [ ! -r "$required" ]; then
    printf 'required account file is missing or unreadable: %s\n' "$required" >&2
    exit 66
  fi
done

install -d -m 0700 "$codex_home/sessions" "$account_root/tui" "$account_root/output"

export HOME=/root
export CODEX_HOME="$codex_home"
export CONFIG_FILE="${CODEX_SHARED_CONFIG_FILE:-/root/codex-poem.env}"
export CODEX_BIN="${CODEX_WAKE_CODEX_BIN:-/opt/codex-wake/cli/0.145.0/codex}"
export NODE_BIN="${CODEX_WAKE_NODE_BIN:-/usr/bin/node}"
export RECOVERY_HELPER="${CODEX_WAKE_RECOVERY_HELPER:-/root/codex_recovery_pool.mjs}"
export TUI_RUNNER="${CODEX_WAKE_TUI_RUNNER:-/root/codex_tui_runner.mjs}"
export HISTORY_STORE_HELPER="${CODEX_WAKE_HISTORY_STORE_HELPER:-/root/codex-wake-runtime/bin/codex_history_store.mjs}"
export CODEX_ACCOUNT_ROOT="$account_root"
export RECOVERY_STATE_FILE="$account_root/recovery.json"
export CODEX_TUI_WORK_DIR="$account_root/tui"
export CODEX_SESSIONS_DIR="$codex_home/sessions"
export POEM_FILE=
export POEM_DIR="$account_root/output"
export POEM_FILE_PREFIX=codex-daily
export LOCK_FILE="$account_root/daemon.lock"
export TASK_FILE="${CODEX_SHARED_TASK_FILE:-/root/codex_task_types.txt}"
export HISTORY_FILE="$account_root/history.tsv"
export RUNTIME_LOG_FILE="$account_root/logs/runtime.log"
export STATUS_FILE="$account_root/status.json"
export CODEX_ACCOUNT_ID="$account_id"
export CODEX_WAKE_GLOBAL_LIMITS=1
export CODEX_WAKE_GLOBAL_SETTINGS_FILE="$accounts_root/settings.json"
export CODEX_WAKE_GLOBAL_LIMIT_STATE_FILE="$accounts_root/global-limiter.json"

install -d -m 0700 "$account_root/logs"
touch "$RUNTIME_LOG_FILE"
chmod 0600 "$RUNTIME_LOG_FILE"

if [ "${CODEX_WAKE_FILE_LOGGING:-0}" = "1" ]; then
  exec "${CODEX_WAKE_DAEMON:-/root/codex_poem_daemon.sh}" "$@" >>"$RUNTIME_LOG_FILE" 2>&1
fi

exec "${CODEX_WAKE_DAEMON:-/root/codex_poem_daemon.sh}" "$@"
