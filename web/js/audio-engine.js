/* ============================================================
   Halcyon audio engine — everything is generated live with the
   Web Audio API. No samples, no files.

   Signal flow:
     chords / pulse / sparkles ─┐
     brown noise ────────────────┤→ layer gains → master → limiter → analyser → out
     rain bed / droplets ────────┘
   plus a shared convolution reverb (generated impulse response).
   ============================================================ */
'use strict';

window.HalcyonAudio = (function () {

  /* ---------- helpers ---------- */

  const NOTE_INDEX = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };

  function noteFreq(name) {
    const m = /^([A-G][#b]?)(-?\d)$/.exec(name);
    const midi = NOTE_INDEX[m[1]] + (parseInt(m[2], 10) + 1) * 12;
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  const rnd = (a, b) => a + Math.random() * (b - a);

  /* ---------- mode definitions ---------- */

  const MODES = {
    focus: {
      // Cmaj9 → Am9 → Fmaj9 → G13 — a warm, optimistic loop.
      chords: [
        ['C3', 'G3', 'E4', 'B4', 'D5'],
        ['A2', 'E3', 'C4', 'G4', 'B4'],
        ['F2', 'C3', 'A3', 'E4', 'G4'],
        ['G2', 'D3', 'B3', 'F4', 'A4'],
      ],
      chordDur: 8, attack: 2.6, release: 3.4,
      voiceGain: 0.085, padCutoff: 1050, padLfo: 190,
      pulse: { interval: 1.0, freq: 84, drop: 46, dur: 0.42, gain: 0.26, pattern: 'beat' },
      sparkle: { min: 4, max: 9, gain: 0.055, octaves: [1, 2] },
      reverbMix: 0.34,
    },
    relax: {
      // Fmaj9 → C/E → Dm9 → B♭maj9 — slow, lazy, dreamy.
      chords: [
        ['F2', 'C3', 'A3', 'E4', 'G4'],
        ['E2', 'B2', 'G3', 'D4', 'F4'],
        ['D2', 'A2', 'F3', 'C4', 'E4'],
        ['Bb2', 'F3', 'D4', 'A4', 'C5'],
      ],
      chordDur: 10, attack: 3.2, release: 4.2,
      voiceGain: 0.08, padCutoff: 880, padLfo: 150,
      pulse: { interval: 1.36, freq: 72, drop: 40, dur: 0.5, gain: 0.17, pattern: 'heartbeat' },
      sparkle: { min: 3, max: 7, gain: 0.06, octaves: [1, 2] },
      reverbMix: 0.44,
    },
    sleep: {
      // Low-register maj7 voicings, glacial pace, feather pulse.
      chords: [
        ['C2', 'G2', 'E3', 'B3', 'D4'],
        ['A2', 'E3', 'G3', 'C4', 'E4'],
        ['F2', 'C3', 'E3', 'A3', 'C4'],
        ['G2', 'D3', 'B3', 'E4', 'G4'],
      ],
      chordDur: 14, attack: 4.5, release: 5.5,
      voiceGain: 0.082, padCutoff: 640, padLfo: 110,
      pulse: { interval: 1.8, freq: 60, drop: 34, dur: 0.6, gain: 0.13, pattern: 'beat' },
      sparkle: { min: 8, max: 18, gain: 0.04, octaves: [1] },
      reverbMix: 0.54,
    },
  };

  /* ---------- engine state ---------- */

  const E = {
    ctx: null, master: null, limiter: null, shaper: null, analyser: null, freqData: null,
    layers: null,          // { music, brown, rain } user-level gains
    reverb: null, reverbReturn: null,
    brownBuf: null, rainLoopBuf: null, rainLoopPromise: null,
    brownSrc: null, rainSrc: null,
    perf: null,            // active musical performance
    schedulerId: null, suspendTimer: 0,
    playing: false, fading: false, noiseOn: false,
    mode: 'focus',
    level: { music: 0.7, brown: 0.15, rain: 0 },
  };

  /* ---------- buffers ---------- */

  function makeImpulse(ctx, dur, decay, dark) {
    const sr = ctx.sampleRate, len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);   // mono IR: ~2x cheaper convolution
    const k = Math.min(0.5, 0.07 + dark * 0.35);
    let peak = 1e-6;
    {
      const d = buf.getChannelData(0);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        lp += k * (white - lp);
        d[i] = lp * Math.pow(1 - i / len, decay);
        const a = Math.abs(d[i]);
        if (a > peak) peak = a;
      }
      const g = 0.45 / peak;
      for (let i = 0; i < len; i++) d[i] *= g;
    }
    return buf;
  }

  function makeBrown(N) {
    const sr = E.ctx.sampleRate;
    const F = Math.floor(sr * 0.8);           // crossfade length
    const buf = E.ctx.createBuffer(2, N, sr);
    for (let ch = 0; ch < 2; ch++) {
      const temp = new Float32Array(N + F);
      let last = 0;
      for (let i = 0; i < N + F; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.02 * w) / 1.02;
        temp[i] = last;
      }
      let mean = 0;
      for (let i = 0; i < N + F; i++) mean += temp[i];
      mean /= (N + F);
      let peak = 1e-6;
      for (let i = 0; i < N + F; i++) {
        temp[i] -= mean;
        const a = Math.abs(temp[i]);
        if (a > peak) peak = a;
      }
      const g = 0.62 / peak;
      const d = buf.getChannelData(ch);
      for (let i = 0; i < N; i++) {
        if (i < F) {
          const t = i / F;
          d[i] = (temp[i] * t + temp[N + i] * (1 - t)) * g;
        } else {
          d[i] = temp[i] * g;
        }
      }
    }
    return buf;
  }

  /* ---------- setup ---------- */

  function init() {
    if (E.ctx) {
      if (E.ctx.state === 'suspended') E.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    // 'playback' latencyHint: larger output buffers — rides out main-thread
    // jank on phones instead of underruning (the crackle the user heard).
    const ctx = new AC({ latencyHint: 'playback' });
    E.ctx = ctx;

    // master chain: layers → master → limiter → analyser → out
    E.master = ctx.createGain();
    E.master.gain.value = 0.0001;
    E.limiter = ctx.createDynamicsCompressor();
    E.limiter.threshold.value = -14;
    E.limiter.knee.value = 18;
    E.limiter.ratio.value = 5;
    E.limiter.attack.value = 0.002;
    E.limiter.release.value = 0.24;
    // Final soft-clip stage: the limiter cannot catch very fast transients
    // (rain droplets have ~4-9ms attacks), so residual overshoots used to
    // hard-clip at the device output — audible as pops/crackles. A tanh
    // waveshaper turns any overshoot into gentle saturation instead.
    E.shaper = ctx.createWaveShaper();
    const sc = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      sc[i] = Math.tanh(2.2 * x) / Math.tanh(2.2);
    }
    E.shaper.curve = sc;
    E.shaper.oversample = '2x';
    E.analyser = ctx.createAnalyser();
    E.analyser.fftSize = 512;
    E.analyser.smoothingTimeConstant = 0.82;
    E.master.connect(E.limiter);
    E.limiter.connect(E.shaper);
    E.shaper.connect(E.analyser);
    E.analyser.connect(ctx.destination);
    E.freqData = new Uint8Array(E.analyser.frequencyBinCount);

    // user-level layer gains
    E.layers = { music: ctx.createGain(), brown: ctx.createGain(), rain: ctx.createGain() };
    for (const k of Object.keys(E.layers)) {
      E.layers[k].gain.value = 0;
      E.layers[k].connect(E.master);
    }

    // shared warm reverb
    E.reverb = ctx.createConvolver();
    E.reverbReturn = ctx.createGain();
    E.reverbReturn.gain.value = 0.75;
    E.reverb.connect(E.reverbReturn);
    E.reverbReturn.connect(E.master);

    // buffers (one-time, fast)
    // mono 2.4s IR: ~1/3 the convolution CPU of the old stereo 5s one
    E.reverb.buffer = makeImpulse(ctx, 2.4, 2.6, 0.32);
    E.brownBuf = makeBrown(Math.floor(ctx.sampleRate * 24));
    // rain loop renders offline on first use (see renderRainLoop)

    // apply stored levels
    for (const k of Object.keys(E.level)) setLevel(k, E.level[k]);
  }

  function setLevel(k, v) {
    E.level[k] = v;
    if (!E.ctx) return;
    const target = Math.pow(Math.max(0, Math.min(1, v)), 1.5);
    const now = E.ctx.currentTime;
    E.layers[k].gain.cancelScheduledValues(now);
    E.layers[k].gain.setTargetAtTime(target, now, 0.08);
  }

  /* ---------- noise & rain layers ---------- */

  /* Real rain is three layers, pre-rendered offline into one seamless
     ~30s stereo loop (playback stays a single looping BufferSource):

     1. RAIN SCREEN — broadband filtered noise with slow amplitude
        undulation. Real rain is not a steady hiss: intensity drifts.
        Shaped with a 1/f-style random envelope + a slight lowpass that
        opens/closes, mimicking sheets of rain ebbing and swelling.
     2. DROPLET SOUP — dozens of tiny wideband taps per second. Each tap
        is a 2-8ms noise burst through a LOW-Q bandpass (Q~1): the low Q
        is the key to realism — the old high-Q (4-9) version sounded like
        isolated "tick... tick..." static instead of continuous patter.
        Taps overlap and fuse into a wash; density itself modulates with
        the rain-screen envelope (rain comes in waves).
     3. HEAVY DROPS — occasional 60-150ms "plok" resonances (2-3 pole
        bandpass + fast pitch fall), like big drops hitting a leaf or sill,
        sparse enough to read as texture, not percussion. */
  function renderRainLoop() {
    if (E.rainLoopPromise) return E.rainLoopPromise;
    const ctx = E.ctx;
    const sr = ctx.sampleRate;
    const DUR = 30, N = Math.floor(sr * DUR), F = Math.floor(sr * 1.2);
    E.rainLoopPromise = new Promise((resolve) => {
      const oc = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, N + F, sr);

      /* ---- 1. rain screen ---- */
      const screen = oc.createBufferSource();
      screen.buffer = makeWhiteBuf(oc, N + F);
      screen.loop = true;
      // pink-ish tilt: white noise → gentle LP, then a peaking cut of the
      // very top end. Real rain energy rolls off below ~10 kHz.
      const sHP = oc.createBiquadFilter(); sHP.type = 'highpass'; sHP.frequency.value = 350;
      const sLP = oc.createBiquadFilter(); sLP.type = 'lowpass'; sLP.frequency.value = 7000;
      const sPK = oc.createBiquadFilter(); sPK.type = 'peaking';
      sPK.frequency.value = 5500; sPK.Q.value = 0.8; sPK.gain.value = -4;
      // slow swell: intensity envelope that the droplet soup follows too
      const swell = oc.createGain();
      screen.connect(sHP); sHP.connect(sPK); sPK.connect(sLP); sLP.connect(swell);
      swell.connect(oc.destination);
      // envelope automation: rain ebbing & swelling over the loop
      const swellTargets = [0.55, 0.8, 1.0, 0.85, 1.15, 0.9, 0.7, 1.05, 0.95, 0.6, 0.85, 1.0];
      swell.gain.setValueAtTime(0.35, 0);
      swellTargets.forEach((v, i) => {
        swell.gain.linearRampToValueAtTime(v * 0.45, (i + 1) * DUR / swellTargets.length);
      });
      // micro-flutter on top of the slow swell (rain is never still)
      const flutter = oc.createOscillator();
      flutter.frequency.value = 0.9;
      const flutterG = oc.createGain(); flutterG.gain.value = 0.05;
      flutter.connect(flutterG); flutterG.connect(swell.gain);
      flutter.start(0);
      screen.start(0);

      /* ---- 2. droplet soup ---- */
      // gain rides the same swell curve so patter density follows intensity
      const soupGain = oc.createGain(); soupGain.gain.value = 1;
      flutterG.connect(soupGain.gain);
      soupGain.connect(oc.destination);
      let t = 0.02;
      let nextSwellI = 0;
      while (t < DUR - 0.2) {
        // density modulated by the swell curve (evaluated at drop time)
        const phase = (t / DUR) * swellTargets.length;
        while (nextSwellI < Math.floor(phase) && nextSwellI < swellTargets.length) nextSwellI++;
        const intensity = 0.55 + 0.75 * (swellTargets[Math.min(nextSwellI, swellTargets.length - 1)] || 1);
        const drop = oc.createBufferSource();
        drop.buffer = screen.buffer;
        drop.playbackRate.value = rnd(0.85, 1.25);
        const dur = rnd(0.002, 0.008);
        const bp = oc.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = rnd(1400, 4800);
        bp.Q.value = rnd(0.7, 1.4);          // LOW Q → wideband tap, fuses with neighbours
        const g = oc.createGain();
        const peak = rnd(0.02, 0.055) * intensity;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(peak, t + dur * 0.5);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur + rnd(0.01, 0.03));
        drop.connect(bp); bp.connect(g); g.connect(soupGain);
        drop.start(t, Math.random() * (N / sr - 0.1), dur + 0.05);
        // spacing: 20-55 drops/s depending on intensity (real rain: 30-100+)
        t += rnd(0.018, 0.05) / intensity;
      }

      /* ---- 3. heavy drops ---- */
      t = 0.3;
      while (t < DUR - 0.5) {
        const o = oc.createBufferSource();
        o.buffer = screen.buffer;
        o.playbackRate.value = rnd(0.5, 0.9);
        const bp = oc.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(rnd(900, 2200), t);
        bp.frequency.exponentialRampToValueAtTime(rnd(300, 700), t + 0.09);
        bp.Q.value = rnd(2.5, 4);
        const g = oc.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(rnd(0.05, 0.11), t + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, t + rnd(0.06, 0.15));
        o.connect(bp); bp.connect(g); g.connect(oc.destination);
        o.start(t, Math.random() * (N / sr - 0.2), 0.25);
        t += rnd(1.2, 4.5);
      }

      oc.startRendering().then((rendered) => {
        // rendered L/R are identical (mono sources up-mixed). Decorrelate:
        // offset R by ~13ms (beyond the ~10ms Haas fusion window is not
        // needed — a few ms reads as width, not echo), then comb-filter
        // each channel differently. Result: a wide, outside-the-head
        // soundfield like real rain recordings.
        const comb = (data, delaySamples) => {
          const out = new Float32Array(data.length);
          for (let i = 0; i < data.length; i++) {
            out[i] = 0.62 * data[i] + 0.38 * data[Math.max(0, i - delaySamples)];
          }
          return out;
        };
        const raw = rendered.getChannelData(0);
        const dL = comb(raw, Math.floor(sr * 0.0029));
        const rawR = rendered.getChannelData(1);
        // shift R by 13ms of *content* (samples from further in), then comb
        const shift = Math.floor(sr * 0.013);
        const shiftedR = new Float32Array(rawR.length);
        for (let i = 0; i < rawR.length; i++) shiftedR[i] = rawR[Math.min(rawR.length - 1, i + shift)];
        const dR = comb(shiftedR, Math.floor(sr * 0.0041));
        // normalize: keep peaks at -6 dBFS so the layer rides the mixer safely
        let peak = 1e-6;
        for (const d of [dL, dR]) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
        const norm = 0.5 / peak;
        // fold-back crossfade tail into head for a seamless loop
        const out = ctx.createBuffer(2, N, sr);
        for (let ch = 0; ch < 2; ch++) {
          const src = ch === 0 ? dL : dR;
          const dst = out.getChannelData(ch);
          for (let i = 0; i < N; i++) {
            const v = i < F ? src[i] * (i / F) + src[N + i] * (1 - i / F) : src[i];
            dst[i] = v * norm;
          }
        }
        E.rainLoopBuf = out;
        resolve();
      });
    });
    return E.rainLoopPromise;
  }

  function makeWhiteBuf(oc, n) {
    const b = oc.createBuffer(1, n, oc.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  function ensureNoise() {
    if (E.noiseOn || !E.ctx) return;
    E.noiseOn = true;
    const ctx = E.ctx;

    // brown noise: deep, warm, seamlessly looping
    E.brownSrc = ctx.createBufferSource();
    E.brownSrc.buffer = E.brownBuf;
    E.brownSrc.loop = true;
    const bHP = ctx.createBiquadFilter(); bHP.type = 'highpass'; bHP.frequency.value = 32;
    const bLP = ctx.createBiquadFilter(); bLP.type = 'lowpass'; bLP.frequency.value = 480;
    E.brownSrc.connect(bHP); bHP.connect(bLP); bLP.connect(E.layers.brown);
    E.brownSrc.start();

    // rain: one pre-rendered seamless loop (screen + patter + heavy drops)
    renderRainLoop().then(() => {
      if (!E.noiseOn || !E.rainLoopBuf) return;
      const s = ctx.createBufferSource();
      s.buffer = E.rainLoopBuf;
      s.loop = true;
      // gentle fade-in: the loop renders async; don't let it pop in
      const fade = ctx.createGain();
      const t0 = ctx.currentTime;
      fade.gain.setValueAtTime(0, t0);
      fade.gain.linearRampToValueAtTime(1, t0 + 1.5);
      s.connect(fade); fade.connect(E.layers.rain);
      s.start();
      E.rainSrc = s;
    });
  }

  /* ---------- musical performance (one per mode) ---------- */

  function createPerformance(modeId) {
    const ctx = E.ctx, cfg = MODES[modeId], t0 = ctx.currentTime;
    const p = {
      mode: modeId, cfg, dead: false, oscs: [],
      nextChord: 0, nextPulse: 0, nextSparkle: 0,
      pulseN: 0, chordN: 0, lastNotes: [],
    };

    // mode bus (used for crossfades between modes)
    p.bus = ctx.createGain();
    p.bus.gain.setValueAtTime(0.0001, t0);
    p.bus.gain.linearRampToValueAtTime(1, t0 + 2.4);
    p.bus.connect(E.layers.music);

    // pad chain: padBus → warm lowpass (+LFO) → tremolo (+LFO) → bus
    p.padBus = ctx.createGain();
    p.padFilter = ctx.createBiquadFilter();
    p.padFilter.type = 'lowpass';
    p.padFilter.frequency.value = cfg.padCutoff;
    p.padFilter.Q.value = 0.4;
    p.trem = ctx.createGain();
    p.padBus.connect(p.padFilter);
    p.padFilter.connect(p.trem);
    p.trem.connect(p.bus);

    p.fLfo = ctx.createOscillator(); p.fLfo.frequency.value = 0.05;
    p.fLfoG = ctx.createGain(); p.fLfoG.gain.value = cfg.padLfo;
    p.fLfo.connect(p.fLfoG); p.fLfoG.connect(p.padFilter.frequency); p.fLfo.start();

    p.tLfo = ctx.createOscillator(); p.tLfo.frequency.value = 0.08;
    p.tLfoG = ctx.createGain(); p.tLfoG.gain.value = 0.055;
    p.tLfo.connect(p.tLfoG); p.tLfoG.connect(p.trem.gain); p.tLfo.start();

    // reverb send from the pad chain
    p.padSend = ctx.createGain();
    p.padSend.gain.value = cfg.reverbMix;
    p.trem.connect(p.padSend);
    p.padSend.connect(E.reverb);

    // pulse chain (softened)
    p.pulseBus = ctx.createGain();
    p.pulseLP = ctx.createBiquadFilter();
    p.pulseLP.type = 'lowpass';
    p.pulseLP.frequency.value = 240;
    p.pulseBus.connect(p.pulseLP);
    p.pulseLP.connect(p.bus);

    // sparkle chain (dry + heavy reverb)
    p.sparkBus = ctx.createGain();
    p.sparkSend = ctx.createGain();
    p.sparkSend.gain.value = 0.9;
    p.sparkBus.connect(p.bus);
    p.sparkBus.connect(p.sparkSend);
    p.sparkSend.connect(E.reverb);

    p.nextChord = t0 + 0.05;
    p.nextPulse = t0 + cfg.pulse.interval * 0.5;
    p.nextSparkle = t0 + rnd(cfg.sparkle.min * 0.3, cfg.sparkle.min * 0.7);
    return p;
  }

  function killPerformance(p, fade) {
    if (p.dead) return;
    p.dead = true;
    const ctx = E.ctx, t = ctx.currentTime;
    p.bus.gain.cancelScheduledValues(t);
    p.bus.gain.setValueAtTime(Math.max(p.bus.gain.value, 0.0001), t);
    p.bus.gain.setTargetAtTime(0.0001, t, Math.max(0.08, fade / 4));
    setTimeout(() => {
      try { p.fLfo.stop(); } catch (e) { /* already stopped */ }
      try { p.tLfo.stop(); } catch (e) { /* already stopped */ }
      for (const o of p.oscs) { try { o.stop(); } catch (e) { /* already stopped */ } }
      try { p.bus.disconnect(); } catch (e) { /* fine */ }
    }, fade * 1000 + 500);
  }

  function scheduleChord(p, T) {
    const ctx = E.ctx, cfg = p.cfg;
    const names = cfg.chords[p.chordN % cfg.chords.length];
    p.chordN++;
    const notes = names.map(noteFreq);
    p.lastNotes = notes;
    const pans = [-0.45, 0.3, -0.15, 0.45, -0.3];

    notes.forEach((f, i) => {
      const peak = cfg.voiceGain * (i === 0 ? 1.25 : rnd(0.8, 1.05));
      const o1 = ctx.createOscillator();
      o1.type = 'triangle';
      o1.frequency.value = f;
      o1.detune.value = rnd(-5, 5);
      const o2 = ctx.createOscillator();
      o2.type = 'sine';
      o2.frequency.value = f;
      o2.detune.value = rnd(4, 9);
      const g2 = ctx.createGain();
      g2.gain.value = 0.5;

      const vg = ctx.createGain();
      vg.gain.setValueAtTime(0, T);
      vg.gain.linearRampToValueAtTime(peak, T + cfg.attack);
      vg.gain.setValueAtTime(peak, T + cfg.chordDur);
      vg.gain.linearRampToValueAtTime(0, T + cfg.chordDur + cfg.release);

      const vf = ctx.createBiquadFilter();
      vf.type = 'lowpass';
      vf.frequency.value = rnd(cfg.padCutoff * 0.55, cfg.padCutoff * 1.25);
      vf.Q.value = 0.5;

      o1.connect(vg); o2.connect(g2); g2.connect(vg); vg.connect(vf);
      if (ctx.createStereoPanner) {
        const pan = ctx.createStereoPanner();
        pan.pan.value = pans[i % pans.length] + rnd(-0.08, 0.08);
        vf.connect(pan); pan.connect(p.padBus);
      } else {
        vf.connect(p.padBus);
      }
      const end = T + cfg.chordDur + cfg.release + 0.1;
      o1.start(T); o2.start(T);
      o1.stop(end); o2.stop(end);
      p.oscs.push(o1, o2);
    });
  }

  function thump(p, t, freq, drop, dur, gain) {
    const ctx = E.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(24, freq - drop), t + dur * 0.7);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(p.pulseBus);
    o.start(t); o.stop(t + dur + 0.1);
    p.oscs.push(o);
  }

  function schedulePulse(p, T) {
    const c = p.cfg.pulse;
    const v = c.gain * rnd(0.82, 1.05);
    if (c.pattern === 'heartbeat') {
      thump(p, T, c.freq, c.drop, c.dur, v);
      thump(p, T + 0.32, c.freq * 0.94, c.drop, c.dur * 0.85, v * 0.55);
    } else {
      thump(p, T, c.freq, c.drop, c.dur, v * (p.pulseN % 4 === 0 ? 1.12 : 0.9));
    }
    p.pulseN++;
  }

  function scheduleSparkle(p, T) {
    if (!p.lastNotes.length) return;
    const ctx = E.ctx, cfg = p.cfg.sparkle;
    const base = p.lastNotes[(Math.random() * p.lastNotes.length) | 0];
    const oct = cfg.octaves[(Math.random() * cfg.octaves.length) | 0];
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = base * Math.pow(2, oct) * rnd(0.998, 1.002);
    const dur = rnd(1.6, 3.0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, T);
    g.gain.linearRampToValueAtTime(cfg.gain * rnd(0.6, 1), T + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, T + dur);
    o.connect(g);
    if (ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = rnd(-0.5, 0.5);
      g.connect(pan); pan.connect(p.sparkBus);
    } else {
      g.connect(p.sparkBus);
    }
    o.start(T); o.stop(T + dur + 0.1);
    p.oscs.push(o);
  }

  /* ---------- scheduler ---------- */

  function startScheduler() {
    if (E.schedulerId) return;
    E.schedulerId = setInterval(() => {
      if (!E.ctx || !E.playing) return;
      const now = E.ctx.currentTime;
      const horizon = now + (document.hidden ? 8 : 1.4);
      const p = E.perf;

      if (p && !p.dead) {
        if (p.nextChord < now - 1) p.nextChord = now + 0.05;
        const chordLookahead = Math.min(6, p.cfg.chordDur);
        while (p.nextChord < now + chordLookahead) {
          scheduleChord(p, p.nextChord);
          p.nextChord += p.cfg.chordDur;
        }
        if (p.nextPulse < now - 0.5) p.nextPulse = now + 0.1;
        while (p.nextPulse < horizon) {
          schedulePulse(p, p.nextPulse);
          p.nextPulse += p.cfg.pulse.interval;
        }
        if (p.nextSparkle < now - 1) p.nextSparkle = now + rnd(1, 3);
        while (p.nextSparkle < horizon) {
          scheduleSparkle(p, p.nextSparkle);
          p.nextSparkle += rnd(p.cfg.sparkle.min, p.cfg.sparkle.max);
        }
      }
      // (rain is a pre-rendered seamless loop — nothing to schedule)
    }, 90);
  }

  /* ---------- transport ---------- */

  function start() {
    init();
    E.playing = true;
    E.fading = false;
    const ctx = E.ctx, now = ctx.currentTime;
    if (ctx.state === 'suspended') ctx.resume();
    E.master.gain.cancelScheduledValues(now);
    E.master.gain.setValueAtTime(Math.max(E.master.gain.value, 0.0001), now);
    E.master.gain.linearRampToValueAtTime(0.82, now + 1.2);
    ensureNoise();
    if (!E.perf) E.perf = createPerformance(E.mode);
    startScheduler();
  }

  function pause() {
    if (!E.ctx) return;
    E.playing = false;
    const ctx = E.ctx, now = ctx.currentTime;
    E.master.gain.cancelScheduledValues(now);
    E.master.gain.setValueAtTime(Math.max(E.master.gain.value, 0.0001), now);
    E.master.gain.setTargetAtTime(0.0001, now, 0.09);
    if (E.perf) { killPerformance(E.perf, 0.45); E.perf = null; }
    clearTimeout(E.suspendTimer);
    E.suspendTimer = setTimeout(() => {
      if (!E.playing && E.ctx.state === 'running') E.ctx.suspend();
    }, 500);
  }

  function resume() {
    if (!E.ctx) return;
    clearTimeout(E.suspendTimer);
    E.playing = true;
    const ctx = E.ctx, now = ctx.currentTime;
    if (ctx.state === 'suspended') ctx.resume();
    E.master.gain.cancelScheduledValues(now);
    E.master.gain.setValueAtTime(Math.max(E.master.gain.value, 0.0001), now);
    E.master.gain.linearRampToValueAtTime(0.82, now + 0.9);
    ensureNoise();
    if (!E.perf) E.perf = createPerformance(E.mode);
  }

  function stop(fade) {
    E.playing = false;
    E.fading = false;
    if (!E.ctx) return;
    const f = typeof fade === 'number' ? fade : 1;
    const ctx = E.ctx, now = ctx.currentTime;
    E.master.gain.cancelScheduledValues(now);
    E.master.gain.setValueAtTime(Math.max(E.master.gain.value, 0.0001), now);
    E.master.gain.setTargetAtTime(0.0001, now, Math.max(0.15, f / 5));
    if (E.perf) { killPerformance(E.perf, Math.max(0.3, f)); E.perf = null; }
    clearTimeout(E.suspendTimer);
    E.suspendTimer = setTimeout(() => {
      if (!E.playing && E.ctx.state === 'running') E.ctx.suspend();
    }, f * 1000 + 700);
  }

  /* Gentle fade for the end of a session (called with seconds left). */
  function beginFade(sec) {
    if (!E.ctx || E.fading) return;
    E.fading = true;
    const ctx = E.ctx, now = ctx.currentTime;
    E.master.gain.cancelScheduledValues(now);
    E.master.gain.setValueAtTime(Math.max(E.master.gain.value, 0.0001), now);
    E.master.gain.setTargetAtTime(0.0001, now, Math.max(0.6, sec / 5));
  }

  function setMode(id) {
    if (!MODES[id]) return;
    E.mode = id;
    if (E.ctx && E.playing) {
      if (E.perf) killPerformance(E.perf, 2.0);
      E.perf = createPerformance(id);
    }
  }

  /* ---------- analysis for the visualizer ---------- */

  function getBands() {
    if (!E.analyser || !E.playing) return { bass: 0, mid: 0, treble: 0, energy: 0 };
    E.analyser.getByteFrequencyData(E.freqData);
    const d = E.freqData;
    let b = 0, m = 0, t = 0;
    const e1 = 6, e2 = 32, e3 = Math.min(120, d.length - 1);
    for (let i = 0; i < e1; i++) b += d[i];
    for (let i = e1; i < e2; i++) m += d[i];
    for (let i = e2; i < e3; i++) t += d[i];
    b /= e1 * 255;
    m /= (e2 - e1) * 255;
    t /= (e3 - e2) * 255;
    return {
      bass: Math.min(1, b * 1.5),
      mid: Math.min(1, m * 1.7),
      treble: Math.min(1, t * 2.2),
      energy: Math.min(1, b * 0.75 + m * 0.6 + t * 0.5),
    };
  }

  /* ---------- public API ---------- */

  return {
    MODES,
    init, start, pause, resume, stop, beginFade,
    setMode, setLevel, getBands,
    get playing() { return E.playing; },
    get mode() { return E.mode; },
  };
})();
