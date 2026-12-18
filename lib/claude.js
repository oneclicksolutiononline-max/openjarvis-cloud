// Minimal streaming client for the Claude Messages API (no SDK dependency).
// Reassembles the streamed content blocks exactly so they can be sent back on
// the next request (tool use, server web search results, citations).
const API = 'https://api.anthropic.com/v1/messages';
const VERSION = '2026-10-21';

const FRIENDLY = {
  400: 'Claude rejected the request. Check API billing and model access.',
  401: 'Claude API authentication failed. Check the API key in Vercel.',
  403: 'Claude API access denied.',
  404: 'Claude model unavailable. Check the model settings.',
  429: 'Claude API rate limit reached. Try again shortly.',
  529: 'Claude is overloaded right now. Try again shortly.'
};

export class ClaudeError extends Error {
  constructor(status, detail) { super(FRIENDLY[status] || 'Claude API is temporarily unavailable.'); this.status = status; this.detail = detail; }
}

async function* sseEvents(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
      const data = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (data) { try { yield JSON.parse(data); } catch { /* ignore keep-alives */ } }
    }
  }
}

// onEvent receives: {type:'text', text} | {type:'block_start', block} | {type:'block_stop', block}
export async function streamMessage({ key, body, onEvent = () => {}, signal, fetchImpl = fetch }) {
  const response = await fetchImpl(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': VERSION },
    body: JSON.stringify({ ...body, stream: true }),
    signal
  });
  if (!response.ok) {
    let detail = ''; try { detail = (await response.text()).slice(0, 500); } catch { /* ignore */ }
    throw new ClaudeError(response.status, detail);
  }
  const content = []; const partial = {};
  let stopReason = null; const usage = {}; let model = body.model;
  for await (const ev of sseEvents(response.body)) {
    switch (ev.type) {
      case 'message_start':
        Object.assign(usage, ev.message?.usage || {}); model = ev.message?.model || model; break;
      case 'content_block_start': {
        const block = structuredClone(ev.content_block);
        if (block.type === 'tool_use' || block.type === 'server_tool_use') { partial[ev.index] = ''; block.input = block.input || {}; }
        content[ev.index] = block; onEvent({ type: 'block_start', block }); break;
      }
      case 'content_block_delta': {
        const block = content[ev.index]; const d = ev.delta || {};
        if (!block) break;
        if (d.type === 'text_delta') { block.text = (block.text || '') + d.text; onEvent({ type: 'text', text: d.text }); }
        else if (d.type === 'input_json_delta') partial[ev.index] += d.partial_json || '';
        else if (d.type === 'citations_delta') (block.citations ||= []).push(d.citation);
        else if (d.type === 'thinking_delta') block.thinking = (block.thinking || '') + d.thinking;
        else if (d.type === 'signature_delta') block.signature = d.signature;
        break;
      }
      case 'content_block_stop': {
        const block = content[ev.index];
        if (block && ev.index in partial) { try { block.input = partial[ev.index] ? JSON.parse(partial[ev.index]) : {}; } catch { block.input = {}; } }
        if (block) onEvent({ type: 'block_stop', block }); break;
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
        Object.assign(usage, ev.usage || {}); break;
      case 'error':
        throw new ClaudeError(ev.error?.type === 'overloaded_error' ? 529 : 500, ev.error?.message);
      default: break;
    }
  }
  return { content: content.filter(Boolean), stopReason, usage, model };
}

export function sourcesFrom(blocks) {
  const links = new Map();
  for (const block of blocks) {
    if (block.type !== 'text' || !Array.isArray(block.citations)) continue;
    for (const cite of block.citations) {
      if (cite.type !== 'web_search_result_location' || typeof cite.url !== 'string') continue;
      try {
        const url = new URL(cite.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
        links.set(url.href, { url: url.href, title: String(cite.title || url.hostname).slice(0, 200) });
      } catch { /* skip malformed */ }
    }
  }
  return [...links.values()].slice(0, 16);
}

export const textOf = (blocks) => blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
