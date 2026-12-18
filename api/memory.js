// /api/memory - the owner can see, edit and delete everything JARVIS remembers.
import { getStore } from '../lib/store.js';
import { json, readJson } from '../lib/http.js';
import { requireOwner } from '../lib/auth.js';

export default async function handler(req, res) {
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  const who = await requireOwner(req, res, store, json);
  if (!who) return;
  if (req.method === 'GET') return json(res, 200, { memories: await store.listMemories(500) });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let body;
  try { body = await readJson(req, 8000); } catch { return json(res, 400, { error: 'Invalid request' }); }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (body.action === 'add' && text) { const m = await store.saveMemory(text, body.kind || 'fact'); await store.log('memory', 'Owner added a memory', { deviceId: who.id }); return json(res, 200, { memory: m }); }
  if (body.action === 'update' && text && typeof body.id === 'string') { const ok = await store.updateMemory(body.id, text); await store.log('memory', 'Owner edited a memory', { deviceId: who.id }); return json(res, ok ? 200 : 404, { updated: ok }); }
  if (body.action === 'delete' && typeof body.id === 'string') { const ok = await store.deleteMemory(body.id); await store.log('memory', 'Owner deleted a memory', { deviceId: who.id }); return json(res, ok ? 200 : 404, { deleted: ok }); }
  if (body.action === 'clear' && body.confirm === 'DELETE ALL') { await store.clearMemories(); await store.log('memory', 'Owner erased all memories', { risk: 'confirm', deviceId: who.id }); return json(res, 200, { cleared: true }); }
  return json(res, 400, { error: 'Unknown action' });
}
