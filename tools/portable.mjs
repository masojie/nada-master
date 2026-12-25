// Run after `node build.mjs`. The inline worker is kept; no local server needed for mastering.
import fs from 'node:fs';
const file = (f) => new URL('../' + f, import.meta.url);
const read = (f) => fs.readFileSync(file(f), 'utf8');
const html = read('dist/index.html').replace(/<link rel=(?:manifest|icon|apple-touch-icon) [^>]*>\n?/g, '');
const notices = ['Archivo', 'JetBrainsMono'].map((name) => read(`src/ui/fonts/OFL-${name}.txt`)).join('\n\n');
if (notices.includes('-->')) throw new Error('Invalid font notice');
const portable = html.replace('</html>', () => `<!--\nEmbedded font license notices\n${notices}\n-->\n</html>`);
fs.writeFileSync(file('dist/Lintang-Audio-Studio.html'), portable);
console.log('Portable: dist/Lintang-Audio-Studio.html');
