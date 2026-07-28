import { strict as assert } from 'node:assert';

const INTEGER_CONFIG_KEYS = Object.freeze([
  'minWaitSeconds', 'maxWaitSeconds', 'startJitterMaxSeconds',
  'errorWaitSeconds', 'maxGenerationAttempts', 'codexTimeoutSeconds',
  'recentDedupCount', 'maxOutputChars', 'recoveryConcurrency',
  'recoveryMaxLaunches', 'recoveryMaxSeconds', 'recoveryPauseMinSeconds',
  'recoveryPauseMaxSeconds', 'workerStaggerMinSeconds', 'workerStaggerMaxSeconds',
  'maxWorkerStartsPerMinute'
]);
const BOOLEAN_CONFIG_KEYS = Object.freeze(['recoveryEnabled', 'avoidTodaySuccessfulTasks']);
const CHOICE_CONFIG = Object.freeze({
  recoveryTaskMode: new Set(['distinct', 'same']),
  networkErrorAction: new Set(['refill', 'pause', 'stop']),
  timeoutErrorAction: new Set(['refill', 'pause', 'stop']),
  serverErrorAction: new Set(['refill', 'pause', 'stop']),
  invalidContentAction: new Set(['refill', 'pause', 'stop']),
  duplicateContentAction: new Set(['refill', 'pause', 'stop']),
  unknownErrorAction: new Set(['refill', 'pause', 'stop'])
});

export const CONFIG_KEYS = Object.freeze([
  ...INTEGER_CONFIG_KEYS, ...BOOLEAN_CONFIG_KEYS, ...Object.keys(CHOICE_CONFIG), 'windows'
]);

export const DEFAULT_CONFIG = Object.freeze({
  minWaitSeconds: 120,
  maxWaitSeconds: 180,
  startJitterMaxSeconds: 300,
  errorWaitSeconds: 60,
  maxGenerationAttempts: 3,
  codexTimeoutSeconds: 120,
  recentDedupCount: 100,
  maxOutputChars: 80,
  recoveryEnabled: false,
  recoveryConcurrency: 3,
  recoveryMaxLaunches: 30,
  recoveryMaxSeconds: 300,
  recoveryPauseMinSeconds: 5,
  recoveryPauseMaxSeconds: 20,
  workerStaggerMinSeconds: 1,
  workerStaggerMaxSeconds: 3,
  maxWorkerStartsPerMinute: 10,
  recoveryTaskMode: 'distinct',
  avoidTodaySuccessfulTasks: true,
  networkErrorAction: 'refill',
  timeoutErrorAction: 'refill',
  serverErrorAction: 'refill',
  invalidContentAction: 'refill',
  duplicateContentAction: 'refill',
  unknownErrorAction: 'pause',
  windows: [
    { start: '08:30', end: '12:00' },
    { start: '14:00', end: '18:00' },
    { start: '19:00', end: '23:00' }
  ]
});

const INT_LIMITS = {
  minWaitSeconds: [1, 86400], maxWaitSeconds: [1, 86400],
  startJitterMaxSeconds: [0, 86400], errorWaitSeconds: [1, 3600],
  maxGenerationAttempts: [1, 20], codexTimeoutSeconds: [1, 3600],
  recentDedupCount: [1, 10000], maxOutputChars: [1, 10000],
  recoveryConcurrency: [1, 10], recoveryMaxLaunches: [1, 100],
  recoveryMaxSeconds: [30, 3600], recoveryPauseMinSeconds: [1, 3600],
  recoveryPauseMaxSeconds: [1, 3600], workerStaggerMinSeconds: [0, 60],
  workerStaggerMaxSeconds: [0, 60], maxWorkerStartsPerMinute: [1, 600]
};

export function cloneDefaultConfig() {
  return structuredClone(DEFAULT_CONFIG);
}

function timeToMinutes(value, allowEndOfDay = false) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    if (allowEndOfDay && value === '24:00') return 1440;
    throw new Error(`invalid time: ${value}`);
  }
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

export function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('config must be an object');
  }
  const keys = Object.keys(input);
  if (keys.length !== CONFIG_KEYS.length || keys.some((key) => !CONFIG_KEYS.includes(key))) {
    throw new Error('config contains unknown or missing fields');
  }
  const output = {};
  for (const key of INTEGER_CONFIG_KEYS) {
    const value = input[key];
    const [min, max] = INT_LIMITS[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${key} must be an integer from ${min} to ${max}`);
    }
    output[key] = value;
  }
  for (const key of BOOLEAN_CONFIG_KEYS) {
    if (typeof input[key] !== 'boolean') throw new Error(`${key} must be a boolean`);
    output[key] = input[key];
  }
  for (const [key, choices] of Object.entries(CHOICE_CONFIG)) {
    if (typeof input[key] !== 'string' || !choices.has(input[key])) throw new Error(`${key} has an unsupported value`);
    output[key] = input[key];
  }
  if (output.minWaitSeconds > output.maxWaitSeconds) {
    throw new Error('minWaitSeconds cannot exceed maxWaitSeconds');
  }
  if (output.recoveryPauseMinSeconds > output.recoveryPauseMaxSeconds) {
    throw new Error('recoveryPauseMinSeconds cannot exceed recoveryPauseMaxSeconds');
  }
  if (output.workerStaggerMinSeconds > output.workerStaggerMaxSeconds) {
    throw new Error('workerStaggerMinSeconds cannot exceed workerStaggerMaxSeconds');
  }
  if (output.recoveryEnabled) {
    if (output.recoveryMaxLaunches < output.recoveryConcurrency) {
      throw new Error('recoveryMaxLaunches must allow one complete recovery pool');
    }
    if (output.recoveryMaxSeconds < output.codexTimeoutSeconds) {
      throw new Error('recoveryMaxSeconds cannot be shorter than codexTimeoutSeconds');
    }
    if (output.maxWorkerStartsPerMinute < output.recoveryConcurrency) {
      throw new Error('maxWorkerStartsPerMinute cannot be lower than recoveryConcurrency');
    }
  }
  if (!Array.isArray(input.windows) || input.windows.length < 1 || input.windows.length > 8) {
    throw new Error('windows must contain 1 to 8 entries');
  }
  let previousEnd = -1;
  output.windows = input.windows.map((window) => {
    if (!window || typeof window !== 'object' || Array.isArray(window)) throw new Error('invalid window');
    const start = timeToMinutes(window.start);
    const end = timeToMinutes(window.end, true);
    if (end <= start) throw new Error('window end must be after start');
    if (start < previousEnd) throw new Error('windows must be sorted and non-overlapping');
    previousEnd = end;
    return { start: window.start, end: window.end };
  });
  const shortest = output.windows.reduce((n, w) => Math.min(n, timeToMinutes(w.end, true) - timeToMinutes(w.start)), Infinity);
  if (output.startJitterMaxSeconds >= shortest * 60) {
    throw new Error('startJitterMaxSeconds must be shorter than every window');
  }
  return output;
}

export function validateTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 1000) throw new Error('tasks must contain 1 to 1000 entries');
  const seen = new Set();
  return tasks.map((task) => {
    if (!task || typeof task !== 'object' || Array.isArray(task)) throw new Error('invalid task');
    const keys = Object.keys(task).sort();
    assert.deepEqual(keys, ['hint', 'id', 'name']);
    if (!Number.isInteger(task.id) || task.id < 1 || task.id > 1000000 || seen.has(task.id)) throw new Error('task ids must be unique positive integers');
    if (typeof task.name !== 'string' || !task.name.trim() || task.name.length > 200 || /[\r\n\t|]/u.test(task.name)) throw new Error('invalid task name');
    if (typeof task.hint !== 'string' || !task.hint.trim() || task.hint.length > 2000 || /[\r\n\t|]/u.test(task.hint)) throw new Error('invalid task hint');
    seen.add(task.id);
    return { id: task.id, name: task.name.trim(), hint: task.hint.trim() };
  });
}

export function parseTasks(text) {
  const tasks = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim() || /^\s*#/u.test(line)) continue;
    const fields = line.split('|');
    if (fields.length !== 3) throw new Error('invalid task file format');
    const id = Number(fields[0]);
    tasks.push({ id, name: fields[1], hint: fields[2] });
  }
  return validateTasks(tasks);
}

export function formatTasks(tasks) {
  return `${validateTasks(tasks).map((task) => `${task.id}|${task.name}|${task.hint}`).join('\n')}\n`;
}

export function parseEnv(text) {
  const result = {};
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/u.exec(line.trim());
    if (match) result[match[1]] = match[2];
  }
  return result;
}

export function configToEnv(config) {
  const value = validateConfig(config);
  return {
    MIN_WAIT_SECONDS: String(value.minWaitSeconds), MAX_WAIT_SECONDS: String(value.maxWaitSeconds),
    START_JITTER_MAX_SECONDS: String(value.startJitterMaxSeconds), ERROR_WAIT_SECONDS: String(value.errorWaitSeconds),
    MAX_GENERATION_ATTEMPTS: String(value.maxGenerationAttempts), CODEX_TIMEOUT_SECONDS: String(value.codexTimeoutSeconds),
    RECENT_DEDUP_COUNT: String(value.recentDedupCount), MAX_OUTPUT_CHARS: String(value.maxOutputChars),
    RECOVERY_ENABLED: value.recoveryEnabled ? '1' : '0', RECOVERY_CONCURRENCY: String(value.recoveryConcurrency),
    RECOVERY_MAX_LAUNCHES: String(value.recoveryMaxLaunches), RECOVERY_MAX_SECONDS: String(value.recoveryMaxSeconds),
    RECOVERY_PAUSE_MIN_SECONDS: String(value.recoveryPauseMinSeconds), RECOVERY_PAUSE_MAX_SECONDS: String(value.recoveryPauseMaxSeconds),
    WORKER_STAGGER_MIN_SECONDS: String(value.workerStaggerMinSeconds), WORKER_STAGGER_MAX_SECONDS: String(value.workerStaggerMaxSeconds),
    MAX_WORKER_STARTS_PER_MINUTE: String(value.maxWorkerStartsPerMinute), RECOVERY_TASK_MODE: value.recoveryTaskMode,
    AVOID_TODAY_SUCCESSFUL_TASKS: value.avoidTodaySuccessfulTasks ? '1' : '0',
    NETWORK_ERROR_ACTION: value.networkErrorAction, TIMEOUT_ERROR_ACTION: value.timeoutErrorAction,
    SERVER_ERROR_ACTION: value.serverErrorAction, INVALID_CONTENT_ACTION: value.invalidContentAction,
    DUPLICATE_CONTENT_ACTION: value.duplicateContentAction, UNKNOWN_ERROR_ACTION: value.unknownErrorAction,
    ALLOWED_WINDOWS: value.windows.map((window) => `${window.start}-${window.end}`).join(',')
  };
}

export function envToConfig(env) {
  const config = cloneDefaultConfig();
  const mapping = {
    minWaitSeconds: 'MIN_WAIT_SECONDS', maxWaitSeconds: 'MAX_WAIT_SECONDS', startJitterMaxSeconds: 'START_JITTER_MAX_SECONDS',
    errorWaitSeconds: 'ERROR_WAIT_SECONDS', maxGenerationAttempts: 'MAX_GENERATION_ATTEMPTS', codexTimeoutSeconds: 'CODEX_TIMEOUT_SECONDS',
    recentDedupCount: 'RECENT_DEDUP_COUNT', maxOutputChars: 'MAX_OUTPUT_CHARS',
    recoveryConcurrency: 'RECOVERY_CONCURRENCY', recoveryMaxLaunches: 'RECOVERY_MAX_LAUNCHES',
    recoveryMaxSeconds: 'RECOVERY_MAX_SECONDS', recoveryPauseMinSeconds: 'RECOVERY_PAUSE_MIN_SECONDS',
    recoveryPauseMaxSeconds: 'RECOVERY_PAUSE_MAX_SECONDS', workerStaggerMinSeconds: 'WORKER_STAGGER_MIN_SECONDS',
    workerStaggerMaxSeconds: 'WORKER_STAGGER_MAX_SECONDS', maxWorkerStartsPerMinute: 'MAX_WORKER_STARTS_PER_MINUTE'
  };
  for (const [key, envKey] of Object.entries(mapping)) if (env[envKey] !== undefined) config[key] = Number(env[envKey]);
  const booleanMapping = { recoveryEnabled: 'RECOVERY_ENABLED', avoidTodaySuccessfulTasks: 'AVOID_TODAY_SUCCESSFUL_TASKS' };
  for (const [key, envKey] of Object.entries(booleanMapping)) {
    if (env[envKey] !== undefined) {
      if (!['0', '1'].includes(env[envKey])) throw new Error(`${envKey} must be 0 or 1`);
      config[key] = env[envKey] === '1';
    }
  }
  const choiceMapping = {
    recoveryTaskMode: 'RECOVERY_TASK_MODE', networkErrorAction: 'NETWORK_ERROR_ACTION',
    timeoutErrorAction: 'TIMEOUT_ERROR_ACTION', serverErrorAction: 'SERVER_ERROR_ACTION',
    invalidContentAction: 'INVALID_CONTENT_ACTION', duplicateContentAction: 'DUPLICATE_CONTENT_ACTION',
    unknownErrorAction: 'UNKNOWN_ERROR_ACTION'
  };
  for (const [key, envKey] of Object.entries(choiceMapping)) if (env[envKey] !== undefined) config[key] = env[envKey];
  if (env.ALLOWED_WINDOWS) {
    config.windows = env.ALLOWED_WINDOWS.split(',').map((entry) => {
      const match = /^(([01]\d|2[0-3]):[0-5]\d)-(([01]\d|2[0-3]):[0-5]\d|24:00)$/u.exec(entry);
      if (!match) throw new Error('invalid ALLOWED_WINDOWS value');
      return { start: match[1], end: match[3] };
    });
  }
  return validateConfig(config);
}
