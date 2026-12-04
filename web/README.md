# Halcyon — Focus · Relax · Sleep

A premium, self-contained focus-music app. **Every sound is generated live with the
Web Audio API** — no audio files, no network required for audio.

## Run it

Just open it:

```
xdg-open ~/halcyon/index.html
```

or serve it (recommended, so the Inter webfont loads reliably):

```
cd ~/halcyon && python3 -m http.server 4090
# → http://localhost:4090
```

Chrome / Edge / Firefox / Safari, desktop and mobile. Audio starts on the first
tap (browser autoplay policy).

## What's inside

- **Three generative soundscapes**
  - **Focus** — Cmaj9 → Am9 → Fmaj9 → G13 loop, 60 BPM soft pulse, bright warm pad.
  - **Relax** — F → C/E → Dm9 → B♭maj9, 44 BPM "lub-dub" heartbeat, lush reverb.
  - **Sleep** — low-register maj7 voicings, 33 BPM feather pulse, glacial pace.
  - Each mode crossfades live when you switch mid-session.
- **Live mixer** — Music / Brown noise / Rain sliders (rain = noise bed +
  stochastic droplets & drips; brown noise = seamless looping leaky-integrator
  buffer). Click a track's icon to mute/unmute.
- **Reactive art** — full-screen flowing gradient orbs + aurora + stars, driven by
  bass/mid/treble bands from an AnalyserNode. Palette morphs per mode.
- **Session timer** — 15/25/45/90 min or endless, with a gentle exponential
  fade-out over the final ~12% of the session.
- **History & streaks** — sessions, totals, 7-day chart, current & best streak,
  stored in localStorage.
- **Extras** — glassmorphism, Inter, keyboard shortcuts (`space` play/pause,
  `1–3` modes, `H` history), sleep-mode auto-dim, toasts, tab-title countdown.

## Files

| File | Role |
|---|---|
| `index.html` | Markup, icons, font/meta |
| `styles.css` | Glass design system, responsive layout |
| `js/audio-engine.js` | All synthesis: chords, pulse, sparkle, brown noise, rain, reverb, limiter, analyser |
| `js/visualizer.js` | Reactive canvas gradient art |
| `js/app.js` | Timer, history/streaks, mixer, keyboard, polish |
