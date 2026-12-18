// Who is calling?
//
//  * owner  - one of the owner's browsers/phones. Proven by an httpOnly device
//             cookie, or (when JARVIS_AUTH_MODE=vercel on Vercel) by the fact
//             that Vercel Authentication already let the request through.
//  * agent  - the Windows companion. Always a bearer device token; an agent
//             token can never call owner endpoints (brain, memory, pairing).
//
// No password exists anywhere: new devices join with a 6 digit code that an
// already trusted device generates and that lives for five minutes.
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { cookies, sameOrigin } from './http.js';

export const COOKIE = 'jarvis_device';

export function deviceCookie(token, { clear = false } = {}) {
  const secure = config().onVercel ? ' Secure;' : '';
  return `${COOKIE}=${clear ? '' : encodeURIComponent(token)}; Path=/; HttpOnly;${secure} SameSite=Strict; Max-Age=${clear ? 0 : 60 * 60 * 24 * 365}`;
}

function bearer(req) {
  const h = String(req.headers.authorization || '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

function edgeTrusted(req) {
  const cfg = config();
  if (cfg.onVercel && cfg.authMode === 'vercel') return true; // Vercel Authentication guards every path.
  if (!cfg.onVercel && cfg.authMode === 'dev') return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(req.headers.host || ''));
  return false;
}

export async function identify(req, store) {
  const token = bearer(req);
  if (token) {
    const device = await store.deviceByToken(token);
    return device ? { ...device, via: 'bearer' } : null;
  }
  const cookie = cookies(req)[COOKIE];
  if (cookie) {
    const device = await store.deviceByToken(cookie);
    if (device && device.role === 'owner') return { ...device, via: 'cookie' };
  }
  if (edgeTrusted(req)) return { id: 'edge', name: 'Vercel session', role: 'owner', via: 'edge' };
  return null;
}

// Guard for owner endpoints. Returns the caller or null after writing the error.
export async function requireOwner(req, res, store, json) {
  const who = await identify(req, store);
  if (!who || who.role !== 'owner') { json(res, 401, { error: 'Not authorised. Pair this device first.' }); return null; }
  if (req.method !== 'GET' && who.via !== 'bearer') {
    if (!sameOrigin(req)) { json(res, 403, { error: 'Request rejected' }); return null; }
  }
  return who;
}

export async function requireAgent(req, res, store, json) {
  const token = bearer(req);
  const device = token ? await store.deviceByToken(token) : null;
  if (!device || device.role !== 'agent') { json(res, 401, { error: 'Agent token invalid or revoked' }); return null; }
  return device;
}

export function setupCodeMatches(code) {
  const expected = (process.env.JARVIS_SETUP_CODE || '').trim();
  if (expected.length < 16 || typeof code !== 'string') return false;
  const a = Buffer.from(code); const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
