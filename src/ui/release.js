// Technical release checks do not replace a listening decision or distribution rights.
export function releaseState(s) {
  const no = (message) => ({ ok: false, message, kind: 'warn' });
  if (s.mixDirty) return no('Ada perubahan mixer. Terapkan mix atau kembalikan fader sebelum mastering.');
  if (s.planning) return no('Menyiapkan pengaturan…');
  if (!s.man || !s.rendered || !s.bufB) return no('Render hasil MASTER sebelum ekspor.');
  if (s.stale) return no('Setelan berubah. Tekan RE-MASTER agar file sesuai dengan yang kamu atur.');
  if (!Number.isFinite(s.man.loudness.integrated)) return no('Tidak ada audio yang bisa diukur. Cek sumber dan level mix.');
  if (!s.an || s.man.frames !== s.an.frames || s.man.channelsCount !== s.an.channelsCount || s.man.fs !== s.an.fs) return no('Panjang, jumlah kanal atau sample rate render berbeda dari sumber.');
  if (s.info?.incompleteChannels) return no('Muat downmix mono atau stereo sebelum mastering.');
  if (s.info?.crcErrors) return no('Sumber FLAC rusak: ada frame yang dibisukan. Gunakan salinan yang utuh.');
  const qc = s.qc || [];
  if (['clip', 'tp', 'int'].some((id) => !qc.some((q) => q.id === id && q.status === 'pass'))) return no('QC puncak atau integritas belum lolos. Cek limiter dan ceiling, lalu render ulang.');
  const flags = qc.filter((q) => q.status === 'warn' || q.status === 'fail').map((q) => q.title);
  const values = `${s.man.loudness.integrated.toFixed(1)} LUFS · ${s.man.truePeak.dbtp.toFixed(2)} dBTP`;
  const msg = flags.length ? 'Perlu ditinjau di Analisis: ' + flags.join(' · ') : 'Puncak dan integritas render lolos. Bandingkan A/B dan cek mono sebelum rilis.';
  return { ok: true, kind: flags.length ? 'warn' : 'ready', message: values + ' — ' + msg };
}
export function releaseReport(s, exp) {
  if (!exp.ok || !releaseState(s).ok) throw new Error('Laporan memerlukan ekspor terverifikasi.');
  const measure = (an) => ({ sampleRate: an.fs, frames: an.frames, channels: an.channelsCount, integratedLufs: an.loudness.integrated,
    lra: an.loudness.lra, samplePeakDb: an.samplePeakDb, truePeakDbtp: an.truePeak.dbtp, plr: an.plr, clipRuns: an.clipRuns,
    correlation: an.stereo?.correlation, monoFoldLufs: an.stereo?.monoFoldI });
  return { application: 'Lintang Audio', version: '1.1.1', source: measure(s.an), render: measure(s.man), settings: s.rendered,
    mixer: s.mixReport || null, loudness: s.report.loudness, qc: s.qc, encodedFile: { format: exp.opts.format, bits: exp.opts.bits, sampleRate: exp.fs, dither: exp.dither, checks: exp.checks },
    scope: 'Audio measurements only. Not an artistic assessment or proof of commercial rights.' };
}
