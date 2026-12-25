import { suite } from './lib/harness.mjs';
import * as S from './lib/signals.mjs';
import { analyzeAudio } from '../src/engine/analysis.js';
import { resolveSettings, GENRES, MODES, getGenre } from '../src/engine/settings.js';
import { planAdaptive } from '../src/engine/adaptive.js';
import { compareProfile, referenceProfile, combineReferences, validProfile, referenceEQ } from '../src/engine/reference.js';
import { EQStage, eqSections, runBlockStage } from '../src/engine/modules.js';
import { sectionsMagDb } from '../src/engine/biquad.js';
const t = suite('studio-profiles');
const fs = 44100, raw = S.pinkNoise(fs, 3.6, -23, 24), an = analyzeAudio(raw, fs);
const mock = { ...an, spectrum: { ...an.spectrum, midPresenceDb: -20.48 }, dynamics: { ...an.dynamics, sibilanceDb: -2.9, sibilanceSpreadDb: 18 } };
function choose(options, analysis = mock) {
  const s = resolveSettings(options), key = JSON.stringify(s);
  const r = planAdaptive(s, analysis, getGenre(s.meta.genre), options);
  t.ok('planning never changes base settings', JSON.stringify(s) === key);
  return { ...r, base: s };
}
t.section('Source intent, not inferred vocals');
for (const kind of ['instrumental','mix',undefined,'typo']) {
  const r = choose({ sourceKind: kind });
  t.ok(`${kind}: neutral mid and treble measurements`, ['trebleBursts','midEnergy'].every((id) => r.problems.some((p) => p.id === id)));
  t.ok(`${kind}: no vocal warning or special boost`, r.problems.every((p) => !['presence', 'sibilance'].includes(p.id)) && r.actions.every((a) => a.stage !== 'Tonal' && !a.text.includes('De-esser')));
  t.ok(`${kind}: voice bands disabled`, !r.settings.dyneq.bands[1].on && !r.settings.dyneq.bands[3].on);
}
for (const { id: mode } of MODES) {
  const r = choose({ sourceKind: 'vocal', mode }), a = r.actions.find((x) => x.stage === 'Tonal');
  const d = r.settings.tone.presenceDb - r.base.tone.presenceDb;
  t.ok(`${mode}: message reports actual gain increment`, a && a.text.includes('+' + (+d.toFixed(2)) + ' dB'));
  t.near(`${mode}: applied boost`, d, mode === 'transparent' ? 0.48 : 0.8, 1e-9);
  t.ok(`${mode}: responds to short treble bursts`, r.settings.dyneq.bands[3].rangeDb === 6);
}
const fixed = choose({ sourceKind: 'vocal', adaptive: false });
t.ok('automatic actions bypassed', fixed.actions.length === 0 && fixed.base.tone.presenceDb === fixed.settings.tone.presenceDb);
const safe = choose({ sourceKind: 'vocal', protect: true, mode: 'loud' });
t.ok('guard protects a finished master', ['mb','sat','clip','comp','stereo'].every((id) => safe.settings[id].bypass) && safe.settings.loud.maxLimitLu === 1 && safe.settings.lim.tpDetect && safe.settings.dyneq.bands[3].rangeDb <= 1.5);
t.ok('guard no narrow corrective notches', !safe.settings.eq.bands.some((b) => b.auto && b.q > 2));
t.ok('guard auto does not chase commercial loudness', safe.settings.loud.targetLufs <= an.loudness.integrated && safe.settings.loud.preserveDynamics);
t.near('actual protected presence delta', safe.actions.find((a) => a.stage === 'Tonal').deltaDb, 0.28, 1e-9);
const quiet = choose({ protect:true, loudness:'custom', customLufs:-16 });
t.near('custom target remains explicit', quiet.settings.loud.targetLufs, -16, 0);
const dense = choose({mode:'transparent'}, { ...mock, plr: 4 });
t.ok('dense mode reports real cap, not always 2', dense.actions.find((a) => a.stage === 'Dynamics')?.text.includes('1.5 LU'));
const guarded = GENRES.flatMap((g) => MODES.map((m) => planAdaptive(resolveSettings({genre:g.id,mode:m.id,protect:true}),mock,g)));
t.ok('68 presets × 5 modes finite under guard', guarded.length === 340 && guarded.every((p) => Number.isFinite(p.settings.tone.presenceDb) && p.settings.eq.bands.every((b) => Number.isFinite(b.g)) && p.settings.sat.bypass && p.settings.mb.bypass));
t.section('Reference measurement and bounded fit');
const ref = referenceProfile(an), nullEQ = Array(10).fill(0);
t.ok('profile contains no samples or names', validProfile(ref) && JSON.stringify(ref).length < 310 && !('pcm' in ref) && !('name' in ref));
t.throws('silent reference rejected', () => referenceProfile(analyzeAudio(S.silence(fs, 3.2), fs)));
t.throws('too short rejected', () => referenceProfile({ ...an, duration: 1.4 }));
t.throws('narrowband rejected', () => referenceProfile(analyzeAudio(S.sine(fs, 3.4, 997), fs)));
t.throws('6 references rejected', () => combineReferences(Array(6).fill(ref)));
t.throws('invalid saved data rejected', () => combineReferences([{ ...ref, bands: [0,NaN] }]));
const outlier = { ...ref, bands: ref.bands.map((x) => x + 13), lufs:ref.lufs + 8 };
const med = combineReferences([ref,ref,outlier]);
t.ok('median robust to outlier', med.count === 3 && med.lufs === ref.lufs && String(med.bands) === String(ref.bands));
t.near('identical profile distance', compareProfile(an,ref).mae, 0, 0);
const sameQuiet = analyzeAudio(raw.map((x) => Float32Array.from(x,(v) => v * 0.25)), fs);
t.atMost('12 dB volume difference does not change colour', compareProfile(sameQuiet,ref).mae, 0.002);
t.ok('already matched means no EQ against a flat base', referenceEQ(sameQuiet,ref,nullEQ,100).length === 0);
const shaped = raw.map((x) => x.slice());
runBlockStage(new EQStage({bands:[{type:'highshelf',f:2800,g:4,q:0.7,on:true,ch:'stereo'}]},fs,2),shaped);
const bright = referenceProfile(analyzeAudio(shaped,fs));
const before = compareProfile(an,bright).mae;
const bands = referenceEQ(an,bright,nullEQ,100);
const dest = raw.map((x) => x.slice()); runBlockStage(new EQStage({bands},fs,2),dest);
const after = compareProfile(analyzeAudio(dest,fs), bright).mae;
t.ok('controlled high shelf: actual output moves towards reference', before > 0.8 && after < before * 0.8, `before=${before}, after=${after}`);
for (const limit of [1, 2]) for (const amount of [5,10,50,100]) {
  const b = referenceEQ(an, outlier, nullEQ, amount, limit), sec = eqSections(b,fs).mid;
  const max = Math.max(...Array.from({length:1001},(_,i) => Math.abs(sectionsMagDb(sec,20 * 1000**(i/1000),fs))));
  t.ok(`EQ active at ${amount}% / cap ${limit}`, max > 0.01 && b.every((x) => x.reference));
  t.atMost(`combined curve within ${limit} dB at ${amount}%`,max, limit * amount / 100 + 0.001);
}
const matched = choose({sourceKind:'vocal',reference:bright,matchAmount:70});
t.ok('reference replaces additive corrections, not stacked', matched.settings.eq.bands.some((b) => b.reference) && matched.settings.eq.bands.filter((b) => b.auto).every((b) => b.reference) && !matched.actions.some((a) => a.stage === 'Tonal'));
const normal = choose({}), off = choose({reference:bright,matchAmount:0});
t.ok('zero amount restores ordinary plan exactly', JSON.stringify(normal.settings) === JSON.stringify(off.settings));
t.ok('protected preset never mutates source analysis', mock.spectrum.midPresenceDb === -20.48 && mock.dynamics.sibilanceDb === -2.9);
t.done();
