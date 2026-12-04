/* ============================================================
   Halcyon visualizer — full-screen flowing gradient art that
   reacts to the music (bass / mid / treble bands from the
   engine's analyser). Canvas 2D, additive orbs, aurora wash,
   drifting stars and a fine grain for texture.
   ============================================================ */
'use strict';

window.HalcyonViz = function (canvas) {

  const PALETTES = {
    focus: {
      base: ['#0a0f24', '#131b3d'],
      orbs: [
        { c: '#f2b263', a: 0.50 }, { c: '#e2707f', a: 0.36 },
        { c: '#5a7bff', a: 0.42 }, { c: '#8a5bff', a: 0.34 },
        { c: '#ffd9a0', a: 0.24 },
      ],
      speed: 1.0, stars: 26,
    },
    relax: {
      base: ['#04191c', '#0a2a2e'],
      orbs: [
        { c: '#63d6bd', a: 0.44 }, { c: '#3fa9f5', a: 0.36 },
        { c: '#7ff0d4', a: 0.30 }, { c: '#2c8c8c', a: 0.44 },
        { c: '#d8fff2', a: 0.20 },
      ],
      speed: 0.7, stars: 20,
    },
    sleep: {
      base: ['#0b0722', '#151038'],
      orbs: [
        { c: '#9d8bf5', a: 0.40 }, { c: '#5b4bd4', a: 0.44 },
        { c: '#e2a8ff', a: 0.26 }, { c: '#3d2f8f', a: 0.48 },
        { c: '#8fb8ff', a: 0.26 },
      ],
      speed: 0.45, stars: 70,
    },
  };

  const ORBS = [
    { hx: 0.30, hy: 0.34, ax: 0.30, ay: 0.20, r: 0.52, s1: 0.055, s2: 0.041, p1: 0.0, p2: 1.7 },
    { hx: 0.72, hy: 0.28, ax: 0.24, ay: 0.26, r: 0.44, s1: 0.047, s2: 0.058, p1: 2.1, p2: 0.6 },
    { hx: 0.62, hy: 0.74, ax: 0.28, ay: 0.18, r: 0.50, s1: 0.038, s2: 0.050, p1: 4.2, p2: 3.1 },
    { hx: 0.26, hy: 0.68, ax: 0.22, ay: 0.28, r: 0.40, s1: 0.064, s2: 0.036, p1: 5.5, p2: 2.4 },
    { hx: 0.50, hy: 0.50, ax: 0.34, ay: 0.30, r: 0.58, s1: 0.031, s2: 0.044, p1: 1.2, p2: 5.0 },
  ];

  const ctx = canvas.getContext('2d', { alpha: false });
  let W = 0, H = 0, minDim = 0;

  let target = null;
  let base = null;          // current lerped base colors [[r,g,b],..]
  let orbColors = null;     // current lerped orb colors
  let orbAlphas = null;
  let speed = 1, starCount = 26;

  const s = { bass: 0, mid: 0, treble: 0, energy: 0 };   // smoothed bands
  let t = 0;
  let frame = 0;

  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motionScale = reduced ? 0.3 : 1;

  /* Lite render path for phones: the full-fat 60fps canvas was pushing the
     WebView main thread to ~15ms/frame (92% janky), starving the audio
     scheduler — measured cause of the crackles. Halve the frame rate and
     drop the two most expensive passes; the art still breathes. */
  const lite = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

  /* stars in fractional coordinates so they survive resizes */
  const stars = [];
  for (let i = 0; i < 90; i++) {
    stars.push({
      fx: Math.random(), fy: Math.random(),
      z: rnd(0.25, 1), tw: rnd(0, Math.PI * 2),
      sp: rnd(0.004, 0.014),
    });
  }

  /* fine grain texture */
  const grain = document.createElement('canvas');
  grain.width = 160; grain.height = 160;
  (function () {
    const g = grain.getContext('2d');
    const img = g.createImageData(160, 160);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255;
      img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v;
      img.data[i + 3] = 22;
    }
    g.putImageData(img, 0, 0);
  })();
  let grainPattern = null;
  let grainJx = 0, grainJy = 0;

  function rnd(a, b) { return a + Math.random() * (b - a); }

  function hexToRgb(h) {
    const v = parseInt(h.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  function lerp(a, b, k) { return a + (b - a) * k; }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.6);
    const area = window.innerWidth * window.innerHeight;
    const q = area > 1500 * 900 ? 0.55 : 0.75;
    const scale = lite ? q * 0.6 : q;   // smaller canvas on phones
    canvas.width = Math.max(2, Math.round(window.innerWidth * dpr * scale));
    canvas.height = Math.max(2, Math.round(window.innerHeight * dpr * scale));
    W = canvas.width; H = canvas.height;
    minDim = Math.min(W, H);
    grainPattern = ctx.createPattern(grain, 'repeat');
  }

  function setMode(id) {
    const p = PALETTES[id] || PALETTES.focus;
    target = p;
    if (!base) {
      base = p.base.map(hexToRgb);
      orbColors = p.orbs.map(o => hexToRgb(o.c));
      orbAlphas = p.orbs.map(o => o.a);
    }
    speed = p.speed;
    starCount = p.stars;
  }

  function tick(now) {
    /* phones: draw every other rAF — ambient gradients don't need 60fps,
       but the audio scheduler needs the main thread back */
    if (lite && (frame & 1)) {
      frame++;
      requestAnimationFrame(tick);
      return;
    }
    /* ---- gather & smooth audio bands ---- */
    let b = { bass: 0, mid: 0, treble: 0, energy: 0 };
    if (window.HalcyonAudio) b = window.HalcyonAudio.getBands();
    s.bass += (b.bass - s.bass) * (b.bass > s.bass ? 0.16 : 0.06);
    s.mid += (b.mid - s.mid) * (b.mid > s.mid ? 0.14 : 0.06);
    s.treble += (b.treble - s.treble) * (b.treble > s.treble ? 0.2 : 0.08);
    s.energy += (b.energy - s.energy) * (b.energy > s.energy ? 0.15 : 0.05);

    /* ---- palette crossfade ---- */
    if (target) {
      const k = 0.028;
      const tb = target.base.map(hexToRgb);
      for (let i = 0; i < 2; i++)
        for (let j = 0; j < 3; j++) base[i][j] = lerp(base[i][j], tb[i][j], k);
      for (let i = 0; i < target.orbs.length; i++) {
        const tc = hexToRgb(target.orbs[i].c);
        for (let j = 0; j < 3; j++) orbColors[i][j] = lerp(orbColors[i][j], tc[j], k);
        orbAlphas[i] = lerp(orbAlphas[i], target.orbs[i].a, k);
      }
    }

    const dt = Math.min(0.05, (now - (tick.last || now)) / 1000);
    tick.last = now;
    t += dt * speed * motionScale * (1 + s.mid * 0.9);

    /* ---- base wash ---- */
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, rgbStr(base[0]));
    bg.addColorStop(1, rgbStr(base[1]));
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    /* ---- aurora (rotating conic wash) — desktop only ---- */
    if (!lite && ctx.createConicGradient) {
      const cg = ctx.createConicGradient(t * 0.10, W * 0.5, H * 0.42);
      const a = 0.05 + s.energy * 0.07;
      cg.addColorStop(0.00, rgba(orbColors[0], a));
      cg.addColorStop(0.22, rgba(orbColors[0], 0));
      cg.addColorStop(0.30, rgba(orbColors[1], a * 0.8));
      cg.addColorStop(0.52, rgba(orbColors[1], 0));
      cg.addColorStop(0.60, rgba(orbColors[2], a * 0.8));
      cg.addColorStop(0.82, rgba(orbColors[2], 0));
      cg.addColorStop(0.90, rgba(orbColors[3], a * 0.6));
      cg.addColorStop(1.00, rgba(orbColors[3], 0));
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = cg;
      ctx.fillRect(0, 0, W, H);
    }

    /* ---- orbs ---- */
    ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < ORBS.length; i++) {
      const o = ORBS[i];
      const px = (o.hx + Math.cos(t * o.s1 + o.p1) * o.ax * (1 + s.mid * 0.35)) * W;
      const py = (o.hy + Math.sin(t * o.s2 + o.p2) * o.ay * (1 + s.mid * 0.35)) * H;
      const breathe = 1 + Math.sin(t * 0.35 + i * 1.3) * 0.08;
      const r = o.r * minDim * (0.55 + s.bass * 1.05) * breathe;
      const alpha = orbAlphas[i] * (0.34 + s.energy * 0.85);
      const g = ctx.createRadialGradient(px, py, 0, px, py, Math.max(1, r));
      g.addColorStop(0, rgba(orbColors[i], alpha));
      g.addColorStop(0.55, rgba(orbColors[i], alpha * 0.32));
      g.addColorStop(1, rgba(orbColors[i], 0));
      ctx.fillStyle = g;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    }

    /* ---- stars ---- */
    const starLim = lite ? Math.min(starCount, 40) : starCount;
    for (let i = 0; i < starLim; i++) {
      const st = stars[i];
      st.fy -= st.sp * dt * motionScale * (0.5 + s.energy);
      if (st.fy < -0.02) { st.fy = 1.02; st.fx = Math.random(); }
      st.tw += dt * 1.4;
      const twinkle = 0.5 + 0.5 * Math.sin(st.tw + i);
      const alpha = Math.min(0.55, (0.06 + s.treble * 1.3) * st.z * (0.4 + twinkle * 0.6));
      const sz = st.z * (1.1 + s.treble * 1.6) + 0.4;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = rgba(orbColors[i % orbColors.length], 1);
      ctx.beginPath();
      ctx.arc(st.fx * W, st.fy * H, Math.max(0.5, sz), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    /* ---- grain — desktop only ---- */
    if (grainPattern && !reduced && !lite) {
      if (frame % 2 === 0) { grainJx = Math.random() * 160; grainJy = Math.random() * 160; }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.045;
      ctx.save();
      ctx.translate(-grainJx, -grainJy);
      ctx.fillStyle = grainPattern;
      ctx.fillRect(0, 0, W + 160, H + 160);
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    frame++;
    requestAnimationFrame(tick);
  }

  function rgbStr(c) { return 'rgb(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ')'; }
  function rgba(c, a) { return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + a.toFixed(3) + ')'; }

  function start() {
    if (!base) setMode('focus');
    resize();
    window.addEventListener('resize', resize);
    // Recover from GPU-process crashes: a lost canvas context would leave
    // a black screen forever. Re-acquire and keep going.
    canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    const ctxLost = () => {
      try { ctx.restore(); } catch (e) { /* not restorable */ }
      setTimeout(() => { resize(); }, 60);
    };
    canvas.addEventListener('contextlost', ctxLost);
    canvas.addEventListener('webglcontextrestored', () => resize());
    requestAnimationFrame(tick);
  }

  return { setMode, start };
};
