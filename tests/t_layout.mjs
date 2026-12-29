// tests/t_layout.mjs - tombol ikon HP / desktop: ada di header, bawaan HP, viewport desktop melewati batas dua kolom
import fs from 'fs';
import path from 'path';
import { suite } from './lib/harness.mjs';
import { ROOT } from './lib/build.mjs';

const t = suite('layout'), read = (f) => fs.readFileSync(path.join(ROOT, 'src/ui', f), 'utf8');
const html = read('index.html'), app = read('app.js'), css = read('styles.css');
const head = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
const btn = (head.match(/<button[^>]*id=layBtn[^>]*>[\s\S]*?<\/button>/) || [''])[0];
t.ok('tombol ikon ada di header, berlabel, dengan dua ikon', /aria-label="/.test(btn) && btn.includes('class=ic-desk') && btn.includes('class=ic-hp'));
t.ok('tidak ada lagi tombol teks LAYAR', !html.includes('LAYAR:') && !app.includes('layTxt'));
t.ok('bawaan mode HP', app.includes("localStorage.getItem('lintang-layout') || 'tab'"));
const wide = Number((app.match(/scroll: 'width=(\d+)'/) || [])[1]), brk = Number((css.match(/@media\(min-width:(\d+)px\)\{\.page\{grid-template-columns/) || [])[1]);
t.ok('desktop di layar besar tetap dua kolom mulai batas semula', brk === 1000);
t.ok('desktop di HP: viewport lebih sempit tapi dipaksa dua kolom', wide >= 600 && wide < brk && /html\.desk-on-phone \.page\{grid-template-columns:repeat\(2,/.test(css));
t.ok('mode HP mengembalikan viewport semula', app.includes("tab: 'width=device-width,initial-scale=1'") && html.includes("content='width=device-width,initial-scale=1'"));
const th = (head.match(/<button[^>]*id=themeBtn[^>]*>[\s\S]*?<\/button>/) || [''])[0];
t.ok('tema juga tombol ikon di header', /aria-label="/.test(th) && th.includes('class=ic-moon') && th.includes('class=ic-sun') && !app.includes('themeTxt'));
t.ok('header desktop di HP disamakan dengan mode HP', /html\.desk-on-phone \.top\{zoom:var\(--hz/.test(css) && app.includes('0.8 * 700 / w') && /html\{zoom:\.8\}/.test(css) && !/desk-on-phone \.laybtn/.test(css));
t.done();
