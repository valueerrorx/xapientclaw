// minimal cron scheduler: workspace/cron/schedule.json {name: "m h dom mon dow" | {cron, precheck}}, re-read every minute
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fireReminders } from './reminders.js';

const MACROS = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *' };
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function field(expr, [min, max]) {
  const set = new Set();
  for (const part of expr.split(',')) {
    const m = part.match(/^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!m) throw new Error(`ungültig: ${part}`);
    const lo = m[1] === '*' ? min : +m[2];
    const hi = m[1] === '*' ? max : m[3] !== undefined ? +m[3] : m[4] ? max : lo;  // "5/15" = from 5 to max
    const step = m[4] ? +m[4] : 1;
    if (lo < min || hi > max || lo > hi || step < 1) throw new Error(`außerhalb ${min}-${max}: ${part}`);
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}

export function parse(expr) {
  const f = (MACROS[expr.trim()] ?? expr).trim().split(/\s+/);
  if (f.length !== 5) throw new Error('5 Felder oder @hourly/@daily/@weekly/@monthly/@yearly');
  const [min, hour, dom, mon, dow] = f.map((e, i) => field(e, RANGES[i]));
  if (dow.has(7)) dow.add(0);  // 7 = sunday
  return { min, hour, dom, mon, dow, domAny: f[2] === '*', dowAny: f[4] === '*' };
}

export function matches(c, d) {
  const domOk = c.dom.has(d.getDate()), dowOk = c.dow.has(d.getDay());
  const day = c.domAny || c.dowAny ? domOk && dowOk : domOk || dowOk;  // classic cron: both restricted -> OR
  return day && c.min.has(d.getMinutes()) && c.hour.has(d.getHours()) && c.mon.has(d.getMonth() + 1);
}

export const scheduleFile = workspace => path.join(workspace, 'cron', 'schedule.json');

export function readSchedule(workspace) {
  try { return JSON.parse(fs.readFileSync(scheduleFile(workspace), 'utf8')); } catch { return {}; }
}

// entry = "expr" or {cron, precheck}
export const entryOf = v => (typeof v === 'string' ? { cron: v } : { cron: v?.cron, precheck: v?.precheck });

export const PRECHECK_SKIP = 3;  // precheck exit 3 = nothing to do -> no claude turn

// run precheck: {skip} | {extra: stdout} | {error} (error -> cron runs normally)
export function runPrecheck(cmd, cwd, timeoutMs = 60_000) {
  return new Promise(resolve => {
    execFile('bash', ['-c', cmd], { cwd, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout) => {
      if (!err) return resolve({ extra: String(stdout).trim().slice(0, 2000) });
      if (err.code === PRECHECK_SKIP) return resolve({ skip: true });
      resolve({ error: err.killed ? `timeout ${timeoutMs / 1000}s` : `exit ${err.code ?? err.signal}` });
    });
  });
}

// precheck then fire; precheck stdout goes as extra line into the prompt
export async function fireWithPrecheck(name, prompt, precheck, cwd, fire, log, timeoutMs) {
  if (!precheck) return fire(name, prompt);
  const r = await runPrecheck(precheck, cwd, timeoutMs);
  if (r.skip) return log(`cron ${name}: precheck -> skip`);
  if (r.error) log(`cron ${name}: precheck fehlgeschlagen (${r.error}), laeuft normal`);
  fire(name, r.extra ? `${prompt}\n\n[precheck] ${r.extra}` : prompt);
}

export function startScheduler(workspace, fire, log, send) {
  let reminding = false;  // no overlapping reminder runs
  const tick = () => {
    if (send && !reminding) {
      reminding = true;
      Promise.resolve().then(() => fireReminders(workspace, send, log)).catch(e => log('reminders:', e.message)).finally(() => { reminding = false; });
    }
    const now = new Date();
    for (const [name, val] of Object.entries(readSchedule(workspace))) {
      try {
        const { cron, precheck } = entryOf(val);
        if (!matches(parse(cron), now)) continue;
        const prompt = fs.readFileSync(path.join(workspace, 'cron', `${name}.md`), 'utf8').trim();
        fireWithPrecheck(name, prompt, precheck, workspace, fire, log).catch(e => log(`cron ${name}:`, e.message));
      } catch (e) { log(`cron ${name}:`, e.message); }
    }
    setTimeout(tick, 60_000 - (Date.now() % 60_000) + 500);  // next minute boundary
  };
  setTimeout(tick, 60_000 - (Date.now() % 60_000) + 500);
}
