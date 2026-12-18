// /api/google - connect or disconnect the owner's Google account (Gmail + Calendar).
import { randomBytes } from 'node:crypto';
import { getStore } from '../lib/store.js';
import { json, readJson, query } from '../lib/http.js';
import { requireOwner } from '../lib/auth.js';
import { googleConfig, authUrl, connect } from '../lib/google.js';

const redirectUri = (req) => `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host) ? 'http' : 'https'}://${req.headers.host}/api/google`;
const back = (res, result) => { res.statusCode = 302; res.setHeader('Location', '/?google=' + result); res.setHeader('Cache-Control', 'no-store'); res.end(); };

export default async function handler(req, res) {
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  const who = await requireOwner(req, res, store, json);
  if (!who) return;
  const g = googleConfig();
  if (req.method === 'GET') {
    const q = query(req);
    if (!g.ready) return json(res, 409, { error: 'Google is not configured: set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and JARVIS_SECRET (32+ characters) on the server.' });
    if (q.has('start')) {
      const state = randomBytes(24).toString('base64url');
      await store.setState('google_state', { state, at: Date.now() });
      res.statusCode = 302; res.setHeader('Location', authUrl(g, redirectUri(req), state)); res.setHeader('Cache-Control', 'no-store'); return res.end();
    }
    if (q.has('code') || q.has('error')) {
      const saved = await store.getState('google_state'); await store.delState('google_state');
      if (!saved || saved.state !== q.get('state') || Date.now() - saved.at > 10 * 60 * 1000) return back(res, 'expired');
      if (q.has('error')) return back(res, 'declined');
      try { await connect(store, g, q.get('code'), redirectUri(req)); await store.log('integration', 'Google account connected (Gmail and Calendar)', { risk: 'confirm', deviceId: who.id }); return back(res, 'connected'); }
      catch (error) { console.error('google connect failed', error.message); return back(res, 'failed'); }
    }
    return json(res, 200, { configured: true, connected: !!(await store.getState('google')), redirectUri: redirectUri(req) });
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let body;
  try { body = await readJson(req, 2000); } catch { return json(res, 400, { error: 'Invalid request' }); }
  if (body.action === 'disconnect') { await store.delState('google'); await store.log('integration', 'Google account disconnected', { risk: 'notify', deviceId: who.id }); return json(res, 200, { connected: false }); }
  return json(res, 400, { error: 'Unknown action' });
}
