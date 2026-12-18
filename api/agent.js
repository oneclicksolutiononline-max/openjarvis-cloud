// /api/agent - the Windows companion's only door. Bearer agent token required.
// The agent connects outwards and asks for work; nothing can connect to it.
import { getStore } from '../lib/store.js';
import { json, readJson, sleep, openSse } from '../lib/http.js';
import { requireAgent } from '../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  const device = await requireAgent(req, res, store, json);
  if (!device) return;
  let body;
  try { body = await readJson(req, 1_600_000); } catch { return json(res, 400, { error: 'Invalid request' }); }

  // Realtime push. The agent holds one outbound stream; commands arrive the
  // moment they are queued (Postgres NOTIFY). No polling by the agent.
  if (body.action === 'stream') {
    if (!store.listen) return json(res, 501, { error: 'Realtime push is not available on this database connection.', fallback: 'poll' });
    const sse = openSse(res);
    const life = Math.min(280, Math.max(2, Number(body.seconds) || 270)) * 1000;
    let busy = false; let again = false; let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const deliver = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try {
        do {
          again = false;
          if ((await store.getState('halt'))?.on) sse.send({ type: 'halt' });
          else for (const command of await store.claimCommands(device.id)) sse.send({ type: 'command', command });
        } while (again);
      } catch { finish(); }
      busy = false;
    };
    const unlisten = await store.listen((payload) => { if (payload === device.id || payload === '*') deliver(); });
    sse.send({ type: 'ready' });
    await deliver();
    const beat = setInterval(async () => {
      if (sse.closed) return finish();
      const alive = await store.touchDevice(device.id).catch(() => []);
      if (!alive.length) { sse.send({ type: 'revoked' }); return finish(); }
      sse.send({ type: 'ping' }); deliver(); // also a safety net for a missed notification
    }, Number(body.beatMs) >= 2000 ? Number(body.beatMs) : 20000);
    const timer = setTimeout(finish, life);
    res.on?.('close', finish);
    await done;
    clearInterval(beat); clearTimeout(timer);
    try { await unlisten(); } catch { /* already closed */ }
    sse.send({ type: 'reconnect' }); sse.end();
    return;
  }
  if (body.action === 'poll') {
    const wait = Math.min(25, Math.max(0, Number(body.wait) || 0)) * 1000;
    const started = Date.now();
    let closed = false; res.on?.('close', () => { closed = true; });
    for (;;) {
      if ((await store.getState('halt'))?.on) return json(res, 200, { halt: true, commands: [] });
      const commands = await store.claimCommands(device.id);
      if (commands.length || closed || Date.now() - started >= wait) return json(res, 200, { halt: false, commands });
      await sleep(700);
    }
  }
  if (body.action === 'result') {
    if (typeof body.id !== 'string') return json(res, 400, { error: 'Missing id' });
    const result = body.result && typeof body.result === 'object' ? body.result : {};
    const accepted = await store.finishCommand(device.id, body.id, body.ok === true, result);
    return json(res, accepted ? 200 : 409, { accepted });
  }
  return json(res, 400, { error: 'Unknown action' });
}
