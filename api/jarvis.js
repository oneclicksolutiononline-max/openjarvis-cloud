import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_AGE = 8 * 60 * 60;
const MODEL_DEFAULT = 'claude-sonnet-5-5';
const SYSTEM = 'You are JARVIS, a private voice-first personal assistant. Respond naturally in the language the user speaks (Marathi, Hindi, or English). Prefer concise spoken-friendly responses unless detailed help is asked for. Be accurate, admit uncertainty, and never claim to access devices, email, ERP, websites or execute real-world actions: no external action tools are connected yet. Explain important actions for the user to perform and do not ask for API keys or passwords in chat.';
const hash = (s) => createHash('sha256').update(s).digest();
const equal = (a, b) => timingSafeEqual(hash(a), hash(b));
const configured = () => typeof process.env.JARVIS_PASSWORD === 'string' && process.env.JARVIS_PASSWORD.length >= 20;
const model = () => process.env.CLAUDE_MODEL?.trim() || MODEL_DEFAULT;
const sign = (payload) => createHmac('sha256', hash('jarvis-session-v1:' + process.env.JARVIS_PASSWORD)).update(payload).digest('base64url');
function cookie(token, seconds, req) {
  const local = process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '');
  return 'jarvis_session=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (local ? '' : '; Secure');
}
function authenticated(req) {
  if (!configured()) return false;
  const token = String(req.headers.cookie || '').split(/;\s*/).find(v => v.startsWith('jarvis_session='))?.slice(15);
  if (!token || token.length > 300) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [exp, nonce, sig] = parts;
  const expires = Number(exp);
  return Number.isSafeInteger(expires) && expires > Date.now()/1000 && expires < Date.now()/1000 + MAX_AGE + 5 &&
    /^[a-f0-9]{32}$/.test(nonce) && equal(sig, sign(exp + '.' + nonce));
}
function response(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}
function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!req.headers.origin) return true;
  try {
    const origin = new URL(req.headers.origin);
    return origin.host === req.headers.host && ['https:', 'http:'].includes(origin.protocol);
  } catch { return false; }
}
async function readBody(req) {
  if (req.body !== undefined) {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > 180000) throw new Error('too large');
    return JSON.parse(raw);
  }
  let size = 0, chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 180000) throw new Error('too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
export function validMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 40) return false;
  if (messages[0]?.role !== 'user' || messages.at(-1)?.role !== 'user') return false;
  let length = 0;
  return messages.every((m, i) => {
    if (!m || m.role !== (i % 2 ? 'assistant' : 'user') || typeof m.content !== 'string' || !m.content.trim() || m.content.length > 16000) return false;
    length += m.content.length;
    return length <= 60000;
  });
}
export default async function handler(req, res) {
  if (req.method === 'GET') return response(res, 200, { authenticated: authenticated(req), configured: configured(), model: model(), apiReady: authenticated(req) && !!process.env.ANTHROPIC_API_KEY });
  if (req.method !== 'POST') { res.setHeader('Allow','GET, POST'); return response(res,405,{error:'Method not allowed'}); }
  if (!sameOrigin(req) || !String(req.headers['content-type'] || '').startsWith('application/json')) return response(res,403,{error:'Request rejected'});
  if (!configured()) return response(res,503,{error:'Owner setup required in Vercel: set JARVIS_PASSWORD (at least 20 characters).'});
  let body;
  try { body = await readBody(req); } catch { return response(res,400,{error:'Invalid request'}); }
  if (!body || typeof body !== 'object') return response(res,400,{error:'Invalid request'});
  if (body.action === 'login') {
    await new Promise(resolve => setTimeout(resolve, 700));
    if (typeof body.password !== 'string' || body.password.length > 512 || !equal(body.password, process.env.JARVIS_PASSWORD)) return response(res,401,{error:'Incorrect passphrase'});
    const payload = Math.floor(Date.now()/1000 + MAX_AGE) + '.' + randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie',cookie(payload + '.' + sign(payload),MAX_AGE,req));
    return response(res,200,{authenticated:true,model:model(),apiReady:!!process.env.ANTHROPIC_API_KEY});
  }
  if (body.action === 'logout') { res.setHeader('Set-Cookie',cookie('',0,req)); return response(res,200,{authenticated:false}); }
  if (!authenticated(req)) return response(res,401,{error:'Please sign in again.'});
  if (body.action !== 'chat' || !validMessages(body.messages)) return response(res,400,{error:'Invalid chat messages. Start a new chat or shorten your message.'});
  if (!process.env.ANTHROPIC_API_KEY) return response(res,503,{error:'Owner setup required: set ANTHROPIC_API_KEY in Vercel.'});
  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2026-10-21'},
      body:JSON.stringify({model:model(),max_tokens:1600,system:SYSTEM,messages:body.messages.map(({role,content})=>({role,content}))}),
      signal:AbortSignal.timeout(50000)
    });
    if (!upstream.ok) {
      const errors={401:'Claude API authentication failed. Check the Vercel API key.',403:'Claude API access denied.',404:'Claude model unavailable. Check CLAUDE_MODEL.',429:'Claude API limit reached. Try again later.',400:'Claude rejected the request. Check API billing and model access.'};
      return response(res,upstream.status===429?429:502,{error:errors[upstream.status] || 'Claude API is temporarily unavailable.'});
    }
    const data = await upstream.json();
    const text = (data.content || []).filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
    if (!text) return response(res,502,{error:'Claude returned no readable response.'});
    return response(res,200,{text,model:data.model || model(),usage:data.usage || null});
  } catch { return response(res,502,{error:'Could not reach Claude. Try again.'}); }
}
