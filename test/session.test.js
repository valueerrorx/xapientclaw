// Tests for persistent session turn routing with a fake claude (run: npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSession } from '../src/session.js';

// fake claude: answers each turn, then starts two own turns (task notifications)
const FAKE = `#!/usr/bin/env node
const out = o => process.stdout.write(JSON.stringify(o) + '\\n');
const sid = 'sess-1'; let n = 0;
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const t = 'antwort ' + (++n) + ': ' + JSON.parse(line).message.content, k = n;
  out({ type: 'system', subtype: 'init', session_id: sid });
  out({ type: 'assistant', session_id: sid, message: { content: [{ type: 'text', text: t }] } });
  out({ type: 'result', session_id: sid, result: t, num_turns: 1 });
  setTimeout(() => {
    out({ type: 'assistant', session_id: sid, message: { content: [{ type: 'text', text: 'agent-ergebnis nach ' + k }] } });
    out({ type: 'result', session_id: sid, num_turns: 1 });
  }, 50);
  setTimeout(() => out({ type: 'result', session_id: sid, result: 'NOOP', num_turns: 1 }), 100);
});
`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('self-started turns go to onUnsolicited, asks resolve normally', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xapient-session-'));
  const bin = path.join(dir, 'fake-claude.cjs');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const cfg = { binDir: dir, claude: { bin, addDirs: [], workspace: dir } };
  const free = [];
  const s = createSession(cfg, null, null, res => free.push(res.text));
  try {
    await s.start();
    assert.equal((await s.ask('hallo')).text, 'antwort 1: hallo');
    await sleep(250);
    assert.equal((await s.ask('servus')).text, 'antwort 2: servus');
    await sleep(250);
    assert.deepEqual(free, ['agent-ergebnis nach 1', 'NOOP', 'agent-ergebnis nach 2', 'NOOP']);  // NOOP filter is the gateway's job
    assert.equal(s.sessionId, 'sess-1');
  } finally { s.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});
