// End-to-end over real HTTP: owner browser -> API -> brain -> command queue ->
// real agent code -> (fake PowerShell) -> result -> Claude. Only Claude and
// PowerShell are faked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { freshStore, sseResponse } from './helpers.js';
import { createAgent } from '../agent/windows/agent.mjs';
import { createActions, insideRoots } from '../agent/windows/actions.mjs';
import { validateLaptop, toolDefinitions } from '../lib/tools.js';

let server; let base; let store; let script = []; const claudeCalls = []; const realFetch = globalThis.fetch;
const names = ['brain', 'session', 'agent', 'memory', 'activity', 'conversations', 'voice'];

before(async () => {
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-key', JARVIS_AUTH_MODE: 'dev', JARVIS_DAILY_USD: '50', JARVIS_MONTHLY_USD: '500' });
  delete process.env.VERCEL;
  store = await freshStore();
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
after(() => { globalThis.fetch = realFetch; server.close(); });

const owner = (pathname, body, headers = {}) => realFetch(base + pathname, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: body ? JSON.stringify(body) : undefined });
async function turn(body) {
  const r = await owner('/api/brain', body);
  const text = await r.text();
  return text.split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
}

test('unauthenticated and cross-site callers are refused', async () => {
  const outsiderStatus = await new Promise((resolve, reject) => { request(base + '/api/memory', { headers: { Host: 'jarvis.example.com' } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject).end(); });
  assert.equal(outsiderStatus, 401, 'no cookie, no bearer, not a trusted edge');
  const crossSite = await owner('/api/memory', { action: 'add', text: 'x' }, { Origin: 'https://evil.example' });
  assert.equal(crossSite.status, 403);
  assert.equal((await realFetch(base + '/api/agent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"poll"}' })).status, 401);
  assert.equal((await realFetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'pair', code: '000000' }) })).status, 403);
});

test('full laptop round trip: pair agent, Claude opens an app, result comes back', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'jarvis-agent-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'jarvis-home-'));
  await mkdir(path.join(home, 'Documents'), { recursive: true });
  await writeFile(path.join(home, 'Documents', 'Tender Report 2026.txt'), 'x');
  const psCalls = [];
  const roots = { documents: path.join(home, 'Documents'), desktop: path.join(home, 'Desktop'), downloads: path.join(home, 'Downloads'), pictures: path.join(home, 'Pictures') };
  const agent = createAgent({ dir, log: () => {}, actionsFactory: (o) => createActions({ ...o, roots, platform: 'win32', ps: async (scriptText, vars) => { psCalls.push({ scriptText, vars }); return scriptText.includes('MessageBox') ? 'Yes' : 'ok'; } }) });

  const { code } = await (await owner('/api/session', { action: 'pair-code', role: 'agent' })).json();
  assert.match(code, /^\d{6}$/);
  await agent.pair(base, code);
  const saved = JSON.parse(await readFile(agent.files.config, 'utf8'));
  assert.ok(saved.token.length > 30);
  assert.equal((await realFetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'pair', code }) })).status, 403, 'pair codes are single use');

  // An agent token must not open owner endpoints.
  assert.equal((await realFetch(base + '/api/memory', { headers: { Authorization: 'Bearer ' + saved.token, Host: 'x.example' } })).status, 401);

  await agent.cycle(0); // first contact marks the laptop online
  assert.ok((await (await owner('/api/session')).json()).agent, 'app shows the laptop as connected');

  script = [
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_a', name: 'laptop', input: { action: 'open_app', args: { app: 'Chrome' } } }, { type: 'tool_use', id: 'tu_b', name: 'laptop', input: { action: 'find_files', args: { query: 'tender' } } }] },
    { content: [{ type: 'text', text: '[[en]] Chrome is open and I found your tender report.' }] }
  ];
  let running = true;
  const worker = (async () => { while (running) { await agent.cycle(1); } })();
  const events = await turn({ text: 'open chrome and find my tender file' });
  running = false; await worker;

  assert.ok(events.some((e) => e.type === 'tool' && e.status === 'done' && /Open Chrome/.test(e.summary)));
  assert.equal(psCalls[0].vars.JARVIS_TARGET, 'chrome', 'argument travels as an environment variable, not script text');
  assert.ok(!psCalls[0].scriptText.includes('chrome'));
  const results = claudeCalls.at(-1).messages.at(-1).content;
  assert.match(results[1].content, /Tender Report 2026\.txt/);
  assert.match(await readFile(agent.files.log, 'utf8'), /OK  open_app/);
  const activity = (await (await owner('/api/activity')).json()).activity;
  assert.ok(activity.some((a) => a.kind === 'laptop' && a.status === 'done'));

  // Emergency Stop: queued work is cancelled and the agent is told to halt.
  await store.queueCommand(saved.deviceId, 'lock_screen', {});
  assert.equal((await (await owner('/api/activity', { action: 'stop' })).json()).halted, true);
  const halted = await agent.cycle(0);
  assert.deepEqual(halted, { halted: true, ran: 0 });
  await owner('/api/activity', { action: 'release' });

  // Local kill switch on the laptop itself.
  await agent.stop();
  await store.queueCommand(saved.deviceId, 'lock_screen', {});
  const before = psCalls.length;
  await agent.cycle(0);
  assert.equal(psCalls.length, before, 'nothing runs while the laptop is in local STOP');
  await agent.resume();

  // Revoking the device locks the agent out.
  await owner('/api/session', { action: 'revoke', id: saved.deviceId });
  await assert.rejects(agent.cycle(0), /unpaired/);
});

test('agent refuses anything outside its fixed, validated action set', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'jarvis-home-'));
  const roots = { documents: path.join(home, 'Documents'), desktop: path.join(home, 'Desktop'), downloads: path.join(home, 'Downloads'), pictures: path.join(home, 'Pictures') };
  const ran = [];
  const actions = createActions({ roots, platform: 'win32', settings: { allowScreen: false }, ps: async (s, v) => { ran.push(v); return s.includes('MessageBox') ? 'No' : 'ok'; } });
  await assert.rejects(actions.run('run_command', { command: 'del /s *' }), /Unsupported action/);
  await assert.rejects(actions.run('open_app', { app: 'powershell' }), /allowed app list/);
  await assert.rejects(actions.run('open_file', { path: path.join(roots.documents, 'x.exe') }), /Programs and scripts/);
  await assert.rejects(actions.run('open_file', { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts' }), /Only files in/);
  await assert.rejects(actions.run('delete_file', { path: path.join(roots.documents, '..', '..', 'secret.txt') }, 'delete'), /Declined on the laptop|Only files in/);
  await assert.rejects(actions.run('screenshot', {}), /switched off/);
  await assert.rejects(actions.run('open_url', { url: 'file:///C:/Windows' }), /Only web links/);
  assert.equal(insideRoots(path.join(roots.documents, 'a', 'b.txt'), roots), true);
  assert.equal(insideRoots(roots.documents + 'Evil/x.txt', roots), false);
  const doc = await actions.run('create_document', { name: 'Site Report', format: 'md', content: '# हेलो' });
  assert.match(doc.created, /JARVIS[\\/]Site Report\.md$/);
  assert.equal(await readFile(doc.created, 'utf8'), '# हेलो');
  assert.match((await actions.run('create_document', { name: 'Site Report', format: 'md', content: 'v2' })).created, /Site Report \(2\)\.md$/, 'never overwrites');
});

test('server-side validation of laptop requests', () => {
  assert.ok(validateLaptop('shell', {}).error);
  assert.ok(validateLaptop('set_volume', { level: 400 }).error);
  assert.ok(validateLaptop('open_url', { url: 'javascript:alert(1)' }).error);
  assert.ok(validateLaptop('create_document', { name: '..\\..\\evil', format: 'txt', content: 'x' }).error);
  assert.deepEqual(validateLaptop('set_volume', { level: 30, extra: 'ignored' }).args, { level: 30 });
  const laptop = toolDefinitions().find((t) => t.name === 'laptop');
  assert.ok(!laptop.input_schema.properties.action.enum.some((a) => /shell|command|exec/.test(a)));
});

test('memory can be viewed, edited and deleted by the owner; history syncs', async () => {
  const added = await (await owner('/api/memory', { action: 'add', text: 'Owner name is Sujit', kind: 'identity' })).json();
  await owner('/api/memory', { action: 'update', id: added.memory.id, text: 'Owner is called Sujit sir' });
  let list = (await (await owner('/api/memory')).json()).memories;
  assert.equal(list.find((m) => m.id === added.memory.id).body, 'Owner is called Sujit sir');
  await owner('/api/memory', { action: 'delete', id: added.memory.id });
  list = (await (await owner('/api/memory')).json()).memories;
  assert.ok(!list.some((m) => m.id === added.memory.id));

  script = [{ content: [{ type: 'text', text: '[[mr]] नमस्कार सर.' }] }];
  const events = await turn({ text: 'नमस्कार', voice: true });
  const cid = events.find((e) => e.type === 'meta').conversationId;
  const convo = await (await owner('/api/conversations?id=' + cid)).json();
  assert.deepEqual(convo.messages.map((m) => [m.role, m.text]), [['user', 'नमस्कार'], ['assistant', 'नमस्कार सर.']]);
  assert.ok((await (await owner('/api/conversations')).json()).conversations.some((c) => c.id === cid));
  const session = await (await owner('/api/session')).json();
  assert.equal(session.budget.dailyLimit, 50);
  assert.equal(session.voice.provider, 'device');
  assert.equal((await owner('/api/voice', { action: 'tts', text: 'hello' })).status, 409, 'premium voice reports honestly when not configured');
});
