/* ============================================================
   Halcyon app — session timer, gentle fade-out, history with
   streak stats, mixer, mode switching, keyboard & polish.
   ============================================================ */
'use strict';

(function () {

  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));

  const LS = {
    get(k, d) {
      try { const v = localStorage.getItem('halcyon:' + k); return v == null ? d : JSON.parse(v); }
      catch (e) { return d; }
    },
    set(k, v) { try { localStorage.setItem('halcyon:' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  const MODES_ORDER = ['focus', 'relax', 'sleep'];
  const MODE_META = {
    focus: { tagline: 'Warm textures for deep work' },
    relax: { tagline: 'Slow down and exhale' },
    sleep: { tagline: 'Drift into deep rest' },
  };

  const ICONS = {
    flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.6c.6 2.9-2.8 4.4-2.8 7.7a4.5 4.5 0 0 0 9 .4c0-2.8-1.9-3.9-2.6-6.1-.6 1.1-1 2-1.2 3.3-.9-1.6-1.8-3.2-2.4-5.3zm-3.4 10c-1 1.1-1.9 2.4-1.9 4.2A5.3 5.3 0 0 0 12 22a5.3 5.3 0 0 0 5.3-5.2c0-1.1-.3-2.1-.8-3.1a6.6 6.6 0 0 1-8-1.1z"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11"/></svg>',
  };

  /* ---------- state ---------- */

  const state = {
    mode: 'focus',
    phase: 'idle',            // idle | playing | paused | done
    durations: LS.get('durations', { focus: 25, relax: 15, sleep: 45 }),
    mix: LS.get('mix', { music: 70, brown: 15, rain: 0 }),
    mixPrev: {},
    elapsed: 0,               // ms
    lastTick: 0,
    fading: false,
    sessions: LS.get('sessions', []),
    dimTimer: 0,
  };

  /* ---------- elements ---------- */

  const timeEl = $('#time');
  const taglineEl = $('#tagline');
  const ringFg = $('#ringFg');
  const playBtn = $('#playBtn');
  const endBtn = $('#endBtn');
  const chipsEl = $('#chips');
  const hintEl = $('#hint');
  const modeThumb = $('#modeThumb');
  const streakNum = $('#streakNum');
  const streakPill = $('#streakPill');
  const historyBtn = $('#historyBtn');
  const drawer = $('#drawer');
  const drawerClose = $('#drawerClose');
  const scrim = $('#scrim');
  const statsEl = $('#stats');
  const weekBarsEl = $('#weekBars');
  const historyListEl = $('#historyList');
  const historyEmptyEl = $('#historyEmpty');
  const clearBtn = $('#clearHistory');
  const toastsEl = $('#toasts');

  const RING_C = 2 * Math.PI * 66;   // r=66 → 414.7

  /* ---------- time helpers ---------- */

  const pad2 = n => (n < 10 ? '0' : '') + n;

  function fmt(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? h + ':' + pad2(m) + ':' + pad2(s) : m + ':' + pad2(s);
  }

  function fmtDur(secs) {
    const m = Math.round(secs / 60);
    if (m >= 60) return Math.floor(m / 60) + 'h ' + pad2(m % 60) + 'm';
    return m + ' min';
  }

  function durationMs() { return state.durations[state.mode] * 60000; }
  function isEndless() { return durationMs() === 0; }
  function remainingMs() { return durationMs() - state.elapsed; }

  /* ---------- Android native bridge (no-op on the web) ---------- */

  let lastNativePush = 0;
  function notifyNative(force) {
    try {
      const b = window.HalcyonAndroid;
      if (!b || !b.state) return;
      const now = performance.now();
      if (!force && now - lastNativePush < 15000) return;
      lastNativePush = now;
      b.state(JSON.stringify({
        phase: state.phase,
        mode: state.mode,
        rem: isEndless() ? -1 : Math.round(remainingMs() / 1000),
      }));
    } catch (e) { /* bridge unavailable */ }
  }

  /* Called from the Android notification / media service. */
  window.__halcyonToggle = function () {
    if (state.phase === 'playing') pauseSession();
    else if (state.phase === 'paused') resumeSession();
    else startSession();
  };
  window.__halcyonStop = function () {
    if (state.phase === 'playing' || state.phase === 'paused') finish(true);
  };
  window.__halcyonNativePause = function () {
    if (state.phase === 'playing') pauseSession();
  };

  /* ---------- phase / UI sync ---------- */

  function setPhase(phase) {
    state.phase = phase;
    document.body.dataset.phase = phase;
    playBtn.querySelector('.ic-play').classList.toggle('hidden', phase === 'playing');
    playBtn.querySelector('.ic-pause').classList.toggle('hidden', phase !== 'playing');
    playBtn.setAttribute('aria-label', phase === 'playing' ? 'Pause session' : 'Start session');
    endBtn.classList.toggle('hidden', !(phase === 'playing' || phase === 'paused'));
    if (phase !== 'playing') {
      document.body.classList.remove('sleep-dim');
      clearTimeout(state.dimTimer);
    }
    pokeDim();
    updateClock();
    notifyNative(true);
  }

  function updateClock() {
    let text, title;
    if (state.phase === 'playing' || state.phase === 'paused') {
      if (isEndless()) { text = fmt(state.elapsed); title = fmt(state.elapsed) + ' — Halcyon'; }
      else { text = fmt(remainingMs()); title = fmt(remainingMs()) + ' — Halcyon'; }
    } else if (state.phase === 'done') {
      text = '00:00';
      title = 'Halcyon — Focus · Relax · Sleep';
    } else {
      text = isEndless() ? '∞' : fmt(durationMs());
      title = 'Halcyon — Focus · Relax · Sleep';
    }
    timeEl.textContent = text;
    document.title = title;

    /* ring progress */
    let p = 0;
    if (state.phase === 'playing' || state.phase === 'paused') {
      p = isEndless()
        ? 0.12 + 0.08 * Math.sin(performance.now() / 2600)
        : Math.min(1, state.elapsed / durationMs());
    } else if (state.phase === 'done') {
      p = 1;
    }
    ringFg.style.strokeDashoffset = String(RING_C * (1 - p));
  }

  function syncChips() {
    const locked = state.phase === 'playing' || state.phase === 'paused';
    const cur = String(state.durations[state.mode]);
    $$('#chips button').forEach(b => {
      b.classList.toggle('active', b.dataset.min === cur);
      b.setAttribute('aria-disabled', locked ? 'true' : 'false');
    });
  }

  function setMode(id, first) {
    state.mode = id;
    document.body.dataset.mode = id;
    $$('.mode-btn').forEach(b => {
      const on = b.dataset.mode === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    modeThumb.style.transform = 'translateX(' + (MODES_ORDER.indexOf(id) * 100) + '%)';
    if (!first) {
      taglineEl.classList.add('swap');
      setTimeout(() => {
        taglineEl.textContent = MODE_META[id].tagline;
        taglineEl.classList.remove('swap');
      }, 280);
    }
    if (window.HalcyonAudio) HalcyonAudio.setMode(id);
    if (viz) viz.setMode(id);
    if (state.phase === 'idle' || state.phase === 'done') syncChips();
    LS.set('durations', state.durations);
    pokeDim();
  }

  /* ---------- session ---------- */

  function startSession() {
    if (!window.HalcyonAudio) return;
    HalcyonAudio.init();
    applyMix();
    HalcyonAudio.setMode(state.mode);
    state.elapsed = 0;
    state.fading = false;
    timeEl.classList.remove('winding');
    HalcyonAudio.start();
    LS.set('hintSeen', true);
    hintEl.style.opacity = '0';
    setPhase('playing');
    state.lastTick = performance.now();
    syncChips();
  }

  function pauseSession() {
    HalcyonAudio.pause();
    state.fading = false;
    timeEl.classList.remove('winding');
    setPhase('paused');
  }

  function resumeSession() {
    state.lastTick = performance.now();
    HalcyonAudio.resume();
    setPhase('playing');
  }

  function finish(manual) {
    if (state.phase !== 'playing' && state.phase !== 'paused') return;
    const secs = Math.round(state.elapsed / 1000);
    const modeAtEnd = state.mode;
    setPhase('done');
    HalcyonAudio.stop(manual ? 2.4 : 0.8);
    timeEl.classList.remove('winding');
    state.fading = false;

    if (secs >= 60) recordSession(secs, modeAtEnd);

    setTimeout(() => {
      if (state.phase === 'done') {
        state.elapsed = 0;
        setPhase('idle');
        syncChips();
        updateClock();
      }
    }, 2600);
  }

  /* Timer tick — runs continuously, cheap. */
  setInterval(() => {
    if (state.phase === 'playing') {
      const now = performance.now();
      state.elapsed += now - state.lastTick;
      state.lastTick = now;

      if (!isEndless()) {
        const rem = remainingMs();
        const fadeMs = Math.min(24000, Math.max(8000, durationMs() * 0.12));
        if (rem <= fadeMs && !state.fading && rem > 0) {
          state.fading = true;
          HalcyonAudio.beginFade(Math.max(1, rem / 1000));
          timeEl.classList.add('winding');
        }
        if (rem <= 0) {
          state.elapsed = durationMs();
          finish(false);
          return;
        }
      }
    }
    updateClock();
    if (state.phase === 'playing') notifyNative(false);
  }, 250);

  /* ---------- history & streaks ---------- */

  function dayKey(d) { return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); }

  function currentStreak() {
    const days = new Set(state.sessions.map(x => dayKey(new Date(x.t))));
    const today = new Date();
    const has = d => days.has(dayKey(d));
    let streak = 0;
    const cur = new Date(today);
    if (!has(cur)) cur.setDate(cur.getDate() - 1);   // streak alive until end of today
    while (has(cur)) { streak++; cur.setDate(cur.getDate() - 1); }
    return { streak, todayHas: has(today) };
  }

  function bestStreak() {
    if (!state.sessions.length) return 0;
    const days = new Set(state.sessions.map(x => dayKey(new Date(x.t))));
    let minT = Infinity;
    for (const x of state.sessions) if (x.t < minT) minT = x.t;
    const start = new Date(minT); start.setHours(0, 0, 0, 0);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let best = 0, run = 0;
    const cur = new Date(start);
    while (cur <= today) {
      if (days.has(dayKey(cur))) { run++; if (run > best) best = run; }
      else run = 0;
      cur.setDate(cur.getDate() + 1);
    }
    return best;
  }

  function recordSession(secs, mode) {
    const before = currentStreak().streak;
    state.sessions.unshift({ t: Date.now(), mode: mode, s: secs });
    if (state.sessions.length > 400) state.sessions.length = 400;
    LS.set('sessions', state.sessions);
    const after = currentStreak();
    updateStreakPill();
    if (drawer.classList.contains('open')) renderHistory();
    toast('Session saved · ' + fmtDur(secs), ICONS.check);
    if (after.streak > before && after.streak > 1) {
      setTimeout(() => toast(after.streak + '-day streak', ICONS.flame), 500);
    }
  }

  function updateStreakPill() {
    const { streak, todayHas } = currentStreak();
    streakNum.textContent = streak;
    streakPill.title = todayHas
      ? streak + (streak === 1 ? ' day' : ' days') + ' in a row'
      : 'Streak at risk — play today to keep it';
  }

  function relTime(ts) {
    const d = new Date(ts), now = new Date();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sameDay = dayKey(d) === dayKey(now);
    const yest = new Date(now); yest.setDate(yest.getDate() - 1);
    if (sameDay) return 'Today · ' + time;
    if (dayKey(d) === dayKey(yest)) return 'Yesterday · ' + time;
    const sameYear = d.getFullYear() === now.getFullYear();
    const date = sameYear
      ? d.toLocaleDateString([], { month: 'short', day: 'numeric' })
      : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    return date + ' · ' + time;
  }

  function renderHistory() {
    const sessions = state.sessions;
    const now = new Date();
    const todayKey = dayKey(now);

    /* stats */
    let todaySecs = 0, totalSecs = 0, weekSecs = 0;
    for (const x of sessions) {
      totalSecs += x.s;
      if (dayKey(new Date(x.t)) === todayKey) todaySecs += x.s;
      if (now - x.t < 7 * 86400000) weekSecs += x.s;
    }
    const { streak, todayHas } = currentStreak();
    const best = bestStreak();

    const streakLabel = streak === 0 ? '0'
      : streak + (todayHas ? ' <small>going</small>' : ' <small>at risk</small>');
    const tiles = [
      ['Today', fmtDur(todaySecs)],
      ['This week', fmtDur(weekSecs)],
      ['Total time', fmtDur(totalSecs)],
      ['Sessions', String(sessions.length)],
      ['Streak', streakLabel],
      ['Best streak', String(best)],
    ];
    statsEl.innerHTML = tiles.map(t =>
      '<div class="stat"><span>' + t[0] + '</span><b>' + t[1] + '</b></div>'
    ).join('');

    /* week bars */
    let maxMin = 30;
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now); d.setDate(d.getDate() - i);
      const key = dayKey(d);
      let secs = 0;
      for (const x of sessions) if (dayKey(new Date(x.t)) === key) secs += x.s;
      days.push({ d, secs, today: key === todayKey });
      maxMin = Math.max(maxMin, secs / 60);
    }
    const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    weekBarsEl.innerHTML = days.map(({ d, secs, today }) => {
      const pct = Math.max(4, Math.round(secs / 60 / maxMin * 100));
      return '<div class="bar' + (today ? ' today' : '') + '"><i style="height:' + pct + '%"></i><span>' + DOW[d.getDay()] + '</span></div>';
    }).join('');

    /* list */
    historyEmptyEl.classList.toggle('show', sessions.length === 0);
    historyListEl.innerHTML = sessions.slice(0, 60).map(x => {
      const name = x.mode.charAt(0).toUpperCase() + x.mode.slice(1);
      return '<div class="session"><span class="dot m-' + x.mode + '"></span>' +
        '<div class="meta"><b>' + name + '</b><span>' + relTime(x.t) + '</span></div>' +
        '<span class="dur">' + fmtDur(x.s) + '</span></div>';
    }).join('');
  }

  /* ---------- drawer ---------- */

  function openDrawer() {
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    scrim.classList.add('on');
    renderHistory();
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    scrim.classList.remove('on');
  }

  historyBtn.addEventListener('click', () => { historyBtn.blur(); openDrawer(); });
  drawerClose.addEventListener('click', closeDrawer);
  scrim.addEventListener('click', closeDrawer);

  let clearArmed = false, clearTimer = 0;
  clearBtn.addEventListener('click', () => {
    if (!clearArmed) {
      clearArmed = true;
      clearBtn.textContent = 'Tap again to confirm';
      clearBtn.classList.add('armed');
      clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        clearArmed = false;
        clearBtn.textContent = 'Clear history';
        clearBtn.classList.remove('armed');
      }, 2600);
    } else {
      clearTimeout(clearTimer);
      clearArmed = false;
      state.sessions = [];
      LS.set('sessions', []);
      clearBtn.textContent = 'Clear history';
      clearBtn.classList.remove('armed');
      renderHistory();
      updateStreakPill();
      toast('History cleared');
    }
  });

  /* ---------- toasts ---------- */

  function toast(msg, icon) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = (icon || '') + '<span>' + msg + '</span>';
    toastsEl.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
    setTimeout(() => {
      el.classList.remove('in');
      setTimeout(() => el.remove(), 500);
    }, 3600);
  }

  /* ---------- mixer ---------- */

  function applyMix() {
    for (const k of Object.keys(state.mix)) {
      if (window.HalcyonAudio) HalcyonAudio.setLevel(k, state.mix[k] / 100);
    }
  }

  function paintSlider(input) {
    const v = (input.value - input.min) / (input.max - input.min) * 100;
    input.style.setProperty('--p', v + '%');
  }

  $$('.track').forEach(track => {
    const key = track.dataset.layer;
    const input = track.querySelector('input');
    const val = track.querySelector('[data-val]');
    const icon = track.querySelector('.track-icon');

    input.value = state.mix[key];
    val.textContent = state.mix[key];
    paintSlider(input);

    input.addEventListener('input', () => {
      state.mix[key] = +input.value;
      val.textContent = input.value;
      paintSlider(input);
      if (window.HalcyonAudio) HalcyonAudio.setLevel(key, state.mix[key] / 100);
      LS.set('mix', state.mix);
    });

    icon.addEventListener('click', () => {
      let v;
      if (state.mix[key] > 0) {
        state.mixPrev[key] = state.mix[key];
        v = 0;
      } else {
        v = state.mixPrev[key] || 60;
      }
      state.mix[key] = v;
      input.value = v;
      val.textContent = v;
      paintSlider(input);
      if (window.HalcyonAudio) HalcyonAudio.setLevel(key, v / 100);
      LS.set('mix', state.mix);
      icon.title = (v === 0 ? 'Unmute ' : 'Mute ') + key;
      icon.setAttribute('aria-label', icon.title);
    });
  });

  /* ---------- transport ---------- */

  playBtn.addEventListener('click', () => {
    playBtn.blur();
    if (state.phase === 'playing') pauseSession();
    else if (state.phase === 'paused') resumeSession();
    else startSession();
  });

  endBtn.addEventListener('click', () => {
    endBtn.blur();
    finish(true);
  });

  chipsEl.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (state.phase === 'playing' || state.phase === 'paused') return;
    state.durations[state.mode] = +btn.dataset.min;
    LS.set('durations', state.durations);
    state.elapsed = 0;
    syncChips();
    updateClock();
  });

  $$('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.blur();
      setMode(btn.dataset.mode);
    });
  });

  /* ---------- keyboard ---------- */

  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.phase === 'playing') pauseSession();
      else if (state.phase === 'paused') resumeSession();
      else startSession();
    } else if (e.key === '1' || e.key === '2' || e.key === '3') {
      setMode(MODES_ORDER[+e.key - 1]);
    } else if (e.key === 'h' || e.key === 'H') {
      if (drawer.classList.contains('open')) closeDrawer(); else openDrawer();
    } else if (e.key === 'Escape') {
      closeDrawer();
    }
  });

  /* ---------- sleep auto-dim ---------- */

  function pokeDim() {
    document.body.classList.remove('sleep-dim');
    clearTimeout(state.dimTimer);
    if (state.mode === 'sleep' && state.phase === 'playing') {
      state.dimTimer = setTimeout(() => {
        document.body.classList.add('sleep-dim');
      }, 12000);
    }
  }
  ['pointermove', 'pointerdown', 'keydown', 'touchstart', 'wheel']
    .forEach(ev => window.addEventListener(ev, pokeDim, { passive: true }));

  /* ---------- save in-progress session on page hide ---------- */

  function saveInProgress() {
    if (state.phase === 'playing' && state.elapsed >= 60000) {
      state.sessions.unshift({ t: Date.now(), mode: state.mode, s: Math.round(state.elapsed / 1000) });
      LS.set('sessions', state.sessions);
    }
  }
  window.addEventListener('pagehide', saveInProgress);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveInProgress();
  });

  /* ---------- init ---------- */

  const viz = window.HalcyonViz ? window.HalcyonViz($('#bg')) : null;
  if (viz) { viz.setMode(state.mode); viz.start(); }

  if (LS.get('hintSeen', false)) hintEl.remove();
  else if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
    hintEl.textContent = 'Tap play to begin';
  }

  setMode(state.mode, true);
  setPhase('idle');
  syncChips();
  updateStreakPill();
  updateClock();

})();
