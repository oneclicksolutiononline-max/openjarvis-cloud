// Realtime push to the laptop, the saved web-search switch, and the rule that
// read-only integrations can never fetch credential endpoints.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { freshStore, sseResponse } from './helpers.js';
import { createAgent } from '../agent/windows/agent.mjs';
import { createActions } from '../agent/windows/actions.mjs';
import { safePath, toolDefinitions } from '../lib/tools.js';

let server; let base; let store; let script = []; const claudeCalls = []; const realFetch = globalThis.fetch;
before(async () => {
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-key', JARVIS_AUTH_MODE: 'dev', JARVIS_DAILY_USD: '50', JARVIS_MONTHLY_USD: '500' });
  delete process.env.VERCEL;
  store = await freshStore();
  const names = ['brain', 'session', 'agent', 'activity'];
  const handlers = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await import(`../api/${n}.js`)).default])));
  server = createServer((req, res) => handlers[new URL(req.url, 'http://x').pathname.split('/')[2]]?.(req, res) ?? res.end());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://localhost:' + server.address().port;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.anthropic.com/')) return realFetch(url, options);
    claudeCalls.push(JSON.parse(options.body));
    return sseResponse(script.shift());
  };
});
after(() => { globalThis.fetch = realFetch; server.closeAllConnections?.(); server.close(); });
const owner = (pathname, body) => realFetch(base + pathname, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: base }, body: body ? JSON.stringify(body) : undefined });

test('commands are pushed to the laptop the moment they are queued, with no polling', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'jarvis-push-'));
  const ran = [];
  const agent = createAgent({ dir, log: () => {}, actionsFactory: (o) => createActions({ ...o, platform: 'win32', ps: async (s, vars) => { ran.push({ vars, at: Date.now() }); return 'ok'; } }) });
  const { code } = await (await owner('/api/session', { action: 'pair-code', role: 'agent' })).json();
  const { deviceId } = await agent.pair(base, code);

  const stream = agent.stream({ seconds: 4, beatMs: 60000 }); // heartbeat far away: only a push can deliver
  await new Promise((r) => setTimeout(r, 400));

  const queuedAt = Date.now();
  const command = await store.queueCommand(deviceId, 'open_app', { app: 'excel' });
  let row;
  for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 25)); row = await store.getCommand(command.id); if (row.status === 'done') break; }
  assert.equal(row.status, 'done', 'pushed, executed and reported');
  assert.equal(ran[0].vars.JARVIS_TARGET, 'excel');
  assert.ok(ran[0].at - queuedAt < 1000, `delivered in ${ran[0].at - queuedAt} ms`);

  // Emergency Stop reaches the open stream and cancels queued work.
  await owner('/api/activity', { action: 'stop' });
  const blocked = await store.queueCommand(deviceId, 'lock_screen', {});
  await new Promise((r) => setTimeout(r, 300));
  assert.notEqual((await store.getCommand(blocked.id)).status, 'done');
  assert.equal(ran.length, 1);
  await owner('/api/activity', { action: 'release' });
  assert.equal(await stream, 'reconnect', 'stream ends cleanly and asks the agent to reconnect');
});

test('automatic web search switch is saved on the server and obeyed by the brain', async () => {
  assert.equal((await (await owner('/api/session')).json()).settings.webSearch, true, 'on by default');
  await owner('/api/session', { action: 'settings', webSearch: false });
  assert.equal((await (await owner('/api/session')).json()).settings.webSearch, false, 'persisted for every device');
  script = [{ content: [{ type: 'text', text: '[[en]] Web search is off.' }] }];
  await (await owner('/api/brain', { text: 'latest news?' })).text();
  const off = claudeCalls.at(-1);
  assert.ok(!off.tools.some((t) => t.name === 'web_search' || t.name === 'deep_research'));
  assert.match(off.system.at(-1).text, /web search OFF/);
  await owner('/api/session', { action: 'settings', webSearch: true });
  script = [{ content: [{ type: 'text', text: '[[en]] ok' }] }];
  await (await owner('/api/brain', { text: 'latest news?' })).text();
  assert.ok(claudeCalls.at(-1).tools.some((t) => t.name === 'web_search'));
});

test('read-only integrations cannot reach credential endpoints', () => {
  for (const bad of ['/v9/projects/x/env', '/v1/projects/abc/api-keys', '/v1/projects/abc/secrets', '/user/keys', '/repos/o/r/actions/secrets', '/zones/1/../../x', '/accounts/1/tokens'])
    assert.equal(safePath(bad), false, bad);
  for (const good of ['/user/repos?sort=pushed', '/v6/deployments?limit=5', '/zones', '/v1/projects'])
    assert.equal(safePath(good), true, good);
  const names = toolDefinitions({ ...baseCfg(), integrations: { cloudflareToken: 'x', supabaseToken: 'y' } }).map((t) => t.name);
  assert.ok(names.includes('cloudflare_read') && names.includes('supabase_read'));
  assert.ok(!toolDefinitions(baseCfg()).some((t) => t.name === 'cloudflare_read'), 'not offered unless configured');
});
function baseCfg() { return { webSearchType: 'web_search_20250305', limits: { searchMax: 5 }, integrations: {} }; }
