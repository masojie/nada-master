// monitor.js - koreksi headphone (AutoEq ParametricEQ.txt atau preset grafik Poweramp Equalizer) untuk jalur DENGAR saja.
// Tidak diimpor engine atau worker, jadi MASTER dan EXPORT tidak bisa terpengaruh.
import { designBiquad, sectionsMagDb } from '../engine/biquad.js';

const TYPES = { PK: 'peak', PEQ: 'peak', LS: 'lowshelf', LSC: 'lowshelf', LSQ: 'lowshelf', HS: 'highshelf', HSC: 'highshelf', HSQ: 'highshelf' };
const num = (line, re) => { const m = line.match(re); return m ? +m[1] : NaN; };

export function parseAutoEq(text) {
  let preampDb = 0; const filters = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    if (/^GraphicEQ\s*:/i.test(line)) throw new Error('Ini file GraphicEQ. Pakai file ParametricEQ.txt.');
    if (/^Preamp\s*:/i.test(line)) { const p = num(line, /:\s*(-?[0-9.]+)\s*dB/i); if (!isFinite(p) || Math.abs(p) > 40) throw new Error('Baris Preamp tidak terbaca.'); preampDb = p; continue; }
    const head = line.match(/^Filter\s*[0-9]*\s*:\s*(ON|OFF)\s+([A-Za-z]+)/i); if (!head || head[1].toUpperCase() === 'OFF') continue;
    const type = TYPES[head[2].toUpperCase()]; if (!type) throw new Error('Jenis filter ' + head[2] + ' belum didukung.');
    const fc = num(line, /\bFc\s+([0-9.]+)\s*Hz/i), gain = num(line, /\bGain\s+(-?[0-9.]+)\s*dB/i), rawQ = num(line, /\bQ\s+([0-9.]+)/i), q = isFinite(rawQ) ? rawQ : Math.SQRT1_2;
    if (!(fc >= 10 && fc <= 24000) || !(Math.abs(gain) <= 30) || !(q >= 0.05 && q <= 50)) throw new Error('Angka filter di luar batas: ' + line);
    filters.push({ type, fc, gain, q });
    if (filters.length > 32) throw new Error('Terlalu banyak filter (maksimal 32).');
  }
  if (!filters.length) throw new Error('Tidak ada filter di file ini. Pakai file ParametricEQ.txt dari AutoEq.');
  return { preampDb, filters };
}

// Preset Poweramp Equalizer (.json) mode grafik: bands type 2 = titik grafik; type 0 dan 1 = tombol Bass dan Treble.
export function parsePoweramp(text) {
  let data; try { data = JSON.parse(text); } catch (e) { throw new Error('File JSON rusak.'); }
  const p = Array.isArray(data) ? data[0] : data;
  if (!p || !Array.isArray(p.bands)) throw new Error('Bukan file preset Poweramp Equalizer.');
  if (p.parametric) throw new Error('Preset parametrik Poweramp belum didukung. Ekspor preset mode grafik.');
  if (p.bands.some((b) => b.type !== 2 && b.gain !== 0)) throw new Error('Preset ini memakai Bass/Treble. Nolkan dulu lalu ekspor lagi.');
  const points = p.bands.filter((b) => b.type === 2).map((b) => [+b.frequency, +b.gain]).sort((a, b) => a[0] - b[0]);
  const bad = points.some((x, i) => !(x[0] >= 10 && x[0] <= 24000) || !(Math.abs(x[1]) <= 30) || (i && x[0] === points[i - 1][0]));
  if (points.length < 3 || points.length > 32 || bad) throw new Error('Titik EQ di preset ini tidak terbaca.');
  const preampDb = +p.preamp || 0; if (!(Math.abs(preampDb) <= 40)) throw new Error('Preamp di preset ini tidak terbaca.');
  return { preampDb, points, name: typeof p.name === 'string' ? p.name.slice(0, 60) : '' };
}

export function parseMonitorFile(text) { const s = String(text).replace(/^\uFEFF/, '').trim(); return s.startsWith('[') || s.startsWith('{') ? parsePoweramp(s) : parseAutoEq(s); }

// Kurva grafik diubah menjadi filter lonceng; gain tiap filter diulang-koreksi sampai respons gabungan pas di semua titik.
function graphicSections(points, fs) {
  const pts = points.filter((x) => x[0] < fs * 0.45);
  const lg = (a, b) => Math.log2(b / a);
  const q = pts.map((x, i) => { const w = lg(pts[Math.max(i - 1, 0)][0], pts[Math.min(i + 1, pts.length - 1)][0]) / (i && i < pts.length - 1 ? 2 : 1), r = Math.pow(2, w * 2.3); return Math.sqrt(r) / (r - 1); });
  const gains = pts.map((x) => x[1]), build = () => pts.map((x, i) => designBiquad('peak', x[0], q[i], gains[i], fs));
  let sections = build();
  for (let n = 0; n < 60; n++) { pts.forEach((x, i) => { gains[i] = Math.max(-30, Math.min(30, gains[i] + 0.4 * (x[1] - sectionsMagDb(sections, x[0], fs)))); }); sections = build(); }
  return sections;
}

// Filter di atas batas Nyquist dilewati. Preamp diturunkan bila perlu supaya puncak respons tidak melewati 0 dB.
export function monitorDesign(profile, fs) {
  const sections = profile.points ? graphicSections(profile.points, fs) : profile.filters.filter((f) => f.fc < fs * 0.49).map((f) => designBiquad(f.type, f.fc, f.q, f.gain, fs));
  let peak = 0;
  for (let i = 0; i <= 480; i++) peak = Math.max(peak, sectionsMagDb(sections, Math.min(20 * Math.pow(1000, i / 480), fs * 0.49), fs));
  return { sections, preampDb: Math.min(profile.preampDb, -peak) };
}

// Semua suara yang akan didengar masuk ke `input`; fungsi ini menyambungnya ke speaker, lewat koreksi bila ada profil.
export function monitorRoute(ac, input, nodes, profile) {
  input.disconnect(); for (const n of nodes) n.disconnect();
  if (!profile) { input.connect(ac.destination); return []; }
  const d = monitorDesign(profile, ac.sampleRate), pre = ac.createGain(); pre.gain.value = Math.pow(10, d.preampDb / 20);
  const chain = [pre, ...d.sections.map((s) => ac.createIIRFilter([s.b0, s.b1, s.b2], [1, s.a1, s.a2]))];
  let last = input; for (const n of chain) { last.connect(n); last = n; }
  last.connect(ac.destination); return chain;
}
