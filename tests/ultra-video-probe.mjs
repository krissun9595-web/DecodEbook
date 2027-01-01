// Internal feasibility probe, independent of the application and the user wallet.
// Without --render-one this program only prints estimates. It never loads .env.
// Tariffs and assumptions: docs/DecodEbook-Ultra视频替代方案与计费验证-2026-12-31.md
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const MODEL = 'gemini-omni-1.2-flash';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const CLIP = {type: 'video', duration: '8s', resolution: '720p', aspect_ratio: '16:9'};
const REQUEST = {
  model: MODEL,
  input: 'At dusk, one warm lighthouse beam slowly sweeps across a quiet empty bay. A single steady shot with soft waves and wind. No people, speech, music, text, or logos.',
  response_format: CLIP,
  store: false, stream: false, background: false,
};

// All comparisons use pretax video output only. Text preparation is separate.
export function estimates() {
  return [5, 8, 10].flatMap(seconds => [['720p', 5792], ['1080p', 8688]].map(([size, tps]) => {
    const tokens = seconds * tps;
    const usd = tokens * 12 / 1e6;
    return {
      size, seconds, videoTokens: tokens, videoUSD: usd,
      legacyFormula: Math.ceil(usd * 300 / 5) * 5,
      sameRatioAsCore: Math.ceil(usd * 195 / 0.38115 / 5) * 5,
    };
  }));
}

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
export function counters(usage) {
  const split = usage?.output_tokens_by_modality;
  const byType = type => {
    if (!Array.isArray(split)) return null;
    const rows = split.filter(r => r?.modality === type);
    return rows.length === 1 ? count(rows[0].tokens) : null;
  };
  // Missing/unsplit counters cannot substantiate an invoice.
  return {
    input: count(usage?.total_input_tokens), cached: count(usage?.total_cached_tokens),
    output: count(usage?.total_output_tokens), video: byType('video'), text: byType('text'),
    audio: byType('audio'), thoughts: count(usage?.total_thought_tokens),
    tools: count(usage?.total_tool_use_tokens), total: count(usage?.total_tokens),
  };
}

export function extractClip(reply) {
  if (reply?.status !== 'completed' || reply?.model !== MODEL || !Array.isArray(reply.steps)) return;
  const videos = reply.steps.flatMap(s => s?.type === 'model_output' && Array.isArray(s.content)
    ? s.content.filter(item => item?.type === 'video') : []);
  if (videos.length !== 1 || videos[0].mime_type !== 'video/mp4') return;
  const data = videos[0].data;
  if (typeof data !== 'string' || data.length > 32 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  const mp4 = Buffer.from(data, 'base64');
  if (mp4.toString('ascii', 4, 8) === 'ftyp') return mp4;
}

export function inspectClip(file) {
  const meta = JSON.parse(execFileSync('/usr/bin/ffprobe', [
    '-v','error','-protocol_whitelist','file','-f','mov',
    '-show_entries','stream=codec_type,width,height,duration:format=duration','-of','json',file,
  ], {encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe']}));
  const video = meta.streams?.find(s => s.codec_type === 'video');
  const seconds = Number(video?.duration ?? meta.format?.duration);
  const audioTrack = meta.streams?.some(s => s.codec_type === 'audio') ?? false;
  return {
    width: count(video?.width), height: count(video?.height), seconds: Number.isFinite(seconds) ? seconds : null, audioTrack,
    matchesTarget: video?.width === 1280 && video?.height === 720 && Math.abs(seconds - 8) <= 0.1 && audioTrack,
  };
}

async function getConsentAndKey() {
  // An interactive terminal is mandatory. Do not accept secrets as arguments or environment variables.
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error();
  execFileSync('/usr/bin/ffprobe', ['-version'], {stdio: 'ignore', timeout: 5000});
  const muted = new Writable({write(_chunk, _enc, done) { done(); }});
  const rl = createInterface({input: process.stdin, output: muted, terminal: true, historySize: 0});
  const ctrl = new AbortController();
  rl.on('SIGINT', () => ctrl.abort());
  try {
    console.log('One PAID API request. Expected video output USD 0.556032 plus text, possible thinking and tax. No hard spending cap.');
    console.log('No app credits. No retry. Use a test project key only. Inputs are hidden.');
    process.stdout.write('Type ONE and press Enter to consent, or press Enter to quit: ');
    if ((await rl.question('', {signal: ctrl.signal})) !== 'ONE') return;
    process.stdout.write('\nPaste the temporary test API key and press Enter: ');
    const key = (await rl.question('', {signal: ctrl.signal})).trim();
    if (/^[A-Za-z0-9_-]{20,256}$/.test(key)) return key;
  } finally {
    rl.close();
    process.stdout.write('\n');
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || (args.length === 1 && args[0] === '--estimate')) {
    console.log('OFFLINE • USD, video output only • 1080p is upscaled • comparison only, no wallet changes');
    console.table(estimates());
    return;
  }
  if (args.length !== 1 || args[0] !== '--render-one') {
    console.error('Use --estimate for offline comparison. No request sent.');
    process.exitCode = 2;
    return;
  }
  let key;
  try { key = await getConsentAndKey(); } catch { /* fail closed */ }
  if (!key) {
    console.error('Stopped before submission. Check consent, terminal, test key format or ffprobe.');
    process.exitCode = 2;
    return;
  }
  const started = Date.now();
  console.log(JSON.stringify({startedUTC: new Date(started).toISOString(), model: MODEL, target: CLIP}));
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(240000),
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': key},
      body: JSON.stringify(REQUEST),
    });
    console.log(JSON.stringify({http: res.status, responseMs: Date.now() - started}));
    if (!res.ok) throw new Error();
    const reply = await res.json();
    console.log(JSON.stringify({elapsedMs: Date.now() - started, usage: counters(reply.usage)}));
    const clip = extractClip(reply);
    if (!clip) throw new Error();
    const file = mkdtempSync('/tmp/decodebook-ultra-') + '/sample.mp4';
    writeFileSync(file, clip, {flag: 'wx', mode: 0o600});
    console.log(JSON.stringify({file, bytes: clip.length}));
    const result = inspectClip(file);
    console.log(JSON.stringify(result));
    if (!result.matchesTarget) throw new Error();
  } catch {
    // Never print a provider error, raw output, headers, or an exception that could echo a credential.
    console.error('Unverified result. A charge is possible. Check usage and billing before considering any repeat.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
