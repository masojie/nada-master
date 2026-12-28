// tests/t_monitor.mjs - koreksi headphone AutoEq: parser, desain filter, sambungan, dan jaminan export tidak tersentuh
import fs from 'fs';
import path from 'path';
import { suite } from './lib/harness.mjs';
import { ROOT } from './lib/build.mjs';
import { sectionsMagDb } from '../src/engine/biquad.js';
import { parseAutoEq, monitorDesign, monitorRoute } from '../src/ui/monitor.js';

const t = suite('monitor'), fsr = 48000;
const txt = 'Preamp: -6.4 dB\r\nFilter 1: ON LSC Fc 105 Hz Gain 6.0 dB Q 0.70\r\nFilter 2: ON PK Fc 3000 Hz Gain -4.0 dB Q 2.00\r\nFilter 3: OFF PK Fc 500 Hz Gain 9 dB Q 1\r\nFilter 4: ON HSC Fc 10000 Hz Gain -2.0 dB Q 0.70\r\n';
const p = parseAutoEq(txt);
t.ok('preamp dan 3 filter aktif terbaca (OFF dilewati)', p.preampDb === -6.4 && p.filters.length === 3 && p.filters[1].q === 2 && p.filters[0].type === 'lowshelf');
t.throws('GraphicEQ ditolak', () => parseAutoEq('GraphicEQ: 20 -1.0; 25 -1.2'));
t.throws('file sembarang ditolak', () => parseAutoEq('halo dunia'));
t.throws('jenis filter asing ditolak', () => parseAutoEq('Filter 1: ON NOTCH Fc 100 Hz'));
t.throws('gain di luar batas ditolak', () => parseAutoEq('Filter 1: ON PK Fc 100 Hz Gain 90 dB Q 1'));

const d = monitorDesign(p, fsr), at = (f) => sectionsMagDb(d.sections, f, fsr);
t.near('dip 3 kHz sesuai file', at(3000), -4, 0.3);
t.near('shelf bass sesuai file', at(20), 6, 0.3);
t.ok('preamp file dipakai', d.preampDb === -6.4);
const noPre = monitorDesign({ preampDb: 0, filters: p.filters }, fsr);
let top = -99; for (let f = 20; f < 20000; f *= 1.01) top = Math.max(top, sectionsMagDb(noPre.sections, f, fsr) + noPre.preampDb);
t.atMost('tanpa preamp pun puncak respons tidak lewat 0 dB', top, 0.05, ' dB');

const node = (name) => ({ name, to: [], gain: { value: 1 }, connect(x) { this.to.push(x); }, disconnect() { this.to = []; } });
const ac = { sampleRate: fsr, destination: node('out'), createGain: () => node('gain'), createIIRFilter: () => node('iir') };
const input = node('in'), walk = () => { const seen = []; let n = input; while (n.to.length === 1) { n = n.to[0]; seen.push(n.name); } return seen.join('>'); };
let nodes = monitorRoute(ac, input, [], null);
t.ok('mati: langsung ke speaker', walk() === 'out');
nodes = monitorRoute(ac, input, nodes, p);
t.ok('hidup: preamp, 3 filter, speaker', walk() === 'gain>iir>iir>iir>out', walk());
monitorRoute(ac, input, nodes, null);
t.ok('dimatikan lagi: rantai lepas', walk() === 'out' && nodes.every((n) => n.to.length === 0));

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const users = ['src/worker.js', ...fs.readdirSync(path.join(ROOT, 'src/engine')).map((f) => 'src/engine/' + f)].filter((f) => read(f).includes('monitor.js'));
t.ok('engine dan worker tidak memakai monitor.js (export tidak terpengaruh)', users.length === 0, users.join(', '));
const direct = ['src/ui/app.js', 'src/ui/studio.js'].filter((f) => read(f).includes('connect(ac.destination)'));
t.ok('tidak ada pemutar yang melewati koreksi', direct.length === 0, direct.join(', '));

t.done();
