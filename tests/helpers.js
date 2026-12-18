import { PGlite } from '@electric-sql/pglite';
import { initStore, setStoreForTests } from '../lib/store.js';

export async function freshStore() {
  const db = new PGlite();
  const store = await initStore({ query: (t, p) => db.query(t, p), exec: (t) => db.exec(t), listen: (channel, onMessage) => db.listen(channel, onMessage), kind: 'pglite' });
  setStoreForTests(store);
  return store;
}

// Turns a scripted assistant message into the Claude streaming wire format.
export function sseResponse({ content, stop_reason = 'end_turn', usage = { input_tokens: 100, output_tokens: 20 } }) {
  const events = [{ type: 'message_start', message: { model: 'test-model', usage: { input_tokens: usage.input_tokens } } }];
  content.forEach((block, index) => {
    if (block.type === 'text') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const piece of block.text.match(/.{1,7}/gs) || []) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
      for (const citation of block.citations || []) events.push({ type: 'content_block_delta', index, delta: { type: 'citations_delta', citation } });
    } else if (block.type === 'tool_use' || block.type === 'server_tool_use') {
      events.push({ type: 'content_block_start', index, content_block: { type: block.type, id: block.id, name: block.name, input: {} } });
      const raw = JSON.stringify(block.input);
      events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: raw.slice(0, 5) } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: raw.slice(5) } });
    } else events.push({ type: 'content_block_start', index, content_block: block });
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: usage.output_tokens, ...(usage.server_tool_use ? { server_tool_use: usage.server_tool_use } : {}) } });
  events.push({ type: 'message_stop' });
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

// A fake Claude: answers each call with the next scripted message and records requests.
export function fakeClaude(script) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push(request);
    const next = script.shift();
    if (!next) throw new Error('fake Claude ran out of scripted replies');
    if (next.status) return new Response('{}', { status: next.status });
    return sseResponse(typeof next === 'function' ? next(request) : next);
  };
  return { fetchImpl, calls };
}

export function fakeReqRes({ method = 'POST', body, headers = {}, url = '/' } = {}) {
  const out = { status: 0, headers: {}, chunks: [], data: undefined };
  const handlers = {};
  const res = {
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
    set statusCode(v) { out.status = v; }, get statusCode() { return out.status; },
    write(c) { out.chunks.push(Buffer.from(c)); },
    end(c) { if (c) out.chunks.push(Buffer.from(c)); const text = Buffer.concat(out.chunks).toString(); try { out.data = JSON.parse(text); } catch { out.text = text; } out.ended = true; },
    on(event, fn) { handlers[event] = fn; }, flushHeaders() {}
  };
  const req = { method, url, body, headers: { host: 'test.example', origin: 'https://test.example', 'content-type': 'application/json', ...headers } };
  return { req, res, out };
}

export const events = (out) => (out.text || '').split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
