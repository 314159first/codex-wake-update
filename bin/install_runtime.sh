#!/usr/bin/env bash
set -euo pipefail

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  printf 'install_runtime.sh must run as root\n' >&2
  exit 77
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/.." && pwd)"
runtime_root=/root/codex-wake-runtime
accounts_root=/root/.local/share/codex-wake/accounts
install_web_service="${CODEX_WAKE_INSTALL_WEB_SERVICE:-1}"
if [ "$install_web_service" != "0" ] && [ "$install_web_service" != "1" ]; then
  printf 'CODEX_WAKE_INSTALL_WEB_SERVICE must be 0 or 1\n' >&2
  exit 64
fi

install -m 0755 "$repo_root/bin/codex_poem_daemon.sh" /root/codex_poem_daemon.sh
install -m 0755 "$repo_root/bin/codex_recovery_pool.mjs" /root/codex_recovery_pool.mjs
install -m 0755 "$repo_root/bin/codex_tui_runner.mjs" /root/codex_tui_runner.mjs
install -m 0644 "$repo_root/bin/codex_global_limiter.mjs" /root/codex_global_limiter.mjs
install -m 0755 "$repo_root/bin/codex_wake_account.sh" /root/codex_wake_account.sh
install -m 0755 "$repo_root/bin/codex_wake_account_poststop.sh" /root/codex_wake_account_poststop.sh

install -d -m 0755 "$runtime_root/bin" "$runtime_root/lib"
install -m 0755 "$repo_root/bin/codex_history_store.mjs" "$runtime_root/bin/codex_history_store.mjs"
install -m 0644 "$repo_root/lib/history.mjs" "$runtime_root/lib/history.mjs"
install -m 0644 "$repo_root/lib/storage.mjs" "$runtime_root/lib/storage.mjs"
install -m 0644 "$repo_root/lib/validation.mjs" "$runtime_root/lib/validation.mjs"

install -d -m 0700 "$accounts_root"
if [ ! -e /root/codex-poem.env ]; then
  install -m 0600 "$repo_root/config/codex-poem.env.example" /root/codex-poem.env
fi
if [ ! -e /root/codex_task_types.txt ]; then
  install -m 0600 "$repo_root/config/codex_task_types.example.txt" /root/codex_task_types.txt
fi

install -m 0644 "$repo_root/deploy/codex-poem.service" /etc/systemd/system/codex-poem.service
if [ "$install_web_service" = "1" ]; then
  install -m 0644 "$repo_root/deploy/codex-poem-web.service" /etc/systemd/system/codex-poem-web.service
fi
install -m 0644 "$repo_root/deploy/codex-wake-account@.service" /etc/systemd/system/codex-wake-account@.service
install -m 0644 "$repo_root/deploy/codex-wake.logrotate" /etc/logrotate.d/codex-wake

systemctl daemon-reload
printf 'Runtime files installed. No service was started or restarted. Web service unit installed: %s.\n' "$install_web_service"
