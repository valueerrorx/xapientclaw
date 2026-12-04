// config loader: explicit path | XAPIENT_CONFIG | ROOT/config.json; ~ and relative paths resolve against the config's dir
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// gateway passes --config=PATH; tools inherit it via XAPIENT_CONFIG
export const configArg = argv => argv.find(a => a.startsWith('--config='))?.slice(9) ?? null;

export function loadConfig(explicit = null) {
  const file = path.resolve(explicit ?? process.env.XAPIENT_CONFIG ?? path.join(ROOT, 'config.json'));
  process.env.XAPIENT_CONFIG = file;  // inherited by claude -> bin tools address this instance
  const base = path.dirname(file);
  const expand = p => path.resolve(base, p.replace(/^~(?=$|\/)/, os.homedir()));  // ~ and relative -> absolute
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.name ??= 'xapient';
  cfg.claude.workspace = expand(cfg.claude.workspace ?? 'workspace');
  cfg.claude.addDirs = (cfg.claude.addDirs ?? []).map(expand);
  cfg.channel ??= 'telegram';
  if (cfg.signal) cfg.signal.attachmentsDir = expand(cfg.signal.attachmentsDir ?? '~/.local/share/signal-cli/attachments');
  if (cfg.telegram) {
    cfg.telegram.inboxDir = expand(cfg.telegram.inboxDir ?? path.join(cfg.claude.workspace, 'inbox'));
    if (cfg.telegram.tokenFile) cfg.telegram.token = fs.readFileSync(expand(cfg.telegram.tokenFile), 'utf8').trim();  // token outside config
    cfg.telegram.groups = (cfg.telegram.groups ?? []).map(String);  // allowed group chat_ids
  }
  cfg.stateFile = expand(cfg.stateFile ?? 'state.json');
  cfg.tts = {  // local kittentts voice service (tts/server.py, /opt/kitten-tts); defaults work without config.json entry
    url: cfg.tts?.url ?? 'http://127.0.0.1:8765',
    enabled: cfg.tts?.enabled ?? true,
    timeoutMs: cfg.tts?.timeoutMs ?? 90000,
    maxChars: cfg.tts?.maxChars ?? 600,  // longer replies: speak a lead-in, full text still goes as message
  };
  if (cfg.transcription) {
    if (cfg.transcription.whisperCli) cfg.transcription.whisperCli = expand(cfg.transcription.whisperCli);
    if (cfg.transcription.model) cfg.transcription.model = expand(cfg.transcription.model);
  }
  cfg.photoRoots = (cfg.photoRoots ?? ['/home/xapient', '/srv/data/thomas/GIT']).map(expand);  // allowed for /send-photo
  cfg.binDir = path.join(ROOT, 'bin');
  return cfg;
}
