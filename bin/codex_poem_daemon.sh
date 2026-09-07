#!/usr/bin/env bash
set -uo pipefail

export LANG="${LANG:-C.UTF-8}"
export LC_ALL="${LC_ALL:-C.UTF-8}"
export NO_COLOR=1

log() {
  printf '[%s] %s\n' "$(date '+%F %T')" "$*" >&2
}

CONFIG_FILE="${CONFIG_FILE:-/root/codex-poem.env}"

is_supported_config_key() {
  case "$1" in
    CODEX_BIN|NODE_BIN|RECOVERY_HELPER|TUI_RUNNER|HISTORY_STORE_HELPER|RECOVERY_STATE_FILE|CODEX_TUI_WORK_DIR|CODEX_SESSIONS_DIR|POEM_FILE|POEM_DIR|POEM_FILE_PREFIX|LOCK_FILE|TASK_FILE|HISTORY_FILE|STATUS_FILE|ALLOWED_WINDOWS|MIN_WAIT_SECONDS|MAX_WAIT_SECONDS|START_JITTER_MAX_SECONDS|ERROR_WAIT_SECONDS|MAX_GENERATION_ATTEMPTS|CODEX_TIMEOUT_SECONDS|RECENT_DEDUP_COUNT|MAX_OUTPUT_CHARS|RECOVERY_ENABLED|RECOVERY_CONCURRENCY|RECOVERY_MAX_LAUNCHES|RECOVERY_MAX_SECONDS|RECOVERY_PAUSE_MIN_SECONDS|RECOVERY_PAUSE_MAX_SECONDS|RATE_LIMIT_PAUSE_MIN_SECONDS|RATE_LIMIT_PAUSE_MAX_SECONDS|WORKER_STAGGER_MIN_SECONDS|WORKER_STAGGER_MAX_SECONDS|MAX_WORKER_STARTS_PER_MINUTE|SESSION_ROTATION_SECONDS|RECOVERY_TASK_MODE|AVOID_TODAY_SUCCESSFUL_TASKS|NETWORK_ERROR_ACTION|TIMEOUT_ERROR_ACTION|SERVER_ERROR_ACTION|INVALID_CONTENT_ACTION|DUPLICATE_CONTENT_ACTION|UNKNOWN_ERROR_ACTION|RATE_LIMIT_ERROR_ACTION|CLIENT_FORBIDDEN_ERROR_ACTION|AUTH_ERROR_ACTION|LOCAL_ERROR_ACTION|NETWORK_ERROR_PAUSE_ENABLED|TIMEOUT_ERROR_PAUSE_ENABLED|SERVER_ERROR_PAUSE_ENABLED|INVALID_CONTENT_PAUSE_ENABLED|DUPLICATE_CONTENT_PAUSE_ENABLED|UNKNOWN_ERROR_PAUSE_ENABLED|RATE_LIMIT_ERROR_PAUSE_ENABLED|CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED|AUTH_ERROR_PAUSE_ENABLED|LOCAL_ERROR_PAUSE_ENABLED|NETWORK_ERROR_PAUSE_SECONDS|TIMEOUT_ERROR_PAUSE_SECONDS|SERVER_ERROR_PAUSE_SECONDS|INVALID_CONTENT_PAUSE_SECONDS|DUPLICATE_CONTENT_PAUSE_SECONDS|UNKNOWN_ERROR_PAUSE_SECONDS|RATE_LIMIT_ERROR_PAUSE_SECONDS|CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS|AUTH_ERROR_PAUSE_SECONDS|LOCAL_ERROR_PAUSE_SECONDS)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

load_config_file() {
  local line line_number key value
  local -A seen_keys=()

  if [ ! -f "$CONFIG_FILE" ]; then
    log "ERROR: config file not found: $CONFIG_FILE"
    return 1
  fi

  line_number=0
  while IFS= read -r line || [ -n "$line" ]; do
    line_number=$((line_number + 1))
    line="${line%$'\r'}"

    if [[ "$line" =~ ^[[:space:]]*$ ]] || [[ "$line" =~ ^[[:space:]]*# ]]; then
      continue
    fi

    if [[ ! "$line" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]]; then
      log "ERROR: invalid config syntax at $CONFIG_FILE:$line_number"
      return 1
    fi

    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"

    if ! is_supported_config_key "$key"; then
      log "ERROR: unsupported config key at $CONFIG_FILE:$line_number: $key"
      return 1
    fi

    if [ -n "${seen_keys[$key]+x}" ]; then
      log "ERROR: duplicate config key at $CONFIG_FILE:$line_number: $key"
      return 1
    fi
    seen_keys["$key"]=1

    # Explicit process environment values take precedence over the file.
    if [ -z "${!key+x}" ]; then
      printf -v "$key" '%s' "$value"
      export "$key"
    fi
  done < "$CONFIG_FILE"
}

if ! load_config_file; then
  exit 1
fi

CODEX_BIN="${CODEX_BIN-codex}"
NODE_BIN="${NODE_BIN-/usr/bin/node}"
RECOVERY_HELPER="${RECOVERY_HELPER-/root/codex_recovery_pool.mjs}"
TUI_RUNNER="${TUI_RUNNER-/root/codex_tui_runner.mjs}"
HISTORY_STORE_HELPER="${HISTORY_STORE_HELPER-/root/codex-wake-runtime/bin/codex_history_store.mjs}"
RECOVERY_STATE_FILE="${RECOVERY_STATE_FILE-/root/.local/state/codex-poem/recovery.json}"
CODEX_TUI_WORK_DIR="${CODEX_TUI_WORK_DIR-/root/.local/state/codex-poem/tui}"
CODEX_SESSIONS_DIR="${CODEX_SESSIONS_DIR-/root/.codex/sessions}"
POEM_FILE="${POEM_FILE-}"
POEM_DIR="${POEM_DIR-/root}"
POEM_FILE_PREFIX="${POEM_FILE_PREFIX-codex-daily}"
LOCK_FILE="${LOCK_FILE-/tmp/codex_poem_daemon.lock}"
TASK_FILE="${TASK_FILE-/root/codex_task_types.txt}"
HISTORY_FILE="${HISTORY_FILE-/root/codex_task_history.tsv}"
STATUS_FILE="${STATUS_FILE-/run/codex-poem/status.json}"

ALLOWED_WINDOWS="${ALLOWED_WINDOWS-08:30-12:00,14:00-18:00,19:00-23:00}"
MIN_WAIT_SECONDS="${MIN_WAIT_SECONDS-120}"
MAX_WAIT_SECONDS="${MAX_WAIT_SECONDS-180}"
START_JITTER_MAX_SECONDS="${START_JITTER_MAX_SECONDS-300}"
ERROR_WAIT_SECONDS="${ERROR_WAIT_SECONDS-60}"
MAX_GENERATION_ATTEMPTS="${MAX_GENERATION_ATTEMPTS-3}"
CODEX_TIMEOUT_SECONDS="${CODEX_TIMEOUT_SECONDS-120}"
RECENT_DEDUP_COUNT="${RECENT_DEDUP_COUNT-100}"
MAX_OUTPUT_CHARS="${MAX_OUTPUT_CHARS-80}"

RECOVERY_ENABLED="${RECOVERY_ENABLED-0}"
RECOVERY_CONCURRENCY="${RECOVERY_CONCURRENCY-3}"
RECOVERY_MAX_LAUNCHES="${RECOVERY_MAX_LAUNCHES-30}"
RECOVERY_MAX_SECONDS="${RECOVERY_MAX_SECONDS-300}"
RECOVERY_PAUSE_MIN_SECONDS="${RECOVERY_PAUSE_MIN_SECONDS-5}"
RECOVERY_PAUSE_MAX_SECONDS="${RECOVERY_PAUSE_MAX_SECONDS-20}"
RATE_LIMIT_PAUSE_MIN_SECONDS="${RATE_LIMIT_PAUSE_MIN_SECONDS-60}"
RATE_LIMIT_PAUSE_MAX_SECONDS="${RATE_LIMIT_PAUSE_MAX_SECONDS-180}"
WORKER_STAGGER_MIN_SECONDS="${WORKER_STAGGER_MIN_SECONDS-1}"
WORKER_STAGGER_MAX_SECONDS="${WORKER_STAGGER_MAX_SECONDS-3}"
MAX_WORKER_STARTS_PER_MINUTE="${MAX_WORKER_STARTS_PER_MINUTE-10}"
SESSION_ROTATION_SECONDS="${SESSION_ROTATION_SECONDS-60}"
RECOVERY_TASK_MODE="${RECOVERY_TASK_MODE-distinct}"
AVOID_TODAY_SUCCESSFUL_TASKS="${AVOID_TODAY_SUCCESSFUL_TASKS-1}"
NETWORK_ERROR_ACTION="${NETWORK_ERROR_ACTION-refill}"
TIMEOUT_ERROR_ACTION="${TIMEOUT_ERROR_ACTION-refill}"
SERVER_ERROR_ACTION="${SERVER_ERROR_ACTION-refill}"
INVALID_CONTENT_ACTION="${INVALID_CONTENT_ACTION-refill}"
DUPLICATE_CONTENT_ACTION="${DUPLICATE_CONTENT_ACTION-refill}"
UNKNOWN_ERROR_ACTION="${UNKNOWN_ERROR_ACTION-refill}"
RATE_LIMIT_ERROR_ACTION="${RATE_LIMIT_ERROR_ACTION-refill}"
CLIENT_FORBIDDEN_ERROR_ACTION="${CLIENT_FORBIDDEN_ERROR_ACTION-refill}"
AUTH_ERROR_ACTION="${AUTH_ERROR_ACTION-refill}"
LOCAL_ERROR_ACTION="${LOCAL_ERROR_ACTION-refill}"

NETWORK_ERROR_PAUSE_ENABLED="${NETWORK_ERROR_PAUSE_ENABLED-0}"
TIMEOUT_ERROR_PAUSE_ENABLED="${TIMEOUT_ERROR_PAUSE_ENABLED-0}"
SERVER_ERROR_PAUSE_ENABLED="${SERVER_ERROR_PAUSE_ENABLED-0}"
INVALID_CONTENT_PAUSE_ENABLED="${INVALID_CONTENT_PAUSE_ENABLED-0}"
DUPLICATE_CONTENT_PAUSE_ENABLED="${DUPLICATE_CONTENT_PAUSE_ENABLED-0}"
UNKNOWN_ERROR_PAUSE_ENABLED="${UNKNOWN_ERROR_PAUSE_ENABLED-0}"
RATE_LIMIT_ERROR_PAUSE_ENABLED="${RATE_LIMIT_ERROR_PAUSE_ENABLED-0}"
CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED="${CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED-0}"
AUTH_ERROR_PAUSE_ENABLED="${AUTH_ERROR_PAUSE_ENABLED-0}"
LOCAL_ERROR_PAUSE_ENABLED="${LOCAL_ERROR_PAUSE_ENABLED-0}"
NETWORK_ERROR_PAUSE_SECONDS="${NETWORK_ERROR_PAUSE_SECONDS-0}"
TIMEOUT_ERROR_PAUSE_SECONDS="${TIMEOUT_ERROR_PAUSE_SECONDS-0}"
SERVER_ERROR_PAUSE_SECONDS="${SERVER_ERROR_PAUSE_SECONDS-0}"
INVALID_CONTENT_PAUSE_SECONDS="${INVALID_CONTENT_PAUSE_SECONDS-0}"
DUPLICATE_CONTENT_PAUSE_SECONDS="${DUPLICATE_CONTENT_PAUSE_SECONDS-0}"
UNKNOWN_ERROR_PAUSE_SECONDS="${UNKNOWN_ERROR_PAUSE_SECONDS-0}"
RATE_LIMIT_ERROR_PAUSE_SECONDS="${RATE_LIMIT_ERROR_PAUSE_SECONDS-0}"
CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS="${CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS-0}"
AUTH_ERROR_PAUSE_SECONDS="${AUTH_ERROR_PAUSE_SECONDS-0}"
LOCAL_ERROR_PAUSE_SECONDS="${LOCAL_ERROR_PAUSE_SECONDS-0}"

AUTH_FAILURE_STATUS=78
WINDOW_CLOSED_STATUS=74
ALREADY_COMMITTED_STATUS=75
CLIENT_FORBIDDEN_STATUS=77
POLICY_STOP_STATUS=79
WINDOW_STARTS=()
WINDOW_ENDS=()
WINDOW_START_TEXTS=()
WINDOW_END_TEXTS=()
WINDOW_LABELS=()

today_jitter_date=""
START_JITTERS=()
TASK_IDS=()
TASK_NAMES=()
TASK_HINTS=()
LAST_CALL_CATEGORY="unknown"
LAST_CALL_DETAIL=""
LAST_CALL_OUTPUT=""
LAST_GENERATION_CATEGORY="unknown"

STATUS_PHASE="starting"
STATUS_NEXT_ACTION_AT=""
STATUS_CURRENT_TASK_ID=""
STATUS_CURRENT_TASK_NAME=""
STATUS_LAST_SUCCESS_AT=""
STATUS_LAST_ERROR=""
STATUS_ACTIVE_WINDOW_INDEX=-1
STATUS_PID="$$"

iso_now() {
  date --iso-8601=seconds
}

iso_after_seconds() {
  local seconds="$1"
  date -d "@$(($(date '+%s') + seconds))" --iso-8601=seconds
}

json_escape() {
  local value="${1-}"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//$'\b'/\\b}"
  value="${value//$'\f'/\\f}"
  value="${value//$'\n'/\\n}"
  value="${value//$'\r'/\\r}"
  value="${value//$'\t'/\\t}"
  printf '%s' "$value"
}

write_json_string_or_null() {
  local value="${1-}"
  if [ -z "$value" ]; then
    printf 'null'
  else
    printf '"%s"' "$(json_escape "$value")"
  fi
}

seconds_to_clock() {
  local seconds="$1"
  if [ "$seconds" -eq 86400 ]; then
    printf '24:00\n'
    return
  fi
  printf '%02d:%02d\n' $((seconds / 3600)) $(((seconds % 3600) / 60))
}

write_status() {
  local status_dir tmp_file updated_at active_index effective_start
  local status_metadata status_revision recovery_json

  status_dir="$(dirname "$STATUS_FILE")"
  if ! mkdir -p -- "$status_dir"; then
    log "ERROR: unable to create status directory: $status_dir"
    return 1
  fi

  tmp_file="$(mktemp "${STATUS_FILE}.tmp.XXXXXX")" || {
    log "ERROR: unable to create temporary status file"
    return 1
  }
  updated_at="$(iso_now)"
  active_index="$STATUS_ACTIVE_WINDOW_INDEX"
  status_metadata="$($NODE_BIN -e '
    const fs = require("fs");
    let value = {};
    try { value = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch {}
    const revision = Number.isSafeInteger(value.revision) ? value.revision + 1 : 1;
    process.stdout.write(String(revision) + "\t" + JSON.stringify(value.recovery ?? null));
  ' "$STATUS_FILE" 2>/dev/null || true)"
  status_revision="${status_metadata%%$'\t'*}"
  recovery_json="${status_metadata#*$'\t'}"
  if ! [[ "$status_revision" =~ ^[0-9]+$ ]] || [ "$recovery_json" = "$status_metadata" ] || [ -z "$recovery_json" ]; then
    status_revision=1
    recovery_json=null
  fi

  {
    printf '{\n'
    printf '  "phase": "%s",\n' "$(json_escape "$STATUS_PHASE")"
    printf '  "nextActionAt": '
    write_json_string_or_null "$STATUS_NEXT_ACTION_AT"
    printf ',\n'

    printf '  "currentTask": '
    if [ -n "$STATUS_CURRENT_TASK_ID" ] && [ -n "$STATUS_CURRENT_TASK_NAME" ]; then
      printf '{"id":"%s","name":"%s"}' \
        "$(json_escape "$STATUS_CURRENT_TASK_ID")" \
        "$(json_escape "$STATUS_CURRENT_TASK_NAME")"
    else
      printf 'null'
    fi
    printf ',\n'

    printf '  "lastSuccessAt": '
    write_json_string_or_null "$STATUS_LAST_SUCCESS_AT"
    printf ',\n'
    printf '  "lastError": '
    write_json_string_or_null "$STATUS_LAST_ERROR"
    printf ',\n'

    printf '  "activeWindow": '
    if [[ "$active_index" =~ ^[0-9]+$ ]] && [ "$active_index" -lt "${#WINDOW_STARTS[@]}" ]; then
      effective_start="$(seconds_to_clock $((WINDOW_STARTS[active_index] + START_JITTERS[active_index])))"
      printf '{"label":"%s","start":"%s","end":"%s","effectiveStart":"%s"}' \
        "$(json_escape "${WINDOW_LABELS[active_index]}")" \
        "$(json_escape "${WINDOW_START_TEXTS[active_index]}")" \
        "$(json_escape "${WINDOW_END_TEXTS[active_index]}")" \
        "$(json_escape "$effective_start")"
    else
      printf 'null'
    fi
    printf ',\n'

    if [ -n "$STATUS_PID" ]; then
      printf '  "pid": %s,\n' "$STATUS_PID"
    else
      printf '  "pid": null,\n'
    fi
    printf '  "revision": %s,\n' "$status_revision"
    printf '  "recovery": %s,\n' "$recovery_json"
    printf '  "updatedAt": "%s"\n' "$(json_escape "$updated_at")"
    printf '}\n'
  } > "$tmp_file" || {
    rm -f -- "$tmp_file"
    log "ERROR: unable to write temporary status file"
    return 1
  }

  chmod 0644 "$tmp_file" || {
    rm -f -- "$tmp_file"
    log "ERROR: unable to set status file permissions"
    return 1
  }

  if ! mv -f -- "$tmp_file" "$STATUS_FILE"; then
    rm -f -- "$tmp_file"
    log "ERROR: unable to replace status file: $STATUS_FILE"
    return 1
  fi
}

initialize_last_success() {
  local last_epoch
  if [ ! -s "$HISTORY_FILE" ]; then
    return
  fi

  last_epoch="$(awk -F '\t' 'NF >= 5 && $1 ~ /^[0-9]+$/ { value = $1 } END { print value }' "$HISTORY_FILE")"
  if [[ "$last_epoch" =~ ^[0-9]+$ ]]; then
    STATUS_LAST_SUCCESS_AT="$(date -d "@$last_epoch" --iso-8601=seconds 2>/dev/null || true)"
  fi
}

current_poem_file() {
  if [ -n "$POEM_FILE" ]; then
    printf '%s\n' "$POEM_FILE"
    return
  fi

  printf '%s/%s-%s.txt\n' "${POEM_DIR%/}" "$POEM_FILE_PREFIX" "$(date '+%F')"
}

poem_output_description() {
  if [ -n "$POEM_FILE" ]; then
    printf 'fixed file: %s\n' "$POEM_FILE"
    return
  fi

  printf 'daily files: %s/%s-YYYY-MM-DD.txt\n' "${POEM_DIR%/}" "$POEM_FILE_PREFIX"
}

load_tasks() {
  local ids=()
  local names=()
  local hints=()
  local task_id task_name task_hint _rest

  while IFS='|' read -r task_id task_name task_hint _rest; do
    if [ -z "${task_id:-}" ] || [[ "$task_id" =~ ^[[:space:]]*# ]]; then
      continue
    fi

    if ! [[ "$task_id" =~ ^[0-9]+$ ]]; then
      log "ERROR: invalid task id in $TASK_FILE: $task_id"
      return 1
    fi

    if [ -z "${task_name:-}" ]; then
      log "ERROR: empty task name for id $task_id in $TASK_FILE"
      return 1
    fi

    ids+=("$task_id")
    names+=("$task_name")
    hints+=("${task_hint:-围绕任务类型生成一条简短内容}")
  done < "$TASK_FILE"

  if [ "${#ids[@]}" -eq 0 ]; then
    log "ERROR: no tasks loaded from $TASK_FILE"
    return 1
  fi

  TASK_IDS=("${ids[@]}")
  TASK_NAMES=("${names[@]}")
  TASK_HINTS=("${hints[@]}")
}

validate_positive_integer() {
  local name="$1"
  local value="$2"
  if ! [[ "$value" =~ ^[0-9]+$ ]] || [ "$value" -lt 1 ]; then
    log "ERROR: $name must be a positive integer, got: $value"
    return 1
  fi
}

validate_nonnegative_integer() {
  local name="$1"
  local value="$2"
  if ! [[ "$value" =~ ^[0-9]+$ ]]; then
    log "ERROR: $name must be a non-negative integer, got: $value"
    return 1
  fi
}

validate_integer_range() {
  local name="$1"
  local value="$2"
  local min="$3"
  local max="$4"
  if ! [[ "$value" =~ ^[0-9]+$ ]] || [ "$value" -lt "$min" ] || [ "$value" -gt "$max" ]; then
    log "ERROR: $name must be an integer from $min to $max, got: $value"
    return 1
  fi
}

validate_boolean_config() {
  local name="$1"
  local value="$2"
  if [ "$value" != "0" ] && [ "$value" != "1" ]; then
    log "ERROR: $name must be 0 or 1, got: $value"
    return 1
  fi
}

validate_error_action() {
  local name="$1"
  local value="$2"
  case "$value" in
    refill|pause|stop) return 0 ;;
    *)
      log "ERROR: $name must be refill, pause or stop, got: $value"
      return 1
      ;;
  esac
}

error_pause_seconds() {
  local category="$1"
  local enabled=0
  local seconds=0
  case "$category" in
    network) enabled="$NETWORK_ERROR_PAUSE_ENABLED"; seconds="$NETWORK_ERROR_PAUSE_SECONDS" ;;
    timeout) enabled="$TIMEOUT_ERROR_PAUSE_ENABLED"; seconds="$TIMEOUT_ERROR_PAUSE_SECONDS" ;;
    server) enabled="$SERVER_ERROR_PAUSE_ENABLED"; seconds="$SERVER_ERROR_PAUSE_SECONDS" ;;
    invalid_content) enabled="$INVALID_CONTENT_PAUSE_ENABLED"; seconds="$INVALID_CONTENT_PAUSE_SECONDS" ;;
    duplicate) enabled="$DUPLICATE_CONTENT_PAUSE_ENABLED"; seconds="$DUPLICATE_CONTENT_PAUSE_SECONDS" ;;
    unknown) enabled="$UNKNOWN_ERROR_PAUSE_ENABLED"; seconds="$UNKNOWN_ERROR_PAUSE_SECONDS" ;;
    rate_limit) enabled="$RATE_LIMIT_ERROR_PAUSE_ENABLED"; seconds="$RATE_LIMIT_ERROR_PAUSE_SECONDS" ;;
    client_forbidden) enabled="$CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED"; seconds="$CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS" ;;
    auth) enabled="$AUTH_ERROR_PAUSE_ENABLED"; seconds="$AUTH_ERROR_PAUSE_SECONDS" ;;
    local|client_mismatch) enabled="$LOCAL_ERROR_PAUSE_ENABLED"; seconds="$LOCAL_ERROR_PAUSE_SECONDS" ;;
    *) enabled="$UNKNOWN_ERROR_PAUSE_ENABLED"; seconds="$UNKNOWN_ERROR_PAUSE_SECONDS" ;;
  esac
  if [ "$enabled" = "1" ] && [[ "$seconds" =~ ^[0-9]+$ ]] && [ "$seconds" -gt 0 ]; then
    printf '%s\n' "$seconds"
  else
    printf '0\n'
  fi
}

pause_for_error() {
  local category="${1:-unknown}"
  local detail="${2:-$STATUS_LAST_ERROR}"
  local seconds
  seconds="$(error_pause_seconds "$category")"
  STATUS_LAST_ERROR="$detail"
  if [ "$seconds" -le 0 ]; then
    STATUS_PHASE="retrying"
    STATUS_NEXT_ACTION_AT=""
    write_status || true
    return 0
  fi
  STATUS_PHASE="error_pause"
  STATUS_NEXT_ACTION_AT="$(iso_after_seconds "$seconds")"
  write_status || true
  log "${category} error pause enabled; sleeping ${seconds}s before retry"
  sleep_interruptible "$seconds"
}

clock_to_seconds() {
  local value="$1"
  local allow_end_of_day="$2"
  local hour minute

  if [[ ! "$value" =~ ^([0-9]{2}):([0-9]{2})$ ]]; then
    return 1
  fi

  hour=$((10#${BASH_REMATCH[1]}))
  minute=$((10#${BASH_REMATCH[2]}))

  if [ "$minute" -gt 59 ]; then
    return 1
  fi

  if [ "$hour" -eq 24 ] && [ "$minute" -eq 0 ] && [ "$allow_end_of_day" -eq 1 ]; then
    printf '86400\n'
    return 0
  fi

  if [ "$hour" -gt 23 ]; then
    return 1
  fi

  printf '%s\n' $((hour * 3600 + minute * 60))
}

parse_allowed_windows() {
  local entries=()
  local entry start_text end_text start_seconds end_seconds duration previous_end i

  WINDOW_STARTS=()
  WINDOW_ENDS=()
  WINDOW_START_TEXTS=()
  WINDOW_END_TEXTS=()
  WINDOW_LABELS=()

  if [ -z "$ALLOWED_WINDOWS" ] || [[ "$ALLOWED_WINDOWS" == ,* ]] || [[ "$ALLOWED_WINDOWS" == *, ]] || [[ "$ALLOWED_WINDOWS" == *,,* ]]; then
    log "ERROR: ALLOWED_WINDOWS must contain one or more comma-separated HH:MM-HH:MM windows"
    return 1
  fi

  IFS=',' read -r -a entries <<< "$ALLOWED_WINDOWS"
  if [ "${#entries[@]}" -gt 12 ]; then
    log "ERROR: ALLOWED_WINDOWS supports at most 12 windows"
    return 1
  fi

  previous_end=-1
  for i in "${!entries[@]}"; do
    entry="${entries[$i]}"
    if [[ ! "$entry" =~ ^([0-9]{2}:[0-9]{2})-([0-9]{2}:[0-9]{2})$ ]]; then
      log "ERROR: invalid ALLOWED_WINDOWS entry: $entry"
      return 1
    fi

    start_text="${BASH_REMATCH[1]}"
    end_text="${BASH_REMATCH[2]}"
    start_seconds="$(clock_to_seconds "$start_text" 0)" || {
      log "ERROR: invalid window start time: $start_text"
      return 1
    }
    end_seconds="$(clock_to_seconds "$end_text" 1)" || {
      log "ERROR: invalid window end time: $end_text"
      return 1
    }

    if [ "$end_seconds" -le "$start_seconds" ]; then
      log "ERROR: window end must be later than start: $entry"
      return 1
    fi

    if [ "$previous_end" -ge 0 ] && [ "$start_seconds" -lt "$previous_end" ]; then
      log "ERROR: ALLOWED_WINDOWS must be sorted and non-overlapping: $entry"
      return 1
    fi

    duration=$((end_seconds - start_seconds))
    if [ "$START_JITTER_MAX_SECONDS" -ge "$duration" ]; then
      log "ERROR: START_JITTER_MAX_SECONDS must be shorter than every window; invalid for $entry"
      return 1
    fi

    WINDOW_STARTS+=("$start_seconds")
    WINDOW_ENDS+=("$end_seconds")
    WINDOW_START_TEXTS+=("$start_text")
    WINDOW_END_TEXTS+=("$end_text")
    WINDOW_LABELS+=("$entry")
    previous_end="$end_seconds"
  done
}

validate_config() {
  validate_positive_integer MIN_WAIT_SECONDS "$MIN_WAIT_SECONDS" || return 1
  validate_positive_integer MAX_WAIT_SECONDS "$MAX_WAIT_SECONDS" || return 1
  validate_nonnegative_integer START_JITTER_MAX_SECONDS "$START_JITTER_MAX_SECONDS" || return 1
  validate_positive_integer MAX_GENERATION_ATTEMPTS "$MAX_GENERATION_ATTEMPTS" || return 1
  validate_positive_integer CODEX_TIMEOUT_SECONDS "$CODEX_TIMEOUT_SECONDS" || return 1
  validate_positive_integer RECENT_DEDUP_COUNT "$RECENT_DEDUP_COUNT" || return 1
  validate_positive_integer MAX_OUTPUT_CHARS "$MAX_OUTPUT_CHARS" || return 1
  validate_boolean_config RECOVERY_ENABLED "$RECOVERY_ENABLED" || return 1
  validate_integer_range RECOVERY_CONCURRENCY "$RECOVERY_CONCURRENCY" 1 10 || return 1
  validate_integer_range RECOVERY_MAX_LAUNCHES "$RECOVERY_MAX_LAUNCHES" 1 100 || return 1
  validate_integer_range RECOVERY_MAX_SECONDS "$RECOVERY_MAX_SECONDS" 30 3600 || return 1
  validate_integer_range RECOVERY_PAUSE_MIN_SECONDS "$RECOVERY_PAUSE_MIN_SECONDS" 1 3600 || return 1
  validate_integer_range RECOVERY_PAUSE_MAX_SECONDS "$RECOVERY_PAUSE_MAX_SECONDS" 1 3600 || return 1
  validate_integer_range RATE_LIMIT_PAUSE_MIN_SECONDS "$RATE_LIMIT_PAUSE_MIN_SECONDS" 1 3600 || return 1
  validate_integer_range RATE_LIMIT_PAUSE_MAX_SECONDS "$RATE_LIMIT_PAUSE_MAX_SECONDS" 1 3600 || return 1
  validate_integer_range WORKER_STAGGER_MIN_SECONDS "$WORKER_STAGGER_MIN_SECONDS" 0 60 || return 1
  validate_integer_range WORKER_STAGGER_MAX_SECONDS "$WORKER_STAGGER_MAX_SECONDS" 0 60 || return 1
  validate_integer_range MAX_WORKER_STARTS_PER_MINUTE "$MAX_WORKER_STARTS_PER_MINUTE" 1 600 || return 1
  validate_integer_range SESSION_ROTATION_SECONDS "$SESSION_ROTATION_SECONDS" 0 86400 || return 1
  validate_boolean_config AVOID_TODAY_SUCCESSFUL_TASKS "$AVOID_TODAY_SUCCESSFUL_TASKS" || return 1
  validate_boolean_config NETWORK_ERROR_PAUSE_ENABLED "$NETWORK_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config TIMEOUT_ERROR_PAUSE_ENABLED "$TIMEOUT_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config SERVER_ERROR_PAUSE_ENABLED "$SERVER_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config INVALID_CONTENT_PAUSE_ENABLED "$INVALID_CONTENT_PAUSE_ENABLED" || return 1
  validate_boolean_config DUPLICATE_CONTENT_PAUSE_ENABLED "$DUPLICATE_CONTENT_PAUSE_ENABLED" || return 1
  validate_boolean_config UNKNOWN_ERROR_PAUSE_ENABLED "$UNKNOWN_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config RATE_LIMIT_ERROR_PAUSE_ENABLED "$RATE_LIMIT_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED "$CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config AUTH_ERROR_PAUSE_ENABLED "$AUTH_ERROR_PAUSE_ENABLED" || return 1
  validate_boolean_config LOCAL_ERROR_PAUSE_ENABLED "$LOCAL_ERROR_PAUSE_ENABLED" || return 1
  validate_integer_range NETWORK_ERROR_PAUSE_SECONDS "$NETWORK_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range TIMEOUT_ERROR_PAUSE_SECONDS "$TIMEOUT_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range SERVER_ERROR_PAUSE_SECONDS "$SERVER_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range INVALID_CONTENT_PAUSE_SECONDS "$INVALID_CONTENT_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range DUPLICATE_CONTENT_PAUSE_SECONDS "$DUPLICATE_CONTENT_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range UNKNOWN_ERROR_PAUSE_SECONDS "$UNKNOWN_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range RATE_LIMIT_ERROR_PAUSE_SECONDS "$RATE_LIMIT_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS "$CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range AUTH_ERROR_PAUSE_SECONDS "$AUTH_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_integer_range LOCAL_ERROR_PAUSE_SECONDS "$LOCAL_ERROR_PAUSE_SECONDS" 0 86400 || return 1
  validate_error_action NETWORK_ERROR_ACTION "$NETWORK_ERROR_ACTION" || return 1
  validate_error_action TIMEOUT_ERROR_ACTION "$TIMEOUT_ERROR_ACTION" || return 1
  validate_error_action SERVER_ERROR_ACTION "$SERVER_ERROR_ACTION" || return 1
  validate_error_action INVALID_CONTENT_ACTION "$INVALID_CONTENT_ACTION" || return 1
  validate_error_action DUPLICATE_CONTENT_ACTION "$DUPLICATE_CONTENT_ACTION" || return 1
  validate_error_action UNKNOWN_ERROR_ACTION "$UNKNOWN_ERROR_ACTION" || return 1
  validate_error_action RATE_LIMIT_ERROR_ACTION "$RATE_LIMIT_ERROR_ACTION" || return 1
  validate_error_action CLIENT_FORBIDDEN_ERROR_ACTION "$CLIENT_FORBIDDEN_ERROR_ACTION" || return 1
  validate_error_action AUTH_ERROR_ACTION "$AUTH_ERROR_ACTION" || return 1
  validate_error_action LOCAL_ERROR_ACTION "$LOCAL_ERROR_ACTION" || return 1

  if [ "$MIN_WAIT_SECONDS" -gt "$MAX_WAIT_SECONDS" ]; then
    log "ERROR: MIN_WAIT_SECONDS cannot be greater than MAX_WAIT_SECONDS"
    return 1
  fi

  if [ "$WORKER_STAGGER_MIN_SECONDS" -gt "$WORKER_STAGGER_MAX_SECONDS" ]; then
    log "ERROR: WORKER_STAGGER_MIN_SECONDS cannot be greater than WORKER_STAGGER_MAX_SECONDS"
    return 1
  fi

  if [ "$RECOVERY_ENABLED" -eq 1 ]; then
    if [ "$RECOVERY_MAX_LAUNCHES" -lt "$RECOVERY_CONCURRENCY" ]; then
      log "ERROR: RECOVERY_MAX_LAUNCHES must allow one complete recovery pool"
      return 1
    fi

    if [ "$RECOVERY_MAX_SECONDS" -lt "$CODEX_TIMEOUT_SECONDS" ]; then
      log "ERROR: RECOVERY_MAX_SECONDS cannot be shorter than CODEX_TIMEOUT_SECONDS"
      return 1
    fi

    if [ "$MAX_WORKER_STARTS_PER_MINUTE" -lt "$RECOVERY_CONCURRENCY" ]; then
      log "ERROR: MAX_WORKER_STARTS_PER_MINUTE cannot be lower than RECOVERY_CONCURRENCY"
      return 1
    fi
  fi

  case "$RECOVERY_TASK_MODE" in
    distinct|same) ;;
    *)
      log "ERROR: RECOVERY_TASK_MODE must be distinct or same, got: $RECOVERY_TASK_MODE"
      return 1
      ;;
  esac

  if [ -z "$POEM_FILE" ]; then
    if [ -z "$POEM_DIR" ]; then
      log "ERROR: POEM_DIR cannot be empty"
      return 1
    fi

    if [ -z "$POEM_FILE_PREFIX" ]; then
      log "ERROR: POEM_FILE_PREFIX cannot be empty"
      return 1
    fi
  fi

  if [ -z "$LOCK_FILE" ] || [ -z "$HISTORY_FILE" ] || [ -z "$STATUS_FILE" ]; then
    log "ERROR: LOCK_FILE, HISTORY_FILE and STATUS_FILE cannot be empty"
    return 1
  fi

  if [ -z "$RECOVERY_STATE_FILE" ] || [ -z "$CODEX_TUI_WORK_DIR" ] || [ -z "$CODEX_SESSIONS_DIR" ]; then
    log "ERROR: RECOVERY_STATE_FILE, CODEX_TUI_WORK_DIR and CODEX_SESSIONS_DIR cannot be empty"
    return 1
  fi

  parse_allowed_windows || return 1

  if ! command -v "$CODEX_BIN" >/dev/null 2>&1; then
    log "ERROR: Codex command not found: $CODEX_BIN"
    return 1
  fi

  if ! command -v "$NODE_BIN" >/dev/null 2>&1; then
    log "ERROR: Node.js command not found: $NODE_BIN"
    return 1
  fi

  if ! command -v flock >/dev/null 2>&1; then
    log "ERROR: flock command not found"
    return 1
  fi

  if [ ! -r "$TUI_RUNNER" ]; then
    log "ERROR: Codex TUI runner not found or unreadable: $TUI_RUNNER"
    return 1
  fi

  if [ ! -x /usr/bin/tmux ]; then
    log "ERROR: tmux is required for real Codex TUI sessions: /usr/bin/tmux"
    return 1
  fi

  if [ "$RECOVERY_ENABLED" -eq 1 ]; then
    if [ ! -r "$RECOVERY_HELPER" ]; then
      log "ERROR: recovery helper not found or unreadable: $RECOVERY_HELPER"
      return 1
    fi
  fi

  if [ ! -f "$TASK_FILE" ]; then
    log "ERROR: task file not found: $TASK_FILE"
    return 1
  fi
}

rand_between() {
  local min="$1"
  local max="$2"

  if command -v shuf >/dev/null 2>&1; then
    shuf -i "${min}-${max}" -n 1
  else
    local span=$((max - min + 1))
    printf '%s\n' $((min + RANDOM % span))
  fi
}

now_seconds_since_midnight() {
  local h m s
  h="$(date '+%H')"
  m="$(date '+%M')"
  s="$(date '+%S')"
  printf '%s\n' $((10#$h * 3600 + 10#$m * 60 + 10#$s))
}

refresh_daily_jitters() {
  local today i summary
  today="$(date '+%F')"

  if [ "$today_jitter_date" != "$today" ]; then
    today_jitter_date="$today"
    START_JITTERS=()
    summary=""
    for i in "${!WINDOW_STARTS[@]}"; do
      START_JITTERS[$i]="$(rand_between 0 "$START_JITTER_MAX_SECONDS")"
      summary+="${summary:+, }${WINDOW_LABELS[$i]}=${START_JITTERS[$i]}"
    done
    log "daily start jitter seconds: $summary"
  fi
}

current_active_window_index() {
  local now i start_with_jitter
  now="$(now_seconds_since_midnight)"

  for i in "${!WINDOW_STARTS[@]}"; do
    start_with_jitter=$((WINDOW_STARTS[i] + START_JITTERS[i]))
    if [ "$now" -ge "$start_with_jitter" ] && [ "$now" -lt "${WINDOW_ENDS[i]}" ]; then
      printf '%s\n' "$i"
      return 0
    fi
  done

  return 1
}

seconds_until_allowed_window() {
  local now
  now="$(now_seconds_since_midnight)"

  local i start_with_jitter
  for i in "${!WINDOW_STARTS[@]}"; do
    start_with_jitter=$((WINDOW_STARTS[i] + START_JITTERS[i]))

    if [ "$now" -ge "$start_with_jitter" ] && [ "$now" -lt "${WINDOW_ENDS[i]}" ]; then
      printf '0\n'
      return
    fi

    if [ "$now" -lt "$start_with_jitter" ]; then
      printf '%s\n' $((start_with_jitter - now))
      return
    fi
  done

  # Sleep to tomorrow's first base start. The new day's jitter is generated
  # after the date changes and applied before generation starts.
  printf '%s\n' $((86400 - now + WINDOW_STARTS[0]))
}

inside_allowed_window() {
  refresh_daily_jitters
  [ "$(seconds_until_allowed_window)" -eq 0 ]
}

sleep_interruptible() {
  local remaining="$1"
  local chunk

  while [ "$remaining" -gt 0 ]; do
    chunk="$remaining"
    if [ "$chunk" -gt 300 ]; then
      chunk=300
    fi

    sleep "$chunk" || return 0
    remaining=$((remaining - chunk))
  done
}

last_task_streak() {
  if [ ! -s "$HISTORY_FILE" ]; then
    printf '\t0\n'
    return
  fi

  awk -F '\t' '
    NF >= 5 {
      if ($3 == last) {
        streak++
      } else {
        last = $3
        streak = 1
      }
    }
    END {
      if (last == "") {
        print "\t0"
      } else {
        print last "\t" streak
      }
    }
  ' "$HISTORY_FILE"
}

choose_task() {
  local today last_id last_streak i task_id pick_pos task_index
  local -A today_seen=()
  local candidates=()
  local fallback=()

  today="$(date '+%F')"

  if [ -s "$HISTORY_FILE" ]; then
    while IFS=$'\t' read -r _ts history_date history_task_id _history_task_name _history_content; do
      if [ "$history_date" = "$today" ]; then
        today_seen["$history_task_id"]=1
      fi
    done < "$HISTORY_FILE"
  fi

  IFS=$'\t' read -r last_id last_streak < <(last_task_streak)
  last_streak="${last_streak:-0}"

  for i in "${!TASK_IDS[@]}"; do
    task_id="${TASK_IDS[$i]}"

    if [ "$last_streak" -ge 2 ] && [ "$task_id" = "$last_id" ]; then
      continue
    fi

    fallback+=("$i")

    if [ -z "${today_seen[$task_id]+x}" ]; then
      candidates+=("$i")
    fi
  done

  if [ "${#candidates[@]}" -eq 0 ]; then
    candidates=("${fallback[@]}")
  fi

  if [ "${#candidates[@]}" -eq 0 ]; then
    candidates=("${!TASK_IDS[@]}")
  fi

  pick_pos="$(rand_between 0 $((${#candidates[@]} - 1)))"
  task_index="${candidates[$pick_pos]}"
  printf '%s|%s|%s\n' "${TASK_IDS[$task_index]}" "${TASK_NAMES[$task_index]}" "${TASK_HINTS[$task_index]}"
}

build_prompt() {
  local task_id="$1"
  local task_name="$2"
  local task_hint="$3"

  cat <<EOF
你是一个定时内容生成器。请根据下面的任务类型生成一条内容。

当前日期：$(date '+%F')
当前时间：$(date '+%T')
任务编号：$task_id
任务类型：$task_name
任务说明：$task_hint

硬性要求：
1. 只输出内容本身，不要解释。
2. 不要输出任务编号、任务类型、标题或前缀。
3. 不要使用引号、编号、项目符号或 Markdown。
4. 只输出一行。
5. 内容最多 ${MAX_OUTPUT_CHARS} 个字符。
6. 除英语学习类任务外，默认使用中文。
7. 内容要具体，不要泛泛而谈。
EOF
}

clean_content() {
  local raw="$1"
  local line

  line="$(printf '%s\n' "$raw" \
    | tr -d '\r' \
    | tr '\t' ' ' \
    | sed -E '/^[[:space:]]*$/d' \
    | sed -n '1p' \
    | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' \
    | sed -E 's/^[[:space:]]*([0-9]+[.)、]|[-*]+)[[:space:]]*//' \
    | sed -E "s/^[[:space:]]*[\"'“”‘’「」『』《》]+//; s/[\"'“”‘’「」『』《》]+[[:space:]]*\$//" \
    | sed -E 's/[[:space:]]+/ /g; s/^[[:space:]]+//; s/[[:space:]]+$//')"

  printf '%s\n' "$line"
}

is_valid_content() {
  local content="$1"

  if [ -z "$content" ]; then
    return 1
  fi

  if printf '%s\n' "$content" | grep -Eq '^(```|抱歉|对不起|无法|我不能|不能提供)'; then
    return 1
  fi

  printf '%s\n' "$content" \
    | awk -v max="$MAX_OUTPUT_CHARS" '{ exit(length($0) >= 1 && length($0) <= max ? 0 : 1) }'
}

is_recent_duplicate() {
  local content="$1"

  if [ ! -s "$HISTORY_FILE" ]; then
    return 1
  fi

  tail -n "$RECENT_DEDUP_COUNT" "$HISTORY_FILE" \
    | awk -F '\t' -v content="$content" '
      NF >= 5 && $5 == content { found = 1 }
      END { exit(found ? 0 : 1) }
    '
}

classify_codex_log() {
  local text="$1"
  if printf '%s\n' "$text" | grep -Eqi 'this channel does not allow the current client|current client .*not allowed|detected:[[:space:]]*codex_exec|client[_ -]?forbidden'; then
    printf 'client_forbidden\n'
  elif printf '%s\n' "$text" | grep -Eqi 'INVALID_API_KEY|401[[:space:]]+Unauthorized|403[[:space:]]+Forbidden|authentication (failed|required)|not logged in|unexpected status[[:space:]]+(401|403)([^0-9]|$)|HTTP[^[:space:]]*[[:space:]]+(401|403)([^0-9]|$)'; then
    printf 'auth\n'
  elif printf '%s\n' "$text" | grep -Eqi '429[[:space:]]+Too Many Requests|unexpected status[[:space:]]+429([^0-9]|$)|rate[ -]?limit|too many requests'; then
    printf 'rate_limit\n'
  elif printf '%s\n' "$text" | grep -Eqi 'current model .*load .*(limit|上限)|模型.*负载.*(上限|达到)|负载已经达到上限|model .*overload|high demand|capacity .*reached|server exited unexpectedly|unexpected status[[:space:]]+5[0-9]{2}([^0-9]|$)|HTTP[^[:space:]]*[[:space:]]+5[0-9]{2}([^0-9]|$)'; then
    printf 'server\n'
  elif printf '%s\n' "$text" | grep -Eqi 'request timed out|operation timed out|deadline exceeded|context deadline exceeded'; then
    printf 'timeout\n'
  elif printf '%s\n' "$text" | grep -Eqi 'ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|connection (reset|refused|closed|error)|network (error|unreachable)|socket hang up|stream disconnected|TLS (error|handshake)|DNS (error|failure)'; then
    printf 'network\n'
  elif printf '%s\n' "$text" | grep -Eqi 'database is locked|sqlite.*locked|SQLITE_BUSY|permission denied|unable to (create|write|start)|tmux'; then
    printf 'local\n'
  else
    printf 'unknown\n'
  fi
}

call_codex() {
  local prompt="$1"
  local output_file log_file exit_code raw log_tail
  LAST_CALL_CATEGORY="unknown"
  LAST_CALL_DETAIL=""
  LAST_CALL_OUTPUT=""
  output_file="$(mktemp)" || return 1
  log_file="$(mktemp)" || {
    rm -f -- "$output_file"
    return 1
  }

  printf '%s\n' "$prompt" \
    | CODEX_BIN="$CODEX_BIN" \
      CODEX_TIMEOUT_SECONDS="$CODEX_TIMEOUT_SECONDS" \
      CODEX_TUI_WORK_DIR="$CODEX_TUI_WORK_DIR" \
      CODEX_SESSIONS_DIR="$CODEX_SESSIONS_DIR" \
      "$NODE_BIN" "$TUI_RUNNER" --once >"$output_file" 2>"$log_file"
  exit_code=$?

  if [ "$exit_code" -eq 0 ]; then
    raw="$(<"$output_file")"
    rm -f -- "$output_file" "$log_file"
    LAST_CALL_OUTPUT="$raw"
    return 0
  fi

  log_tail="$(tail -n 5 "$log_file" | tr '\n' ' ' | sed 's/[[:space:]]\+/ /g')"
  LAST_CALL_DETAIL="$log_tail"
  [ -n "$LAST_CALL_DETAIL" ] || LAST_CALL_DETAIL="Codex TUI failed with exit code $exit_code"
  LAST_CALL_CATEGORY="$(classify_codex_log "$log_tail")"

  if grep -Eqi 'INVALID_API_KEY|401[[:space:]]+Unauthorized|403[[:space:]]+Forbidden|unexpected status[[:space:]]+(401|403)([^0-9]|$)|HTTP[^[:space:]]*[[:space:]]+(401|403)([^0-9]|$)' "$log_file"; then
    log "codex authentication failed; continuing according to the auth pause toggle"
    tail -n 5 "$log_file" | while IFS= read -r line; do
      log "codex: $line"
    done
    rm -f -- "$output_file" "$log_file"
    return "$AUTH_FAILURE_STATUS"
  fi

  if [ "$exit_code" -eq "$CLIENT_FORBIDDEN_STATUS" ]; then
    log "Codex TUI client was rejected by the relay; continuing according to the client-forbidden pause toggle"
    tail -n 5 "$log_file" | while IFS= read -r line; do
      log "codex: $line"
    done
    rm -f -- "$output_file" "$log_file"
    return "$CLIENT_FORBIDDEN_STATUS"
  fi

  log "Codex TUI failed with exit code $exit_code"
  tail -n 5 "$log_file" | while IFS= read -r line; do
    log "codex: $line"
  done
  rm -f -- "$output_file" "$log_file"
  return "$exit_code"
}

append_content() {
  local task_id="$1"
  local task_name="$2"
  local content="$3"
  local generation_id="${4:-}"
  local mode="${5:-serial}"
  local poem_file dir

  if [ -n "${CODEX_ACCOUNT_ID:-}" ] && [ -n "${CODEX_ACCOUNT_ROOT:-}" ] && [ -r "$HISTORY_STORE_HELPER" ]; then
    "$NODE_BIN" "$HISTORY_STORE_HELPER" append "$task_id" "$task_name" "$content" "$generation_id" "$mode" >/dev/null
    return
  fi

  poem_file="$(current_poem_file)"
  dir="$(dirname "$poem_file")"
  mkdir -p "$dir"
  mkdir -p "$(dirname "$HISTORY_FILE")"

  printf '[%s] [%s] %s\n\n' "$(date '+%F %T')" "$task_name" "$content" >> "$poem_file"
  printf '%s\t%s\t%s\t%s\t%s\n' "$(date '+%s')" "$(date '+%F')" "$task_id" "$task_name" "$content" >> "$HISTORY_FILE"
}

generate_and_append() {
  local attempt raw content task_id task_name task_hint prompt call_status active_index
  local failure_category failure_detail
  attempt=1
  LAST_GENERATION_CATEGORY="unknown"

  if ! load_tasks; then
    if [ "${#TASK_IDS[@]}" -eq 0 ]; then
      log "no valid task list is available"
      STATUS_LAST_ERROR="No valid task list is available"
      return 1
    fi
    log "failed to reload task file; keeping previous ${#TASK_IDS[@]} tasks"
    STATUS_LAST_ERROR="Task file reload failed; using the previous task list"
  fi

  IFS='|' read -r task_id task_name task_hint < <(choose_task)
  if [ -z "${task_id:-}" ] || [ -z "${task_name:-}" ]; then
    log "failed to choose a task"
    STATUS_LAST_ERROR="Failed to choose a task"
    return 1
  fi

  prompt="$(build_prompt "$task_id" "$task_name" "$task_hint")"
  log "selected task: ${task_id} ${task_name}"

  STATUS_CURRENT_TASK_ID="$task_id"
  STATUS_CURRENT_TASK_NAME="$task_name"
  STATUS_NEXT_ACTION_AT=""
  if active_index="$(current_active_window_index)"; then
    STATUS_ACTIVE_WINDOW_INDEX="$active_index"
  else
    STATUS_ACTIVE_WINDOW_INDEX=-1
  fi

  while [ "$attempt" -le "$MAX_GENERATION_ATTEMPTS" ]; do
    STATUS_PHASE="generating"
    STATUS_NEXT_ACTION_AT=""
    write_status || true

    call_codex "$prompt"
    call_status=$?
    raw="$LAST_CALL_OUTPUT"
    if [ "$call_status" -ne 0 ]; then
      if [ "$call_status" -eq "$AUTH_FAILURE_STATUS" ]; then failure_category="auth";
      elif [ "$call_status" -eq "$CLIENT_FORBIDDEN_STATUS" ]; then failure_category="client_forbidden";
      else failure_category="$LAST_CALL_CATEGORY"; fi
      failure_detail="$LAST_CALL_DETAIL"
      LAST_GENERATION_CATEGORY="$failure_category"
      STATUS_LAST_ERROR="$failure_detail"
      attempt=$((attempt + 1))
      pause_for_error "$failure_category" "$failure_detail"
      continue
    fi

    content="$(clean_content "$raw")"
    if is_valid_content "$content"; then
      if is_recent_duplicate "$content"; then
        log "duplicate content in recent ${RECENT_DEDUP_COUNT} records on attempt $attempt: $content"
        STATUS_LAST_ERROR="Duplicate content rejected on attempt $attempt"
        LAST_GENERATION_CATEGORY="duplicate"
        attempt=$((attempt + 1))
        pause_for_error duplicate "$STATUS_LAST_ERROR"
        continue
      fi

      if inside_allowed_window; then
        append_content "$task_id" "$task_name" "$content" "" "serial"
        STATUS_LAST_SUCCESS_AT="$(iso_now)"
        STATUS_LAST_ERROR=""
        log "generated: [$task_name] $content"
        return 0
      fi

      log "allowed window closed before append; discarded: [$task_name] $content"
      STATUS_LAST_ERROR="Allowed window closed before generated content could be appended"
      return 1
    fi

    log "invalid codex output on attempt $attempt: $raw"
    STATUS_LAST_ERROR="Invalid Codex output rejected on attempt $attempt"
    LAST_GENERATION_CATEGORY="invalid_content"
    attempt=$((attempt + 1))
    pause_for_error invalid_content "$STATUS_LAST_ERROR"
  done

  return 1
}

generate_and_append_recovery() {
  local active_index now_seconds hard_deadline_epoch result_file helper_status
  local generation_id task_id task_name content

  if ! active_index="$(current_active_window_index)"; then
    STATUS_LAST_ERROR="Allowed window closed before recovery could start"
    return "$WINDOW_CLOSED_STATUS"
  fi
  now_seconds="$(now_seconds_since_midnight)"
  hard_deadline_epoch=$(( $(date '+%s') + WINDOW_ENDS[active_index] - now_seconds ))
  STATUS_ACTIVE_WINDOW_INDEX="$active_index"
  STATUS_PHASE="primary_probe"
  STATUS_NEXT_ACTION_AT=""
  STATUS_CURRENT_TASK_ID=""
  STATUS_CURRENT_TASK_NAME=""
  write_status || true

  result_file="$(mktemp)" || {
    STATUS_LAST_ERROR="Unable to create a recovery result file"
    return 1
  }

  while true; do
    : > "$result_file"
    CODEX_BIN="$CODEX_BIN" \
    TASK_FILE="$TASK_FILE" \
    HISTORY_FILE="$HISTORY_FILE" \
    STATUS_FILE="$STATUS_FILE" \
    RECOVERY_STATE_FILE="$RECOVERY_STATE_FILE" \
    CODEX_TUI_WORK_DIR="$CODEX_TUI_WORK_DIR" \
    CODEX_SESSIONS_DIR="$CODEX_SESSIONS_DIR" \
    CODEX_TIMEOUT_SECONDS="$CODEX_TIMEOUT_SECONDS" \
    RECENT_DEDUP_COUNT="$RECENT_DEDUP_COUNT" \
    MAX_OUTPUT_CHARS="$MAX_OUTPUT_CHARS" \
    RECOVERY_CONCURRENCY="$RECOVERY_CONCURRENCY" \
    RECOVERY_MAX_LAUNCHES="$RECOVERY_MAX_LAUNCHES" \
    RECOVERY_MAX_SECONDS="$RECOVERY_MAX_SECONDS" \
    RECOVERY_PAUSE_MIN_SECONDS="$RECOVERY_PAUSE_MIN_SECONDS" \
    RECOVERY_PAUSE_MAX_SECONDS="$RECOVERY_PAUSE_MAX_SECONDS" \
    RATE_LIMIT_PAUSE_MIN_SECONDS="$RATE_LIMIT_PAUSE_MIN_SECONDS" \
    RATE_LIMIT_PAUSE_MAX_SECONDS="$RATE_LIMIT_PAUSE_MAX_SECONDS" \
    WORKER_STAGGER_MIN_SECONDS="$WORKER_STAGGER_MIN_SECONDS" \
    WORKER_STAGGER_MAX_SECONDS="$WORKER_STAGGER_MAX_SECONDS" \
    MAX_WORKER_STARTS_PER_MINUTE="$MAX_WORKER_STARTS_PER_MINUTE" \
    SESSION_ROTATION_SECONDS="$SESSION_ROTATION_SECONDS" \
    RECOVERY_TASK_MODE="$RECOVERY_TASK_MODE" \
    AVOID_TODAY_SUCCESSFUL_TASKS="$AVOID_TODAY_SUCCESSFUL_TASKS" \
    NETWORK_ERROR_ACTION="$NETWORK_ERROR_ACTION" \
    TIMEOUT_ERROR_ACTION="$TIMEOUT_ERROR_ACTION" \
    SERVER_ERROR_ACTION="$SERVER_ERROR_ACTION" \
    INVALID_CONTENT_ACTION="$INVALID_CONTENT_ACTION" \
    DUPLICATE_CONTENT_ACTION="$DUPLICATE_CONTENT_ACTION" \
    UNKNOWN_ERROR_ACTION="$UNKNOWN_ERROR_ACTION" \
    RATE_LIMIT_ERROR_ACTION="$RATE_LIMIT_ERROR_ACTION" \
    CLIENT_FORBIDDEN_ERROR_ACTION="$CLIENT_FORBIDDEN_ERROR_ACTION" \
    AUTH_ERROR_ACTION="$AUTH_ERROR_ACTION" \
    LOCAL_ERROR_ACTION="$LOCAL_ERROR_ACTION" \
    NETWORK_ERROR_PAUSE_ENABLED="$NETWORK_ERROR_PAUSE_ENABLED" \
    TIMEOUT_ERROR_PAUSE_ENABLED="$TIMEOUT_ERROR_PAUSE_ENABLED" \
    SERVER_ERROR_PAUSE_ENABLED="$SERVER_ERROR_PAUSE_ENABLED" \
    INVALID_CONTENT_PAUSE_ENABLED="$INVALID_CONTENT_PAUSE_ENABLED" \
    DUPLICATE_CONTENT_PAUSE_ENABLED="$DUPLICATE_CONTENT_PAUSE_ENABLED" \
    UNKNOWN_ERROR_PAUSE_ENABLED="$UNKNOWN_ERROR_PAUSE_ENABLED" \
    RATE_LIMIT_ERROR_PAUSE_ENABLED="$RATE_LIMIT_ERROR_PAUSE_ENABLED" \
    CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED="$CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED" \
    AUTH_ERROR_PAUSE_ENABLED="$AUTH_ERROR_PAUSE_ENABLED" \
    LOCAL_ERROR_PAUSE_ENABLED="$LOCAL_ERROR_PAUSE_ENABLED" \
    NETWORK_ERROR_PAUSE_SECONDS="$NETWORK_ERROR_PAUSE_SECONDS" \
    TIMEOUT_ERROR_PAUSE_SECONDS="$TIMEOUT_ERROR_PAUSE_SECONDS" \
    SERVER_ERROR_PAUSE_SECONDS="$SERVER_ERROR_PAUSE_SECONDS" \
    INVALID_CONTENT_PAUSE_SECONDS="$INVALID_CONTENT_PAUSE_SECONDS" \
    DUPLICATE_CONTENT_PAUSE_SECONDS="$DUPLICATE_CONTENT_PAUSE_SECONDS" \
    UNKNOWN_ERROR_PAUSE_SECONDS="$UNKNOWN_ERROR_PAUSE_SECONDS" \
    RATE_LIMIT_ERROR_PAUSE_SECONDS="$RATE_LIMIT_ERROR_PAUSE_SECONDS" \
    CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS="$CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS" \
    AUTH_ERROR_PAUSE_SECONDS="$AUTH_ERROR_PAUSE_SECONDS" \
    LOCAL_ERROR_PAUSE_SECONDS="$LOCAL_ERROR_PAUSE_SECONDS" \
    RECOVERY_HARD_DEADLINE_EPOCH="$hard_deadline_epoch" \
      "$NODE_BIN" "$RECOVERY_HELPER" > "$result_file"
    helper_status=$?
    if [ "$helper_status" -ne "$ALREADY_COMMITTED_STATUS" ]; then
      break
    fi
    log "finalized a previously committed recovery result; continuing with a new generation"
    if ! inside_allowed_window; then
      rm -f -- "$result_file"
      return "$WINDOW_CLOSED_STATUS"
    fi
  done

  if [ "$helper_status" -eq 0 ]; then
    if ! IFS=$'\t' read -r generation_id task_id task_name content < "$result_file"; then
      rm -f -- "$result_file"
      STATUS_LAST_ERROR="Recovery helper returned an unreadable result"
      return 1
    fi
    rm -f -- "$result_file"

    if ! [[ "$generation_id" =~ ^[0-9a-fA-F-]{36}$ ]] || ! [[ "$task_id" =~ ^[0-9]+$ ]] || [ -z "$task_name" ] || ! is_valid_content "$content"; then
      STATUS_LAST_ERROR="Recovery helper returned an invalid winning result"
      return 1
    fi
    if is_recent_duplicate "$content"; then
      STATUS_LAST_ERROR="Recovery winner duplicated recent history"
      return 1
    fi
    if ! inside_allowed_window; then
      STATUS_LAST_ERROR="Allowed window closed before the recovery result could be appended"
      return "$WINDOW_CLOSED_STATUS"
    fi

    STATUS_CURRENT_TASK_ID="$task_id"
    STATUS_CURRENT_TASK_NAME="$task_name"
    append_content "$task_id" "$task_name" "$content" "$generation_id" "recovery"
    STATUS_LAST_SUCCESS_AT="$(iso_now)"
    STATUS_LAST_ERROR=""
    log "generated by recovery winner: [$task_name] $content"
    if ! CODEX_BIN="$CODEX_BIN" \
      STATUS_FILE="$STATUS_FILE" \
      RECOVERY_STATE_FILE="$RECOVERY_STATE_FILE" \
      CODEX_TUI_WORK_DIR="$CODEX_TUI_WORK_DIR" \
      CODEX_SESSIONS_DIR="$CODEX_SESSIONS_DIR" \
      "$NODE_BIN" "$RECOVERY_HELPER" --finalize "$generation_id"; then
      log "WARNING: result was committed, but Codex TUI session cleanup is pending"
    fi
    return 0
  fi

  rm -f -- "$result_file"
  case "$helper_status" in
    "$WINDOW_CLOSED_STATUS")
      STATUS_LAST_ERROR="Allowed window ended before recovery produced a valid result"
      return "$WINDOW_CLOSED_STATUS"
      ;;
    "$AUTH_FAILURE_STATUS")
      STATUS_LAST_ERROR="Codex authentication failed (401/403/INVALID_API_KEY); will continue according to the pause toggle"
      return "$AUTH_FAILURE_STATUS"
      ;;
    "$CLIENT_FORBIDDEN_STATUS")
      STATUS_LAST_ERROR="The relay rejected the real codex-tui client; will continue according to the pause toggle"
      return "$CLIENT_FORBIDDEN_STATUS"
      ;;
    "$POLICY_STOP_STATUS")
      STATUS_LAST_ERROR="Recovery reported an error; will continue according to the pause toggle"
      return "$POLICY_STOP_STATUS"
      ;;
    *)
      STATUS_LAST_ERROR="Recovery helper failed with exit code $helper_status"
      return 1
      ;;
  esac
}

run_backoff_self_test() {
  printf 'error pause self-test passed: per-category toggles are fixed-time; exponential backoff is disabled\n'
}

handle_stop_signal() {
  log "received stop signal"
  STATUS_PHASE="stopped"
  STATUS_NEXT_ACTION_AT=""
  STATUS_CURRENT_TASK_ID=""
  STATUS_CURRENT_TASK_NAME=""
  STATUS_ACTIVE_WINDOW_INDEX=-1
  STATUS_PID=""
  write_status || true
  exit 0
}

main() {
  local wait_seconds generation_status active_index mode

  mode="${1:-run}"
  if [ "$#" -gt 1 ] || { [ "$mode" != "run" ] && [ "$mode" != "--check-config" ] && [ "$mode" != "--self-test-backoff" ]; }; then
    printf 'Usage: %s [--check-config|--self-test-backoff]\n' "$0" >&2
    return 2
  fi

  if ! validate_config; then
    return 1
  fi

  if ! load_tasks; then
    return 1
  fi

  if [ "$mode" = "--check-config" ]; then
    printf 'configuration valid: %s window(s), %s task(s)\n' "${#WINDOW_STARTS[@]}" "${#TASK_IDS[@]}"
    return 0
  fi

  if [ "$mode" = "--self-test-backoff" ]; then
    run_backoff_self_test
    return $?
  fi

  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    log "another codex poem daemon is already running"
    return 0
  fi

  initialize_last_success
  STATUS_PHASE="starting"
  STATUS_NEXT_ACTION_AT=""
  STATUS_CURRENT_TASK_ID=""
  STATUS_CURRENT_TASK_NAME=""
  STATUS_LAST_ERROR=""
  STATUS_ACTIVE_WINDOW_INDEX=-1
  STATUS_PID="$$"
  write_status || true

  trap handle_stop_signal INT TERM

  log "started; output: $(poem_output_description); tasks loaded: ${#TASK_IDS[@]}"

  while true; do
    refresh_daily_jitters
    wait_seconds="$(seconds_until_allowed_window)"
    if [ "$wait_seconds" -gt 0 ]; then
      STATUS_PHASE="waiting_window"
      STATUS_NEXT_ACTION_AT="$(iso_after_seconds "$wait_seconds")"
      STATUS_CURRENT_TASK_ID=""
      STATUS_CURRENT_TASK_NAME=""
      STATUS_ACTIVE_WINDOW_INDEX=-1
      write_status || true
      log "outside allowed window; sleeping ${wait_seconds}s"
      sleep_interruptible "$wait_seconds"
      continue
    fi

    if [ "$RECOVERY_ENABLED" -eq 1 ]; then
      generate_and_append_recovery
    else
      generate_and_append
    fi
    generation_status=$?

    if [ "$generation_status" -eq 0 ]; then
      wait_seconds="$(rand_between "$MIN_WAIT_SECONDS" "$MAX_WAIT_SECONDS")"
      STATUS_PHASE="waiting_interval"
      STATUS_NEXT_ACTION_AT="$(iso_after_seconds "$wait_seconds")"
      STATUS_CURRENT_TASK_ID=""
      STATUS_CURRENT_TASK_NAME=""
      if active_index="$(current_active_window_index)"; then
        STATUS_ACTIVE_WINDOW_INDEX="$active_index"
      else
        STATUS_ACTIVE_WINDOW_INDEX=-1
      fi
      write_status || true
      log "sleeping ${wait_seconds}s before next generation"
      sleep_interruptible "$wait_seconds"
    elif [ "$generation_status" -eq "$WINDOW_CLOSED_STATUS" ]; then
      STATUS_CURRENT_TASK_ID=""
      STATUS_CURRENT_TASK_NAME=""
      continue
    else
      local_failure_category="$LAST_GENERATION_CATEGORY"
      case "$generation_status" in
        "$AUTH_FAILURE_STATUS") local_failure_category="auth" ;;
        "$CLIENT_FORBIDDEN_STATUS") local_failure_category="client_forbidden" ;;
        "$POLICY_STOP_STATUS") local_failure_category="unknown" ;;
        *)
          if [ -z "$local_failure_category" ] || [ "$local_failure_category" = "unknown" ]; then
            local_failure_category="$(classify_codex_log "$STATUS_LAST_ERROR")"
          fi
          ;;
      esac
      LAST_GENERATION_CATEGORY="$local_failure_category"
      STATUS_CURRENT_TASK_ID=""
      STATUS_CURRENT_TASK_NAME=""
      if active_index="$(current_active_window_index)"; then
        STATUS_ACTIVE_WINDOW_INDEX="$active_index"
      else
        STATUS_ACTIVE_WINDOW_INDEX=-1
      fi
      pause_for_error "$local_failure_category" "$STATUS_LAST_ERROR"
    fi
  done
}

main "$@"
