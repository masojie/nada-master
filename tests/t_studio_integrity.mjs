// @slow
// A correctly encoded output is not proof that the input was intact.
import { suite } from './lib/harness.mjs';
import { sine } from './lib/signals.mjs';
import { makeAiff } from './lib/aiff.mjs';
import { encodeWav, decodeWav, decodeAiff } from '../src/engine/codecs.js';
import { encodeFlac, decodeFlac } from '../src/engine/flac.js';
import { releaseState } from '../src/ui/release.js';
import { buildDist } from './lib/build.mjs';
import { createWorkerHost } from './lib/worker-host.mjs';
const t = suite('studio-integrity'), fs = 44100, n = 4096 * 9;
const channels = sine(fs, 1, 440, -10).map((x) => x.slice(0, n));
const wav = encodeWav(channels, fs, 32, true), aif = makeAiff(channels, fs, 24);
const flac = (len) => encodeFlac(channels.map((x) => Int32Array.from(x.subarray(0, len), (v) => Math.round(v * 8388608))), fs, 24);
const whole = flac(n), first = flac(4096 * 4).length, second = flac(4096 * 5).length;
const gap = new Uint8Array(whole.length - (second - first)); gap.set(whole.subarray(0, first)); gap.set(whole.subarray(second), first);
const changed = whole.slice(); changed[26] ^= 1;
const truncated = whole.slice(0, first);
const size = (u, at, amount, little) => { const v = u.slice(), d = new DataView(v.buffer); d.setUint32(at, amount, little); return v; };
const junkAfterData = size(aif, 42, 14, false); // SSND declares fewer bytes; same physical length.
const ragged = size(wav, 54, wav.length - 58 - 1, true);
const shortW = wav.slice(0, -800), shortA = aif.slice(0, -600);
t.throws('WAV: known duration cannot be shortened at EOF', () => decodeWav(shortW));
t.throws('WAV: shortened RIFF but full data header', () => decodeWav(size(shortW, 4, shortW.length - 8, true)));
t.throws('WAV: nonintegral last audio frame', () => decodeWav(ragged));
t.throws('WAV: zero data size does not mean read metadata as audio', () => decodeWav(size(wav, 54, 0, true)));
t.throws('AIFF: cannot truncate by lowering available byte count', () => decodeAiff(shortA));
t.throws('AIFF: cannot borrow metadata bytes to meet COMM count', () => decodeAiff(junkAfterData));
t.throws('AIFF: COMM frame count exceeds SSND', () => decodeAiff(size(aif, 22, n+1, false)));
for (const [k, dec, data] of [['WAV', decodeWav, wav], ['AIFF', decodeAiff, aif], ['FLAC', decodeFlac, whole]]) {
  t.throws(`${k} checks decoded bytes against remaining stem budget`, () => dec(data, { maxPcmBytes: n * 8 - 1 }));
  t.ok(`${k} exact budget is valid`, dec(data, { maxPcmBytes: n * 8, verify: true }).chans[0].length === n);
}
const tiny = encodeWav([Int32Array.of(1,2,3)], fs, 24, false);
t.ok('odd-sized PCM chunk pad is not a fourth sample', decodeWav(tiny).chans[0].length === 3);
const noDigest = whole.slice(); noDigest.fill(0, 26, 42);
t.ok('FLAC absent optional digest accepted for complete stream', decodeFlac(noDigest, { verify: true }).chans[0].length === n);
const {worker} = buildDist(), h = createWorkerHost(worker);
const send = (m) => h.send(m).at(-1);
const file = (data, type = 'decode', extra = {}) => send({type, name:'fixture', buffer:data.slice().buffer, ...extra});
const ex = () => send({type:'export',opts:{format:'wav', bits:24, ceilingDb:-1}});
t.ok('original WAV loaded', file(wav).type === 'loaded');
const master = send({type:'master',opts:{protect:true}});
t.ok('master created', master.type === 'mastered');
const masterState = {an:master.analysis, man:master.analysis, rendered:master.settings, qc:master.qc, bufB:true};
t.ok('release allows matching dimensions',releaseState(masterState).ok);
for (const key of ['frames','fs','channelsCount']) {
  t.ok('release rejects unexpected '+key, !releaseState({...masterState, man:{...master.analysis,[key]:master.analysis[key]+1}}).ok);
}
const earlier = ex(); t.ok('clean export works', earlier.ok);
for (const [k, data] of [['short WAV',shortW],['short AIFF',shortA],['missing FLAC tail',truncated],['missing FLAC block with intact neighbours',gap],['mismatched STREAMINFO digest',changed],['multichannel WAV without downmix',encodeWav([...channels,channels[0]],fs,32,true)]]) {
  t.ok('worker refuses '+k, file(data).type === 'error');
}
t.ok('FLAC gaps not accepted as reference',file(gap,'reference').type === 'error');
t.ok('stem group staged',file(whole,'stem',{index:0,total:2}).type === 'nextStem');
t.ok('damaged second stem does not commit',file(changed,'stem',{index:1,total:2}).type === 'error');
const after = ex();t.ok('retained previous master is sample-identical after failed imports',after.ok && Buffer.from(earlier.bytes).equals(Buffer.from(after.bytes)));
const raw = send({type:'pcm',chans:[...channels,channels[0]],fs,info:{name:'3ch'}});
t.ok('legacy raw multichannel inspection never exported as a stereo master', raw.info.incompleteChannels && send({type:'master'}).type === 'error' && ex().type === 'error');
t.done();
