// Reference profiles are local, level-independent octave statistics. No PCM or file names.
import { clamp, percentileOf } from './util.js';
import { designBiquad, sectionsMagDb } from './biquad.js';
export const OCT_CENTERS = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const finite = Number.isFinite;
const round = (x) => +x.toFixed(3);
const median = (list) => round(percentileOf(list, 0.5));
function bins(a) {
  const v = a.spectrum.octaveRel, top = Math.max(...v.filter(finite));
  // Do not turn missing bands / noise floor into requests to boost sub or air.
  return v.map((x) => finite(x) && x > top - 45 && Math.abs(x) < 55 ? round(x) : null);
}
export function validProfile(p) {
  return !!p && p.v === 1 && Number.isInteger(p.count) && p.count >= 1 && p.count <= 5 &&
    Array.isArray(p.bands) && p.bands.length === 10 && p.bands.every((x) => x === null || (finite(x) && Math.abs(x) <= 55)) &&
    p.bands.filter(finite).length >= 6 && p.bands.slice(3, 7).filter(finite).length >= 3 &&
    finite(p.lufs) && p.lufs >= -60 && p.lufs <= 12 && finite(p.peak) && Math.abs(p.peak) <= 90 && finite(p.lra) && p.lra >= 0 && p.lra <= 120;
}
export function referenceProfile(an) {
  if (!an || !(an.duration >= 3)) throw new Error('Referensi minimal 3 detik. Pilih mix lengkap.');
  const p = { v: 1, count: 1, bands: bins(an), lufs: round(an.loudness.integrated), peak: round(an.truePeak.dbtp), lra: round(an.loudness.lra) };
  if (!validProfile(p)) throw new Error('Referensi hening, terlalu pelan atau spektrumnya terlalu sempit.');
  return p;
}
export function combineReferences(list) {
  if (!Array.isArray(list) || !list.length || list.length > 5 || !list.every((p) => validProfile(p) && p.count === 1)) throw new Error('Pilih 1–5 referensi.');
  const med = (k) => median(list.map((p) => p[k]));
  const bands = OCT_CENTERS.map((_, i) => {
    const a = list.map((p) => p.bands[i]).filter(finite);
    return a.length > list.length / 2 ? median(a) : null;
  });
  const p = { v: 1, count: list.length, bands, lufs: med('lufs'), peak: med('peak'), lra: med('lra') };
  if (!validProfile(p)) throw new Error('Pita yang bisa diukur bersama tidak cukup. Pilih lagu yang lebih sejenis.');
  return p;
}
export function compareProfile(an, ref) {
  if (!an || !finite(an.loudness.integrated) || !validProfile(ref)) return null;
  const delta = bins(an).map((x, i) => finite(x) && finite(ref.bands[i]) ? round(x - ref.bands[i]) : null);
  const good = delta.filter(finite);
  if (good.length < 5) return null;
  return { delta, mae: round(good.reduce((a, b) => a + Math.abs(b), 0) / good.length), count: good.length };
}
const shape = (f, i) => i === 0 ? { type: 'lowshelf', f: 45, q: 0.7 } : i === 9 ? { type: 'highshelf', f: 11000, q: 0.7 } : { type: 'bell', f, q: 1.05 };
const coeffs = (a, fs) => a.map((b) => designBiquad(b.type, b.f, b.q, b.g, fs));
// Smooth discrepancies across neighbouring octaves. Solve for the *combined* response of
// the overlapping filters, rather than blindly applying all independent boost requests.
export function referenceEQ(an, ref, staticDb, amount, limit = 2) {
  const diff = compareProfile(an, ref), fs = an.fs;
  if (!diff || !finite(amount) || amount <= 0 || !finite(limit) || limit <= 0) return [];
  const k = clamp(amount, 0, 100) / 100, cap = Math.min(2, limit) * k;
  const residual = diff.delta.map((x, i) => finite(x) && finite(staticDb[i]) && OCT_CENTERS[i] < fs * 0.45 ? clamp(-x - staticDb[i], -6, 6) : null);
  const target = residual.map((x, i) => {
    if (x === null) return 0;
    const v = (3 * x + (residual[i - 1] ?? x) + (residual[i + 1] ?? x)) / 5;
    return Math.sign(v) * Math.min(cap, Math.max(0, Math.abs(v) - 0.4) * 0.65 * k);
  });
  const bands = OCT_CENTERS.map((f, i) => ({ ...shape(f, i), on: true, ch: 'stereo', g: 0, auto: true, reference: true }));
  for (let n = 0; n < 4; n++) {
    const eq = coeffs(bands, fs);
    bands.forEach((b, i) => {
      if (!target[i]) return;
      const g = b.g + 0.47 * (target[i] - sectionsMagDb(eq, OCT_CENTERS[i], fs));
      b.g = clamp(g, Math.min(target[i], 0), Math.max(target[i], 0));
    });
  }
  let active = bands.filter((b) => Math.abs(b.g) >= 0.015);
  for (let n = 0; active.length && n < 5; n++) {
    active.forEach((b) => { b.g = +b.g.toFixed(2); });
    active = active.filter((b) => Math.abs(b.g) >= 0.01);
    const eq = coeffs(active, fs); let peak = Math.abs(sectionsMagDb(eq, 0, fs));
    for (let j = 0; j <= 480; j++) peak = Math.max(peak, Math.abs(sectionsMagDb(eq, 10 * (fs / 20) ** (j / 480), fs)));
    if (peak <= cap - 0.0002) return active;
    // Round towards zero to avoid repeatedly landing on the same 0.01 dB value.
    active.forEach((b) => { b.g = Math.trunc(100 * b.g * cap * 0.98 / peak) / 100; });
  }
  return [];
}
