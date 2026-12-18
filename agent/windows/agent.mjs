#!/usr/bin/env node
// JARVIS Windows companion agent.
//   node agent.mjs pair <https://your-app.vercel.app> <6-digit code>
//   node agent.mjs run        (normally started automatically at sign-in)
//   node agent.mjs stop       local kill switch: refuse all actions until "resume"
//   node agent.mjs resume
// It only ever connects outwards to your JARVIS server and asks for work.
import { readFile, writeFile, mkdir, appendFile, access, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createActions, DEFAULT_APPS } from './actions.mjs';

export const dataDir = () => path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'JARVIS');
const files = (dir) => ({ config: path.join(dir, 'agent.json'), apps: path.join(dir, 'apps.json'), log: path.join(dir, 'activity.log'), stop: path.join(dir, 'STOP') });
const exists = (p) => access(p).then(() => true, () => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function checkServer(url) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('The server address must start with https://');
  return u.origin;
}

async function loadJson(file, fallback) { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; } }

export function createAgent({ dir = dataDir(), fetchImpl = fetch, actionsFactory = createActions, log = console.log } = {}) {
  const f = files(dir);
  const api = async (cfg, body, timeoutMs = 35000) => {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token };
    if (cfg.vercelBypass) headers['x-vercel-protection-bypass'] = cfg.vercelBypass;
    const r = await fetchImpl(cfg.server + '/api/agent', { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (r.status === 401) throw Object.assign(new Error('This laptop was unpaired from JARVIS. Run "pair" again.'), { fatal: true });
    if (!r.ok && r.status !== 409) throw new Error('Server answered ' + r.status);
    return r.json();
  };
  const record = async (line) => { await mkdir(dir, { recursive: true }); await appendFile(f.log, `${new Date().toISOString()} ${line}\n`); };

  return {
    files: f,
    async pair(serverUrl, code, { vercelBypass, allowScreen = true } = {}) {
      const server = checkServer(serverUrl);
      const headers = { 'Content-Type': 'application/json' };
      if (vercelBypass) headers['x-vercel-protection-bypass'] = vercelBypass;
      const r = await fetchImpl(server + '/api/session', { method: 'POST', headers, body: JSON.stringify({ action: 'pair', code: String(code), name: os.hostname() }), redirect: 'error' });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.role !== 'agent' || !data.token) throw new Error(data.error || 'Pairing failed. Create a fresh laptop code in the JARVIS app and try again.');
      await mkdir(dir, { recursive: true });
      await writeFile(f.config, JSON.stringify({ server, token: data.token, deviceId: data.deviceId, vercelBypass: vercelBypass || undefined, allowScreen, localConfirm: true }, null, 2), { mode: 0o600 });
      if (!(await exists(f.apps))) await writeFile(f.apps, JSON.stringify(DEFAULT_APPS, null, 2));
      await record('paired with ' + server);
      return { server, deviceId: data.deviceId };
    },
    async stop() { await mkdir(dir, { recursive: true }); await writeFile(f.stop, new Date().toISOString()); await record('LOCAL STOP engaged'); },
    async resume() { if (await exists(f.stop)) await unlink(f.stop); await record('local stop released'); },

    async handle(cfg, command, stopped) {
      const actions = actionsFactory({ settings: cfg, apps: await loadJson(f.apps, DEFAULT_APPS) });
      let ok = false; let result;
      if (stopped) result = { error: 'The laptop is in local STOP mode. Run "resume" on the laptop to allow actions.' };
      else {
        try { result = await actions.run(command.action, command.args, command.action + ' ' + JSON.stringify(command.args || {}).slice(0, 200)); ok = true; }
        catch (error) { result = { error: String(error.message || error).slice(0, 400) }; }
      }
      await record(`${ok ? 'OK ' : 'ERR'} ${command.action} ${JSON.stringify(command.args || {}).slice(0, 200)}${ok ? '' : ' -> ' + result.error}`);
      await api(cfg, { action: 'result', id: command.id, ok, result });
    },
    // Realtime: hold one outbound stream and act the moment the server pushes a
    // command. Returns 'poll' when the server cannot push, 'reconnect' otherwise.
    async stream({ seconds = 270, beatMs, signal } = {}) {
      const cfg = await loadJson(f.config, null);
      if (!cfg?.token) throw Object.assign(new Error('Not paired yet. Run: node agent.mjs pair <server> <code>'), { fatal: true });
      const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token };
      if (cfg.vercelBypass) headers['x-vercel-protection-bypass'] = cfg.vercelBypass;
      const r = await fetchImpl(cfg.server + '/api/agent', { method: 'POST', headers, body: JSON.stringify({ action: 'stream', seconds, beatMs }), redirect: 'error', signal: signal || AbortSignal.timeout((seconds + 40) * 1000) });
      if (r.status === 401) throw Object.assign(new Error('This laptop was unpaired from JARVIS. Run "pair" again.'), { fatal: true });
      if (r.status === 501) return 'poll';
      if (!r.ok || !r.body) throw new Error('Server answered ' + r.status);
      const decoder = new TextDecoder(); let buffer = '';
      for await (const chunk of r.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
          if (!line.startsWith('data: ')) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === 'command') await this.handle(cfg, event.command, await exists(f.stop));
          else if (event.type === 'revoked') throw Object.assign(new Error('This laptop was unpaired from JARVIS. Run "pair" again.'), { fatal: true });
          else if (event.type === 'reconnect') return 'reconnect';
        }
      }
      return 'reconnect';
    },
    // One poll cycle. Returns what happened so the loop (and tests) can react.
    async cycle(wait = 20) {
      const cfg = await loadJson(f.config, null);
      if (!cfg?.token) throw Object.assign(new Error('Not paired yet. Run: node agent.mjs pair <server> <code>'), { fatal: true });
      const stopped = await exists(f.stop);
      const reply = await api(cfg, { action: 'poll', wait: stopped ? 0 : wait }, (wait + 15) * 1000);
      if (reply.halt) return { halted: true, ran: 0 };
      let ran = 0;
      for (const command of reply.commands || []) { await this.handle(cfg, command, stopped); ran++; }
      return { halted: false, ran, stopped };
    },
    async run() {
      log('JARVIS agent running. Data folder: ' + dir);
      let failures = 0; let push = true;
      for (;;) {
        try {
          if (push) { if ((await this.stream()) === 'poll') { push = false; log('Server cannot push; falling back to polling.'); } failures = 0; continue; }
          const r = await this.cycle(20); failures = 0; if (r.halted || r.stopped) await sleep(4000);
        }
        catch (error) {
          if (error.fatal) { log(error.message); await record('FATAL ' + error.message); return 1; }
          failures++; await sleep(Math.min(60000, 2000 * 2 ** Math.min(failures, 5)));
        }
      }
    }
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [command, a, b] = process.argv.slice(2);
  const agent = createAgent();
  const flag = (name) => { const hit = process.argv.find((x) => x.startsWith(`--${name}=`)); return hit ? hit.split('=').slice(1).join('=') : undefined; };
  try {
    if (command === 'pair' && a && b) { const r = await agent.pair(a, b, { vercelBypass: flag('bypass'), allowScreen: flag('screen') !== 'off' }); console.log(`Paired with ${r.server}. Start with: node agent.mjs run`); }
    else if (command === 'run') process.exit(await agent.run());
    else if (command === 'stop') { await agent.stop(); console.log('STOP engaged. JARVIS cannot act on this laptop until you run: node agent.mjs resume'); }
    else if (command === 'resume') { await agent.resume(); console.log('Actions allowed again.'); }
    else console.log('Usage: node agent.mjs pair <server> <code> | run | stop | resume');
  } catch (error) { console.error(error.message); process.exit(1); }
}
