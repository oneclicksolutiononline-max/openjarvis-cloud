// Biometric unlock: the server verifies a real ECDSA signature from the device key.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { freshStore } from './helpers.js';
import { newChallenge, register, verifyUnlock, removeCredential } from '../lib/webauthn.js';

const HOST = 'jarvis.example.com';
const b = (v) => Buffer.from(v).toString('base64url');
let store; let keys; let spki;
beforeEach(async () => { store = await freshStore(); keys = generateKeyPairSync('ec', { namedCurve: 'P-256' }); spki = keys.publicKey.export({ format: 'der', type: 'spki' }); });

const clientData = (type, challenge, origin = 'https://' + HOST) => b(JSON.stringify({ type, challenge, origin }));
function assertion(challenge, { host = HOST, flags = 0x05, origin, privateKey = keys.privateKey } = {}) {
  const authenticatorData = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from([flags]), Buffer.alloc(4)]);
  const cdj = clientData('webauthn.get', challenge, origin);
  const signature = sign('sha256', Buffer.concat([authenticatorData, createHash('sha256').update(Buffer.from(cdj, 'base64url')).digest()]), privateKey);
  return { id: 'cred-1', authenticatorData: b(authenticatorData), clientDataJSON: cdj, signature: b(signature) };
}
async function enrol() { const c = await newChallenge(store); return register(store, { id: 'cred-1', publicKey: b(spki), clientDataJSON: clientData('webauthn.create', c) }, HOST); }

test('a registered device unlocks with a valid signature', async () => {
  assert.deepEqual(await enrol(), { ok: true });
  assert.deepEqual(await verifyUnlock(store, assertion(await newChallenge(store)), HOST), { ok: true });
});

test('unlock is refused for replay, wrong key, wrong site, missing biometric check, or unknown device', async () => {
  await enrol();
  const first = await newChallenge(store); const a = assertion(first);
  assert.ok((await verifyUnlock(store, a, HOST)).ok);
  assert.match((await verifyUnlock(store, a, HOST)).error, /expired/, 'a challenge works once');
  const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  assert.match((await verifyUnlock(store, assertion(await newChallenge(store), { privateKey: stranger }), HOST)).error, /Signature/);
  assert.match((await verifyUnlock(store, assertion(await newChallenge(store), { origin: 'https://evil.example' }), HOST)).error, /different site/);
  assert.match((await verifyUnlock(store, assertion(await newChallenge(store), { host: 'evil.example' }), HOST)).error, /Wrong site/);
  assert.match((await verifyUnlock(store, assertion(await newChallenge(store), { flags: 0x01 }), HOST)).error, /not performed/);
  await removeCredential(store, 'cred-1');
  assert.match((await verifyUnlock(store, assertion(await newChallenge(store)), HOST)).error, /not registered/);
});

test('registration needs a fresh challenge and a real public key', async () => {
  assert.ok((await register(store, { id: 'x', publicKey: b(spki), clientDataJSON: clientData('webauthn.create', 'made-up') }, HOST)).error);
  const c = await newChallenge(store);
  assert.match((await register(store, { id: 'x', publicKey: b('not a key'), clientDataJSON: clientData('webauthn.create', c) }, HOST)).error, /not supported/);
});
