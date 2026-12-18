// Voice engine: listening with pause tolerance, barge-in, spoken replies and
// the "Hey JARVIS" standby listener.
//
// Listening has two providers:
//   elevenlabs - streaming recognition that detects Marathi/Hindi/English by
//                itself. Audio is only sent while you are actually speaking.
//   browser    - the browser's built-in recognition (free). It cannot detect
//                the language, so the language set in Settings is used.
// Speaking has two providers: elevenlabs (premium, metered) and the device voice.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const CONTINUES = /(?:^|\s)(आणि|पण|किंवा|म्हणजे|तर|की|कारण|जर|मग|और|लेकिन|या|कि|क्योंकि|अगर|फिर|and|but|or|so|because|then|that|the|to|of|if|with|for)[\s,]*$|,\s*$/i;
const WAKE = /\b(?:hey|hi|ok|okay|hello)?\s*jarvis\b|जार्विस|जारविस|जाविस/i;
const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

export function turnGapMs(text, base) {
  const words = norm(text).split(' ').filter(Boolean).length;
  if (CONTINUES.test(text.trim())) return base + 1700; // mid-thought: wait longer
  if (words < 3) return base + 700;
  return base;
}
export function isEcho(heard, spoken) {
  const h = norm(heard); if (!h) return true;
  const s = norm(spoken);
  if (s.includes(h)) return true;
  const hw = h.split(' '); const sw = new Set(s.split(' '));
  return hw.filter((w) => sw.has(w)).length / hw.length > .7;
}
export function splitSpeakable(buffer, final = false) {
  const out = []; let rest = buffer;
  for (;;) {
    const m = rest.match(/^([\s\S]{12,}?[.!?।:;\n])(\s|$)/);
    if (!m) break;
    out.push(m[1].trim()); rest = rest.slice(m[0].length);
  }
  if (final && rest.trim()) { out.push(rest.trim()); rest = ''; }
  return { parts: out.filter(Boolean), rest };
}

export function createVoice({ api, premium, events }) {
  const settings = { lang: 'mr-IN', wake: false, speak: true, ...JSON.parse(localStorage.getItem('jarvis-voice') || '{}') };
  const save = () => localStorage.setItem('jarvis-voice', JSON.stringify(settings));
  let mode = 'off';            // off | standby | active
  let sttProvider = premium ? 'elevenlabs' : 'browser';
  let ttsProvider = premium ? 'elevenlabs' : 'device';
  let utter = ''; let endTimer = 0; let idleTimer = 0; let blocked = false;
  let speaking = false; let spokenText = ''; let replyLang = 'en';

  // ---- turn taking ----------------------------------------------------------
  const base = () => (sttProvider === 'elevenlabs' ? 700 : 1300);
  function touchIdle() { clearTimeout(idleTimer); if (mode === 'active') idleTimer = setTimeout(() => { if (!speaking && !blocked) api.stop(true); else touchIdle(); }, 70000); }
  function heard(partial) {
    if (mode !== 'active' || !partial.trim()) return;
    if (speaking || blocked) { if (norm(partial).split(' ').length < 2 || isEcho(partial, spokenText)) return; events.bargeIn(); }
    clearTimeout(endTimer); touchIdle();
    events.partial((utter + ' ' + partial).trim());
  }
  function committed(text) {
    if (mode !== 'active' || !text.trim()) return;
    if ((speaking || blocked) && isEcho(text, spokenText)) return;
    if (speaking || blocked) events.bargeIn();
    utter = (utter + ' ' + text).trim(); events.partial(utter); touchIdle();
    clearTimeout(endTimer); endTimer = setTimeout(finish, turnGapMs(utter, base()));
  }
  function finish() { const text = utter.trim(); utter = ''; if (text) events.utterance(text); }

  // ---- browser recognition ---------------------------------------------------
  let rec = null;
  function startBrowser(wakeOnly) {
    if (!SR) { events.notice('This browser has no speech recognition. Type instead, or enable the premium voice.'); return false; }
    stopBrowser();
    const r = new SR(); rec = r;
    r.lang = wakeOnly ? 'en-IN' : settings.lang; r.continuous = true; r.interimResults = true;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (wakeOnly) { if (WAKE.test(t)) { stopBrowser(); events.wake(); return; } continue; }
        if (e.results[i].isFinal) committed(t); else interim += t;
      }
      if (!wakeOnly && interim) heard(interim);
    };
    r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { rec = null; mode = 'off'; events.mode('off'); events.notice('Microphone permission is blocked for this site.'); } };
    r.onend = () => { if (rec === r && ((wakeOnly && mode === 'standby') || (!wakeOnly && mode === 'active')) && !document.hidden) { try { r.start(); } catch { setTimeout(() => { try { r.start(); } catch { /* give up */ } }, 400); } } };
    try { r.start(); return true; } catch { return false; }
  }
  function stopBrowser() { if (rec) { const r = rec; rec = null; r.onend = null; try { r.abort(); } catch { /* already stopped */ } } }

  // ---- streaming recognition (ElevenLabs realtime) ------------------------------
  let mic = null; let ctx = null; let node = null; let analyser = null; let ws = null; let wsReady = false; let pending = []; let preroll = []; let hang = 0; let floor = .004; let lastVoice = 0; let closeTimer = 0;
  const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  async function openSocket() {
    if (ws) return;
    const socketState = { dead: false }; ws = socketState; wsReady = false;
    try {
      const { token, model } = await api.post('/api/voice', { action: 'stt-token' });
      if (ws !== socketState) return;
      const q = new URLSearchParams({ model_id: model, token, audio_format: 'pcm_16000', commit_strategy: 'vad', vad_silence_threshold_secs: '0.7', include_language_detection: 'true' });
      if (model === 'scribe_v3_live') q.set('multilang_mode', 'true');
      const sock = new WebSocket('wss://api.elevenlabs.io/v1/speech-to-text/realtime?' + q);
      ws = sock;
      sock.onopen = () => { wsReady = true; for (const chunk of pending) sock.send(chunk); pending = []; };
      sock.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        const type = String(m.message_type || m.type || '');
        if (type === 'partial_transcript') heard(m.text || '');
        else if (type === 'committed_transcript') committed(m.text || '');
        else if (/quota|auth|unaccepted|resource/i.test(type)) fallbackToBrowser('The premium listening service refused the session (' + type + ').');
      };
      sock.onclose = () => { if (ws === sock) { ws = null; wsReady = false; pending = []; } };
      sock.onerror = () => { try { sock.close(); } catch { /* closed */ } };
    } catch (error) { if (ws === socketState) ws = null; fallbackToBrowser(error.message || 'The premium listening service is unavailable.'); }
  }
  function sendChunk(buffer) {
    const message = JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: b64(buffer) });
    if (ws && wsReady) ws.send(message); else { pending.push(message); if (pending.length > 40) pending.shift(); openSocket(); }
  }
  // Local voice gate: nothing leaves the device (and nothing is billed) during silence.
  function gate({ pcm, rms }) {
    if (mode !== 'active') return;
    floor = Math.min(.05, rms < floor ? floor * .9 + rms * .1 : floor * .999 + rms * .001);
    const voiced = rms > Math.max(.012, floor * 3);
    if (voiced) { lastVoice = performance.now(); if (hang === 0) { for (const p of preroll) sendChunk(p); preroll = []; } hang = 14; }
    if (hang > 0) { sendChunk(pcm); if (!voiced) hang--; }
    else { preroll.push(pcm); if (preroll.length > 4) preroll.shift(); }
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { if (ws && wsReady && performance.now() - lastVoice > 20000) { try { ws.close(); } catch { /* closed */ } } }, 21000);
  }
  async function startStream() {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    await ctx.resume();
    await ctx.audioWorklet.addModule('/pcm-worklet.js');
    const source = ctx.createMediaStreamSource(mic);
    analyser = ctx.createAnalyser(); analyser.fftSize = 512; source.connect(analyser);
    node = new AudioWorkletNode(ctx, 'pcm16'); source.connect(node);
    node.port.onmessage = (e) => gate(e.data);
    events.analyser(analyser, 'mic');
  }
  function stopStream() {
    if (node) { node.port.onmessage = null; node.disconnect(); node = null; }
    if (mic) { mic.getTracks().forEach((t) => t.stop()); mic = null; }
    if (ws && ws.close) { try { ws.close(); } catch { /* closed */ } } ws = null; wsReady = false; pending = []; preroll = []; hang = 0;
    events.analyser(null, 'mic');
  }
  function fallbackToBrowser(reason) {
    if (sttProvider === 'browser') return;
    sttProvider = 'browser'; stopStream();
    events.notice(reason + ' Using the browser\'s recognition instead; set your language in Settings.');
    if (mode === 'active' && !startBrowser(false)) { mode = 'off'; events.mode('off'); }
  }

  // ---- speaking ----------------------------------------------------------------
  const player = new Audio(); player.preload = 'auto';
  let playerNode = null; let outAnalyser = null; let queue = []; let pump = null; let speakBuffer = ''; let generation = 0;
  function tapPlayer() {
    if (playerNode || !ctx) return;
    try { playerNode = ctx.createMediaElementSource(player); outAnalyser = ctx.createAnalyser(); outAnalyser.fftSize = 512; playerNode.connect(outAnalyser); outAnalyser.connect(ctx.destination); } catch { playerNode = null; outAnalyser = null; }
  }
  function deviceVoice(lang) {
    const all = speechSynthesis.getVoices(); const want = lang === 'mr' ? ['mr', 'hi'] : lang === 'hi' ? ['hi'] : ['en-in', 'en-gb', 'en'];
    for (const w of want) { const v = all.find((x) => x.lang.toLowerCase().startsWith(w)); if (v) return v; }
    return null;
  }
  function speakDevice(text, lang) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) return resolve();
      const v = deviceVoice(lang);
      if (!v && lang !== 'en') { events.notice('No ' + (lang === 'mr' ? 'Marathi or Hindi' : 'Hindi') + ' voice is installed on this device, so the reply is shown as text.'); return resolve(); }
      const u = new SpeechSynthesisUtterance(text); if (v) { u.voice = v; u.lang = v.lang; } u.rate = .98; u.pitch = .92;
      u.onend = u.onerror = () => resolve(); speechSynthesis.speak(u);
    });
  }
  async function fetchPremium(text, prev, lang) {
    const r = await fetch('/api/voice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ action: 'tts', text, prev, lang }) });
    if (!r.ok) { const info = await r.json().catch(() => ({})); throw new Error(info.error || 'Premium voice unavailable.'); }
    return URL.createObjectURL(await r.blob());
  }
  function playUrl(url) {
    return new Promise((resolve) => {
      tapPlayer(); if (outAnalyser) events.analyser(outAnalyser, 'out');
      player.src = url; player.onended = player.onerror = () => { URL.revokeObjectURL(url); resolve(); };
      player.play().catch(() => resolve());
    });
  }
  async function runQueue() {
    const mine = generation;
    while (queue.length && mine === generation) {
      const item = queue.shift();
      if (!speaking) { speaking = true; events.speaking(true); }
      if (ttsProvider === 'elevenlabs') {
        try { const url = await (item.audio || fetchPremium(item.text, item.prev, item.lang)); if (queue[0] && !queue[0].audio) queue[0].audio = fetchPremium(queue[0].text, queue[0].prev, queue[0].lang).catch(() => null); if (mine !== generation) return; if (url) await playUrl(url); else throw new Error('Premium voice unavailable.'); }
        catch (error) { ttsProvider = 'device'; events.notice(error.message + ' Continuing with the device voice.'); if (mine === generation) await speakDevice(item.text, item.lang); }
      } else await speakDevice(item.text, item.lang);
    }
    if (mine === generation) { pump = null; speaking = false; events.analyser(null, 'out'); events.speaking(false); touchIdle(); }
  }
  function enqueue(text) {
    if (!text) return;
    queue.push({ text, lang: replyLang, prev: spokenText.slice(-200) }); spokenText += ' ' + text;
    if (!pump) pump = runQueue();
  }

  // ---- public -------------------------------------------------------------------
  const apiObject = {
    settings,
    capabilities: { browser: !!SR, wake: !!SR, premium: !!premium, stream: !!(navigator.mediaDevices && window.AudioWorkletNode) },
    get mode() { return mode; },
    get listeningProvider() { return sttProvider; },
    get speakingProvider() { return ttsProvider; },
    set(key, value) { settings[key] = value; save(); if (key === 'wake') { if (value && mode === 'off') apiObject.standby(); if (!value && mode === 'standby') apiObject.stop(); } if (key === 'lang' && mode === 'active' && sttProvider === 'browser') startBrowser(false); },
    async start() {
      if (mode === 'active') return true;
      stopBrowser(); mode = 'active'; utter = ''; events.mode('active');
      try {
        if (sttProvider === 'elevenlabs' && apiObject.capabilities.stream) await startStream();
        else { sttProvider = 'browser'; if (!startBrowser(false)) throw new Error('unavailable'); ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume().catch(() => {}); }
      } catch (error) {
        if (sttProvider === 'elevenlabs') { sttProvider = 'browser'; if (startBrowser(false)) { events.notice('Could not open the microphone stream; using browser recognition.'); touchIdle(); return true; } }
        mode = 'off'; events.mode('off'); events.notice(error.name === 'NotAllowedError' ? 'Microphone permission is blocked for this site.' : 'Could not start listening on this device.');
        return false;
      }
      touchIdle(); return true;
    },
    standby() { if (!SR || !settings.wake) return apiObject.stop(); stopStream(); mode = 'standby'; events.mode('standby'); startBrowser(true); },
    stop(toStandby = false) {
      clearTimeout(endTimer); clearTimeout(idleTimer); utter = '';
      stopStream(); stopBrowser();
      if (toStandby && settings.wake && SR) return apiObject.standby();
      mode = 'off'; events.mode('off');
    },
    // While the brain is working the mic stays open so the owner can interrupt.
    setBusy(value) { blocked = value; },
    beginReply(lang) { replyLang = lang || replyLang; },
    feed(delta) { if (!settings.speak) return; speakBuffer += delta; const { parts, rest } = splitSpeakable(speakBuffer); speakBuffer = rest; parts.forEach(enqueue); },
    flush() { if (!settings.speak) { speakBuffer = ''; return; } const { parts } = splitSpeakable(speakBuffer, true); speakBuffer = ''; parts.forEach(enqueue); },
    cancelSpeech() { generation++; queue = []; pump = null; speakBuffer = ''; spokenText = ''; try { player.pause(); } catch { /* idle */ } if ('speechSynthesis' in window) speechSynthesis.cancel(); if (speaking) { speaking = false; events.analyser(null, 'out'); events.speaking(false); } },
    newReply() { spokenText = ''; },
    get speaking() { return speaking; }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden && mode !== 'off') { apiObject.cancelSpeech(); apiObject.stop(); } else if (!document.hidden && settings.wake && mode === 'off') apiObject.standby(); });
  return apiObject;
}
