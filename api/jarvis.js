const MODEL_DEFAULT = 'claude-sonnet-5-5';
const SYSTEM = 'You are JARVIS, a private voice-first personal assistant. Respond naturally in the language the user speaks (Marathi, Hindi, or English). Prefer concise spoken-friendly responses unless detailed help is asked for. Be accurate, admit uncertainty, and never claim to access devices, email, ERP, websites or execute real-world actions: no external action tools are connected yet. Explain important actions for the user to perform and do not ask for API keys or passwords in chat.';
// This mode MUST only be enabled on a Vercel project with Deployment Protection
// set to All Deployments. Vercel authenticates every request before this function.
const configured = () => process.env.VERCEL === '1' && process.env.JARVIS_AUTH_MODE === 'vercel';
const model = () => process.env.CLAUDE_MODEL?.trim() || MODEL_DEFAULT;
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
  if (req.method === 'GET') return response(res, 200, { authenticated: configured(), configured: configured(), model: model(), apiReady: configured() && !!process.env.ANTHROPIC_API_KEY });
  if (req.method !== 'POST') { res.setHeader('Allow','GET, POST'); return response(res,405,{error:'Method not allowed'}); }
  if (!sameOrigin(req) || !String(req.headers['content-type'] || '').startsWith('application/json')) return response(res,403,{error:'Request rejected'});
  if (!configured()) return response(res,503,{error:'Owner setup required: enable Vercel Authentication for all deployments and configure JARVIS_AUTH_MODE.'});
  let body;
  try { body = await readBody(req); } catch { return response(res,400,{error:'Invalid request'}); }
  if (!body || typeof body !== 'object') return response(res,400,{error:'Invalid request'});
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
