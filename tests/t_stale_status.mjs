// tests/t_stale_status.mjs - status "B masih render lama" harus hilang saat setelan dikembalikan
import fs from 'fs';
import { suite } from './lib/harness.mjs';

const t = suite('stale-status');
const app = fs.readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
const src = app.match(/function noteStale\(\) \{[\s\S]*?\n\}/)[0];
const S = { bufB: {}, rendered: { c: -1 }, settings: { c: -1 }, stale: false, busy: false };
let last = '';
const noteStale = new Function('S', 'buttons', 'studio', 'status', src + '\nreturn noteStale;')(S, () => {}, { sync() {} }, (m) => { last = m; });

S.settings = { c: -2 }; noteStale();
t.ok('setelan diubah: status minta RE-MASTER', S.stale && last.startsWith('B masih render lama'), last);
S.settings = { c: -1 }; noteStale();
t.ok('setelan dikembalikan: status lama diganti', !S.stale && last.startsWith('Setelan sama lagi'), last);
last = 'lain'; noteStale();
t.ok('tidak menimpa status lain saat tidak pernah basi', last === 'lain', last);

t.done();
