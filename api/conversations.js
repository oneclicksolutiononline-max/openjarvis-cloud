// /api/conversations - history synced across every paired device.
import { getStore } from '../lib/store.js';
import { json, readJson, query } from '../lib/http.js';
import { requireOwner } from '../lib/auth.js';
import { stripLang } from '../lib/brain.js';
import { sourcesFrom } from '../lib/claude.js';

export function displayMessages(rows) {
  const out = [];
  for (const row of rows) {
    const blocks = Array.isArray(row.content) ? row.content : [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (row.role === 'user') { if (!blocks.some((b) => b.type === 'tool_result') || text.trim()) { if (text.trim()) out.push({ role: 'user', text }); } continue; }
    const shown = stripLang(text).trim();
    const prev = out.at(-1);
    if (prev?.role === 'assistant' && prev.open) { prev.text = (prev.text + '\n\n' + shown).trim(); prev.sources = [...prev.sources, ...sourcesFrom(blocks)].slice(0, 16); }
    else out.push({ role: 'assistant', text: shown, sources: sourcesFrom(blocks), open: true });
  }
  return out.filter((m) => m.text).map(({ open, ...m }) => m);
}

export default async function handler(req, res) {
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  const who = await requireOwner(req, res, store, json);
  if (!who) return;
  if (req.method === 'GET') {
    const cid = query(req).get('id');
    if (!cid) return json(res, 200, { conversations: await store.listConversations(60) });
    const conversation = await store.getConversation(cid);
    if (!conversation) return json(res, 404, { error: 'Not found' });
    return json(res, 200, { conversation, messages: displayMessages(await store.getMessages(cid)), pending: !!(await store.getState('pending:' + cid)) });
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let body;
  try { body = await readJson(req, 2000); } catch { return json(res, 400, { error: 'Invalid request' }); }
  if (body.action === 'delete' && typeof body.id === 'string') { await store.deleteConversation(body.id); await store.delState('pending:' + body.id); return json(res, 200, { deleted: true }); }
  return json(res, 400, { error: 'Unknown action' });
}
