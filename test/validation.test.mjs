import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, configToEnv, envToConfig, formatTasks, parseTasks, validateConfig, validateTasks } from '../lib/validation.mjs';

test('default config passes strict validation', () => assert.deepEqual(validateConfig(DEFAULT_CONFIG), DEFAULT_CONFIG));
test('config rejects overlapping windows and unknown fields', () => {
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, extra: true }));
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, windows: [{ start: '10:00', end: '12:00' }, { start: '11:00', end: '13:00' }] }));
});
test('tasks round-trip through file format', () => {
  const tasks = validateTasks([{ id: 1, name: '测试', hint: '生成一句话' }]);
  assert.deepEqual(parseTasks(formatTasks(tasks)), tasks);
  assert.throws(() => validateTasks([{ id: 1, name: 'a|b', hint: 'x' }]));
});
test('config round-trips through ALLOWED_WINDOWS environment format', () => {
  const env = configToEnv(DEFAULT_CONFIG);
  assert.equal(env.ALLOWED_WINDOWS, '08:30-12:00,14:00-18:00,19:00-23:00');
  assert.equal(env.RECOVERY_ENABLED, '0');
  assert.equal(env.RECOVERY_TASK_MODE, 'distinct');
  assert.equal(env.SERVER_ERROR_ACTION, 'refill');
  assert.deepEqual(envToConfig(env), DEFAULT_CONFIG);
});
test('24:00 is accepted only as a window end', () => {
  assert.doesNotThrow(() => validateConfig({ ...DEFAULT_CONFIG, windows: [{ start: '20:00', end: '24:00' }] }));
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, windows: [{ start: '24:00', end: '24:00' }] }));
});

test('recovery configuration enforces resource and timing relationships', () => {
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, recoveryEnabled: true, recoveryConcurrency: 10, recoveryMaxLaunches: 9 }));
  assert.doesNotThrow(() => validateConfig({ ...DEFAULT_CONFIG, recoveryEnabled: true, recoveryConcurrency: 10, recoveryMaxLaunches: 10, maxWorkerStartsPerMinute: 10 }));
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, recoveryEnabled: true, recoveryMaxSeconds: 60, codexTimeoutSeconds: 120 }));
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, recoveryPauseMinSeconds: 20, recoveryPauseMaxSeconds: 5 }));
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, recoveryEnabled: true, maxWorkerStartsPerMinute: 2, recoveryConcurrency: 3 }));
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, serverErrorAction: 'ignore' }));
  assert.doesNotThrow(() => validateConfig({ ...DEFAULT_CONFIG, recoveryEnabled: true, recoveryConcurrency: 5, recoveryMaxLaunches: 30 }));
});

test('disabled recovery does not constrain serial timeout settings', () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.codexTimeoutSeconds = 600;
  config.recoveryMaxSeconds = 300;
  assert.equal(validateConfig(config).codexTimeoutSeconds, 600);
});
