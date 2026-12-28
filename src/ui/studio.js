// File pickers, input/output routing and strip drafts. DSP stays in the worker.
import { escHtml, safeFileName } from './ui-util.js';
import { OCT_CENTERS, compareProfile, combineReferences, validProfile } from '../engine/reference.js';
const $ = (id) => document.getElementById(id);
const copy = (list) => list.map((v) => ({ ...v }));
const val = (v, d = 1) => Number.isFinite(v) ? v.toFixed(d) : '—';
const signed = (v) => (v > 0 ? '+' : '') + val(v);
const show = (id, on) => $(id).classList.toggle('hide', !on);
const fields = {
  gain: ['Level', -60, 12, 0.25], pan: ['Pan / balance', -100, 100, 1],
  hp: ['High-pass', 0, 250, 5], low: ['120 Hz', -6, 6, 0.25], mid: ['2,5 kHz', -6, 6, 0.25], high: ['9,5 kHz', -6, 6, 0.25], threshold: ['Ambang kompresi 2:1', -42, 0, 1]
};
function readout(key, v) {
  if (key === 'pan') return v === 0 ? 'C' : (v < 0 ? 'L ' : 'R ') + Math.abs(v);
  if (key === 'hp') return v ? Math.max(20, v) + ' Hz' : 'Off';
  if (key === 'threshold') return v ? v + ' dBFS' : 'Off';
  return (v > 0 ? '+' : '') + v + ' dB';
}
export function stripHtml(t, c, index) {
  const tag = String(index + 1).padStart(2, '0');
  const slider = (key) => {
    const [title, min, max, step] = fields[key], id = 'st' + index + '-' + key;
    return `<label class=mxCtrl for=${id}><span>${title}</span><output id=${id}-v for=${id}>${readout(key, c[key])}</output><input type=range id=${id} min=${min} max=${max} step=${step} value=${c[key]} data-param=${key} aria-label="Track ${tag} ${title}" aria-valuetext="${readout(key, c[key])}"></label>`;
  };
  const button = (key, text) => `<button class=mxTiny data-mx=${key} aria-pressed=${c[key]} aria-label="Track ${tag} ${text}">${text}</button>`;
  return `<article class=mxStrip data-strip=${index}><div class=mxHead><span class=mxIndex>${tag}</span><b>${escHtml(t.name)}</b></div>
    <div class=mxMeasure id=mxMeter${index}>${t.channels === 1 ? 'Mono' : 'Stereo'} · input ${val(t.peakDb)} dBFS</div>
    <div class=mxButtons>${button('mute', 'Mute')}${button('solo', 'Solo')}${button('invert', 'Ø fase')}<button class=mxTiny data-mx=reset aria-label="Reset track ${tag}">Reset</button></div>
    ${slider('gain')}${slider('pan')}<details><summary>EQ, kompresor &amp; file mentah</summary>
    <div class=mxGrid>${slider('hp')}${slider('low')}${slider('mid')}${slider('high')}</div>${slider('threshold')}
    <button class=mxTiny data-mx=dry>WAV mentah · 32-bit float</button></details></article>`;
}
function plotBar(v, cls) {
  if (!Number.isFinite(v)) return '';
  const w = Math.min(50, Math.abs(v) * (50 / 8));
  return `<i class="${cls}" style="left:${v < 0 ? 50 - w : 50}%;width:${w}%"></i>`;
}
export function installStudio(api) {
  const { S, H, worker, onPreset, busy, status, progress, buttons, fail, postFile, stopPlay, context, output, makeBuffer, setTab, fmtTime } = api;
  let mix = null, controls = [], hear = null, outGain = null, batch = null, reference = null, refName = '';
  const key = () => 'lintang-profile-1:' + S.genre;
  const saved = () => {
    try { const p = JSON.parse(localStorage.getItem(key())); return validProfile(p) ? p : null; }
    catch (_) { return null; }
  };
  const options = () => ({ sourceKind: document.querySelector('[name=sourceKind]:checked').value, protect: $('protect').checked,
    reference, matchAmount: reference ? +$('matchAmount').value : 0 });
  function sync() {
    const active = !!S.an, profile = saved();
    $('splitBtn').disabled = !active || !!mix || !!S.info?.crcErrors;
    $('refPick').disabled = !active; $('refUse').disabled = !active || !profile;
    $('toMaster').disabled = $('toPresets').disabled = !active || S.mixDirty;
    $('refStored').textContent = (profile ? `Profil tersimpan (${profile.count} lagu)` : 'Belum ada profil tersimpan') + ' · ' + api.genreName();
    show('refBox', !!reference);
    if (reference) {
      $('refName').textContent = refName;
      $('refNumbers').textContent = `${reference.count} lagu · ${val(reference.lufs)} LUFS · ${val(reference.peak, 2)} dBTP · LRA ${val(reference.lra)} LU`;
      const level = +$('matchAmount').value;
      $('refValue').textContent = level + '%';
      const cap = ($('protect').checked ? 1 : 2) * level / 100;
      $('matchHelp').textContent = level ? `EQ referensi menggantikan EQ adaptif otomatis. Batas kurva tambahan ±${+cap.toFixed(2)} dB. Lihat di Analisis.` : 'Hanya bandingkan. EQ referensi mati.';
    }
    show('refChartCard', !!reference && active);
    if (!reference || !active) return;
    const a = compareProfile(S.an, reference), b = S.stale || S.mixDirty ? null : compareProfile(S.man, reference);
    $('refDistance').textContent = !a ? 'Pita bersama terlalu sedikit untuk dibandingkan.' :
      `Selisih rata-rata A: ${val(a.mae, 2)} dB (${a.count} pita)` + (b ? ` · B: ${val(b.mae, 2)} dB (${b.count} pita)` : ' · Render MASTER untuk melihat B.');
    const head = '<div class=refBand><span>Hz</span><span>Δ dari profil</span><span>A</span><b>B</b></div>';
    $('refChart').innerHTML = a ? head + OCT_CENTERS.map((f, i) => {
      const x = a.delta[i], y = b && b.delta[i];
      return `<div class=refBand><span>${f}</span><div class=refBar>${plotBar(x, 'a')}${plotBar(y, 'b')}</div><span>${signed(x)}</span><b>${signed(y)}</b></div>`;
    }).join('') : '';
  }
  function notice(text, warn = false) { $('refNotice').textContent = text; $('refNotice').classList.toggle('warn', warn); }
  function useProfile(p, label, msg) {
    reference = p; refName = label;
    if (p) $('matchAmount').value = '50';
    notice(msg); onPreset();
  }
  function stopHear() {
    if (hear) { hear.onended = null; try { hear.stop(); } catch (_) {} hear.disconnect(); hear = null; }
    if (outGain) { outGain.disconnect(); outGain = null; }
    $('mxHear').textContent = 'Dengar 12 dtk';
  }
  function begin(label) { stopPlay(); stopHear(); busy(true); status(label); progress(0.03, label); }
  function end(label) { busy(false); progress(0, ''); status(label, 'ok'); }
  function clearBatch() {
    if (batch?.type === 'stem') worker.postMessage({ type: 'cancelImport' });
    batch = null;
  }
  async function sendNext(index) {
    const f = batch.files[index], label = (batch.type === 'stem' ? 'Stem ' : 'Referensi ') + (index + 1) + '/' + batch.files.length;
    progress((index + 0.1) / batch.files.length, label); status(label + ' · ' + f.name);
    try { await postFile(f, batch.type, { index, total: batch.files.length }); }
    catch (err) { clearBatch(); fail(err.message); }
  }
  function choose(type, list) {
    if (S.busy || !list.length) return;
    const stems = type === 'stem', files = Array.from(list);
    const zip = stems && files.length === 1 && /\.zip$/i.test(files[0].name);
    if (!zip && (files.length < (stems ? 2 : 1) || files.length > (stems ? 12 : 5))) { fail(stems ? 'Pilih 2–12 file stem atau 1 ZIP.' : 'Pilih 1–5 file referensi.'); return; }
    if (stems && !zip && files.some((f) => !/\.(wav|flac|aiff?)$/i.test(f.name))) { fail('Untuk sinkronisasi, gunakan stem lossless WAV, FLAC atau AIFF.'); return; }
    if (stems && S.mixDirty && !window.confirm('Ganti sesi mixer? Perubahan fader yang belum diterapkan akan hilang.')) return;
    batch = { type, files, profiles: [] }; begin('Menyiapkan audio…');
    if (zip) worker.postMessage({ type: 'stemZip', archive: files[0] }); else sendNext(0);
  }
  H.nextStem = (m) => { if (batch?.type === 'stem') sendNext(m.index); };
  H.reference = (m) => {
    if (batch?.type !== 'reference') return;
    batch.profiles.push(m.profile);
    if (batch.profiles.length < batch.files.length) { sendNext(batch.profiles.length); return; }
    try {
      const profile = combineReferences(batch.profiles), label = batch.files.map((f) => f.name).join(' · ');
      batch = null; end('Profil referensi siap.'); useProfile(profile, label, 'Profil aktif untuk lagu ini. Referensi tidak dicampurkan ke hasil.');
    } catch (e) { clearBatch(); fail(e.message); }
  };
  for (const [button, id, type] of [['importStems', 'stemFiles', 'stem'], ['refPick', 'refFiles', 'reference']]) {
    $(button).onclick = () => { if (!S.busy) $(id).click(); };
    $(id).onchange = (e) => { choose(type, e.target.files); e.target.value = ''; };
  }
  $('refClear').onclick = () => useProfile(null, '', 'Profil dilepas. Profil tersimpan tidak berubah.');
  $('refSave').onclick = () => {
    if (!reference) return;
    if (saved() && !window.confirm('Timpa profil lokal ' + api.genreName() + '?')) return;
    try { localStorage.setItem(key(), JSON.stringify(reference)); sync(); notice('Profil angka disimpan untuk ' + api.genreName() + ' di perangkat ini, tanpa nama atau isi file.'); }
    catch (_) { notice('Penyimpanan lokal tidak tersedia. Profil masih bisa dipakai di sesi ini.', true); }
  };
  $('refUse').onclick = () => { const r = saved(); if (r) useProfile(r, 'Profil tersimpan · ' + api.genreName(), 'Profil lokal dimuat.'); };
  $('matchAmount').oninput = sync; $('matchAmount').onchange = onPreset;
  $('sourceKind').onchange = onPreset; $('protect').onchange = onPreset;
  $('toPresets').onclick = () => { stopHear(); setTab('preset'); };
  $('toMaster').onclick = () => { stopHear(); setTab('master'); };
  $('splitBtn').onclick = () => {
    if (!S.an || S.busy || mix) return;
    begin('Membagi lapisan…'); worker.postMessage({ type: 'layers', name: S.fileName + '-Mix.wav' });
  };
  function meters(data) {
    data.forEach((x, i) => {
      const meter = $('mxMeter' + i); if (!meter) return;
      meter.textContent = x.audible ? `Peak ${val(x.peakDb)} dBFS · GR ${val(x.grDb)} dB` : 'Bisu';
    });
  }
  function checkDraft() {
    S.mixDirty = !!mix && JSON.stringify(controls) !== JSON.stringify(mix.controls);
    const solo = controls.some((c) => c.solo), on = controls.filter((c) => !c.mute && (!solo || c.solo)).length;
    $('mxApply').disabled = !S.mixDirty || solo || on === 0;
    $('mxPrint').disabled = !mix || S.mixDirty;
    $('mxHear').disabled = !on; $('mxUndo').disabled = !S.mixDirty;
    $('mxState').classList.toggle('warn', S.mixDirty);
    $('mxState').textContent = !on ? 'Semua track bisu. Periksa Solo dan Mute.' : solo ? 'Solo hanya untuk dengar. Matikan Solo sebelum menerapkan.' : S.mixDirty ?
      `Draf: ${on}/${controls.length} track aktif. Terapkan untuk menjadikan mix ini sumber A dan mereset rak master.` :
      `Mix A · ${on}/${controls.length} track aktif · trim bus ${val(mix?.trimDb, 2)} dB. Gunakan Master untuk hasil akhir.`;
    buttons(); sync();
  }
  function strips() {
    $('mxStrips').innerHTML = mix ? mix.tracks.map((t, i) => stripHtml(t, controls[i], i)).join('') : '';
    if (mix) meters(mix.meters);
    checkDraft();
  }
  function setMixer(data, fresh) {
    mix = data; controls = data ? copy(data.controls) : [];
    show('mxBox', !!data); show('mxIntro', !data);
    $('mxLabel').textContent = !data ? 'OPSIONAL' : data.tracks.length + (data.kind === 'layers' ? ' LAPISAN' : ' STEM');
    $('mxSource').textContent = !data ? '' : data.kind === 'layers' ? 'Pemisahan DSP perkiraan. Suara di tengah bisa berisi vokal dan instrumen lain. Mulai dengan perubahan kecil (±1 dB).' : 'Stem sejajar · Solo untuk dengar, Mute untuk menonaktifkan track dalam mix.';
    if (fresh) $('mxPos').value = 0;
    $('mxPos').max = Math.max(0, S.info.duration - 0.25); $('mxPosLabel').textContent = fmtTime(+$('mxPos').value);
    strips();
  }
  function loaded(data) {
    const fresh = !data || batch?.type === 'stem';
    batch = null;
    if (fresh) {
      if (S.hasRecording) document.querySelector('[name=sourceKind][value=mix]').checked = true;
      S.hasRecording = true; reference = null; refName = ''; notice('');
    }
    S.mixReport = data ? { kind: data.kind, controls: copy(data.controls), trimDb: data.trimDb, meters: data.meters } : null;
    setMixer(data, fresh);
  }
  H.mixerReady = (m) => { setMixer(m.mixer, true); end('Empat lapisan siap. Perubahan baru berlaku sesudah Terapkan mix.'); };
  $('mxPos').oninput = () => { stopHear(); $('mxPosLabel').textContent = fmtTime(+$('mxPos').value); };
  $('mxStrips').addEventListener('input', (e) => {
    const el = e.target, key = el.dataset.param;
    if (!key || S.busy || !Object.hasOwn(fields, key)) return;
    const index = +el.closest('[data-strip]').dataset.strip, c = controls[index];
    stopHear();
    if (key === 'hp' && +el.value > 0 && +el.value < 20) el.value = +el.value > c.hp ? 20 : 0;
    c[key] = +el.value; const label = readout(key, c[key]);
    $(el.id + '-v').textContent = label; el.setAttribute('aria-valuetext', label);
    $('mxMeter' + index).textContent = 'Draf · dengarkan untuk mengukur'; checkDraft();
  });
  $('mxStrips').addEventListener('click', (e) => {
    const el = e.target.closest('[data-mx]'); if (!el || !mix || S.busy) return;
    const key = el.dataset.mx, index = +el.closest('[data-strip]').dataset.strip;
    stopHear();
    if (key === 'dry') { begin('Menulis WAV mentah…'); worker.postMessage({ type: 'dryStem', index }); return; }
    if (key === 'reset') {
      for (const k of Object.keys(controls[index])) controls[index][k] = typeof controls[index][k] === 'boolean' ? false : 0;
      el.closest('[data-strip]').outerHTML = stripHtml(mix.tracks[index], controls[index], index);
    } else if (['mute', 'solo', 'invert'].includes(key)) {
      controls[index][key] = !controls[index][key]; el.setAttribute('aria-pressed', controls[index][key]);
    }
    $('mxMeter' + index).textContent = 'Draf · dengarkan untuk mengukur'; checkDraft();
  });
  $('mxPrint').onclick = () => {
    if (S.busy || !mix || S.mixDirty) return;
    begin('Menulis mix A…'); worker.postMessage({ type: 'printMix' });
  };
  H.dryStem = (m) => {
    const url = URL.createObjectURL(new Blob([m.bytes], { type: 'audio/wav' }));
    const a = document.createElement('a'), isMix = m.index == null;
    a.download = isMix ? safeFileName(S.fileName) + '-premaster-f32.wav' : (m.index + 1) + '-' + safeFileName(m.name) + '-dry-f32.wav';
    a.href = url; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    end(isMix ? 'Mix A sebelum mastering disiapkan.' : 'WAV mentah disiapkan, tanpa efek atau limiter.');
  };
  $('mxUndo').onclick = () => { stopHear(); controls = copy(mix.controls); strips(); };
  $('mxApply').onclick = () => {
    if (S.busy || !mix || $('mxApply').disabled) return;
    begin('Menggabungkan stem…'); worker.postMessage({ type: 'applyMix', controls });
  };
  $('mxHear').onclick = () => {
    if (hear) { stopHear(); return; }
    if (!mix || S.busy) return;
    const ac = context(); if (ac.state === 'suspended') ac.resume();
    begin('Menyiapkan potongan…'); worker.postMessage({ type: 'hearMix', controls, start: +$('mxPos').value });
  };
  H.audition = (m) => {
    try {
      const ac = context(), b = makeBuffer(m.pcm, m.fs), gain = ac.createGain(), node = ac.createBufferSource(), start = ac.currentTime + 0.04;
      const edge = Math.min(0.008, b.duration / 3);
      node.buffer = b; node.connect(gain); gain.connect(output());
      gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(1, start + edge);
      gain.gain.setValueAtTime(1, start + b.duration - edge); gain.gain.linearRampToValueAtTime(0, start + b.duration);
      hear = node; outGain = gain; node.onended = () => { if (hear === node) stopHear(); };
      node.start(start); meters(m.meters); $('mxHear').textContent = 'Stop';
      end(`Cuplikan mix sebelum mastering · ${fmtTime(m.start)} · trim ${val(m.trimDb, 2)} dB`);
    } catch (err) { stopHear(); fail(err.message); }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopHear(); });
  return { options, loaded, stopHear, sync, clearBatch, choose };
}
