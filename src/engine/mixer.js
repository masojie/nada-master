// Dry, sample-aligned stems stay in the worker. All strip DSP runs in fixed-size blocks.
import { BLOCK, CompStage } from './modules.js';
import { designBiquad, Biquads } from './biquad.js';
import { dbToLin, linToDb, clamp } from './util.js';
export const STEM_COUNT = 12;
export const STEM_BYTES = 512 * 1024 * 1024;
export function stripDefaults() {
  return { gain: 0, pan: 0, mute: false, solo: false, invert: false, hp: 0, low: 0, mid: 0, high: 0, threshold: 0 };
}
export function checkPcm(chans, fs) {
  if (!Number.isInteger(fs) || fs < 8000 || fs > 192000) throw new Error('Sample rate di luar 8–192 kHz.');
  if (!Array.isArray(chans) || ![1, 2].includes(chans.length) || !chans[0]?.length) throw new Error('Gunakan audio mono atau stereo berisi sampel.');
  let peak = 0;
  for (const ch of chans) {
    if (!(ch instanceof Float32Array) || ch.length !== chans[0].length) throw new Error('Kanal audio tidak sejajar.');
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (!(a <= 64)) throw new Error('Sampel tidak valid atau level audio ekstrem.');
      if (a > peak) peak = a;
    }
  }
  return peak;
}
export function addStem(list, data, name) {
  if (list.length >= STEM_COUNT) throw new Error('Maksimal 12 stem.');
  if (data.info?.crcErrors) throw new Error('FLAC rusak. Gunakan sumber yang utuh.');
  const { chans, fs } = data;
  const peak = checkPcm(chans, fs), frames = chans[0].length;
  if (list.length && (list[0].fs !== fs || list[0].frames !== frames)) throw new Error('Setiap stem harus dimulai bersama, dengan panjang sampel dan sample rate sama. Tidak ada pemotongan otomatis.');
  const bytes = frames * chans.length * 4;
  if (bytes + list.reduce((n, x) => n + x.bytes, 0) > STEM_BYTES) throw new Error('Gabungan PCM melebihi 512 MiB. Gunakan lebih sedikit stem atau 44,1 kHz.');
  const item = { name: String(name || 'Stem ' + (list.length + 1)), chans, frames, fs, bytes, peakDb: peak ? +linToDb(peak).toFixed(2) : null, dualMono: data.dualMono === true };
  list.push(item); return item;
}
export function trackInfo(t) {
  return { name: t.name, peakDb: t.peakDb, channels: t.dualMono ? 2 : t.chans.length, fs: t.fs, frames: t.frames };
}
function strip(raw = {}) {
  const n = (key, lo, hi) => {
    const v = raw[key] ?? 0;
    if (!Number.isFinite(v)) throw new Error('Nilai mixer tidak valid: ' + key);
    return clamp(v, lo, hi);
  };
  return { gain: n('gain', -60, 12), pan: n('pan', -100, 100), hp: n('hp', 0, 250), low: n('low', -6, 6), mid: n('mid', -6, 6), high: n('high', -6, 6),
    threshold: n('threshold', -42, 0), mute: raw.mute === true, solo: raw.solo === true, invert: raw.invert === true };
}
function channel(t, c, audible) {
  const fs = t.fs, nch = t.chans.length, eqs = [];
  if (c.hp > 0) eqs.push(designBiquad('hp', Math.max(20, c.hp), Math.SQRT1_2, 0, fs));
  if (c.low) eqs.push(designBiquad('lowshelf', 120, 0.7, c.low, fs));
  if (c.mid) eqs.push(designBiquad('peak', 2500, 0.95, c.mid, fs));
  if (c.high) eqs.push(designBiquad('highshelf', 9500, 0.7, c.high, fs));
  const eq = eqs.length ? new Biquads(eqs, nch) : null;
  const comp = c.threshold < 0 ? new CompStage({ ratio: 2, attackMs: 18, releaseMs: 130, kneeDb: 6, rmsMs: 8, scHpfHz: 65, mix: 100, autoRelease: true }, fs, nch, c.threshold) : null;
  const g = dbToLin(c.gain) * (c.invert ? -1 : 1), p = c.pan / 100, panMono = nch === 1 && !t.dualMono;
  // Unity stereo balance at centre, constant power panning for true mono inputs.
  const gl = p === 1 ? 0 : g * (panMono ? Math.cos((p + 1) * Math.PI / 4) : Math.cos(Math.max(0, p) * Math.PI / 2));
  const gr = p === -1 ? 0 : g * (panMono ? Math.sin((p + 1) * Math.PI / 4) : Math.cos(Math.min(0, p) * Math.PI / 2));
  return { input: t.chans, eq, comp, gl, gr, audible, peak: 0 };
}
export function mixStems(tracks, settings, previewAt = null) {
  if (!tracks || tracks.length < 2 || tracks.length > STEM_COUNT || !Array.isArray(settings) || settings.length !== tracks.length) throw new Error('Pilih 2–12 stem dan satu kontrol per stem.');
  const { fs, frames } = tracks[0], controls = settings.map(strip), solo = controls.some((c) => c.solo);
  const audition = previewAt !== null;
  if (solo && !audition) throw new Error('Matikan Solo sebelum menerapkan mix. Gunakan Mute untuk mengecualikan stem.');
  if (audition && !Number.isFinite(previewAt)) throw new Error('Posisi dengar tidak valid.');
  const channels = tracks.map((t, i) => {
    if (t.fs !== fs || t.frames !== frames) throw new Error('Stem tidak sejajar.');
    const q = controls[i]; return channel(t, q, !q.mute && (!solo || q.solo));
  });
  if (!channels.some((x) => x.audible)) throw new Error('Tidak ada stem yang aktif. Cek Mute dan Solo.');
  const start = audition ? clamp(Math.round(previewAt * fs), 0, Math.max(0, frames - Math.floor(0.25 * fs))) : 0;
  const from = Math.max(0, start - Math.round(1.5 * fs)), end = audition ? Math.min(start + 12 * fs, frames) : frames;
  const out = [new Float32Array(end - start), new Float32Array(end - start)];
  const L = new Float64Array(BLOCK), R = new Float64Array(BLOCK), ml = new Float64Array(BLOCK), mr = new Float64Array(BLOCK);
  let peak = 0;
  for (let off = from; off < end; off += BLOCK) {
    const len = Math.min(BLOCK, end - off); ml.fill(0); mr.fill(0);
    for (const ch of channels) {
      if (!ch.audible) continue;
      const stereo = ch.input.length === 2;
      L.set(ch.input[0].subarray(off, off + len)); if (stereo) R.set(ch.input[1].subarray(off, off + len));
      if (ch.eq) { ch.eq.run(L, len, 0); if (stereo) ch.eq.run(R, len, 1); }
      if (ch.comp) ch.comp.processBlock(L, stereo ? R : null, len);
      const right = stereo ? R : L;
      for (let j = 0; j < len; j++) {
        const l = L[j] * ch.gl, r = right[j] * ch.gr;
        ml[j] += l; mr[j] += r;
        if (off + j >= start) ch.peak = Math.max(ch.peak, Math.abs(l), Math.abs(r));
      }
    }
    for (let j = Math.max(0, start - off); j < len; j++) {
      const i = off + j - start;
      out[0][i] = ml[j]; out[1][i] = mr[j]; peak = Math.max(peak, Math.abs(ml[j]), Math.abs(mr[j]));
    }
  }
  if (!Number.isFinite(peak) || peak <= 1e-10) throw new Error('Mix hening atau tidak valid. Cek polaritas, Solo dan Mute.');
  // A single linked trim for overloaded sums, not an extra limiter or per-stem normalizer.
  const trim = peak > 1 ? dbToLin(-1) / peak : 1;
  if (trim < 1) for (const a of out) for (let i = 0; i < a.length; i++) a[i] *= trim;
  const meters = channels.map((c) => ({ peakDb: c.peak ? +linToDb(c.peak).toFixed(2) : null, grDb: c.comp ? c.comp.report().maxGrDb : 0, audible: c.audible }));
  return { chans: out, fs, start: start / fs, trimDb: +linToDb(trim).toFixed(2), meters, controls };
}
