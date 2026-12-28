// monitor.js - koreksi headphone (AutoEq ParametricEQ.txt) untuk jalur DENGAR saja.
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

// Filter di atas batas Nyquist dilewati. Preamp diturunkan bila perlu supaya puncak respons tidak melewati 0 dB.
export function monitorDesign(profile, fs) {
  const sections = profile.filters.filter((f) => f.fc < fs * 0.49).map((f) => designBiquad(f.type, f.fc, f.q, f.gain, fs));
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
