// Free-tier export watermarking — ONE choke point for every "save/share a file" action.
// Design (user-approved 2026-12-03):
//  - Watermark is applied AT EXPORT TIME ONLY; the cache always keeps clean originals, so
//    upgrading retroactively un-watermarks every past artifact.
//  - Uniform marks: images = wordmark bottom-right (18% width, min 120px, 2.5% margin, 50%
//    alpha); text = one shared footer line; wav = brand sting appended at the END (skipped
//    gracefully until /wm-sting.wav ships). Video = phase 2 (no client transcoder yet).
//  - First export per device shows a themed notice with an Upgrade path (OPEN_ACCOUNT_EVENT);
//    afterwards exports proceed silently with the mark.
import { getCachedTier, OPEN_ACCOUNT_EVENT } from '../services/credits';

const TEXT_FOOTER = '\n\n— Made with DecodEbook · https://decodebook.app\n';
const NOTICE_KEY = 'db_wm_notice_seen';

export function isFreeTier(): boolean {
  const t = getCachedTier();
  return !t || t.tier === 'free';
}

let wordmarkPromise: Promise<HTMLImageElement | null> | null = null;
function loadWordmark(): Promise<HTMLImageElement | null> {
  if (!wordmarkPromise) {
    wordmarkPromise = new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = '/wordmark.png';
    });
  }
  return wordmarkPromise;
}

async function watermarkImage(blob: Blob): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.drawImage(bmp, 0, 0);
    // Vector wordmark at the EXACT target size (the old bitmap upscale blurred), with colours
    // flipped against the corner it sits on: light corner → zinc Decod + readable dark accent,
    // dark corner → light Decod + theme accent.
    // Unified rule (matches video): 10% of width, floored at 90px, but never more than 25% of
    // the width (tiny figures) nor 66% of the height (short-wide strips).
    const w = Math.min(Math.max(90, bmp.width * 0.10), bmp.width * 0.25, bmp.height * 0.66);
    const m = Math.max(10, bmp.width * 0.02);
    const fontPx = Math.max(16, Math.round(w / 4.3));
    const hGuess = Math.ceil(fontPx * 1.3);
    let light = false;
    try {
      const sx = Math.max(0, Math.round(bmp.width - w - m)), sy = Math.max(0, Math.round(bmp.height - hGuess - m));
      const d = ctx.getImageData(sx, sy, Math.min(bmp.width - sx, Math.round(w + m)), Math.min(bmp.height - sy, hGuess + m)).data;
      let lum = 0;
      for (let i = 0; i < d.length; i += 4) lum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      light = lum / (d.length / 4) > 150;
    } catch {}
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue('--neon-cyan').trim() || '#00f3ff';
    const accLum = (hex: string) => { const m2 = /^#([0-9a-f]{6})$/i.exec(hex); if (!m2) return 0; const n = parseInt(m2[1], 16); return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255; };
    const wm = themedWordmarkCanvas(fontPx, 0.7, light ? { fg: '#3F3F46', accent } : { fg: '#E4E4E7', accent });
    if (!wm) return blob;
    const h = w * (wm.height / wm.width);
    ctx.drawImage(wm.canvas, bmp.width - w - m, bmp.height - h - m, w, h);
    return await new Promise<Blob>(res => canvas.toBlob(b => res(b || blob), blob.type || 'image/png'));
  } catch {
    return blob;
  }
}

async function watermarkText(blob: Blob): Promise<Blob> {
  try {
    const t = await blob.text();
    if (/(?:Made|Generated) with DecodEbook/.test(t)) return blob;
    return new Blob([t + TEXT_FOOTER], { type: blob.type || 'text/plain' });
  } catch {
    return blob;
  }
}

// Naive same-format WAV concat: both files must share fmt params; otherwise passthrough.
function concatWav(main: ArrayBuffer, sting: ArrayBuffer): ArrayBuffer | null {
  try {
    const a = new DataView(main), b = new DataView(sting);
    const fmtEqual = [22, 24, 28, 34].every(off => a.getUint32(off, true) === b.getUint32(off, true));
    if (!fmtEqual) return null;
    const dataA = main.byteLength - 44, dataB = sting.byteLength - 44;
    const out = new Uint8Array(44 + dataA + dataB);
    out.set(new Uint8Array(main, 0, 44), 0);
    out.set(new Uint8Array(main, 44), 44);
    out.set(new Uint8Array(sting, 44), 44 + dataA);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, 36 + dataA + dataB, true);
    dv.setUint32(40, dataA + dataB, true);
    return out.buffer;
  } catch {
    return null;
  }
}

async function watermarkWav(blob: Blob): Promise<Blob> {
  try {
    const r = await fetch('/wm-sting.wav');
    if (!r.ok) return blob; // sting asset not shipped yet — export clean rather than fail
    const sting = await r.arrayBuffer();
    const main = await blob.arrayBuffer();
    const merged = concatWav(main, sting);
    return merged ? new Blob([merged], { type: 'audio/wav' }) : blob;
  } catch {
    return blob;
  }
}

// ── Video watermark (ffmpeg.wasm) ─────────────────────────────────────────────────────────
// The core (~31 MB) is SELF-HOSTED under /ffmpeg/ (CDNs are unreachable in mainland China) and
// the wasm ships in <25 MiB chunks (Cloudflare's per-asset cap) reassembled into a Blob here.
// Loaded lazily, once, and ONLY when a free-tier user actually exports a video. Single-threaded
// core — no COOP/COEP header requirements. Re-encode: libx264 veryfast CRF 23, audio copied.
let ffmpegPromise: Promise<any> | null = null;
async function loadFfmpeg(): Promise<any> {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const { FFmpeg } = await import('@ffmpeg/ffmpeg');
      const mf = await (await fetch('/ffmpeg/manifest.json')).json();
      const parts: ArrayBuffer[] = [];
      for (let i = 0; i < mf.chunks; i++) parts.push(await (await fetch(`/ffmpeg/ffmpeg-core.wasm.${i}`)).arrayBuffer());
      const wasmURL = URL.createObjectURL(new Blob(parts, { type: 'application/wasm' }));
      const ff = new FFmpeg();
      await ff.load({ coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL });
      return ff;
    })().catch(e => { ffmpegPromise = null; throw e; });
  }
  return ffmpegPromise;
}

// Dims + corner luminance from the FIRST frame (drives the light/dark watermark palette).
function videoProbe(blob: Blob): Promise<{ w: number; h: number; lightCorner: boolean }> {
  return new Promise((resolve, reject) => {
    // iOS can stall loadeddata on blob videos — fall back to metadata-only dims after 4s
    const v = document.createElement('video');
    const timer = setTimeout(() => { resolve({ w: v.videoWidth || 0, h: v.videoHeight || 0, lightCorner: false }); }, 4000);
    v.preload = 'auto';
    v.muted = true;
    (v as any).playsInline = true; // iOS: without it the first-frame draw can be refused
    v.onloadeddata = () => {
      const w = v.videoWidth, h = v.videoHeight;
      let light = false;
      try {
        const c = document.createElement('canvas');
        c.width = 64; c.height = 36;
        const cx = c.getContext('2d')!;
        cx.drawImage(v, w * 0.6, h * 0.75, w * 0.4, h * 0.25, 0, 0, 64, 36); // bottom-right zone
        const d = cx.getImageData(0, 0, 64, 36).data;
        let lum = 0;
        for (let i = 0; i < d.length; i += 4) lum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        light = lum / (d.length / 4) > 150;
      } catch {}
      clearTimeout(timer);
      URL.revokeObjectURL(v.src);
      resolve({ w, h, lightCorner: light });
    };
    v.onerror = () => { clearTimeout(timer); URL.revokeObjectURL(v.src); reject(new Error('video probe failed')); };
    v.src = URL.createObjectURL(blob);
  });
}

async function watermarkVideo(blob: Blob, filename: string): Promise<Blob> {
  try {
    const t0 = performance.now();
    const { w, h, lightCorner } = await videoProbe(blob);
    if (!w || !h) return blob;
    // Leaner than the image rule (frames are busier): 10% of width, min 90 px, 2% margin;
    // palette flips against the sampled first-frame corner, like figure watermarks.
    const wmW = Math.round(Math.min(Math.max(90, w * 0.10), w * 0.25, h * 0.66));
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue('--neon-cyan').trim() || '#00f3ff';
    const wm = themedWordmarkCanvas(Math.round(wmW / 4.3), 0.7, lightCorner ? { fg: '#3F3F46', accent } : { fg: '#E4E4E7', accent });
    if (!wm) return blob;
    const margin = Math.round(Math.max(10, w * 0.02));
    const ff = await loadFfmpeg();
    const { fetchFile } = await import('@ffmpeg/util');
    const inName = /\.webm$/i.test(filename) ? 'in.webm' : 'in.mp4';
    await ff.writeFile(inName, await fetchFile(blob));
    const wmBlob: Blob = await new Promise(res => wm.canvas.toBlob(b => res(b!), 'image/png'));
    await ff.writeFile('wm.png', await fetchFile(wmBlob));
    await ff.exec([
      '-i', inName, '-i', 'wm.png',
      // the wordmark PNG is rendered at 2x — scale it to its EXACT on-video width here (crisp
      // supersampled downscale; overlaying the raw 2x png doubled the size and softened edges)
      '-filter_complex', `[1:v]scale=${wm.width}:-1[wm];[0:v][wm]overlay=main_w-overlay_w-${margin}:main_h-overlay_h-${margin}`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'copy', 'out.mp4',
    ]);
    const out = await ff.readFile('out.mp4');
    await ff.deleteFile(inName).catch(() => {}); await ff.deleteFile('wm.png').catch(() => {}); await ff.deleteFile('out.mp4').catch(() => {});
    const bytes = out as Uint8Array;
    const okMsg = `[wm-video] encoded in ${((performance.now() - t0) / 1000).toFixed(1)}s (${(blob.size / 1048576).toFixed(1)}MB @ ${w}x${h})`;
    console.info(okMsg);
    if (location.hash.includes('wmdebug')) alert(okMsg);
    return bytes.byteLength > 1024 ? new Blob([bytes], { type: 'video/mp4' }) : blob;
  } catch (e: any) {
    console.warn('[wm-video] falling back to clean export:', e);
    // Phones have no console — keep the last failure reachable via localStorage for field debugging.
    try { localStorage.setItem('wm_video_last_error', `${new Date().toISOString()} ${e?.message || e}`.slice(0, 300)); } catch {}
    if (location.hash.includes('wmdebug')) alert('[wm-video] FAILED: ' + (e?.message || e));
    return blob; // never block the export on the watermarkers
  }
}

export async function applyExportWatermark(blob: Blob, filename: string): Promise<Blob> {
  if (!isFreeTier()) { if (location.hash.includes('wmdebug')) alert('[wm] skipped: tier=' + (getCachedTier()?.tier || 'unknown')); return blob; }
  const type = blob.type || '';
  if (type.startsWith('image/')) return watermarkImage(blob);
  if (type.startsWith('text/') || /\.(txt|md|srt|html)$/i.test(filename)) return watermarkText(blob);
  if (type.includes('wav') || /\.wav$/i.test(filename)) return watermarkWav(blob);
  if (type.startsWith('video/') || /\.(mp4|webm)$/i.test(filename)) return watermarkVideo(blob, filename);
  return blob;
}

// First-time notice (per device). Imperative DOM so <a>-style call sites can await it too.
export function confirmFreeExport(): Promise<boolean> {
  if (!isFreeTier()) return Promise.resolve(true);
  try { if (localStorage.getItem(NOTICE_KEY)) return Promise.resolve(true); } catch {}
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);backdrop-filter:blur(12px);';
    root.innerHTML = `
      <div style="max-width:300px;margin:16px;background:var(--void-1,#050505);border:1px solid rgb(var(--neon-cyan-rgb,0 243 255)/0.4);border-radius:8px;padding:20px;text-align:center;font-family:ui-monospace,Menlo,monospace;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.1em;color:var(--neon-cyan,#00f3ff);">FREE EXPORT</p>
        <p style="margin:0 0 16px;font-size:11px;line-height:1.6;color:var(--fg-mid,#a1a1aa);">Free exports carry a small DecodEbook watermark.<br/>Plus & Pro export clean files.</p>
        <button data-act="go" style="width:100%;margin-bottom:8px;padding:10px;border:1px solid rgb(var(--neon-cyan-rgb,0 243 255)/0.5);border-radius:4px;background:rgb(var(--neon-cyan-rgb,0 243 255)/0.12);color:var(--neon-cyan,#00f3ff);font:inherit;font-size:11px;letter-spacing:0.08em;cursor:pointer;">EXPORT WITH WATERMARK</button>
        <button data-act="up" style="width:100%;padding:10px;border:1px solid rgb(var(--z-700-rgb,63 63 70));border-radius:4px;background:transparent;color:var(--fg-mid,#a1a1aa);font:inherit;font-size:11px;letter-spacing:0.08em;cursor:pointer;">UPGRADE TO REMOVE →</button>
      </div>`;
    const done = (ok: boolean) => {
      try { localStorage.setItem(NOTICE_KEY, '1'); } catch {}
      root.remove();
      resolve(ok);
    };
    root.addEventListener('click', e => {
      const act = (e.target as HTMLElement).closest('[data-act]')?.getAttribute('data-act');
      if (act === 'go') done(true);
      else if (act === 'up') { done(false); window.dispatchEvent(new Event(OPEN_ACCOUNT_EVENT)); }
      else if (e.target === root) done(true); // tap-out = proceed silently next time
    });
    document.body.appendChild(root);
  });
}

// Pre-warmed watermarked videos, keyed by source object-URL. navigator.share must run inside
// the tap's ~5s activation window, but a free-tier video re-encode takes 10-60s — so the encode
// runs ONCE right after generation (or first use) and share/download consume the cached result.
const markedVideoCache = new Map<string, Blob>();
export async function getMarkedVideoBlob(srcUrl: string, filename: string): Promise<Blob> {
  const hit = markedVideoCache.get(srcUrl);
  if (hit) return hit;
  const raw = await (await fetch(srcUrl)).blob();
  const marked = await applyExportWatermark(raw, filename);
  markedVideoCache.set(srcUrl, marked);
  if (markedVideoCache.size > 3) markedVideoCache.delete(markedVideoCache.keys().next().value as string);
  return marked;
}

// Convenience: gate + watermark + trigger a browser download.
export async function exportBlob(blob: Blob, filename: string, opts?: { alreadyMarked?: boolean }): Promise<void> {
  const go = await confirmFreeExport();
  if (!go) return;
  const marked = opts?.alreadyMarked ? blob : await applyExportWatermark(blob, filename);
  const url = URL.createObjectURL(marked);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Themed VECTOR wordmark — wordmark.png bakes the cyber white+cyan, so document watermarks
// re-render the brand as text: "Decod" in the body colour + "Ebook" in the theme accent,
// Share Tech Mono bold at 2x for crispness. Alpha is baked in (jsPDF/docx have no opacity).
export function themedWordmarkCanvas(
  fontPx = 28,
  alpha = 0.5,
  opts: { fg?: string; accent?: string; bg?: string } = {},
): { canvas: HTMLCanvasElement; width: number; height: number } | null {
  try {
    const css = getComputedStyle(document.documentElement);
    const fg = opts.fg || css.getPropertyValue('--fg-hi').trim() || '#e2e8f0';
    const accent = opts.accent || css.getPropertyValue('--neon-cyan').trim() || '#00f3ff';
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const font = `bold ${fontPx}px "Share Tech Mono", "Courier New", monospace`;
    ctx.font = font;
    const pad = opts.bg ? Math.round(fontPx * 0.45) : 2;
    const w1 = ctx.measureText('Decod').width;
    const w = Math.ceil(w1 + ctx.measureText('Ebook').width) + pad * 2;
    const h = Math.ceil(fontPx * 1.3) + (opts.bg ? pad : 0);
    const S = 2;
    c.width = w * S; c.height = h * S;
    ctx.setTransform(S, 0, 0, S, 0, 0);
    if (opts.bg) { ctx.fillStyle = opts.bg; ctx.fillRect(0, 0, w, h); } // opaque chip — survives any host background
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fg; ctx.fillText('Decod', pad, h / 2);
    ctx.fillStyle = accent; ctx.fillText('Ebook', pad + w1, h / 2);
    return { canvas: c, width: w, height: h };
  } catch { return null; }
}
