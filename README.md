# Halcyon — Focus · Relax · Sleep

A premium focus-music app. **Every sound is generated live with the Web Audio API** —
no audio files, no samples, no network needed for audio. Warm evolving chords,
a soft pulse, brown noise and rain you can mix in, full-screen reactive gradient
art, a session timer with gentle fade-out, and history with streak stats.

Two editions of the same product, sharing one codebase:

```
web/      → browser app (drop-in static site)
android/  → WebView wrapper with native playback service
```

## The sound engine

All audio is synthesized in `web/js/audio-engine.js`:

- **Generative chords** — per-mode progressions (Focus: Cmaj9→Am9→Fmaj9→G13;
  Relax: F→C/E→Dm9→B♭maj9; Sleep: low-register maj7 voicings), each note a
  detuned triangle+sine pair through LFO-swept lowpass filters, scheduled by a
  90 ms look-ahead loop. Every performance is slightly different.
- **Soft pulse** — a pitch-dropping sine thump; 60 BPM for Focus,
  a 44 BPM "lub-dub" heartbeat for Relax, a 33 BPM feather pulse for Sleep.
- **Brown noise** — leaky-integrator buffer with a seamless folded crossfade loop.
- **Rain** — band-passed noise bed with slow gusts, plus stochastic droplet
  transients and resonant drips.
- **Reverb** — ConvolverNode with a generated impulse response; master bus
  runs through a limiter and an analyser that feeds the visuals.

## The web app (`web/`)

Open `web/index.html` directly, or serve it:

```bash
cd web && python3 -m http.server 4090
```

- Three modes with distinct progressions, tempos, pulse patterns and palettes
- Live mixer: Music / Brown noise / Rain (click a track icon to mute)
- Session timer: 15/25/45/90 min or endless, gentle exponential fade-out over
  the final ~12%, progress ring, tab-title countdown
- History & streaks in localStorage: totals, 7-day chart, current & best streak
- Keyboard: `space` play/pause · `1–3` modes · `H` history
- Sleep mode auto-dims the UI after 12 idle seconds

## The Android app (`android/`)

A WebView wrapper that packages the web app as a native experience:

- Web assets bundled in `android/app/src/main/assets/www/` (the page calls a
  JS bridge `window.HalcyonAndroid`; on the web it's a no-op)
- **Keeps playing with the screen off**: foreground service
  (`mediaPlayback` type) + partial wake lock, media notification with
  Pause/Play and End controls that drive the WebView
- Inter variable font bundled locally — fully offline
- Fullscreen immersive, edge-to-edge on cutout devices

Build (no Gradle needed — plain aapt2/javac/d8/apksigner pipeline):

```bash
cd android && ./build.sh          # → android/Halcyon.apk
adb install -r android/Halcyon.apk
```

The build script generates `halcyon.keystore` on first run (debug-style,
password in the script). For anything beyond personal use, replace it with
your own key and keep it out of the repo (already gitignored).

## Repo layout

| Path | What |
|---|---|
| `web/` | Browser app: `index.html`, `styles.css`, `js/` (audio-engine, visualizer, app) |
| `android/app/` | Native wrapper: `MainActivity.java`, `PlaybackService.java`, manifest, res |
| `android/app/src/main/assets/www/` | Snapshot of the web app bundled into the APK |
| `android/build.sh` | One-command build pipeline |

> Note: `android/app/src/main/assets/www/` is a copy of `web/` plus the Android
> bridge additions in `js/app.js` and the local font reference in `index.html`.
> After editing `web/`, port the changes into the assets copy (or script it)
> before rebuilding the APK.

## License

MIT — do what you like, attribution appreciated.
