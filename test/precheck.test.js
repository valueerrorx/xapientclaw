// Tests for cron precheck (run: npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { runPrecheck, fireWithPrecheck, entryOf } from '../src/scheduler.js';

const cwd = os.tmpdir();

test('entryOf: string and object', () => {
  assert.deepEqual(entryOf('*/5 * * * *'), { cron: '*/5 * * * *' });
  assert.deepEqual(entryOf({ cron: '0 7 * * *', precheck: 'true' }), { cron: '0 7 * * *', precheck: 'true' });
});

test('runPrecheck: skip, extra, error, timeout', async () => {
  assert.deepEqual(await runPrecheck('exit 3', cwd), { skip: true });
  assert.deepEqual(await runPrecheck('echo hallo', cwd), { extra: 'hallo' });
  assert.deepEqual(await runPrecheck('true', cwd), { extra: '' });
  assert.deepEqual(await runPrecheck('exit 1', cwd), { error: 'exit 1' });
  assert.deepEqual(await runPrecheck('sleep 5', cwd, 200), { error: 'timeout 0.2s' });
});

test('fireWithPrecheck: skip fires nothing, else prompt (+extra)', async () => {
  const fired = [], logs = [];
  const fire = (n, p) => fired.push([n, p]), log = (...a) => logs.push(a.join(' '));
  await fireWithPrecheck('a', 'P', 'exit 3', cwd, fire, log);
  await fireWithPrecheck('b', 'P', 'echo x', cwd, fire, log);
  await fireWithPrecheck('c', 'P', 'exit 2', cwd, fire, log);
  await fireWithPrecheck('d', 'P', undefined, cwd, fire, log);
  assert.deepEqual(fired, [['b', 'P\n\n[precheck] x'], ['c', 'P'], ['d', 'P']]);
  assert.ok(logs.some(l => /a: precheck -> skip/.test(l)) && logs.some(l => /c: precheck fehlgeschlagen \(exit 2\)/.test(l)));
});
