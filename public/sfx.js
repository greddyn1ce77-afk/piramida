'use strict';
// Sound effects synthesised with WebAudio (no audio files). Settings live in localStorage.
(() => {
  const KEY_ON = 'piramida_sfx_on', KEY_VOL = 'piramida_sfx_vol';
  const read = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
  const cfg = { on: read(KEY_ON, '1') !== '0', vol: Math.min(1, Math.max(0, Number(read(KEY_VOL, '0.4')) || 0)) };
  let ctx = null, master = null, noiseBuf = null;

  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = cfg.vol;
      master.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    } catch { ctx = null; }
    return ctx;
  }
  const unlock = () => { const c = ensure(); if (c && c.state !== 'running') c.resume().catch(() => {}); };
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, unlock, { passive: true });

  // building blocks
  function tone(t, freq, dur, { type = 'sine', gain = 0.5, to = null, attack = 0.004 } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(t, dur, { freq = 3000, q = 1, gain = 0.4, type = 'bandpass', sweep = null } = {}) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf;
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(master);
    s.start(t, Math.random() * 0.3); s.stop(t + dur + 0.02);
  }
  const cardFlick = (t, k = 1) => { noise(t, 0.07, { freq: 5200 * k, q: 0.9, gain: 1.1, sweep: 1800 }); noise(t + 0.01, 0.03, { freq: 900, q: 2, gain: 0.5 }); };
  const chipClack = (t, k = 1) => { tone(t, 2400 * k, 0.05, { type: 'triangle', gain: 0.35, to: 1500 * k }); tone(t + 0.012, 3300 * k, 0.04, { type: 'sine', gain: 0.22 }); noise(t, 0.025, { freq: 4500, q: 3, gain: 0.3 }); };
  const bell = (t, freq, dur = 0.7, gain = 0.3) => { tone(t, freq, dur, { gain }); tone(t, freq * 2.01, dur * 0.7, { gain: gain * 0.35 }); tone(t, freq * 3.02, dur * 0.4, { gain: gain * 0.15 }); };

  const SOUNDS = {
    click: (t) => { tone(t, 1250, 0.035, { type: 'triangle', gain: 0.28, to: 900 }); },
    tab: (t) => { tone(t, 880, 0.05, { type: 'sine', gain: 0.18 }); tone(t + 0.035, 1320, 0.06, { type: 'sine', gain: 0.14 }); },
    card: (t) => cardFlick(t),
    deal: (t) => { for (let i = 0; i < 3; i++) cardFlick(t + i * 0.12, 1 + i * 0.05); },
    chip: (t) => { chipClack(t); chipClack(t + 0.07, 1.08); },
    chips: (t) => { for (let i = 0; i < 4; i++) chipClack(t + i * 0.06, 0.95 + Math.random() * 0.2); },
    turn: (t) => { bell(t, 988, 0.35, 0.18); },
    win: (t) => { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => bell(t + i * 0.09, f, 0.8, 0.28)); chipClack(t + 0.45); chipClack(t + 0.52, 1.1); chipClack(t + 0.6, 0.9); },
    lose: (t) => { tone(t, 330, 0.28, { type: 'sine', gain: 0.22, to: 247 }); tone(t + 0.16, 247, 0.4, { type: 'sine', gain: 0.2, to: 196 }); },
    rank: (t) => { [392, 523.25, 659.25, 783.99, 1046.5].forEach((f, i) => bell(t + i * 0.11, f, 1.0, 0.3)); bell(t + 0.62, 1318.5, 1.5, 0.25); },
  };

  const last = {};
  function play(name) {
    if (!cfg.on || cfg.vol <= 0) return;
    const fn = SOUNDS[name];
    if (!fn || !ensure()) return;
    if (ctx.state !== 'running') { ctx.resume().catch(() => {}); if (ctx.state !== 'running') return; }
    const now = ctx.currentTime;
    if (last[name] && now - last[name] < 0.04) return;   // no machine-gunning
    last[name] = now;
    try { fn(now + 0.005); } catch { /* ignore */ }
  }

  function setOn(v) { cfg.on = !!v; try { localStorage.setItem(KEY_ON, cfg.on ? '1' : '0'); } catch {} if (cfg.on) { unlock(); setTimeout(() => play('chip'), 30); } }
  function setVol(v) {
    cfg.vol = Math.min(1, Math.max(0, Number(v) || 0));
    try { localStorage.setItem(KEY_VOL, String(cfg.vol)); } catch {}
    if (ensure()) master.gain.value = cfg.vol;
  }

  window.PiramidaSfx = { play, setOn, setVol, get on() { return cfg.on; }, get vol() { return cfg.vol; } };
})();
