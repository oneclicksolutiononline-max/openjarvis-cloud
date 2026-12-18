// Small HTTP helpers shared by every function.
export function json(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

export function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!req.headers.origin) return true;
  try {
    const origin = new URL(req.headers.origin);
    return origin.host === req.headers.host && ['https:', 'http:'].includes(origin.protocol);
  } catch { return false; }
}

export async function readJson(req, limit = 200000) {
  if (req.body !== undefined) {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > limit) throw Object.assign(new Error('too large'), { status: 413 });
    return typeof req.body === 'string' ? JSON.parse(raw) : req.body;
  }
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString();
  return text ? JSON.parse(text) : {};
}

export function query(req) {
  return new URL(req.url, 'http://local').searchParams;
}

export function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Server-sent events writer. Each event is one JSON object with a `type`.
export function openSse(res) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  let closed = false;
  res.on?.('close', () => { closed = true; });
  return {
    send(event) { if (!closed) res.write('data: ' + JSON.stringify(event) + '\n\n'); },
    end() { if (!closed) { closed = true; res.end(); } },
    get closed() { return closed; }
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
