// Self-host ffmpeg.wasm core into public/ffmpeg/ (CDNs are blocked in mainland China, and the
// app's media must come from our origin). Cloudflare static assets cap at 25 MiB per FILE, so
// the ~31 MB wasm ships as numbered chunks the client reassembles into a Blob before load.
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'fs';

const SRC = 'node_modules/@ffmpeg/core/dist/esm';
const OUT = 'public/ffmpeg';
const CHUNK = 16 * 1024 * 1024; // 16 MiB — comfortably under the 25 MiB asset cap

mkdirSync(OUT, { recursive: true });
copyFileSync(`${SRC}/ffmpeg-core.js`, `${OUT}/ffmpeg-core.js`);

const wasm = readFileSync(`${SRC}/ffmpeg-core.wasm`);
let n = 0;
for (let off = 0; off < wasm.length; off += CHUNK) {
  writeFileSync(`${OUT}/ffmpeg-core.wasm.${n}`, wasm.subarray(off, off + CHUNK));
  n++;
}
writeFileSync(`${OUT}/manifest.json`, JSON.stringify({ chunks: n, bytes: wasm.length }));
console.log(`ffmpeg core: js + ${n} wasm chunks (${wasm.length} bytes)`);
