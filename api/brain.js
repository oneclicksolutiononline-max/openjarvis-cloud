// POST /api/brain - one streamed turn of the central brain (server-sent events).
import { getStore } from '../lib/store.js';
import { json, readJson, openSse } from '../lib/http.js';
import { requireOwner } from '../lib/auth.js';
import { runTurn } from '../lib/brain.js';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function cleanInput(body) {
  if (!body || typeof body !== 'object') return null;
  const input = { voice: body.voice === true, resume: body.resume === true };
  if (body.conversationId !== undefined) { if (typeof body.conversationId !== 'string' || body.conversationId.length > 60) return null; input.conversationId = body.conversationId; }
  if (body.text !== undefined) { if (typeof body.text !== 'string' || body.text.length > 16000) return null; if (body.text.trim()) input.text = body.text.trim(); }
  if (typeof body.timezone === 'string' && body.timezone.length < 80) input.timezone = body.timezone;
  if (body.images !== undefined) {
    if (!Array.isArray(body.images) || body.images.length > 2) return null;
    input.images = [];
    for (const img of body.images) {
      if (!img || !IMAGE_TYPES.includes(img.media_type) || typeof img.data !== 'string' || img.data.length > 2_000_000 || !/^[A-Za-z0-9+/=]+$/.test(img.data)) return null;
      input.images.push({ media_type: img.media_type, data: img.data });
    }
  }
  if (body.approval !== undefined) {
    if (!body.approval || !['approve', 'deny'].includes(body.approval.decision)) return null;
    input.approval = { decision: body.approval.decision };
  }
  if (!input.text && !input.images?.length && !input.approval && !input.resume) return null;
  return input;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let store;
  try { store = await getStore(); } catch (error) { return json(res, 503, { error: error.code === 'NO_DATABASE' ? 'Owner setup required: DATABASE_URL is not configured.' : 'Database unavailable.' }); }
  if (!(await requireOwner(req, res, store, json))) return;
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON required' });
  let input;
  try { input = cleanInput(await readJson(req, 4_300_000)); } catch { input = null; }
  if (!input) return json(res, 400, { error: 'Invalid request' });

  const sse = openSse(res);
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try { await runTurn({ store, input, emit: (event) => sse.send(event), signal: abort.signal }); }
  catch (error) { console.error('brain failed', error); sse.send({ type: 'error', message: 'Something went wrong inside JARVIS. Please try again.' }); }
  sse.end();
}
