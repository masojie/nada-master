// Attenuation-only comparison of the same passage. No gain here is ever printed.
import { integratedLufs } from './loudness.js';
import { linToDb } from './util.js';
export function matchExcerpt(src, draft) {
  const fs = src.fs, n = draft.chans[0].length, first = Math.round(draft.start * fs);
  if (fs !== draft.fs || first < 0 || first + n > src.chans[0].length) throw new Error('Posisi pembanding tidak cocok.');
  const a = src.chans.map((ch) => ch.subarray(first, first + n));
  if (a.length === 1) a.push(a[0]); // the monitor duplicates mono to both speakers
  const before = integratedLufs(a, fs), after = integratedLufs(draft.chans, fs);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  let peak = 0;
  for (const c of a) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(c[i]));
  // mixStems already trims overloaded drafts. An original float master may exceed 0 dBFS.
  const target = Math.min(before - Math.max(0, linToDb(peak)), after);
  return { before, after, target, aDb: target - before, draftDb: target - after };
}
