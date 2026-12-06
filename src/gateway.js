#!/usr/bin/env node
// xapient gateway: chat channel (telegram|signal) <-> claude code master agent, plus local http for cron/agent
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { loadConfig, configArg } from './config.js';
import { createSignal } from './signal.js';
import { createTelegram } from './telegram.js';
import { runClaude } from './claude.js';
import { createSession } from './session.js';
import { startScheduler } from './scheduler.js';
import { createTranscriber } from './transcribe.js';
import { createTts } from './tts.js';

const cfg = loadConfig(configArg(process.argv.slice(2)));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const channel = cfg.channel === 'signal' ? createSignal(cfg.signal, log) : createTelegram(cfg.telegram, log);
const transcriber = createTranscriber(cfg.transcription, log);
const tts = createTts(cfg, log);
const owners = cfg.owners.map(String);
const owner = String(cfg.notifyChat ?? owners[0]);  // primary recipient for agent/cron messages (may be a group chat_id)
let lastTo = owner;  // recipient of the last ask -> gets replies of turns claude starts itself

// --- state (current session) ---
let state = { sessionId: null };
try { state = JSON.parse(fs.readFileSync(cfg.stateFile, 'utf8')); } catch {}
const saveState = () => fs.writeFileSync(cfg.stateFile, JSON.stringify(state, null, 2));

// --- serial job queue, one claude process at a time ---
const queue = [];
let busy = false;
let current = null;  // { origin, child, started }

function enqueue(job) { queue.push(job); pump(); }

let restartPending = false;  // set via /restart, exit once idle so systemd restarts with new code

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    try { await queue.shift()(); } catch (e) { log('job error', e.message); }
  }
  busy = false;
  if (restartPending) { log('restart'); process.exit(1); }  // non-zero so systemd Restart=on-failure brings us back
}

const stamp = () => new Date().toLocaleString('de-AT', { timeZone: process.env.TZ || 'Europe/Vienna' });
const HEARTBEAT_MS = (cfg.heartbeatSec ?? 60) * 1000;  // periodic status ping while a job runs (0 = off)
const STATUS_FILE = `${cfg.claude.workspace}/.heartbeat-status`;  // agent may write a short "what I'm doing" line here; shown in the heartbeat
const readStatus = () => { try { return fs.readFileSync(STATUS_FILE, 'utf8').trim().slice(0, 300); } catch { return ''; } };

let activity = null;  // live view of what the running claude process is doing (from stream-json events)

function liveStatus() {
  if (!activity) return '';
  const bits = [];
  if (activity.lastTool) bits.push(`grad: ${activity.lastTool}`);
  if (activity.subagents) bits.push(`${activity.subagents} subagent${activity.subagents > 1 ? 's' : ''}`);
  if (activity.tools) bits.push(`${activity.tools} tool-calls`);
  return bits.join(' · ');
}

function onEvent(evt) {
  if (!activity) return;
  if (evt.type === 'assistant' && evt.message?.content) {
    for (const b of evt.message.content) {
      if (b.type !== 'tool_use') continue;
      activity.tools++;
      activity.lastTool = b.name;
      if (/^(task|agent)$/i.test(b.name)) activity.subagents++;  // subagents launched (cumulative)
    }
  }
}

// Persistent session (one long-lived claude process). Set up at boot below; if it
// can't come up, usePersistent stays false and we use the per-turn `-p` path.
let session = null;
let usePersistent = false;

async function run(prompt, sessionId, origin) {
  activity = { tools: 0, subagents: 0, lastTool: null };
  if (usePersistent && session) {
    current = { origin, child: session.getChild(), started: Date.now() };
    try { return await session.ask(prompt); } finally { current = null; activity = null; }
  }
  const { child, done } = runClaude(cfg, prompt, sessionId, { XAPIENT_ORIGIN: origin }, onEvent);
  current = { origin, child, started: Date.now() };
  try { return await done; } finally { current = null; activity = null; }
}

// Turn without ask() (background agent finished -> task notification): reply to last requester.
function onUnsolicited(res) {
  if (res.sessionId) { state.sessionId = res.sessionId; saveState(); }
  const text = (res.text ?? '').trim();
  log(`done [unsolicited -> ${lastTo === owner ? 'owner' : 'other'}] turns=${res.turns} cost=${res.cost ?? '-'}`);
  if (text && text !== 'NOOP') channel.send(lastTo, text).catch(e => log('send failed', e.message));
}

if (cfg.claude.persistent) {
  session = createSession(cfg, onEvent, state.sessionId, onUnsolicited);
  try {
    await session.start();
    usePersistent = true;
    log('persistent session ready');
  } catch (e) {
    log('persistent start failed, falling back to -p:', e.message);
    session = null;
  }
}

// Boot notification: tell Thomas we (re)started and in which mode. Fires once per
// gateway start (the daemon stays up; per-turn claude spawns don't reboot it).
channel.send(owner, usePersistent
  ? `♻️ ${cfg.name} neu gestartet — 🟢 <b>persistent</b> (ein Dauerprozess, bleibt wach zwischen Turns)`
  : `♻️ ${cfg.name} neu gestartet — 🟡 per-turn (-p)`
).catch(() => {});

// Log whether the voice service is reachable (non-blocking; voice stays optional).
if (tts.enabled) tts.health().then(ok => log(`tts service ${ok ? 'reachable' : 'NOT reachable'} at ${tts.url} (mode=${state.voiceMode || 'auto'})`));

// First-run helper: on boot, tell the owner which optional features still need setup.
// Stays quiet once everything is in place (only messages when something is missing).
(async () => {
  if (cfg.setupHints === false) return;  // e.g. second instance without calendar/voice
  const warn = [];
  const calFile = `${cfg.claude.workspace}/private/calendars.json`;
  let cal = '';
  try { cal = fs.readFileSync(calFile, 'utf8'); } catch {}
  if (!cal || /DEINE-SCHULE|DEINE-ADRESSE/.test(cal)) warn.push('• Kalender: workspace/private/calendars.json mit echten iCal-URLs füllen (Morgen-Brief)');
  if (cfg.transcription?.enabled && cfg.transcription.model && !fs.existsSync(cfg.transcription.model)) warn.push('• Spracheingabe: whisper-Modell fehlt (install-debian.sh)');
  if (tts.enabled && !(await tts.health())) warn.push('• Sprachausgabe: TTS-Dienst nicht erreichbar — starten (~/tts/run-server.sh oder xapient-tts.service)');
  if (warn.length) channel.send(owner, `🔧 Setup-Hinweis — noch offen:\n${warn.join('\n')}`).catch(() => {});
})();

// Decide whether a reply should also be spoken. Only for interactive chat (not cron),
// and only via a channel that can send voice. Mode: aus=never, an=always, auto=only if
// the incoming message was itself a voice note.
function wantsVoice(origin, inboundVoice) {
  if (!tts.enabled || typeof channel.sendVoice !== 'function') return false;
  if (origin !== channel.name) return false;
  const mode = state.voiceMode || 'auto';
  if (mode === 'aus') return false;
  if (mode === 'an') return true;
  return !!inboundVoice;
}

// Fire-and-forget: the text reply already went out; synth+send voice separately so a
// slow or failing TTS can never block or break the actual answer.
function maybeSpeak(to, text, origin, inboundVoice) {
  if (!wantsVoice(origin, inboundVoice)) return;
  tts.synth(text)
    .then(ogg => ogg && channel.sendVoice(to, ogg))
    .catch(e => log('tts failed', e.message));
}

async function ask(prompt, origin, to = owner, opts = {}) {
  const interactive = !origin.startsWith('cron');  // cron replies are NOOP-silent -> no heartbeat
  const started = Date.now();
  lastTo = to;
  try { fs.unlinkSync(STATUS_FILE); } catch {}  // drop stale status from a previous job
  const typing = setInterval(() => channel.typing(to).catch(() => {}), channel.typingEveryMs);  // typing indicator expires
  channel.typing(to).catch(() => {});
  const heartbeat = interactive && HEARTBEAT_MS
    ? setInterval(() => {  // first ping after HEARTBEAT_MS; quick jobs stay quiet
        const mins = Math.round((Date.now() - started) / 60000);
        const extra = [liveStatus(), readStatus()].filter(Boolean).join('\n');  // live events + optional agent note
        channel.send(to, `⏳ dran seit ${mins} min${extra ? `\n${extra}` : ''}`).catch(() => {});
      }, HEARTBEAT_MS)
    : null;
  try {
    let res;
    try { res = await run(prompt, state.sessionId, origin); } catch (e) {
      if (!state.sessionId || !/no conversation found/i.test(e.message)) throw e;
      log('session lost, starting new one');  // resume target gone -> fresh session
      res = await run(prompt, null, origin);
    }
    if (res.sessionId) { state.sessionId = res.sessionId; saveState(); }
    log(`done [${origin}] turns=${res.turns} cost=${res.cost ?? '-'}`);
    const text = res.text.trim();
    if (text && text !== 'NOOP') {  // NOOP = agent stays silent
      await channel.send(to, text);
      maybeSpeak(to, text, origin, opts.inboundVoice);
    }
    // nightly: nach bestimmten Crons (z.B. dream) Session zuruecksetzen -> frischer, schlanker
    // Kontext; laedt CLAUDE.md + @USER.md + @MEMORY.md neu (Wichtiges bleibt via Memory erhalten)
    const resetAfter = (cfg.claude.resetAfterCron || []).map(n => `cron:${n}`);
    if (resetAfter.includes(origin)) {
      state.sessionId = null; saveState(); try { session?.reset(); } catch {}
      log('session reset after', origin);
    }
  } catch (e) {
    log('ask failed', e.message);
    await channel.send(to, `⚠️ ${e.message}`.slice(0, 1500)).catch(() => {});
  } finally {
    clearInterval(typing);
    if (heartbeat) clearInterval(heartbeat);
    try { fs.unlinkSync(STATUS_FILE); } catch {}  // status only lives for the duration of a job
    channel.typing(to, true).catch(() => {});
  }
}

// --- chat commands ---
const commands = {
  '/start': () => `${cfg.name} bereit. /help für Befehle.`,
  '/help': () => '/new – neue Session\n/stop – laufenden Job abbrechen + Queue leeren\n/status – Status\n/voice an|aus|auto – Sprachantworten',
  '/new': () => { state.sessionId = null; saveState(); session?.reset(); return '🆕 Neue Session beim nächsten Auftrag.'; },
  '/voice': (arg) => {
    const m = (arg || '').trim().toLowerCase();
    if (!['an', 'aus', 'auto'].includes(m)) return `🔊 Sprachmodus: <b>${state.voiceMode || 'auto'}</b>.\nNutze /voice an | aus | auto.`;
    state.voiceMode = m; saveState();
    const desc = m === 'an' ? 'immer zusätzlich Sprache' : m === 'aus' ? 'nur Text' : 'Sprache nur, wenn du mir eine Sprachnachricht schickst';
    return `🔊 Sprachmodus: <b>${m}</b> (${desc}).`;
  },
  '/stop': () => {
    queue.length = 0;
    if (!current) return 'Nichts läuft.';
    current.child.kill('SIGTERM');
    return `🛑 Abgebrochen (${current.origin}).`;
  },
  '/status': () => [
    `Session: ${state.sessionId ?? '–'}`,
    `Läuft: ${current ? `${current.origin} seit ${Math.round((Date.now() - current.started) / 1000)}s` : 'nein'}`,
    `Queue: ${queue.length}`,
    `Sprachmodus: ${state.voiceMode || 'auto'}`,
  ].join('\n'),
};

function attachmentLines(atts = []) {
  return atts.map(a => `[Anhang: ${a.path} (${a.contentType ?? '?'}${a.filename ? `, ${a.filename}` : ''})]`);
}

async function onMessage(msg) {
  const text = msg.text.trim();
  const cmd = commands[text.split(/\s/)[0].toLowerCase().replace(/@\w+$/, '')];  // strip telegram /cmd@botname
  if (cmd) return channel.send(msg.from, cmd(text.slice(text.split(/\s/)[0].length).trim()));  // pass args after the command
  const { transcripts, rest, failed } = await transcriber.process(msg.attachments);  // voice/audio -> text, rest passed as attachment
  for (const f of failed) {  // tell Thomas right away, agent gets a hint line below
    channel.send(msg.from, `⚠️ Sprachnachricht konnte nicht transkribiert werden (${f.reason}). Ich versuch's händisch – sonst bitte als Text.`).catch(() => {});
  }
  const sttFailed = failed.map(f => `[Transkription fehlgeschlagen: ${f.reason} – ${f.att.path}]`);
  const body = [text, ...transcripts, ...sttFailed, ...attachmentLines(rest)].filter(Boolean).join('\n');
  if (!body) return;
  log(`${channel.name} message`, body.slice(0, 80));
  const ack = busy ? `message received! in queue (#${queue.length + 1})` : 'message received! working...';
  channel.send(msg.from, ack).catch(() => {});  // immediate receipt confirmation
  const inboundVoice = transcripts.length > 0;  // incoming was a voice/audio note -> 'auto' mode speaks back
  const via = msg.group ? ` von ${msg.sender} in ${msg.group}` : owners.length > 1 && msg.sender ? ` von ${msg.sender} (id ${msg.from})` : '';  // which account/chat sent it
  enqueue(() => ask(`[${channel.name} ${stamp()}${via}] ${body}`, channel.name, msg.from, { inboundVoice }));
}

// --- local http api: /send (agent -> you), /inject (cron -> agent) ---
function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', d => { raw += d; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(e); } });
  });
}

function inject(name, prompt) {
  log('inject', name);
  enqueue(() => ask(`[cron:${name} ${stamp()}] ${prompt}`, `cron:${name}`));
}

const PHOTO_ROOTS = cfg.photoRoots;  // only these may be sent via /send-photo

const server = http.createServer(async (req, res) => {
  const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.headers['x-xapient-token'] !== cfg.http.token) return reply(401, { error: 'unauthorized' });
  try {
    const body = await readJson(req);
    const to = body.to == null ? owner : String(body.to);  // optional: another allowed account
    if (to !== owner && !owners.includes(to)) return reply(403, { error: `recipient not allowed: ${to}` });
    if (req.method === 'POST' && req.url === '/send') {
      if (!body.text) return reply(400, { error: 'text missing' });
      await channel.send(to, String(body.text));
      return reply(200, { ok: true });
    }
    if (req.method === 'POST' && req.url === '/send-photo') {
      const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
      if (!paths.length) return reply(400, { error: 'paths missing' });
      if (typeof channel.sendPhotos !== 'function') return reply(400, { error: `${channel.name}: photos not supported` });
      const files = [];
      for (const p of paths) {
        let real;
        try { real = fs.realpathSync(path.resolve(p)); } catch { return reply(400, { error: `not found: ${p}` }); }
        if (!PHOTO_ROOTS.some(r => real.startsWith(r + path.sep))) return reply(403, { error: `path not allowed: ${p}` });
        if (!fs.statSync(real).isFile()) return reply(400, { error: `not a file: ${p}` });
        files.push(real);
      }
      await channel.sendPhotos(to, files, body.caption ? String(body.caption) : undefined);
      return reply(200, { ok: true, count: files.length });
    }
    if (req.method === 'POST' && req.url === '/inject') {
      if (!body.prompt) return reply(400, { error: 'prompt missing' });
      const name = String(body.name ?? 'manual').replace(/[^\w-]/g, '');
      inject(name, body.prompt);
      return reply(202, { queued: true, position: queue.length });
    }
    if (req.method === 'POST' && req.url === '/restart') {
      if (cfg.http.allowRestart === false) return reply(403, { error: 'restart disabled' });  // instance may not restart itself
      restartPending = true;
      if (!busy) setTimeout(() => { log('restart'); process.exit(1); }, 500);  // non-zero -> systemd restarts (on-failure)
      return reply(202, { restart: busy ? 'after current job' : 'now' });
    }
    reply(404, { error: 'not found' });
  } catch (e) { reply(500, { error: e.message }); }
});

server.listen(cfg.http.port, cfg.http.host, () => log(`http on ${cfg.http.host}:${cfg.http.port}`));
channel.listen(onMessage, id => owners.includes(String(id)));
startScheduler(cfg.claude.workspace, inject, log, text => channel.send(owner, text));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { session?.kill(); current?.child?.kill('SIGTERM'); process.exit(0); });
