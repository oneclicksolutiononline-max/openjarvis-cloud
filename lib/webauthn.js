// Biometric app lock (fingerprint / face / Windows Hello) using WebAuthn.
// The device keeps the private key; the server stores only the public key and
// checks every unlock signature.
import { createHash, createPublicKey, verify, randomBytes } from 'node:crypto';

const b64u = (s) => Buffer.from(String(s || ''), 'base64url');
const rpId = (host) => String(host || '').replace(/:\d+$/, '');

export async function newChallenge(store) {
  const challenge = randomBytes(32).toString('base64url');
  await store.setState('bio_challenge', { challenge, at: Date.now() });
  return challenge;
}
async function takeChallenge(store) {
  const saved = await store.getState('bio_challenge'); await store.delState('bio_challenge');
  return saved && Date.now() - saved.at < 2 * 60 * 1000 ? saved.challenge : null;
}
function checkClientData(raw, type, challenge, host) {
  let data; try { data = JSON.parse(b64u(raw).toString('utf8')); } catch { return 'Unreadable response'; }
  if (data.type !== type) return 'Wrong response type';
  if (!challenge || data.challenge !== challenge) return 'Challenge expired; try again';
  let origin; try { origin = new URL(data.origin); } catch { return 'Bad origin'; }
  if (origin.host !== host) return 'This response was made for a different site';
  return null;
}

export async function register(store, body, host) {
  const problem = checkClientData(body.clientDataJSON, 'webauthn.create', await takeChallenge(store), host);
  if (problem) return { error: problem };
  if (typeof body.id !== 'string' || body.id.length > 400 || typeof body.publicKey !== 'string') return { error: 'Incomplete registration' };
  try { createPublicKey({ key: b64u(body.publicKey), format: 'der', type: 'spki' }); } catch { return { error: 'This device\'s key type is not supported' }; }
  const list = ((await store.getState('bio')) || []).filter((c) => c.id !== body.id).slice(-9);
  list.push({ id: body.id, publicKey: body.publicKey, name: String(body.name || 'Device').slice(0, 60), at: new Date().toISOString() });
  await store.setState('bio', list);
  return { ok: true };
}

export async function verifyUnlock(store, body, host) {
  const problem = checkClientData(body.clientDataJSON, 'webauthn.get', await takeChallenge(store), host);
  if (problem) return { error: problem };
  const credential = ((await store.getState('bio')) || []).find((c) => c.id === body.id);
  if (!credential) return { error: 'This device is not registered for biometric unlock' };
  const auth = b64u(body.authenticatorData);
  if (auth.length < 37) return { error: 'Bad authenticator data' };
  if (!auth.subarray(0, 32).equals(createHash('sha256').update(rpId(host)).digest())) return { error: 'Wrong site' };
  if ((auth[32] & 0x05) !== 0x05) return { error: 'Biometric or PIN check was not performed' }; // user present + verified
  const signed = Buffer.concat([auth, createHash('sha256').update(b64u(body.clientDataJSON)).digest()]);
  let ok = false;
  try { ok = verify('sha256', signed, createPublicKey({ key: b64u(credential.publicKey), format: 'der', type: 'spki' }), b64u(body.signature)); } catch { ok = false; }
  return ok ? { ok: true } : { error: 'Signature check failed' };
}

export async function removeCredential(store, credentialId) {
  await store.setState('bio', ((await store.getState('bio')) || []).filter((c) => c.id !== credentialId));
}
