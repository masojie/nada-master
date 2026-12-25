// adaptive.js — deterministic, rule-based adaptation of preset parameters to the measured audio (no AI/ML).
import { eqSections, toneSections } from './modules.js';
import { sectionsMagDb } from './biquad.js';
import { compareProfile, referenceEQ, validProfile } from './reference.js';
import { OCT_CENTERS, detectProblems } from './analysis.js';
import { clamp, cloneDeep } from './util.js';
function staticOctaves(s, fs) {
  const secs = [...(s.eq.bypass ? [] : eqSections(s.eq.bands, fs).mid), ...(s.tone.bypass ? [] : toneSections(s.tone, fs).mid)];
  const v = OCT_CENTERS.map((c) => { let a = 0; for (let k = -2; k <= 2; k++) a += sectionsMagDb(secs, Math.min(c * Math.pow(2, k / 5), fs * 0.45), fs); return a / 5; });
  const ref = (v[3] + v[4] + v[5] + v[6]) / 4; return v.map((x) => x - ref);
}
const signed = (v) => (v > 0 ? '+' : '') + (+v.toFixed(2));
const freq = (v) => v >= 1000 ? v / 1000 + ' kHz' : v + ' Hz';
function genreEQ(s, an, genre, k, st, actions) {
  const rel = an.spectrum.octaveRel, t = genre.targetRel;
  OCT_CENTERS.forEach((f, i) => {
    // octaves that cannot be measured at this sample rate are NaN and must never produce a correction
    const dev = rel[i] + st[i] - t[i]; if (!Number.isFinite(dev) || Math.abs(rel[i]) > 40 || Math.abs(dev) <= 2.5) return;
    const g = +clamp(-0.5 * (dev - Math.sign(dev) * 2.5) * k, -2.5 * k, 2.5 * k).toFixed(2); if (Math.abs(g) < 0.2 || (s.meta.protect && g > 0 && (i === 0 || i === 9))) return;
    const band = i === 0 ? { type: 'lowshelf', f: 45, q: 0.7 } : i === 9 ? { type: 'highshelf', f: 11000, q: 0.7 } : { type: 'bell', f, q: 1.2 };
    s.eq.bands.push({ on: true, ...band, g, ch: 'stereo', auto: true });
    actions.push({ stage: 'Corrective EQ', text: `${freq(f)} octave ${signed(dev)} dB vs genre → ${band.type} ${freq(band.f)} ${signed(g)} dB` });
  });
  // A persistent note can be intentional. No automatic notches on finished masters.
  if (s.meta.protect) return;
  const res = (an.spectrum.resonances || []).filter((r) => r.excessDb > 6 && (r.persistence ?? 1) > 0.7 && r.freq > 150 && r.freq < 8000), harm = (a, b) => { const q = Math.max(a, b) / Math.min(a, b); return Math.abs(q - Math.round(q)) < 0.03; };
  for (const r of res.filter((r) => !res.some((o) => o !== r && harm(o.freq, r.freq))).slice(0, 2)) {
    const g = +(-Math.min(2, (r.excessDb - 4) * 0.5) * k).toFixed(2); s.eq.bands.push({ on: true, type: 'bell', f: r.freq, q: 8, g, ch: 'stereo', auto: true });
    actions.push({ stage: 'Corrective EQ', text: `Resonance ${r.freq} Hz (+${r.excessDb} dB) → ${g} dB bell` });
  }
}
export function planAdaptive(settings, an, genre, opts = {}) {
  const s = cloneDeep(settings), actions = [], meta = s.meta || (s.meta = {});
  const problems = detectProblems(an, genre, meta.sourceKind), has = (id) => problems.some((p) => p.id === id);
  const result = { settings: s, actions, problems };
  if (!Number.isFinite(an.loudness.integrated)) return result;
  const k = s.adaptive.strength ?? 1, protect = meta.protect;
  const amount = Number.isFinite(opts.matchAmount) ? clamp(opts.matchAmount, 0, 100) : 0;
  const match = amount > 0 && validProfile(opts.reference) && !s.eq.bypass;
  if (protect) {
    if (meta.loudness === 'auto') s.loud.targetLufs = Math.min(s.loud.targetLufs, Math.max(-24, Math.floor(an.loudness.integrated * 10) / 10));
    actions.push({ stage: 'Jaga mix jadi', text: `Bus, multiband, saturation, stereo and clipper off · target ${s.loud.targetLufs} LUFS · limiting budget ${s.loud.maxLimitLu} LU / peak GR 3 dB` });
  }
  // Use one spectral guide only. The user can also apply a reference without Adaptive.
  if (match) {
    if (!compareProfile(an, opts.reference)) actions.push({ stage: 'Reference EQ', text: 'Too few shared bands. No matching applied.' });
    else {
      const bands = referenceEQ(an, opts.reference, staticOctaves(s, an.fs), amount, protect ? 1 : 2);
      meta.matchAmount = amount; meta.referenceCount = opts.reference.count;
      s.eq.bands.push(...bands);
      actions.push({ stage: 'Reference EQ', text: bands.length ? `${amount}% · ${bands.map((b) => freq(b.f) + ' ' + signed(b.g) + ' dB').join(' · ')}` : 'No additional EQ needed.' });
    }
  } else if (s.adaptive.on && !s.eq.bypass) genreEQ(s, an, genre, k, staticOctaves(s, an.fs), actions);
  if (!s.adaptive.on) return result;
  if (!s.dyneq.bypass && s.dyneq.autoThr !== false) {
    const adjust = (index, name, range) => {
      const b = s.dyneq.bands[index]; if (!b || !b.on) return;
      const old = b.offsetDb;
      b.rangeDb = Math.max(b.rangeDb, range); b.offsetDb = Math.max(0, old - (protect ? 0.5 : 2));
      actions.push({ stage: 'Dynamic EQ', text: `${name} · range ${+b.rangeDb.toFixed(2)} dB · offset change ${signed(b.offsetDb - old)} dB` });
    };
    if (has('harsh')) adjust(2, 'Harshness', protect ? 1.25 : s.dyneq.bands[2].rangeDb + 1.5);
    if (has('sibilance')) adjust(3, 'De-esser', protect ? 1.5 : 6);
  }
  if (!s.mb.bypass && s.mb.bands[0].on && (has('sub') || has('bass'))) {
    const b = s.mb.bands[0]; b.ratio += 0.5; b.thrOffsetDb -= 1.5;
    actions.push({ stage: 'Multiband', text: `Low band ratio ${+b.ratio.toFixed(2)}:1 · offset ${b.thrOffsetDb} dB` });
  }
  if (an.stereo && !s.stereo.bypass) {
    const c = an.stereo.correlation, old = s.stereo.width;
    if (c < 0.3) s.stereo.width = Math.min(old, c < 0.05 ? 95 : 100);
    if (old !== s.stereo.width) actions.push({ stage: 'Stereo', text: `Correlation ${c.toFixed(2)} → width ${s.stereo.width}%` });
    if (has('basswide') && !(s.stereo.bassMonoHz > 0)) { s.stereo.bassMonoHz = 100; actions.push({ stage: 'Stereo', text: 'Bass mono below 100 Hz enabled' }); }
    if (Math.abs(an.stereo.balanceDb) > 0.5) { s.stereo.balanceDb = +clamp(an.stereo.balanceDb * 0.5, -1.5, 1.5).toFixed(2); actions.push({ stage: 'Stereo', text: `Balance control ${signed(s.stereo.balanceDb)} dB` }); }
  }
  if (has('squashed') && !protect) {
    s.comp.ratio = 1 + (s.comp.ratio - 1) * 0.5; s.mb.bands.forEach((b) => { b.ratio = 1 + (b.ratio - 1) * 0.5; });
    s.clip.bypass = true; s.loud.maxLimitLu = Math.min(s.loud.maxLimitLu, 2);
    actions.push({ stage: 'Dynamics', text: `Dense mix: gentler ratios · clipper off · limiting budget ${s.loud.maxLimitLu} LU` });
  }
  if (has('presence') && !match && !s.tone.bypass) {
    const prev = s.tone.presenceDb;
    s.tone.presenceDb = +(prev + 0.8 * k).toFixed(3);
    const deltaDb = +(s.tone.presenceDb - prev).toFixed(3);
    actions.push({ stage: 'Tonal', deltaDb, text: `Presence ${signed(deltaDb)} dB at ${freq(s.tone.presenceHz)} (vocal mix)` });
  }
  if (has('clipping') && !s.clip.bypass) { s.clip.bypass = true; actions.push({ stage: 'Clipper', text: 'Source clipped → additional clipper disabled' }); }
  return result;
}
