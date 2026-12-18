import { createOrb } from '/orb.js';
import { createVoice } from '/voice.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const n = Object.assign(document.createElement(tag), props); for (const c of children) if (c != null) n.append(c); return n; };
const YES = /^(हो|होय|हां|हाँ|हा|कर|करा|ठीक आहे|ठीक है|मंजूर|yes|yeah|yep|approve|approved|do it|go ahead|confirm|ok|okay)[\s.!]*$/i;
const NO = /^(नाही|नको|नहीं|मत करो|रद्द|थांब|no|nope|cancel|deny|stop|don'?t)[\s.!]*$/i;
const PHASES = { idle: 'Ready', listening: 'Listening…', thinking: 'Thinking…', searching: 'Searching the web…', executing: 'Carrying out the action…', speaking: 'Speaking…', halted: 'Emergency Stop active' };

const state = { announced: new Set(), session: null, conversationId: null, busy: false, abort: null, awaiting: false, halted: false, screen: null, photo: null, current: null };
const orb = createOrb($('orb-canvas'), $('wave'));
let voice = null;

// ---- small helpers ---------------------------------------------------------------
const http = {
  async get(path) { const r = await fetch(path, { cache: 'no-store', credentials: 'same-origin' }); const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed'), { status: r.status, data: d }); return d; },
  async post(path, body) { const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed'), { status: r.status, data: d }); return d; }
};
let toastTimer = 0;
function toast(message, ms = 5200) { const t = $('toast'); t.textContent = message; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms); }
function setPhase(phase) {
  const shown = state.halted ? 'halted' : phase;
  orb.setState(shown); $('phase').textContent = PHASES[shown] || 'Ready';
  $('orb').setAttribute('aria-label', voice?.mode === 'active' ? 'Stop listening' : 'Start listening');
}
function restingPhase() { return voice?.speaking ? 'speaking' : state.busy ? 'thinking' : voice?.mode === 'active' ? 'listening' : 'idle'; }
function hint() {
  const h = $('hint');
  if (state.halted) h.textContent = 'Release Emergency Stop to let JARVIS act again';
  else if (state.awaiting) h.textContent = 'Say "yes" or "no", or use the buttons';
  else if (voice?.mode === 'active') h.textContent = 'Speak naturally. Pause as long as you need. Talk over me to interrupt.';
  else if (voice?.mode === 'standby') h.textContent = 'Say "Hey JARVIS", or tap the orb';
  else h.textContent = 'Tap the orb and speak';
}

// ---- theme ---------------------------------------------------------------------------
const themes = ['system', 'dark', 'light'];
function applyTheme(theme) { document.documentElement.dataset.theme = themes.includes(theme) ? theme : 'system'; localStorage.setItem('jarvis-theme', document.documentElement.dataset.theme); }
applyTheme(localStorage.getItem('jarvis-theme') || 'system');
$('theme').addEventListener('click', () => { const next = themes[(themes.indexOf(document.documentElement.dataset.theme) + 1) % themes.length]; applyTheme(next); toast('Theme: ' + (next === 'system' ? 'System default' : next[0].toUpperCase() + next.slice(1)), 1800); });

// ---- conversation feed ------------------------------------------------------------------
function addMessage(role, text, sources) {
  const node = el('article', { className: 'msg ' + role });
  const body = el('div', { className: 'body', textContent: text || '' });
  node.append(body);
  if (sources?.length) node.append(sourceLinks(sources));
  $('feed').append(node); $('feed').scrollTop = $('feed').scrollHeight;
  return { node, body };
}
function sourceLinks(sources) {
  const wrap = el('div', { className: 'sources' });
  for (const s of sources) { try { const u = new URL(s.url); if (!['http:', 'https:'].includes(u.protocol)) continue; wrap.append(el('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', textContent: s.title || u.hostname })); } catch { /* skip */ } }
  return wrap;
}
function stepRow(message, tool) {
  if (!message.steps) { message.steps = el('ul', { className: 'steps' }); message.node.insertBefore(message.steps, message.body); message.byId = new Map(); }
  let row = message.byId.get(tool.id);
  if (!row) { row = el('li', { className: 'step' }, el('i'), el('span')); message.byId.set(tool.id, row); message.steps.append(row); }
  row.className = 'step ' + (tool.status === 'running' ? '' : tool.status);
  row.lastChild.textContent = tool.summary;
  $('feed').scrollTop = $('feed').scrollHeight;
}

// ---- one turn ------------------------------------------------------------------------------
async function captureScreen() {
  if (state.photo) { const p = state.photo; state.photo = null; return [p]; }
  if (!state.screen) return [];
  const video = state.screen.video; if (!video.videoWidth) return [];
  const scale = Math.min(1, 1568 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = el('canvas', { width: Math.round(video.videoWidth * scale), height: Math.round(video.videoHeight * scale) });
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return [{ media_type: 'image/jpeg', data: canvas.toDataURL('image/jpeg', .72).split(',')[1] }];
}

function interrupt() {
  if (state.abort) { state.abort.abort(); state.abort = null; }
  voice?.cancelSpeech(); voice?.setBusy(false);
  state.busy = false;
}

async function send(payload, { spoken = false, echoUser = true } = {}) {
  if (state.busy) interrupt();
  if (state.halted && !payload.approval) toast('Emergency Stop is active: I can talk, but no actions will run.');
  state.busy = true; voice?.setBusy(true); voice?.newReply();
  $('caption').textContent = '';
  if (payload.text && echoUser) addMessage('user', payload.text);
  const message = addMessage('assistant', '');
  state.current = message; message.node.hidden = true;
  const controller = new AbortController(); state.abort = controller;
  const body = { ...payload, conversationId: state.conversationId || undefined, voice: spoken, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  if (!payload.approval && !payload.resume) body.images = await captureScreen();
  if (!body.images?.length) delete body.images;
  setPhase('thinking');
  let again = false; let failed = null;
  try {
    const response = await fetch('/api/brain', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body), signal: controller.signal });
    if (!response.ok || !response.body) { const d = await response.json().catch(() => ({})); throw Object.assign(new Error(d.error || 'JARVIS could not be reached.'), { status: response.status }); }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
        if (!line.startsWith('data: ')) continue;
        const ev = JSON.parse(line.slice(6));
        if (ev.type === 'meta') state.conversationId = ev.conversationId;
        else if (ev.type === 'lang') voice?.beginReply(ev.lang);
        else if (ev.type === 'state') { if (!voice?.speaking) setPhase(ev.phase); }
        else if (ev.type === 'delta') { message.node.hidden = false; message.body.textContent += ev.text; $('feed').scrollTop = $('feed').scrollHeight; if (spoken || voice?.mode === 'active') voice?.feed(ev.text); }
        else if (ev.type === 'tool') { message.node.hidden = false; stepRow(message, ev); }
        else if (ev.type === 'sources') message.node.append(sourceLinks(ev.sources));
        else if (ev.type === 'confirm') { state.awaiting = true; $('confirm-summary').textContent = ev.summary; $('confirm').hidden = false; }
        else if (ev.type === 'continue') again = true;
        else if (ev.type === 'done') { if (ev.sources?.length) message.node.append(sourceLinks(ev.sources)); if (ev.truncated) message.body.textContent += ' …'; }
        else if (ev.type === 'error') failed = ev.message;
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') { if (!message.body.textContent) message.node.remove(); return; }
    failed = error.status === 401 ? 'This device is no longer signed in. Reload the page.' : error.message;
  }
  if (state.abort === controller) state.abort = null;
  if (failed) { if (!message.body.textContent && !message.steps) message.node.remove(); addMessage('error', failed); voice?.cancelSpeech(); }
  else if (!message.body.textContent && !message.steps) message.node.remove();
  voice?.flush();
  state.busy = false; voice?.setBusy(false);
  if (again) return send({ resume: true }, { spoken });
  if (state.awaiting && (spoken || voice?.mode === 'active')) { voice?.beginReply('en'); }
  setPhase(restingPhase()); hint(); refreshSession();
}

async function decide(decision) {
  if (!state.awaiting) return;
  state.awaiting = false; $('confirm').hidden = true;
  await send({ approval: { decision } }, { spoken: voice?.mode === 'active' });
}
$('approve').addEventListener('click', () => decide('approve'));
$('deny').addEventListener('click', () => decide('deny'));

function onUtterance(text) {
  $('caption').textContent = '';
  if (state.awaiting) { if (YES.test(text.trim())) return decide('approve'); if (NO.test(text.trim())) return decide('deny'); $('confirm').hidden = true; state.awaiting = false; }
  send({ text }, { spoken: true });
}

// ---- voice wiring ---------------------------------------------------------------------------
function chime(up = true) {
  try { const C = window.AudioContext || window.webkitAudioContext; const c = chime.ctx || (chime.ctx = new C()); c.resume(); const o = c.createOscillator(); const g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(up ? 660 : 520, c.currentTime); o.frequency.exponentialRampToValueAtTime(up ? 990 : 390, c.currentTime + .14); g.gain.setValueAtTime(.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(.08, c.currentTime + .02); g.gain.exponentialRampToValueAtTime(.0001, c.currentTime + .22); o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + .24); } catch { /* no audio */ }
}
function setupVoice() {
  const analysers = { mic: null, out: null };
  voice = createVoice({
    api: http, premium: state.session.voice.provider === 'elevenlabs',
    events: {
      mode(mode) { $('mic').setAttribute('aria-pressed', String(mode === 'active')); $('orb').setAttribute('aria-pressed', String(mode === 'active')); $('mic-label').textContent = mode === 'active' ? 'Listening' : 'Talk'; setPhase(restingPhase()); hint(); },
      partial(text) { $('caption').textContent = text; orb.pulse(.5); if (!voice.speaking && !state.busy) setPhase('listening'); },
      utterance: onUtterance,
      bargeIn() { interrupt(); setPhase('listening'); },
      wake() { chime(true); voice.start(); },
      speaking(on) { setPhase(on ? 'speaking' : restingPhase()); },
      notice: (m) => toast(m, 7000),
      analyser(node, kind) { analysers[kind] = node; orb.setAnalyser(analysers.out || analysers.mic); }
    }
  });
  if (voice.settings.wake) voice.standby();
  hint();
}
async function toggleTalk() {
  if (!voice) return;
  if (voice.mode === 'active') { interrupt(); voice.stop(true); chime(false); }
  else { voice.cancelSpeech(); if (await voice.start()) chime(true); }
}
$('orb').addEventListener('click', toggleTalk);
$('mic').addEventListener('click', toggleTalk);

// ---- typing ----------------------------------------------------------------------------------
$('keys').addEventListener('click', () => { const open = $('composer').hidden; $('composer').hidden = !open; $('keys').setAttribute('aria-pressed', String(open)); if (open) $('input').focus(); });
$('composer').addEventListener('submit', (e) => { e.preventDefault(); const text = $('input').value.trim(); if (!text) return; $('input').value = ''; $('input').style.height = ''; if (state.awaiting) { state.awaiting = false; $('confirm').hidden = true; } send({ text }, { spoken: false }); });
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
$('input').addEventListener('input', () => { const i = $('input'); i.style.height = 'auto'; i.style.height = Math.min(140, i.scrollHeight) + 'px'; });

// ---- screen understanding -----------------------------------------------------------------------
function stopScreen() { if (state.screen) { state.screen.stream.getTracks().forEach((t) => t.stop()); state.screen = null; } $('chip-screen').hidden = true; $('screen').setAttribute('aria-pressed', 'false'); }
$('screen').addEventListener('click', async () => {
  if (state.screen) { stopScreen(); toast('Screen sharing stopped.', 2500); return; }
  if (navigator.mediaDevices?.getDisplayMedia) {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 2 }, audio: false });
      const video = el('video', { muted: true, playsInline: true }); video.srcObject = stream; await video.play();
      state.screen = { stream, video }; stream.getVideoTracks()[0].addEventListener('ended', stopScreen);
      $('chip-screen').hidden = false; $('screen').setAttribute('aria-pressed', 'true');
      toast('JARVIS can now see the screen you chose. A frame is sent only when you ask something, and is not stored.', 6500);
    } catch { toast('Screen sharing was not started.', 2500); }
  } else { toast('This device cannot share its screen from a web app. Choose a screenshot or take a photo instead.', 6000); $('photo').click(); }
});
$('photo').addEventListener('change', () => {
  const file = $('photo').files[0]; $('photo').value = ''; if (!file) return;
  const image = new Image(); const url = URL.createObjectURL(file);
  image.onload = () => { const scale = Math.min(1, 1568 / Math.max(image.width, image.height)); const c = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) }); c.getContext('2d').drawImage(image, 0, 0, c.width, c.height); state.photo = { media_type: 'image/jpeg', data: c.toDataURL('image/jpeg', .75).split(',')[1] }; URL.revokeObjectURL(url); toast('Image attached. Now ask your question about it.', 5000); };
  image.src = url;
});

// ---- emergency stop -------------------------------------------------------------------------------
function showHalt(on) { state.halted = on; $('halt-banner').hidden = !on; setPhase(restingPhase()); hint(); }
$('stop').addEventListener('click', async () => {
  interrupt(); voice?.stop(); stopScreen(); state.awaiting = false; $('confirm').hidden = true;
  try { await http.post('/api/activity', { action: 'stop' }); showHalt(true); toast('Emergency Stop engaged. Everything was cancelled.', 5000); }
  catch (error) { toast('Could not reach the server to stop remote actions: ' + error.message + '. Local voice and screen sharing are stopped.', 9000); }
});
$('release').addEventListener('click', async () => { try { await http.post('/api/activity', { action: 'release' }); showHalt(false); } catch (error) { toast(error.message); } });

// ---- session ------------------------------------------------------------------------------------------
async function refreshSession() {
  try {
    const s = await http.get('/api/session'); if (!s.authenticated) return;
    state.session = s;
    $('chip-laptop').hidden = false; $('chip-laptop').classList.toggle('on', !!s.agent); $('chip-laptop').lastElementChild.textContent = s.agent ? 'Laptop online' : 'Laptop offline';
    $('chip-budget').hidden = !(s.budget.economy || s.budget.blocked); $('chip-budget').lastElementChild.textContent = s.budget.blocked ? 'Budget reached' : 'Economy mode';
    if (s.halted !== state.halted) showHalt(s.halted);
    for (const r of s.reminders || []) {
      if (state.announced.has(r.id)) continue;
      state.announced.add(r.id);
      addMessage('assistant', '⏰ ' + r.body);
      toast('Reminder: ' + r.body, 12000);
      if (voice && voice.settings.speak && !state.busy) { voice.beginReply(/[\u0900-\u097F]/.test(r.body) ? 'mr' : 'en'); voice.feed(r.body + '.'); voice.flush(); }
      http.post('/api/session', { action: 'reminder-delivered', id: r.id }).catch(() => state.announced.delete(r.id));
    }
  } catch { /* offline: keep last known state */ }
}

async function openConversation(id) {
  interrupt();
  const data = await http.get('/api/conversations?id=' + encodeURIComponent(id));
  state.conversationId = id; $('feed').replaceChildren();
  for (const m of data.messages) addMessage(m.role, m.text, m.sources);
  state.awaiting = false; $('confirm').hidden = true;
  if (data.pending) addMessage('error', 'An action in this conversation was waiting for approval. Ask again if you still want it.');
}
function newConversation() { interrupt(); state.conversationId = null; state.awaiting = false; $('confirm').hidden = true; $('feed').replaceChildren(); $('caption').textContent = ''; }

// ---- menu sheet -------------------------------------------------------------------------------------------
const when = (iso) => { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); } catch { return ''; } };
const panels = {
  async history(body) {
    body.append(el('button', { className: 'btn primary', textContent: 'New conversation', onclick: () => { newConversation(); closeSheet(); } }));
    const { conversations } = await http.get('/api/conversations');
    if (!conversations.length) body.append(el('p', { textContent: 'No conversations yet. They sync to every device you pair.' }));
    for (const c of conversations) {
      const row = el('div', { className: 'row' },
        el('button', { className: 'row clickable grow', onclick: async () => { await openConversation(c.id); closeSheet(); } }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: c.title || 'Conversation' }), el('span', { className: 'sub', textContent: when(c.updated_at) }))),
        el('button', { className: 'link danger', textContent: 'Delete', onclick: async () => { if (!confirm('Delete this conversation on all devices?')) return; await http.post('/api/conversations', { action: 'delete', id: c.id }); if (state.conversationId === c.id) newConversation(); renderPanel('history'); } }));
      row.firstChild.style.border = '0'; row.firstChild.style.padding = '0'; row.firstChild.style.background = 'none';
      body.append(row);
    }
  },
  async memory(body) {
    body.append(el('p', { textContent: 'Everything JARVIS remembers about you, on every device. Edit or delete anything.' }));
    const input = el('input', { placeholder: 'Add something to remember…', maxLength: 1000 });
    body.append(el('form', { className: 'field', onsubmit: async (e) => { e.preventDefault(); if (!input.value.trim()) return; await http.post('/api/memory', { action: 'add', text: input.value }); renderPanel('memory'); } }, input, el('button', { className: 'btn', textContent: 'Add' })));
    const { memories } = await http.get('/api/memory');
    if (!memories.length) body.append(el('p', { textContent: 'Nothing saved yet. Tell JARVIS your name or a preference and it will appear here.' }));
    for (const m of memories) {
      body.append(el('div', { className: 'row wrap' },
        el('span', { className: 'grow' }, el('span', { className: 'title', textContent: m.body }), el('span', { className: 'sub', textContent: m.kind + ' · ' + when(m.updated_at) })),
        el('button', { className: 'link', textContent: 'Edit', onclick: async () => { const next = prompt('Edit memory', m.body); if (next && next.trim() && next !== m.body) { await http.post('/api/memory', { action: 'update', id: m.id, text: next }); renderPanel('memory'); } } }),
        el('button', { className: 'link danger', textContent: 'Delete', onclick: async () => { await http.post('/api/memory', { action: 'delete', id: m.id }); renderPanel('memory'); } })));
    }
    if (memories.length) body.append(el('button', { className: 'btn danger', textContent: 'Erase all memories', onclick: async () => { if (prompt('Type DELETE ALL to erase every memory permanently.') !== 'DELETE ALL') return; await http.post('/api/memory', { action: 'clear', confirm: 'DELETE ALL' }); renderPanel('memory'); } }));
  },
  async activity(body) {
    body.append(el('p', { textContent: 'Every action JARVIS took or asked to take. This log cannot be edited by JARVIS.' }));
    const { activity } = await http.get('/api/activity');
    if (!activity.length) body.append(el('p', { textContent: 'No activity yet.' }));
    for (const a of activity) body.append(el('div', { className: 'row wrap' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: a.summary }), el('span', { className: 'sub', textContent: when(a.ts) + ' · ' + a.kind })), a.risk !== 'none' && a.risk !== 'safe' ? el('span', { className: 'tag ' + a.risk, textContent: a.risk === 'confirm' ? 'approval' : 'action' }) : null, a.status !== 'done' ? el('span', { className: 'tag ' + a.status, textContent: a.status }) : null));
  },
  async devices(body) {
    const { devices } = await http.get('/api/session?devices');
    body.append(el('h3', { textContent: 'Paired devices' }));
    if (!devices.length) body.append(el('p', { textContent: 'No devices paired yet. This browser is trusted through your Vercel sign-in.' }));
    for (const d of devices) body.append(el('div', { className: 'row' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: d.name + (d.role === 'agent' ? ' (laptop agent)' : '') }), el('span', { className: 'sub', textContent: d.revoked ? 'Revoked' : d.last_seen ? 'Last seen ' + when(d.last_seen) : 'Never connected' })), d.revoked ? el('span', { className: 'tag failed', textContent: 'revoked' }) : el('button', { className: 'link danger', textContent: 'Revoke', onclick: async () => { if (!confirm('Revoke this device? It will lose access immediately.')) return; await http.post('/api/session', { action: 'revoke', id: d.id }); renderPanel('devices'); } })));
    body.append(el('h3', { textContent: 'Connect your Windows laptop' }), el('p', { textContent: 'Creates a one-time code (valid 5 minutes). Run the install command on the laptop, in the agent folder of this project.' }));
    const out = el('div');
    body.append(el('button', { className: 'btn', textContent: 'Create laptop code', onclick: async () => { const { code } = await http.post('/api/session', { action: 'pair-code', role: 'agent' }); out.replaceChildren(el('div', { className: 'code-big', textContent: code }), el('pre', { className: 'cmd', textContent: `powershell -ExecutionPolicy Bypass -File install.ps1 -Server ${location.origin} -Code ${code}` })); } }), out);
    body.append(el('h3', { textContent: 'Add another phone or computer' }));
    const out2 = el('div');
    body.append(el('button', { className: 'btn', textContent: 'Create device code', onclick: async () => { const { code } = await http.post('/api/session', { action: 'pair-code', role: 'owner' }); out2.replaceChildren(el('div', { className: 'code-big', textContent: code }), el('p', { textContent: 'Open JARVIS on the new device and enter this code within 5 minutes.' })); } }), out2);
  },
  async settings(body) {
    await refreshSession(); const s = state.session;
    body.append(el('h3', { textContent: 'Appearance' }));
    const seg = el('div', { className: 'seg' });
    for (const t of themes) seg.append(el('button', { textContent: t === 'system' ? 'System' : t[0].toUpperCase() + t.slice(1), ariaPressed: String(document.documentElement.dataset.theme === t), onclick: () => { applyTheme(t); renderPanel('settings'); } }));
    body.append(seg);

    body.append(el('h3', { textContent: 'Security' }));
    const canBio = await bio.supported();
    const lockSwitch = el('input', { type: 'checkbox', checked: !!bio.id, disabled: !canBio && !bio.id, onchange: async () => { try { if (lockSwitch.checked) { await bio.enable(); toast('Biometric lock is on for this device.', 3500); } else { await bio.disable(); toast('Biometric lock removed from this device.', 3500); } } catch (error) { lockSwitch.checked = !!bio.id; toast(error.name === 'NotAllowedError' ? 'Cancelled.' : (error.message || 'Could not change the lock.')); } } });
    body.append(el('label', { className: 'row switch' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: 'Lock JARVIS with fingerprint, face or device PIN' }), el('span', { className: 'sub', textContent: canBio || bio.id ? 'Asked when the app opens and after 5 minutes away. Set per device.' : 'This device or browser has no built-in biometric unlock.' })), lockSwitch));

    body.append(el('h3', { textContent: 'Intelligence' }));
    const web = el('input', { type: 'checkbox', checked: s.settings.webSearch, onchange: async () => { try { await http.post('/api/session', { action: 'settings', webSearch: web.checked }); toast('Automatic web search ' + (web.checked ? 'on' : 'off') + ' on all your devices.', 2600); await refreshSession(); } catch (error) { web.checked = !web.checked; toast(error.message); } } });
    body.append(el('label', { className: 'row switch' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: 'Automatic web search and deep research' }), el('span', { className: 'sub', textContent: 'JARVIS decides when to look things up. Saved for every device.' })), web));

    body.append(el('h3', { textContent: 'Voice' }));
    const sw = (label, key, enabled = true, note = '') => { const input = el('input', { type: 'checkbox', checked: !!voice.settings[key], disabled: !enabled, onchange: () => { voice.set(key, input.checked); hint(); } }); return el('label', { className: 'row switch' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: label }), note ? el('span', { className: 'sub', textContent: note }) : null), input); };
    body.append(sw('Speak replies aloud', 'speak'));
    body.append(sw('"Hey JARVIS" wake word', 'wake', voice.capabilities.wake, voice.capabilities.wake ? 'Works while this app is open and on screen.' : 'Not supported by this browser.'));
    const select = el('select', { onchange: () => voice.set('lang', select.value) });
    for (const [v, n] of [['mr-IN', 'मराठी'], ['hi-IN', 'हिन्दी'], ['en-IN', 'English']]) select.append(el('option', { value: v, textContent: n, selected: voice.settings.lang === v }));
    body.append(el('div', { className: 'row' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: 'Listening: ' + (voice.listeningProvider === 'elevenlabs' ? 'Premium streaming (detects language automatically)' : 'Browser recognition') }), el('span', { className: 'sub', textContent: voice.listeningProvider === 'elevenlabs' ? 'Audio is sent only while you speak.' : 'Cannot detect language automatically; choose it here.' })), voice.listeningProvider === 'browser' ? el('span', { className: 'field' }, select) : null));
    body.append(el('div', { className: 'row' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: 'Speaking: ' + (voice.speakingProvider === 'elevenlabs' ? 'Premium voice' : 'Device voice') }), el('span', { className: 'sub', textContent: s.voice.provider === 'elevenlabs' ? `Voices: ${s.voice.languages.map((l) => ({ mr: 'Marathi', hi: 'Hindi', en: 'English' })[l]).join(', ')} (chosen by reply language; Marathi is the default). ${Math.round(s.voice.ttsLeft).toLocaleString()} premium characters left this month` : 'Premium voice is not configured on the server.' }))));

    body.append(el('h3', { textContent: 'Spending limits' }));
    const meter = (label, used, limit) => { const bar = el('span'); requestAnimationFrame(() => { bar.style.width = Math.min(100, limit ? (used / limit) * 100 : 0) + '%'; }); return el('div', { className: 'row wrap' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: `${label}: $${used.toFixed(2)} of $${limit}` }), el('div', { className: 'meter' }, bar))); };
    body.append(meter('Today', s.budget.dayUsd, s.budget.dailyLimit), meter('This month', s.budget.monthUsd, s.budget.monthlyLimit), el('p', { textContent: `Limits are set on the server (JARVIS_DAILY_USD, JARVIS_MONTHLY_USD). ${s.budget.searches} web searches this month.` }));

    body.append(el('h3', { textContent: 'Connections' }));
    for (const i of s.integrations) {
      if (i.id === 'web') continue; // has its own switch above
      const toggle = i.connected && !i.fixed ? el('input', { type: 'checkbox', checked: i.enabled, ariaLabel: 'Enable ' + i.name, onchange: async () => { try { await http.post('/api/session', { action: 'settings', integration: i.id, enabled: toggle.checked }); toast(i.name + (toggle.checked ? ' enabled' : ' disabled') + ' on all your devices.', 2600); } catch (error) { toggle.checked = !toggle.checked; toast(error.message); } } }) : null;
      const connect = i.id === 'google' && i.canConnect ? el('button', { className: 'link' + (i.connected ? ' danger' : ''), textContent: i.connected ? 'Disconnect' : 'Connect', onclick: async () => { if (!i.connected) { location.href = '/api/google?start'; return; } if (!confirm('Disconnect Google from JARVIS?')) return; await http.post('/api/google', { action: 'disconnect' }); renderPanel('settings'); } }) : null;
      body.append(el('label', { className: 'row switch' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: i.name }), i.connected ? null : el('span', { className: 'sub', textContent: 'Not connected. Needs ' + i.needs + '.' })), connect, toggle || el('span', { className: 'tag ' + (i.connected ? 'on' : ''), textContent: i.connected ? 'connected' : 'off' })));
    }
    body.append(el('div', { className: 'row' }, el('span', { className: 'grow' }, el('span', { className: 'title', textContent: 'Windows laptop agent' }), el('span', { className: 'sub', textContent: s.agent ? s.agent.name : 'Not connected. See Devices.' })), el('span', { className: 'tag ' + (s.agent ? 'on' : ''), textContent: s.agent ? 'online' : 'offline' })));
    body.append(el('p', { textContent: `Brain: ${s.models.main} · deep research: ${s.models.deep} · economy: ${s.models.fast}` }));
  }
};
let currentTab = 'history';
async function renderPanel(tab) {
  currentTab = tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  const body = $('sheet-body'); body.replaceChildren(el('p', { textContent: 'Loading…' }));
  const fresh = el('div', { className: 'sheet-body' });
  try { await panels[tab](fresh); } catch (error) { fresh.replaceChildren(el('p', { textContent: 'Could not load: ' + error.message })); }
  if (currentTab === tab) body.replaceChildren(...fresh.childNodes);
}
function openSheet() { $('sheet').hidden = false; $('scrim').hidden = false; renderPanel(currentTab); $('close-menu').focus(); }
function closeSheet() { $('sheet').hidden = true; $('scrim').hidden = true; $('open-menu').focus(); }
$('open-menu').addEventListener('click', openSheet); $('close-menu').addEventListener('click', closeSheet); $('scrim').addEventListener('click', closeSheet);
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) renderPanel(b.dataset.tab); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('sheet').hidden) closeSheet(); else if (state.busy || voice?.speaking) { interrupt(); setPhase(restingPhase()); } } });

// ---- biometric app lock (fingerprint / face / Windows Hello) -------------------------------------------
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const bio = {
  get id() { return localStorage.getItem('jarvis-bio'); },
  async supported() { try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; } },
  async enable() {
    const { challenge, rpId } = await http.post('/api/session', { action: 'bio-challenge' });
    const cred = await navigator.credentials.create({ publicKey: { challenge: unb64u(challenge), rp: { name: 'JARVIS', id: rpId }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'owner', displayName: 'JARVIS owner' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000, attestation: 'none' } });
    const key = cred.response.getPublicKey?.();
    if (!key) throw new Error('This browser cannot export the device key.');
    await http.post('/api/session', { action: 'bio-register', id: cred.id, publicKey: b64u(key), clientDataJSON: b64u(cred.response.clientDataJSON), name: navigator.userAgentData?.platform || navigator.platform || 'Device' });
    localStorage.setItem('jarvis-bio', cred.id);
  },
  async disable() { const id = bio.id; localStorage.removeItem('jarvis-bio'); if (id) await http.post('/api/session', { action: 'bio-remove', id }).catch(() => {}); },
  async unlock() {
    const { challenge, rpId } = await http.post('/api/session', { action: 'bio-challenge' });
    const a = await navigator.credentials.get({ publicKey: { challenge: unb64u(challenge), rpId, allowCredentials: [{ type: 'public-key', id: unb64u(bio.id) }], userVerification: 'required', timeout: 60000 } });
    await http.post('/api/session', { action: 'bio-verify', id: a.id, authenticatorData: b64u(a.response.authenticatorData), clientDataJSON: b64u(a.response.clientDataJSON), signature: b64u(a.response.signature) });
  }
};
let hiddenAt = 0;
function lock() {
  interrupt(); voice?.stop(); stopScreen();
  $('app').hidden = true; $('gate').hidden = false; $('pair-form').hidden = true; $('unlock').hidden = false;
  $('gate-status').textContent = 'Locked. Use your fingerprint, face or device PIN.';
}
async function tryUnlock() {
  try { await bio.unlock(); $('gate').hidden = true; $('unlock').hidden = true; $('app').hidden = false; if (voice?.settings.wake) voice.standby(); }
  catch (error) { $('gate-status').textContent = error.name === 'NotAllowedError' ? 'Unlock was cancelled. Try again.' : (error.message || 'Unlock failed.'); }
}
$('unlock').addEventListener('click', tryUnlock);
document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); else if (bio.id && hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000 && !$('app').hidden) lock(); });

// ---- start ---------------------------------------------------------------------------------------------------
$('pair-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await http.post('/api/session', { action: 'pair', code: $('pair-code').value, name: (navigator.userAgentData?.platform || navigator.platform || 'Device') + ' browser' }); location.reload(); }
  catch (error) { $('gate-status').textContent = error.message; }
});
async function init() {
  try {
    const s = await http.get('/api/session');
    if (!s.authenticated) { $('gate-status').textContent = 'This device is not paired yet.'; $('pair-form').hidden = false; $('pair-code').focus(); return; }
    state.session = s;
    setupVoice();
    if (bio.id) lock(); else { $('gate').hidden = true; $('app').hidden = false; } showHalt(!!s.halted); await refreshSession();
    if (!s.apiReady) addMessage('error', 'Owner setup required: the Claude API key is not configured on the server.');
    setInterval(() => { if (!document.hidden) refreshSession(); }, 30000);
    const g = new URLSearchParams(location.search).get('google');
    if (g) { history.replaceState(null, '', '/'); toast({ connected: 'Google connected: Gmail and Calendar are ready.', declined: 'Google connection was cancelled.', expired: 'That Google sign-in expired. Try Connect again.', failed: 'Google connection failed. Check the OAuth client settings.' }[g] || '', 7000); }
  } catch (error) {
    // Until the JARVIS database is connected, keep the previous working app in use.
    if (error.data?.setup === 'database') { $('gate-status').textContent = 'The new JARVIS is waiting for its database. Opening the classic app…'; setTimeout(() => location.replace('/classic.html'), 1200); return; }
    $('gate-status').textContent = 'Could not connect. Check your connection and reload.';
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
init();
