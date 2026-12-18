// /api/activity - activity log and Emergency Stop.
import { getStore } from '../lib/store.js';
import { json, readJson } from '../lib/http.js';
import { requireOwner } from '../lib/auth.js';

export default async function handler(req, res) {
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  const who = await requireOwner(req, res, store, json);
  if (!who) return;
  if (req.method === 'GET') return json(res, 200, { activity: await store.listActivity(150), halted: !!(await store.getState('halt'))?.on });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let body;
  try { body = await readJson(req, 2000); } catch { return json(res, 400, { error: 'Invalid request' }); }
  if (body.action === 'stop') {
    await store.setState('halt', { on: true, at: new Date().toISOString(), by: who.id });
    await store.cancelAllCommands();
    await store.notify('*');
    await store.log('emergency_stop', 'EMERGENCY STOP pressed: all actions cancelled', { risk: 'confirm', deviceId: who.id });
    return json(res, 200, { halted: true });
  }
  if (body.action === 'release') {
    await store.setState('halt', { on: false, at: new Date().toISOString(), by: who.id });
    await store.log('emergency_stop', 'Emergency Stop released', { risk: 'confirm', deviceId: who.id });
    return json(res, 200, { halted: false });
  }
  return json(res, 400, { error: 'Unknown action' });
}
