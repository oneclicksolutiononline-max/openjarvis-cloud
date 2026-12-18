// The voice orb and waveform. Pure canvas, driven by the assistant state and by
// real audio level when an analyser is available.
const TAU = Math.PI * 2;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function cssColor(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#4fd8ff';
}
function rgba(color, alpha) {
  // Resolve any CSS colour (including var()/color-mix results) through the canvas.
  const probe = rgba.ctx || (rgba.ctx = document.createElement('canvas').getContext('2d'));
  probe.fillStyle = '#000'; probe.fillStyle = color;
  const hex = probe.fillStyle;
  if (hex.startsWith('#')) { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`; }
  return hex.replace(/rgba?\(([^)]+)\)/, (_, body) => { const p = body.split(',').map((x) => x.trim()); return `rgba(${p[0]},${p[1]},${p[2]},${alpha})`; });
}

const PROFILE = {
  idle: { energy: .18, speed: .35, ring: 0 },
  listening: { energy: .5, speed: .9, ring: 0 },
  thinking: { energy: .32, speed: 1.5, ring: 1 },
  searching: { energy: .38, speed: 1.9, ring: 2 },
  executing: { energy: .42, speed: 1.2, ring: 3 },
  speaking: { energy: .55, speed: 1.1, ring: 0 },
  halted: { energy: .04, speed: .1, ring: 0 }
};

export function createOrb(canvas, waveCanvas) {
  const ctx = canvas.getContext('2d');
  const wctx = waveCanvas.getContext('2d');
  let state = 'idle'; let level = 0; let smooth = 0; let energy = .18; let analyser = null; let bins = null;
  let colors = {}; let raf = 0; let last = performance.now(); let t = 0;

  function readColors() { colors = { a: cssColor('--orb-a'), b: cssColor('--orb-b'), text: cssColor('--text'), line: cssColor('--muted') }; }
  function fit(c) {
    const dpr = Math.min(devicePixelRatio || 1, 2.5); const r = c.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)); const h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return { w, h, dpr };
  }

  function blob(cx, cy, radius, wobble, phase, lobes) {
    ctx.beginPath();
    for (let i = 0; i <= 96; i++) {
      const th = (i / 96) * TAU;
      const r = radius * (1 + wobble * (Math.sin(th * lobes + phase) * .55 + Math.sin(th * (lobes + 2) - phase * 1.3) * .3 + Math.sin(th * (lobes - 1) + phase * .7) * .15));
      const x = cx + Math.cos(th) * r; const y = cy + Math.sin(th) * r;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  }

  function drawOrb(dt) {
    const { w, h } = fit(canvas);
    const p = PROFILE[state] || PROFILE.idle;
    const still = reduced.matches;
    smooth += (level - smooth) * Math.min(1, dt * 12);
    energy += (p.energy - energy) * Math.min(1, dt * 4);
    t += dt * p.speed * (still ? .15 : 1);
    const cx = w / 2; const cy = h / 2; const base = Math.min(w, h) * .25;
    const drive = energy + smooth * .9;
    ctx.clearRect(0, 0, w, h);

    // Outer glow
    const glow = ctx.createRadialGradient(cx, cy, base * .6, cx, cy, base * (1.75 + drive * .5));
    glow.addColorStop(0, rgba(colors.a, .34 + drive * .2)); glow.addColorStop(.55, rgba(colors.b, .12)); glow.addColorStop(1, rgba(colors.b, 0));
    ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);

    // Layered translucent blobs
    ctx.globalCompositeOperation = 'lighter';
    const layers = [[1.16, .05, 3, .16, colors.b], [1.06, .07, 4, .22, colors.a], [.96, .09, 5, .3, colors.b]];
    layers.forEach(([scale, wob, lobes, alpha, color], i) => {
      blob(cx, cy, base * scale * (1 + smooth * .16), (still ? .02 : wob) * (1 + drive * 2.2), t * (1 + i * .35) + i * 2.1, lobes);
      const g = ctx.createRadialGradient(cx - base * .3, cy - base * .35, base * .1, cx, cy, base * scale * 1.2);
      g.addColorStop(0, rgba(colors.a, alpha + .1)); g.addColorStop(1, rgba(color, alpha * .55));
      ctx.fillStyle = g; ctx.fill();
    });
    ctx.globalCompositeOperation = 'source-over';

    // Core
    const core = ctx.createRadialGradient(cx - base * .28, cy - base * .32, base * .05, cx, cy, base * .92);
    core.addColorStop(0, rgba('#ffffff', .95)); core.addColorStop(.22, rgba(colors.a, .95)); core.addColorStop(.75, rgba(colors.b, .9)); core.addColorStop(1, rgba(colors.b, .55));
    blob(cx, cy, base * .8 * (1 + smooth * .22), still ? .01 : .035 + drive * .06, t * 1.7, 3);
    ctx.fillStyle = core; ctx.fill();
    ctx.lineWidth = Math.max(1, base * .012); ctx.strokeStyle = rgba('#ffffff', .35); ctx.stroke();

    // State rings
    ctx.lineCap = 'round';
    if (p.ring === 1) { // thinking: orbiting dots
      for (let i = 0; i < 10; i++) { const a = t * 1.3 + (i / 10) * TAU; const r = base * 1.36; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, base * (.018 + .014 * ((i % 5) / 5)), 0, TAU); ctx.fillStyle = rgba(colors.a, .35 + .6 * ((i % 5) / 5)); ctx.fill(); }
    } else if (p.ring === 2) { // searching: radar sweeps
      for (let i = 0; i < 3; i++) { const k = ((t * .45 + i / 3) % 1); ctx.beginPath(); ctx.arc(cx, cy, base * (1 + k * .75), 0, TAU); ctx.lineWidth = base * .014; ctx.strokeStyle = rgba(colors.a, (1 - k) * .6); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(cx, cy, base * 1.4, t * 1.6, t * 1.6 + .9); ctx.lineWidth = base * .03; ctx.strokeStyle = rgba(colors.a, .85); ctx.stroke();
    } else if (p.ring === 3) { // executing: segmented progress ring
      for (let i = 0; i < 24; i++) { const a = (i / 24) * TAU - Math.PI / 2; const lit = ((t * 5) % 24) > i ? .9 : .18; ctx.beginPath(); ctx.arc(cx, cy, base * 1.38, a + .03, a + TAU / 24 - .03); ctx.lineWidth = base * .04; ctx.strokeStyle = rgba(colors.a, lit); ctx.stroke(); }
    } else if (state === 'listening' || state === 'speaking') { // reactive halo
      ctx.beginPath(); ctx.arc(cx, cy, base * (1.3 + smooth * .35), 0, TAU); ctx.lineWidth = base * (.012 + smooth * .04); ctx.strokeStyle = rgba(colors.a, .35 + smooth * .5); ctx.stroke();
    }
  }

  function drawWave() {
    const { w, h, dpr } = fit(waveCanvas);
    wctx.clearRect(0, 0, w, h);
    const active = state === 'listening' || state === 'speaking';
    const n = 44; const gap = Math.min(3 * dpr, w / (n * 3)); const bw = (w - gap * (n - 1)) / n; const mid = h / 2;
    if (bw < .5) return;
    if (analyser) { if (!bins || bins.length !== analyser.frequencyBinCount) bins = new Uint8Array(analyser.frequencyBinCount); analyser.getByteFrequencyData(bins); }
    for (let i = 0; i < n; i++) {
      const centre = 1 - Math.abs(i - (n - 1) / 2) / ((n - 1) / 2);
      let v;
      if (analyser && active) { const idx = Math.floor(Math.abs(i - (n - 1) / 2) / ((n - 1) / 2) * bins.length * .45); v = bins[idx] / 255; }
      else if (active) v = (.25 + smooth) * (.5 + .5 * Math.sin(t * 6 + i * .7)) * (.4 + .6 * centre); // no audio tap available (device voice): stylised
      else v = .04;
      const bh = Math.max(2 * dpr, v * h * (.5 + .5 * centre));
      wctx.fillStyle = rgba(i % 2 ? colors.a : colors.b, active ? .9 : .35);
      wctx.beginPath(); wctx.roundRect(i * (bw + gap), mid - bh / 2, bw, bh, bw / 2); wctx.fill();
    }
  }

  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    if (analyser && (state === 'listening' || state === 'speaking')) {
      const buf = frame.buf || (frame.buf = new Uint8Array(256)); analyser.getByteTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      level = Math.min(1, Math.sqrt(sum / buf.length) * 3.2);
    } else if (state === 'speaking') level = .25 + .2 * Math.sin(now / 130) * Math.sin(now / 47);
    else level *= .9;
    drawOrb(dt); drawWave();
    raf = requestAnimationFrame(frame);
  }

  readColors();
  new MutationObserver(readColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-state'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readColors);
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  raf = requestAnimationFrame(frame);

  return {
    setState(next) { state = PROFILE[next] ? next : 'idle'; document.documentElement.dataset.state = state; readColors(); },
    setAnalyser(node) { analyser = node; },
    pulse(value) { level = Math.max(level, value); },
    get state() { return state; }
  };
}
