// Decode, analysis, stem DSP and export stay local. Stage imports until the whole group validates.
import { detectFormat, decodeWav, decodeAiff, encodeWav } from './engine/codecs.js';
import { decodeFlac } from './engine/flac.js';
import { analyzeAudio } from './engine/analysis.js';
import { resolveSettings, getGenre } from './engine/settings.js';
import { planAdaptive } from './engine/adaptive.js';
import { renderMaster } from './engine/chain.js';
import { runQC } from './engine/qc.js';
import { exportAudio } from './engine/exporter.js';
import { referenceProfile } from './engine/reference.js';
import { addStem, checkPcm, mixStems, stripDefaults, trackInfo, STEM_COUNT, STEM_BYTES } from './engine/mixer.js';
import { matchExcerpt } from './engine/audition.js';
import { splitLayers } from './engine/layers.js';
import { readStemZip } from './engine/stem-zip.js';
let src = null, an = null, out = null, group = null, pending = null, archiveBusy = false;
const post = (m, tr) => self.postMessage(m, tr || []);
const copies = (chans) => chans.map((c) => c.slice());
function plan(opts = {}) {
  const base = resolveSettings(opts);
  return planAdaptive(base, an, getGenre(base.meta.genre), opts);
}
function decode(m, used = 0) {
  if (m.chans) return { chans: m.chans, fs: m.fs, info: m.info || {} };
  const u8 = new Uint8Array(m.buffer), k = detectFormat(u8);
  const limits = { maxPcmBytes: STEM_BYTES - used, maxChannels: 2, verify: true };
  const d = k === 'wav' ? decodeWav(u8, limits) : k === 'aiff' ? decodeAiff(u8, limits) : k === 'flac' ? decodeFlac(u8, limits) : null;
  if (!d) throw new Error('Unsupported file format');
  return { chans: d.chans, fs: d.fs, info: { name: m.name, size: u8.length, ...d.info } };
}
function describe(g, mix) {
  return { kind: g.kind, tracks: g.tracks.map(trackInfo), controls: g.controls, trimDb: mix?.trimDb || 0, meters: mix?.meters || [] };
}
function load(chans, fs, info = {}, nextGroup = null, mix = null) {
  if (!chans || !chans.length || !chans[0].length) throw new Error('The file contains no audio samples');
  const notes = [];
  if (info.crcErrors) notes.push('FLAC: ' + info.crcErrors + ' damaged frame(s) were muted (file truncated or corrupt).');
  if (chans.length > 2) { info = { ...info, incompleteChannels: true }; chans = chans.slice(0, 2); notes.push('Multichannel: first two channels for inspection only. Import a stereo downmix to master.'); }
  checkPcm(chans, fs);
  if (mix) notes.push(`Mix ${nextGroup.tracks.length} track · trim bus ${mix.trimDb} dB.`);
  const note = notes.length ? notes.join(' ') : null;
  post({ type: 'progress', id: 'analysis', label: 'Analysing source' });
  const t = Date.now(), analysis = analyzeAudio(chans, fs), pcm = copies(chans);
  src = { chans, fs, damaged: !!(info.crcErrors || info.incompleteChannels) }; an = analysis; out = null; group = nextGroup;
  post({ type: 'loaded', info: { name: 'track', ...info, fs, channels: chans.length, frames: chans[0].length, duration: chans[0].length / fs, note, ms: Date.now() - t },
    mixer: group && describe(group, mix), analysis: an, pcm }, pcm.map((c) => c.buffer));
}
function commitMix(g, controls) {
  const mix = mixStems(g.tracks, controls);
  load(mix.chans, mix.fs, { name: g.name, codec: 'Local stereo mix', bitDepth: '32-bit float', size: mix.chans[0].byteLength * 2 }, { ...g, controls: mix.controls }, mix);
}
function importTracks(tracks) { commitMix({ tracks, kind: 'stems', name: 'Lintang-Mix.wav' }, tracks.map(stripDefaults)); }
function stageStem(m) {
  if (!Number.isInteger(m.total) || m.total < 2 || m.total > STEM_COUNT) throw new Error('Pilih 2–12 stem.');
  if (m.index === 0) pending = { tracks: [], total: m.total };
  if (!pending || pending.total !== m.total || m.index !== pending.tracks.length) throw new Error('Impor terputus. Pilih ulang semua stem.');
  const used = pending.tracks.reduce((n, t) => n + t.bytes, 0);
  addStem(pending.tracks, decode(m, used), m.name);
  if (pending.tracks.length < m.total) { post({ type: 'nextStem', index: pending.tracks.length }); return; }
  const tracks = pending.tracks; pending = null; importTracks(tracks);
}
async function importZip(blob) {
  archiveBusy = true; pending = null;
  try {
    const tracks = await readStemZip(blob, (i, n) => post({ type: 'progress', id: 'zip', label: `WAV ${i + 1}/${n}`, ratio: i / n }));
    importTracks(tracks);
  } catch (err) { post({ type: 'error', message: err.message || 'ZIP tidak bisa dibuka.' }); }
  finally { archiveBusy = false; }
}
self.onmessage = (e) => {
  const m = e.data;
  if (archiveBusy) return;
  if (m.type === 'stemZip') return importZip(m.archive);
  try {
    if (m.type === 'decode' || m.type === 'pcm') {
      pending = null;
      const d = decode(m); load(d.chans, d.fs, d.info);
    } else if (m.type === 'stem') stageStem(m);
    else if (m.type === 'cancelImport') pending = null;
    else if (m.type === 'layers') {
      if (!src || group || src.damaged) throw new Error('Buka satu mix utuh untuk pemisahan DSP.');
      const tracks = splitLayers(src, (ratio) => post({ type: 'progress', id: 'layers', label: 'Membagi 4 lapisan', ratio }));
      group = { tracks, controls: tracks.map(stripDefaults), kind: 'layers', name: m.name || 'Lintang-Layers.wav' };
      post({ type: 'mixerReady', mixer: describe(group, null) });
    } else if (m.type === 'applyMix' || m.type === 'hearMix') {
      if (!group) throw new Error('Belum ada stem.');
      if (m.type === 'applyMix') commitMix(group, m.controls);
      else {
        const a = mixStems(group.tracks, m.controls, m.start ?? 0);
        const match = m.compare ? matchExcerpt(src, a) : null;
        post({ type: 'audition', match, pcm: a.chans, fs: a.fs, start: a.start, meters: a.meters, trimDb: a.trimDb }, a.chans.map((x) => x.buffer));
      }
    } else if (m.type === 'dryStem' || m.type === 'printMix') {
      const tr = group && Number.isInteger(m.index) && group.tracks[m.index];
      if (!group || (!tr && m.type === 'dryStem')) throw new Error('Stem tidak ditemukan.');
      const raw = m.type === 'printMix' ? src.chans : tr.dualMono ? [tr.chans[0], tr.chans[0]] : tr.chans;
      const bytes = encodeWav(raw, src.fs, 32, true);
      post({ type: 'dryStem', bytes, name: tr?.name || 'Mix', index: m.index }, [bytes.buffer]);
    } else if (m.type === 'reference') {
      const d = decode(m); checkPcm(d.chans, d.fs);
      if (d.info.crcErrors) throw new Error('Referensi FLAC rusak.');
      const profile = referenceProfile(analyzeAudio(d.chans, d.fs));
      post({ type: 'reference', profile });
    } else if (m.type === 'plan') {
      if (!an) return;
      const p = plan(m.opts); post({ type: 'plan', request: m.request, settings: p.settings, actions: p.actions, problems: p.problems });
    } else if (m.type === 'master') {
      if (!src) throw new Error('No audio loaded');
      if (src.damaged) throw new Error('Master memerlukan sumber mono atau stereo yang utuh.');
      const p = plan(m.opts), S = m.settings || p.settings, t = Date.now();
      const rendered = renderMaster(src, S, an, (s) => post({ type: 'progress', id: s.id, label: s.label }));
      checkPcm(rendered.chans, rendered.fs);
      const qc = runQC(rendered.analysis, an, rendered.report, S), pcm = copies(rendered.chans);
      const actions = m.settings ? [{ stage: 'Manual', text: 'Rendered the edited chain. Inspect the rack for final values.' }] : p.actions;
      out = rendered;
      post({ type: 'mastered', analysis: out.analysis, report: out.report, qc, settings: S, actions, problems: p.problems, edited: !!m.settings, ms: Date.now() - t, pcm }, pcm.map((c) => c.buffer));
    } else if (m.type === 'export') {
      if (!out) throw new Error('Nothing mastered yet');
      const r = exportAudio(out.chans, out.fs, m.opts);
      post({ type: 'exported', bytes: r.bytes, fs: r.fs, dither: r.dither, checks: r.checks, ok: r.ok, ms: r.ms, opts: m.opts }, [r.bytes.buffer]);
    }
  } catch (err) { pending = null; post({ type: 'error', message: (err && err.message) || String(err) }); }
};
