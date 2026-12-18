// /api/session - who am I, device pairing, device list. No passwords anywhere.
import { getStore } from '../lib/store.js';
import { json, readJson, query } from '../lib/http.js';
import { identify, requireOwner, deviceCookie, setupCodeMatches } from '../lib/auth.js';
import { config, voiceFor } from '../lib/config.js';
import { budgetStatus } from '../lib/budget.js';
import { integrationStatus, onlineAgent } from '../lib/tools.js';
import { newChallenge, register, verifyUnlock, removeCredential } from '../lib/webauthn.js';

export default async function handler(req, res) {
  const cfg = config();
  let store;
  try { store = await getStore(); } catch (error) {
    // Any database failure sends the app to the classic interface instead of a dead end.
    console.error('JARVIS database unavailable:', error.code || '', String(error.message || error).slice(0, 300));
    return json(res, 503, { error: error.code === 'NO_DATABASE' ? 'Owner setup required: DATABASE_URL is not configured.' : 'The JARVIS database could not be reached. Check DATABASE_URL.', setup: 'database' });
  }

  if (req.method === 'GET') {
    const who = await identify(req, store);
    if (!who || who.role !== 'owner') return json(res, 200, { authenticated: false });
    if (query(req).has('devices')) return json(res, 200, { devices: await store.listDevices() });
    const budget = await budgetStatus(store);
    const agent = await onlineAgent(store);
    return json(res, 200, {
      authenticated: true, device: { id: who.id, name: who.name, via: who.via },
      apiReady: !!cfg.anthropicKey, models: cfg.models, ownerName: cfg.ownerName || null,
      integrations: integrationStatus(cfg, { google: !!(await store.getState('google')), disabled: (await store.getState('settings'))?.disabled || [] }), reminders: await store.dueReminders(), agent: agent ? { id: agent.id, name: agent.name } : null,
      halted: !!(await store.getState('halt'))?.on,
      settings: { webSearch: (await store.getState('settings'))?.webSearch !== false && !((await store.getState('settings'))?.disabled || []).includes('web') },
      voice: { provider: cfg.eleven.key && voiceFor('mr', cfg.eleven.voices) ? 'elevenlabs' : 'device', languages: Object.keys(cfg.eleven.voices).filter((k) => cfg.eleven.voices[k]), ttsLeft: Math.max(0, cfg.limits.ttsMonthlyChars - budget.monthTtsChars) },
      budget: { dayUsd: budget.dayUsd, monthUsd: budget.monthUsd, dailyLimit: budget.limits.dailyUsd, monthlyLimit: budget.limits.monthlyUsd, blocked: budget.blocked, economy: budget.economy, searches: budget.monthSearches }
    });
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { error: 'Method not allowed' }); }
  let body;
  try { body = await readJson(req, 4000); } catch { return json(res, 400, { error: 'Invalid request' }); }

  // Redeeming a pairing code is the one thing an unknown device may do.
  if (body.action === 'pair') {
    const name = String(body.name || 'Device').slice(0, 60);
    let role = null;
    if (setupCodeMatches(body.code)) role = 'owner';
    else {
      const redeemed = await store.redeemPairCode(String(body.code || '').replace(/\D/g, ''));
      if (redeemed.error === 'locked') return json(res, 429, { error: 'Too many wrong codes. Wait 15 minutes.' });
      if (redeemed.error) return json(res, 403, { error: 'That code is wrong or has expired.' });
      role = redeemed.role;
    }
    const device = await store.createDevice(name, role);
    await store.log('pairing', `Paired new ${role} device "${device.name}"`, { risk: 'notify', deviceId: device.id });
    if (role === 'owner') return json(res, 200, { paired: true, role }, { 'Set-Cookie': deviceCookie(device.token) });
    return json(res, 200, { paired: true, role, deviceId: device.id, token: device.token });
  }

  const who = await requireOwner(req, res, store, json);
  if (!who) return;
  if (body.action === 'bio-challenge') return json(res, 200, { challenge: await newChallenge(store), rpId: String(req.headers.host).replace(/:\d+$/, '') });
  if (body.action === 'bio-register' || body.action === 'bio-verify') {
    const result = body.action === 'bio-register' ? await register(store, body, req.headers.host) : await verifyUnlock(store, body, req.headers.host);
    if (body.action === 'bio-register' || result.error) await store.log('security', body.action === 'bio-register' ? (result.ok ? 'Biometric unlock enabled on a device' : 'Biometric setup failed') : 'Biometric unlock failed: ' + result.error, { risk: 'notify', status: result.ok ? 'done' : 'failed', deviceId: who.id });
    return json(res, result.ok ? 200 : 403, result);
  }
  if (body.action === 'bio-remove' && typeof body.id === 'string') { await removeCredential(store, body.id); await store.log('security', 'Biometric unlock removed from a device', { risk: 'notify', deviceId: who.id }); return json(res, 200, { removed: true }); }
  if (body.action === 'pair-code') {
    const role = body.role === 'agent' ? 'agent' : 'owner';
    const code = await store.createPairCode(role);
    await store.log('pairing', `Created a ${role} pairing code`, { risk: 'notify', deviceId: who.id });
    return json(res, 200, { code, role, expiresInSeconds: 300 });
  }
  if (body.action === 'settings' && typeof body.integration === 'string' && typeof body.enabled === 'boolean') {
    const known = integrationStatus(cfg).filter((i) => !i.fixed).map((i) => i.id);
    if (!known.includes(body.integration)) return json(res, 400, { error: 'Unknown integration' });
    const current = (await store.getState('settings')) || {};
    const disabled = new Set(current.disabled || []);
    body.enabled ? disabled.delete(body.integration) : disabled.add(body.integration);
    const settings = { ...current, disabled: [...disabled], ...(body.integration === 'web' ? { webSearch: body.enabled } : {}) };
    await store.setState('settings', settings);
    await store.log('settings', `${body.integration} switched ${body.enabled ? 'ON' : 'OFF'}`, { risk: 'notify', deviceId: who.id });
    return json(res, 200, { settings });
  }
  if (body.action === 'reminder-delivered' && typeof body.id === 'string') { return json(res, 200, { delivered: await store.setReminder(body.id, 'delivered') }); }
  if (body.action === 'settings' && typeof body.webSearch === 'boolean') {
    const before = (await store.getState('settings')) || {};
    const settings = { ...before, webSearch: body.webSearch, disabled: (before.disabled || []).filter((d) => d !== 'web').concat(body.webSearch ? [] : ['web']) };
    await store.setState('settings', settings);
    await store.log('settings', 'Automatic web search switched ' + (body.webSearch ? 'ON' : 'OFF'), { risk: 'notify', deviceId: who.id });
    return json(res, 200, { settings });
  }
  if (body.action === 'revoke' && typeof body.id === 'string') {
    await store.revokeDevice(body.id);
    await store.log('pairing', 'Revoked device ' + body.id, { risk: 'notify', deviceId: who.id });
    return json(res, 200, { revoked: true });
  }
  return json(res, 400, { error: 'Unknown action' });
}
