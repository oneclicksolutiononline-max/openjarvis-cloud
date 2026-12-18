// /api/voice - keeps the ElevenLabs key on the server.
//   {action:'stt-token'}  -> single-use token for realtime speech recognition
//   {action:'tts', text}  -> streamed speech audio, counted against a monthly cap
import { getStore } from '../lib/store.js';
import { json, readJson } from '../lib/http.js';
import { requireOwner } from '../lib/auth.js';
import { config, voiceFor } from '../lib/config.js';

const EL = 'https://api.elevenlabs.io/v1';

export function speakable(text) {
  return String(text || '').replace(/https?:\/\/\S+/g, '').replace(/[`*_#>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 900);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { error: 'Method not allowed' }); }
  const cfg = config();
  let store;
  try { store = await getStore(); } catch { return json(res, 503, { error: 'Database unavailable.' }); }
  if (!(await requireOwner(req, res, store, json))) return;
  let body;
  try { body = await readJson(req, 6000); } catch { return json(res, 400, { error: 'Invalid request' }); }
  if (!cfg.eleven.key) return json(res, 409, { error: 'Streaming voice is not configured.', fallback: 'device' });

  if (body.action === 'stt-token') {
    const r = await fetch(`${EL}/single-use-token/realtime_scribe`, { method: 'POST', headers: { 'xi-api-key': cfg.eleven.key }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return json(res, 502, { error: 'Voice provider refused a speech token.', fallback: 'device', status: r.status });
    const data = await r.json();
    return json(res, 200, { token: data.token, model: cfg.eleven.sttModel });
  }

  if (body.action === 'tts') {
    const text = speakable(body.text);
    if (!text) return json(res, 400, { error: 'Nothing to say' });
    const lang = ['mr', 'hi', 'en'].includes(body.lang) ? body.lang : 'mr';
    const voiceId = voiceFor(lang, cfg.eleven.voices);
    if (!voiceId) return json(res, 409, { error: 'No voice selected.', fallback: 'device' });
    const totals = await store.usageTotals();
    if (totals.monthTtsChars + text.length > cfg.limits.ttsMonthlyChars) return json(res, 402, { error: 'Monthly premium-voice allowance used; switching to the device voice.', fallback: 'device' });
    const upstream = await fetch(`${EL}/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_22050_32`, {
      method: 'POST',
      headers: { 'xi-api-key': cfg.eleven.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: cfg.eleven.ttsModel, ...(typeof body.prev === 'string' ? { previous_text: body.prev.slice(-300) } : {}) }),
      signal: AbortSignal.timeout(30000)
    });
    if (!upstream.ok || !upstream.body) return json(res, 502, { error: 'Voice provider error.', fallback: 'device', status: upstream.status });
    await store.addUsage('elevenlabs-tts', { ttsChars: text.length });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('X-Jarvis-Voice-Lang', cfg.eleven.voices[lang] ? lang : 'mr');
    res.setHeader('Cache-Control', 'no-store');
    for await (const chunk of upstream.body) res.write(chunk);
    return res.end();
  }
  return json(res, 400, { error: 'Unknown action' });
}
