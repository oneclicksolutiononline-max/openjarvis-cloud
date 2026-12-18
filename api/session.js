// /api/session - who am I, device pairing, device list. No passwords anywhere.
import { getStore } from '../lib/store.js';
import { json, readJson, query } from '../lib/http.js';
import { identify, requireOwner, deviceCookie, setupCodeMatches } from '../lib/auth.js';
import { config, voiceFor } from '../lib/config.js';
import { budgetStatus } from '../lib/budget.js';
import { integrationStatus, onlineAgent } from '../lib/tools.js';

export default async function handler(req, res) {
  const cfg = config();
  let store;
  try { store = await getStore(); } catch (error) { return json(res, 503, { error: error.code === 'NO_DATABASE' ? 'Owner setup required: DATABASE_URL is not configured.' : 'Database unavailable.', setup: 'database' }); }

  if (req.method === 'GET') {
    const who = await identify(req, store);
    if (!who || who.role !== 'owner') return json(res, 200, { authenticated: false });
    if (query(req).has('devices')) return json(res, 200, { devices: await store.listDevices() });
    const budget = await budgetStatus(store);
    const agent = await onlineAgent(store);
    return json(res, 200, {
      authenticated: true, device: { id: who.id, name: who.name, via: who.via },
      apiReady: !!cfg.anthropicKey, models: cfg.models, ownerName: cfg.ownerName || null,
      integrations: integrationStatus(cfg), agent: agent ? { id: agent.id, name: agent.name } : null,
      halted: !!(await store.getState('halt'))?.on,
      settings: { webSearch: (await store.getState('settings'))?.webSearch !== false },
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
  if (body.action === 'pair-code') {
    const role = body.role === 'agent' ? 'agent' : 'owner';
    const code = await store.createPairCode(role);
    await store.log('pairing', `Created a ${role} pairing code`, { risk: 'notify', deviceId: who.id });
    return json(res, 200, { code, role, expiresInSeconds: 300 });
  }
  if (body.action === 'settings' && typeof body.webSearch === 'boolean') {
    const settings = { ...((await store.getState('settings')) || {}), webSearch: body.webSearch };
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
