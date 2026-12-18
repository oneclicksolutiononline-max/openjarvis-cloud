import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, fakeClaude } from './helpers.js';
import { runTurn, buildHistory, stripLang } from '../lib/brain.js';
import { costOf } from '../lib/budget.js';

let store;
beforeEach(async () => {
  store = await freshStore();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-key', JARVIS_DAILY_USD: '3', JARVIS_MONTHLY_USD: '60' });
});
const collect = () => { const list = []; return { list, emit: (e) => list.push(e), text: () => list.filter((e) => e.type === 'delta').map((e) => e.text).join('') }; };

test('plain turn streams text, strips the language tag, stores history and cost', async () => {
  const claude = fakeClaude([{ content: [{ type: 'text', text: '[[mr]] नमस्कार सर, मी तयार आहे.' }] }]);
  const out = collect();
  await runTurn({ store, emit: out.emit, input: { text: 'नमस्कार', voice: true }, fetchImpl: claude.fetchImpl });
  assert.equal(out.text(), 'नमस्कार सर, मी तयार आहे.');
  assert.deepEqual(out.list.find((e) => e.type === 'lang'), { type: 'lang', lang: 'mr' });
  assert.ok(out.list.some((e) => e.type === 'done'));
  const cid = out.list.find((e) => e.type === 'meta').conversationId;
  assert.equal((await store.getMessages(cid)).length, 2);
  assert.ok((await store.usageTotals()).dayUsd > 0);
  const request = claude.calls[0];
  assert.equal(request.stream, true);
  assert.ok(request.tools.some((t) => t.name === 'web_search' && t.max_uses === 5), 'web search is always available');
  assert.match(request.system.at(-1).text, /read aloud/);
});

test('Claude chooses memory tool on its own; the result is fed back and remembered next turn', async () => {
  const claude = fakeClaude([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', name: 'memory_save', input: { text: 'Owner prefers short answers in Marathi.', kind: 'preference' } }] },
    { content: [{ type: 'text', text: '[[en]] Noted.' }] },
    { content: [{ type: 'text', text: '[[en]] Yes.' }] }
  ]);
  const out = collect();
  await runTurn({ store, emit: out.emit, input: { text: 'Remember I like short Marathi answers' }, fetchImpl: claude.fetchImpl });
  assert.equal((await store.listMemories()).length, 1);
  assert.equal(claude.calls[1].messages.at(-1).content[0].type, 'tool_result');
  assert.ok(out.list.some((e) => e.type === 'tool' && e.name === 'memory_save' && e.status === 'done'));
  const cid = out.list.find((e) => e.type === 'meta').conversationId;
  await runTurn({ store, emit: collect().emit, input: { text: 'Do you remember?', conversationId: cid }, fetchImpl: claude.fetchImpl });
  assert.match(claude.calls[2].system.at(-1).text, /prefers short answers in Marathi/);
  assert.ok((await store.listActivity()).some((a) => a.kind === 'memory_save'));
});

test('secrets are never written to memory', async () => {
  const claude = fakeClaude([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', name: 'memory_save', input: { text: 'Card number 4111 1111 1111 1111' } }] },
    { content: [{ type: 'text', text: '[[en]] I will not store that.' }] }
  ]);
  await runTurn({ store, emit: () => {}, input: { text: 'save my card' }, fetchImpl: claude.fetchImpl });
  assert.equal((await store.listMemories()).length, 0);
  assert.equal(claude.calls[1].messages.at(-1).content[0].is_error, true);
});

test('risky laptop action waits for approval; approve runs it, deny blocks it', async () => {
  const agent = await store.createDevice('Laptop', 'agent');
  await store.deviceByToken(agent.token); // marks it online
  for (const decision of ['approve', 'deny']) {
    const claude = fakeClaude([
      { stop_reason: 'tool_use', content: [{ type: 'text', text: '[[en]] Deleting.' }, { type: 'tool_use', id: 'tu_' + decision, name: 'laptop', input: { action: 'delete_file', args: { path: 'C:\\Users\\me\\Documents\\old.txt' } } }] },
      { content: [{ type: 'text', text: '[[en]] Done.' }] }
    ]);
    const first = collect();
    await runTurn({ store, emit: first.emit, input: { text: 'delete old.txt' }, fetchImpl: claude.fetchImpl });
    assert.ok(first.list.some((e) => e.type === 'confirm'), 'asks first');
    assert.ok(first.list.find((e) => e.type === 'done').awaiting);
    assert.equal((await store.claimCommands(agent.id)).length, 0, 'nothing reaches the laptop before approval');
    const cid = first.list.find((e) => e.type === 'meta').conversationId;

    const second = collect();
    const turn = runTurn({ store, emit: second.emit, input: { conversationId: cid, approval: { decision } }, fetchImpl: claude.fetchImpl, toolOverrides: { pollMs: 20, laptopWaitMs: 3000 } });
    if (decision === 'approve') {
      let commands = [];
      for (let i = 0; i < 100 && !commands.length; i++) { await new Promise((r) => setTimeout(r, 20)); commands = await store.claimCommands(agent.id); }
      assert.equal(commands[0].action, 'delete_file');
      await store.finishCommand(agent.id, commands[0].id, true, { recycled: true });
    }
    await turn;
    const result = claude.calls[1].messages.at(-1).content[0];
    assert.equal(!!result.is_error, decision === 'deny');
    if (decision === 'deny') assert.equal((await store.claimCommands(agent.id)).length, 0);
  }
});

test('laptop action with no agent online reports failure honestly', async () => {
  const claude = fakeClaude([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', name: 'laptop', input: { action: 'open_app', args: { app: 'chrome' } } }] },
    { content: [{ type: 'text', text: '[[en]] The laptop is not connected.' }] }
  ]);
  await runTurn({ store, emit: () => {}, input: { text: 'open chrome' }, fetchImpl: claude.fetchImpl });
  const result = claude.calls[1].messages.at(-1).content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /not connected/);
});

test('Emergency Stop blocks every action', async () => {
  const agent = await store.createDevice('Laptop', 'agent'); await store.deviceByToken(agent.token);
  await store.setState('halt', { on: true });
  const claude = fakeClaude([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', name: 'laptop', input: { action: 'open_app', args: { app: 'chrome' } } }] },
    { content: [{ type: 'text', text: '[[en]] Stopped.' }] }
  ]);
  await runTurn({ store, emit: () => {}, input: { text: 'open chrome' }, fetchImpl: claude.fetchImpl });
  assert.match(claude.calls[1].messages.at(-1).content[0].content, /Emergency Stop/);
  assert.equal((await store.claimCommands(agent.id)).length, 0);
  assert.match(claude.calls[0].system.at(-1).text, /EMERGENCY STOP IS ACTIVE/);
});

test('web search results and sources flow through; paused turns continue', async () => {
  const cite = { type: 'web_search_result_location', url: 'https://example.com/a', title: 'Example A' };
  const claude = fakeClaude([
    { stop_reason: 'pause_turn', usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 2 } }, content: [{ type: 'server_tool_use', id: 'st_1', name: 'web_search', input: { query: 'pune weather today' } }, { type: 'web_search_tool_result', tool_use_id: 'st_1', content: [] }] },
    { content: [{ type: 'text', text: '[[en]] It is sunny.', citations: [cite] }] }
  ]);
  const out = collect();
  await runTurn({ store, emit: out.emit, input: { text: 'weather in Pune?' }, fetchImpl: claude.fetchImpl });
  assert.ok(out.list.some((e) => e.type === 'state' && e.phase === 'searching'));
  assert.deepEqual(out.list.find((e) => e.type === 'done').sources, [{ url: 'https://example.com/a', title: 'Example A' }]);
  assert.equal(claude.calls[1].messages.at(-1).role, 'assistant', 'paused assistant message is sent back unchanged');
  assert.equal((await store.usageTotals()).monthSearches, 2);
  const cid = out.list.find((e) => e.type === 'meta').conversationId;
  assert.equal((await store.getMessages(cid)).length, 2, 'paused and final parts are one assistant message');
});

test('deep research runs on the deep model with the larger search allowance', async () => {
  const claude = fakeClaude([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', name: 'deep_research', input: { question: 'Compare X and Y' } }] },
    { content: [{ type: 'text', text: 'Report body', citations: [{ type: 'web_search_result_location', url: 'https://src.example/1', title: 'S1' }] }] },
    { content: [{ type: 'text', text: '[[en]] Summary.' }] }
  ]);
  await runTurn({ store, emit: () => {}, input: { text: 'research X vs Y' }, fetchImpl: claude.fetchImpl });
  assert.equal(claude.calls[1].model, 'claude-opus-5-5');
  assert.equal(claude.calls[1].tools[0].max_uses, 25);
  assert.match(claude.calls[2].messages.at(-1).content[0].content, /Report body[\s\S]*https:\/\/src\.example\/1/);
});

test('budget: refuses when the daily limit is used, economy model near the limit', async () => {
  await store.addUsage('claude-sonnet-5-5', { usd: 2.5 });
  const claude = fakeClaude([{ content: [{ type: 'text', text: '[[en]] ok' }] }]);
  await runTurn({ store, emit: () => {}, input: { text: 'hi' }, fetchImpl: claude.fetchImpl });
  assert.equal(claude.calls[0].model, 'claude-haiku-5-5', 'economy mode above 80%');
  await store.addUsage('claude-sonnet-5-5', { usd: 1 });
  const out = collect();
  await runTurn({ store, emit: out.emit, input: { text: 'hi' }, fetchImpl: claude.fetchImpl });
  assert.equal(out.list[0].code, 'budget');
  assert.equal(claude.calls.length, 1, 'no API call once blocked');
  process.env.JARVIS_DAILY_USD = '10';
  const again = fakeClaude([{ content: [{ type: 'text', text: '[[en]] ok' }] }]);
  await runTurn({ store, emit: () => {}, input: { text: 'hi' }, fetchImpl: again.fetchImpl });
  assert.equal(again.calls.length, 1, 'limit is configurable by environment');
});

test('screen frames are sent to Claude but never stored', async () => {
  const claude = fakeClaude([{ content: [{ type: 'text', text: '[[en]] I see an error dialog.' }] }]);
  const out = collect();
  await runTurn({ store, emit: out.emit, input: { text: 'what is this error?', images: [{ media_type: 'image/jpeg', data: 'AAAA' }] }, fetchImpl: claude.fetchImpl });
  assert.equal(claude.calls[0].messages.at(-1).content[0].type, 'image');
  const cid = out.list.find((e) => e.type === 'meta').conversationId;
  assert.ok(!JSON.stringify(await store.getMessages(cid)).includes('AAAA'));
});

test('helpers', () => {
  assert.equal(stripLang('[[hi]] नमस्ते'), 'नमस्ते');
  assert.ok(Math.abs(costOf('claude-sonnet-5-5', { input: 1e6, output: 1e6, searches: 10 }) - 12.1) < 1e-9);
  const rows = [
    { seq: 1, role: 'user', content: [{ type: 'text', text: 'a' }] },
    { seq: 2, role: 'assistant', content: [{ type: 'server_tool_use', id: 's', name: 'web_search', input: {} }, { type: 'web_search_tool_result', tool_use_id: 's', content: [] }, { type: 'text', text: 'x', citations: [{}] }] },
    { seq: 3, role: 'user', content: [{ type: 'text', text: 'b' }] }, { seq: 4, role: 'assistant', content: [{ type: 'text', text: 'y' }] },
    { seq: 5, role: 'user', content: [{ type: 'text', text: 'c' }] }
  ];
  const history = buildHistory(rows);
  assert.deepEqual(history[1].content, [{ type: 'text', text: 'x' }], 'old search payloads are dropped');
  assert.equal(history.length, 5);
});
