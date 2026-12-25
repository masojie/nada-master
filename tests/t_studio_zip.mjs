// Compatibility with ZIP32 stem collections including streamed entries with descriptors.
import { deflateRawSync, crc32 } from 'node:zlib';
import { suite } from './lib/harness.mjs';
import * as S from './lib/signals.mjs';
import { encodeWav } from '../src/engine/codecs.js';
import { readStemZip } from '../src/engine/stem-zip.js';
const t = suite('stem-zip');
const a = S.sine(44100,0.1,400,-12), song = Buffer.from(encodeWav(a,44100,32,true));
function zip(list) {
  let offset = 0; const bodies = [], entries = [];
  for (const [name, method = 0, data = song, bad = ''] of list) {
    const path = Buffer.from(name), bytes = method === 8 ? deflateRawSync(data) : data;
    const head = Buffer.alloc(30), dir = Buffer.alloc(46), tail = Buffer.alloc(16);
    head.writeUInt32LE(0x04034b50,0); dir.writeUInt32LE(0x02014b50,0); tail.writeUInt32LE(0x08074b50,0);
    head.writeUInt16LE(20,4); head.writeUInt16LE(bad==='password'?9:8,6); head.writeUInt16LE(method,8); head.writeUInt16LE(path.length,26);
    head.copy(dir,6,4,14);dir.writeUInt16LE(path.length,28); dir.writeUInt32LE(offset,42);
    tail.writeUInt32LE(bad==='crc'?1:crc32(data),4);tail.writeUInt32LE(bytes.length,8);tail.writeUInt32LE(bad==='short'?data.length-3:data.length,12);
    tail.copy(dir,16,4,16); bodies.push(head,path,bytes,tail); entries.push(dir,path);offset += head.length+path.length+bytes.length+tail.length;
  }
  const end = Buffer.alloc(22), cd = Buffer.concat(entries);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(list.length,8);end.writeUInt16LE(list.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
  return new Blob([...bodies,cd,end]);
}
const hi = ['folder/bass.wav'], current = ['folder/Gitar 2.WAV'];
const s = await readStemZip(zip([hi,current,['text.txt',0,Buffer.from('txt')],['__MACOSX/._x.wav']]));
t.ok('STORE: ignore nonaudio and Finder files',s.length===2 && s[0].name==='bass.wav' && s[1].name==='Gitar 2.WAV');
t.ok('no trim or gain while importing',S.maxAbsDiff(a,s[0].chans)===0);
let nativeDeflate = true;
try { new DecompressionStream('deflate-raw'); } catch { nativeDeflate=false; }
async function reject(label, archive) {
  let reason=''; try { await readStemZip(archive); } catch (err) { reason=err.message; }
  t.ok(label, !!reason, reason);
}
if (nativeDeflate) {
  const list = await readStemZip(zip([hi,['folder/vokal.wav',8]]));
  t.near('DEFLATE: exact samples',S.maxAbsDiff(a,list[1].chans),0,0);
} else await reject('unsupported DecompressionStream fails visibly',zip([hi,['folder/vokal.wav',8]]));
await reject('single master is not a set of stems',zip([hi]));
await reject('two versions with identical names',zip([hi,['other/BASS.WAV']]));
await reject('parent directory rejected',zip([hi,['../song.wav']]));
await reject('wrong CRC',zip([hi,['other.wav',0,song,'crc']]));
await reject('incorrect uncompressed size',zip([hi,['other.wav',0,song,'short']]));
await reject('non-WAV',zip([hi,['other.wav',0,Buffer.alloc(1024)]]));
await reject('encrypted',zip([hi,['other.wav',0,song,'password']]));
await reject('no silent dropping of FLAC',zip([hi,current,['tambahan.flac']]));
await reject('truncated',zip([hi,current]).slice(0,-2));
t.done();
