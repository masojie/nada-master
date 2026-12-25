// Approximate, overlapping roles, NOT vocal/instrument isolation. Sine-window STFT with
// 75% overlap. Real-valued masks preserve phase; the last layer is the time-domain residual.
import { FFT } from './fft.js';
import { addStem, checkPcm, STEM_BYTES } from './mixer.js';
import { clamp } from './util.js';
function median9(a) {
  for (let i = 1; i < 9; i++) {
    const x = a[i]; let j = i;
    while (j > 0 && a[j - 1] > x) { a[j] = a[j - 1]; j--; }
    a[j] = x;
  }
  return a[4];
}
export function splitLayers(src, progress = () => {}) {
  const { chans, fs } = src, peak = checkPcm(chans, fs);
  if (!peak || fs < 32000) throw new Error('Pilih audio aktif dengan sample rate 32–192 kHz.');
  const L = chans[0], R = chans[1] || L, len = L.length;
  if (len * 7 * 4 > STEM_BYTES) throw new Error('Terlalu panjang untuk 4 lapisan. Pakai 44,1 kHz atau potong durasi.');
  const n = fs > 100000 ? 8192 : fs > 50000 ? 4096 : 2048, hop = n >> 2, bins = n / 2 + 1;
  const fft = new FFT(n), arr = () => new Float64Array(n), mono = () => new Float32Array(len);
  const bass = [mono(), mono()], drums = [mono(), mono()], center = mono(), rest = [mono(), mono()];
  const window = Float64Array.from({ length: n }, (_, j) => Math.sin((j + 0.5) * Math.PI / n) * Math.SQRT1_2);
  const low = new Float64Array(bins), voiceBand = new Float64Array(bins);
  for (let b = 0; b < bins; b++) {
    const f = b * fs / n;
    low[b] = 1 / (1 + (f / 145) ** 6); voiceBand[b] = 1 / (1 + (f / 9000) ** 6);
  }
  const frame = () => ({ re: arr(), im: arr(), power: new Float64Array(bins) });
  const last = Math.floor((len - 1) / hop);
  function analyze(buf, t) {
    const { re, im, power } = buf, start = clamp(t, -3, last) * hop;
    for (let j = 0; j < n; j++) {
      const at = start + j;
      if (at < 0 || at >= len) { re[j] = im[j] = 0; continue; }
      // One complex transform for Mid + i Side.
      re[j] = (L[at] + R[at]) * 0.5 * window[j]; im[j] = (L[at] - R[at]) * 0.5 * window[j];
    }
    fft.transform(re, im);
    for (let b = 0; b < bins; b++) {
      const m = (n - b) % n;
      power[b] = (re[b] ** 2 + im[b] ** 2 + re[m] ** 2 + im[m] ** 2) * 0.5;
    }
    return buf;
  }
  const queue = Array.from({ length: 9 }, (_, i) => analyze(frame(), i - 7));
  const tmp = new Float64Array(9), lr = arr(), li = arr(), pr = arr(), pi = arr(), cr = arr(), ci = arr();
  for (let t = -3; t <= last; t++) {
    const { re, im, power } = queue[4];
    for (let b = 0; b < bins; b++) {
      const m = (n - b) % n;
      // Time median for sustained notes, frequency median for broad attacks.
      for (let j = 0; j < 9; j++) tmp[j] = queue[j].power[b];
      const h = median9(tmp);
      for (let j = 0; j < 9; j++) tmp[j] = power[clamp(b + j - 4, 0, bins - 1)];
      const v = median9(tmp), a = v / (v + 1.5 * h + 1e-30) * (1 - 0.72 * low[b]), l = (1 - a) * low[b];
      const mr = 0.5 * (re[b] + re[m]), mi = 0.5 * (im[b] - im[m]);
      const share = clamp((mr * mr + mi * mi) / (power[b] + 1e-30), 0, 1);
      const c = (1 - a - l) * voiceBand[b] * share * share;
      lr[b] = l * re[b]; li[b] = l * im[b]; lr[m] = l * re[m]; li[m] = l * im[m];
      pr[b] = a * re[b]; pi[b] = a * im[b]; pr[m] = a * re[m]; pi[m] = a * im[m];
      cr[b] = cr[m] = c * mr; ci[b] = c * mi; ci[m] = -c * mi;
    }
    fft.transform(lr, li, true); fft.transform(pr, pi, true); fft.transform(cr, ci, true);
    const start = t * hop;
    for (let j = Math.max(-start, 0); j < Math.min(n, len - start); j++) {
      const i = start + j, w = window[j];
      bass[0][i] += (lr[j] + li[j]) * w; bass[1][i] += (lr[j] - li[j]) * w;
      drums[0][i] += (pr[j] + pi[j]) * w; drums[1][i] += (pr[j] - pi[j]) * w;
      center[i] += cr[j] * w;
    }
    if (t < last) queue.push(analyze(queue.shift(), t + 5));
    if ((t + 3) % 150 === 0) progress((t + 3) / (last + 4));
  }
  for (let i = 0; i < len; i++) {
    rest[0][i] = L[i] - bass[0][i] - drums[0][i] - center[i];
    rest[1][i] = R[i] - bass[1][i] - drums[1][i] - center[i];
  }
  const tracks = [];
  addStem(tracks, { chans: bass, fs }, 'Bass · low end');
  addStem(tracks, { chans: drums, fs }, 'Transien · perkusi');
  addStem(tracks, { chans: [center], dualMono: true, fs }, 'Tengah · melodi & suara');
  addStem(tracks, { chans: rest, fs }, 'Sisa · ruang & instrumen');
  return tracks;
}
