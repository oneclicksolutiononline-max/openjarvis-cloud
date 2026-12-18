// The premium voice is chosen from the language of the reply; Marathi is the default.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, fakeReqRes } from './helpers.js';
import voice from '../api/voice.js';
import session from '../api/session.js';

const realFetch = globalThis.fetch; let calls = [];
const VOICE_KEYS = ['ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID', 'ELEVENLABS_VOICE_ID_MR', 'ELEVENLABS_VOICE_ID_HI', 'ELEVENLABS_VOICE_ID_EN', 'JARVIS_TTS_MONTHLY_CHARS'];
before(() => {
  Object.assign(process.env, { JARVIS_AUTH_MODE: 'dev' }); delete process.env.VERCEL;
  globalThis.fetch = async (url, options) => { calls.push({ url: String(url), body: JSON.parse(options.body) }); return new Response(new Uint8Array([1, 2, 3]), { status: 200 }); };
});
after(() => { globalThis.fetch = realFetch; for (const k of VOICE_KEYS) delete process.env[k]; });
beforeEach(async () => { await freshStore(); calls = []; for (const k of VOICE_KEYS) delete process.env[k]; Object.assign(process.env, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID_MR: 'voice-mr', ELEVENLABS_VOICE_ID_HI: 'voice-hi' }); });

async function speak(body) {
  const { req, res, out } = fakeReqRes({ body: { action: 'tts', ...body }, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' } });
  await voice(req, res);
  return out;
}
const usedVoice = () => calls.at(-1).url.match(/text-to-speech\/([^/]+)\/stream/)[1];

test('Marathi replies use the Marathi voice, Hindi replies the Hindi voice', async () => {
  assert.equal((await speak({ text: 'नमस्कार सर, मी तयार आहे.', lang: 'mr' })).status, 200);
  assert.equal(usedVoice(), 'voice-mr');
  await speak({ text: 'नमस्ते सर, मैं तैयार हूँ।', lang: 'hi' });
  assert.equal(usedVoice(), 'voice-hi');
});

test('Marathi is the default for English, unknown or missing languages', async () => {
  for (const lang of ['en', 'fr', undefined, 42]) { await speak({ text: 'Good morning, sir.', lang }); assert.equal(usedVoice(), 'voice-mr', String(lang)); }
  process.env.ELEVENLABS_VOICE_ID_EN = 'voice-en';
  await speak({ text: 'Good morning, sir.', lang: 'en' });
  assert.equal(usedVoice(), 'voice-en', 'an English voice is used once one is configured');
});

test('falls back sensibly when a voice is missing, and reports what is configured', async () => {
  delete process.env.ELEVENLABS_VOICE_ID_HI;
  await speak({ text: 'नमस्ते सर।', lang: 'hi' });
  assert.equal(usedVoice(), 'voice-mr');
  delete process.env.ELEVENLABS_VOICE_ID_MR; process.env.ELEVENLABS_VOICE_ID = 'legacy-voice';
  await speak({ text: 'नमस्कार.', lang: 'mr' });
  assert.equal(usedVoice(), 'legacy-voice', 'the older single-voice setting still works');
  delete process.env.ELEVENLABS_VOICE_ID;
  assert.equal((await speak({ text: 'नमस्कार.', lang: 'mr' })).status, 409, 'no voice at all: the app is told to use the device voice');

  Object.assign(process.env, { ELEVENLABS_VOICE_ID_MR: 'voice-mr', ELEVENLABS_VOICE_ID_HI: 'voice-hi' });
  const { req, res, out } = fakeReqRes({ method: 'GET', url: '/api/session', headers: { host: 'localhost:3000' } });
  await session(req, res);
  assert.equal(out.data.voice.provider, 'elevenlabs');
  assert.deepEqual(out.data.voice.languages, ['mr', 'hi']);
});

test('premium characters are counted and capped across both voices', async () => {
  process.env.JARVIS_TTS_MONTHLY_CHARS = '30';
  assert.equal((await speak({ text: 'नमस्कार सर, मी तयार आहे.', lang: 'mr' })).status, 200);
  assert.equal((await speak({ text: 'नमस्ते सर, मैं तैयार हूँ।', lang: 'hi' })).status, 402);
  assert.equal(calls.length, 1, 'nothing is sent to the provider once the cap is reached');
});
