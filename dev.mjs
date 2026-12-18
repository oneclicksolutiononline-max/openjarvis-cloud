// Local development server (never deployed). Serves /public and the API
// functions on http://localhost:3000 with an in-process database.
//   JARVIS_AUTH_MODE=dev npm run dev            real Claude (needs ANTHROPIC_API_KEY)
//   JARVIS_MOCK=1 JARVIS_AUTH_MODE=dev npm run dev   scripted fake Claude for UI work
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve('public');
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const names = ['jarvis', 'brain', 'session', 'agent', 'memory', 'activity', 'conversations', 'voice'];
const handlers = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await import(`./api/${n}.js`)).default])));

if (process.env.JARVIS_MOCK === '1') {
  process.env.ANTHROPIC_API_KEY ||= 'mock';
  const { sseResponse } = await import('./tests/helpers.js');
  const real = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.anthropic.com/')) return real(url, options);
    const request = JSON.parse(options.body);
    const last = request.messages.at(-1);
    const said = Array.isArray(last.content) ? last.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ') : String(last.content);
    await new Promise((r) => setTimeout(r, 600));
    if (/delete/i.test(said) && !last.content.some?.((b) => b.type === 'tool_result')) return sseResponse({ stop_reason: 'tool_use', content: [{ type: 'text', text: '[[en]] I can do that once you approve.' }, { type: 'tool_use', id: 'tu_' + Date.now(), name: 'laptop', input: { action: 'delete_file', args: { path: 'C:\\Users\\you\\Documents\\old-report.txt' } } }] });
    return sseResponse({ content: [{ type: 'text', text: /[\u0900-\u097F]/.test(said) ? '[[mr]] नमस्कार सर. हे स्थानिक चाचणीचे उत्तर आहे; खरा Claude जोडलेला नाही.' : '[[en]] This is a local mock reply for interface development. Real Claude is not connected in this mode.' }] });
  };
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:3000');
  const api = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (api && handlers[api[1]]) { try { return await handlers[api[1]](req, res); } catch (error) { console.error(error); res.statusCode = 500; return res.end('{"error":"dev server error"}'); } }
  const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(root + '/')) { res.statusCode = 403; return res.end(); }
  try { const data = await readFile(path); res.setHeader('Content-Type', types[path.slice(path.lastIndexOf('.'))] || 'application/octet-stream'); res.end(data); }
  catch { res.statusCode = 404; res.end('Not found'); }
}).listen(Number(process.env.PORT) || 3000, '127.0.0.1', () => console.log('http://localhost:' + (Number(process.env.PORT) || 3000)));
