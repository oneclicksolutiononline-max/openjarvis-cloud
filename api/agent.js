// /api/agent - the Windows companion's only door. Bearer agent token required.
// The agent connects outwards and asks for work; nothing can connect to it.
import { getStore } from '../lib/store.js';
import { json, readJson, sleep } from '../lib/http.js';
import { requireAgent } from '../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  const device = await requireAgent(req, res, store, json);
  if (!device) return;
  let body;
  try { body = await readJson(req, 1_600_000); } catch { return json(res, 400, { error: 'Invalid request' }); }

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
