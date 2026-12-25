// @slow
// Isolate the output stage: a target that is not reachable within budget must stay capped.
import { suite } from './lib/harness.mjs';
import { pinkNoise, music, maxAbsDiff, impulse } from './lib/signals.mjs';
import { analyzeAudio } from '../src/engine/analysis.js';
import { resolveSettings } from '../src/engine/settings.js';
import { renderMaster } from '../src/engine/chain.js';
const t = suite('studio-budget'), fs=44100;
const cases = [pinkNoise(fs,1.4,-18),music(fs,1.5,{peakDb:-3}),impulse(fs,1.3,.63,.95)];
for (const [i,chans] of cases.entries()) {
  const an = analyzeAudio(chans,fs);
  for (const mode of ['dynamic','modern','loud']) {
    const s = resolveSettings({genre:'pop-indonesia',mode,loudness:'custom',customLufs:-7,ceilingDb:-1});
    for (const k of ['pre','eq','dyneq','sat','mb','comp','stereo','tone']) s[k].bypass=true;
    const out = renderMaster({chans,fs},s,an), report = out.report.loudness, id = mode+' / '+i;
    t.atMost('limited programme loss '+id,report.limitingLu,s.loud.maxLimitLu,' LU');
    t.atMost('ceiling '+id,out.analysis.truePeak.dbtp,-.95,' dBTP');
    t.ok('target or explicit cap '+id, Math.abs(report.finalLufs+7)<=0.15 || (report.capped && report.finalLufs < -7));
    t.ok('bounded search '+id,report.iterations<=8);
    if (i===0 && mode==='dynamic') {
      t.near('do not drop a near-feasible master all the way to unity',report.limitingLu,1.5,.04);
      t.near('retry deterministic',maxAbsDiff(renderMaster({chans,fs},s,an).chans,out.chans),0,0);
      s.loud.maxLimitLu=0;
      const dry=renderMaster({chans,fs},s,an);
      t.atMost('zero budget respected',dry.report.loudness.limitingLu,0,' LU');
    }
  }
}
t.done();
