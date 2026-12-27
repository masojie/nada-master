// tests/t_rack_range.mjs - kontrol rak: batas knob, Bass Mono mati, Rumble Slope, kurva SIDE
import { suite } from './lib/harness.mjs';
import { resolveSettings, GENRES, MODES } from '../src/engine/settings.js';
import { renderRack } from '../src/ui/rack.js';

const t = suite('rack-range');
const open = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, true]));
const html = (s) => renderRack(s, { ui: { open, eqSel: 0, mbSel: 0, satSel: 0 }, fs: 44100 });

const out = [];
for (const g of GENRES) for (const m of MODES) {
  const s = resolveSettings({ genre: g.id, mode: m.id }), h = html(s);
  for (const [key, v] of [['comp.thrOffsetDb', s.comp.thrOffsetDb], ['stereo.bassMonoHz', s.stereo.bassMonoHz]]) {
    const tag = h.match(new RegExp('<[a-z]+ [^>]*data-p="?' + key.replace('.', '\\.') + '"?[^>]*>'))[0];
    const lim = (n) => +tag.match(new RegExp('(?:data-)?\\b' + n + '="?(-?[0-9.]+)'))[1];
    if (v < lim('min') || v > lim('max')) out.push(g.id + '/' + m.id + ' ' + key + '=' + v);
  }
}
t.ok('nilai preset selalu di dalam batas knob (semua genre dan mode)', out.length === 0, out.slice(0, 3).join(', '));

const s = resolveSettings({ genre: 'pop-indonesia' });
const slope = (h) => h.match(/<button[^>]*pre\.rumbleSlope[^>]*>/g);
s.pre.rumble = false;
t.ok('Rumble Slope nonaktif saat Rumble mati', slope(html(s)).every((b) => b.includes(' disabled ')));
s.pre.rumble = true;
t.ok('Rumble Slope aktif saat Rumble hidup', slope(html(s)).every((b) => !b.includes(' disabled ')));
t.ok('tanpa band MID/SIDE tidak ada kurva SIDE', !html(s).includes('class=eqside'));
s.eq.bands[1].ch = 'side';
t.ok('band SIDE memunculkan kurva SIDE', html(s).includes('class=eqside'));

t.done();
