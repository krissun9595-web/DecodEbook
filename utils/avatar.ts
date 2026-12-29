// Profile-avatar input validation + normalisation. The raw file never leaves the device: it is
// decoded, cropped to a square (centred by default, or wherever the user panned it) and re-encoded
// to a small bounded raster, which is what gets uploaded. Re-encoding also strips metadata
// (EXIF/GPS) and anything that isn't pixels.

export const AVATAR_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
export const AVATAR_MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB source file
export const AVATAR_SIZE_PX = 256;                      // stored edge length
const MAX_SOURCE_EDGE = 12000;                          // refuse decompression-bomb dimensions
const WORKING_SHORT_EDGE = 1024;                        // short edge of the in-memory working copy

const ALLOWED = new Set(AVATAR_ACCEPT.split(','));

/** Returns an error message, or null when the file is acceptable. */
export function validateAvatarFile(file: File): string | null {
  if (!ALLOWED.has(file.type)) return 'Use a PNG, JPG, WebP or GIF image.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > AVATAR_MAX_INPUT_BYTES) return 'Image is too large — the limit is 10 MB.';
  return null;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be read as an image.')); };
    img.src = url;
  });
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));

/** A decoded, upright (EXIF orientation applied), bounded working copy of the picked image. */
export interface AvatarSource { canvas: HTMLCanvasElement; width: number; height: number; }
/** Where the square crop sits along each axis: 0 = left/top edge, 0.5 = centred, 1 = right/bottom edge. */
export interface AvatarCrop { x: number; y: number; }
export const AVATAR_CROP_CENTER: AvatarCrop = { x: 0.5, y: 0.5 };

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5);
/** The crop square always lies fully inside the image, so it can never contain empty space. */
export const clampAvatarCrop = (c: AvatarCrop): AvatarCrop => ({ x: clamp01(c.x), y: clamp01(c.y) });
/** True when the image is not square, i.e. there is something to pan along at least one axis. */
export const canPanAvatar = (s: AvatarSource) => s.width !== s.height;

/**
 * Decode the file once into a working canvas. Decoding through an <img> applies the EXIF
 * orientation, so the canvas — and every coordinate derived from it — is the upright picture the
 * user sees. The short edge is capped so panning stays cheap for very large photos.
 */
export async function loadAvatarSource(file: File): Promise<AvatarSource> {
  const invalid = validateAvatarFile(file);
  if (invalid) throw new Error(invalid);
  const img = await loadImage(file);
  const w = img.naturalWidth, h = img.naturalHeight;
  if (!w || !h) throw new Error('That file could not be read as an image.');
  if (w > MAX_SOURCE_EDGE || h > MAX_SOURCE_EDGE) throw new Error('Image dimensions are too large.');
  const scale = Math.min(1, WORKING_SHORT_EDGE / Math.min(w, h));
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image processing is unavailable in this browser.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  return { canvas, width, height };
}

/**
 * Move the picture under the crop circle. dx/dy are the distance the picture should travel, as a
 * fraction of the preview's edge (positive = right/down). The result is clamped to the image.
 */
export function panAvatarCrop(s: AvatarSource, c: AvatarCrop, dx: number, dy: number): AvatarCrop {
  const side = Math.min(s.width, s.height);
  const rx = s.width - side, ry = s.height - side; // pannable range per axis, in source pixels
  return clampAvatarCrop({
    x: rx > 0 ? c.x - (dx * side) / rx : 0.5,
    y: ry > 0 ? c.y - (dy * side) / ry : 0.5,
  });
}

/** Paint the crop into a size×size context. The preview and the saved file both go through this. */
export function drawAvatarCrop(ctx: CanvasRenderingContext2D, s: AvatarSource, crop: AvatarCrop, size: number): void {
  const c = clampAvatarCrop(crop);
  const side = Math.min(s.width, s.height);
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(s.canvas, (s.width - side) * c.x, (s.height - side) * c.y, side, side, 0, 0, size, size);
}

/** Crop → AVATAR_SIZE_PX square → WebP (JPEG where WebP encoding is unsupported). */
export async function renderAvatar(source: AvatarSource, crop: AvatarCrop = AVATAR_CROP_CENTER): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = AVATAR_SIZE_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image processing is unavailable in this browser.');
  drawAvatarCrop(ctx, source, crop, AVATAR_SIZE_PX);

  // Browsers without a WebP encoder silently return PNG — detect that and fall back to JPEG
  // (flattened onto a neutral backdrop, since JPEG has no alpha).
  const webp = await toBlob(canvas, 'image/webp', 0.9);
  if (webp && webp.type === 'image/webp') return webp;
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#27272a';
  ctx.fillRect(0, 0, AVATAR_SIZE_PX, AVATAR_SIZE_PX);
  const jpeg = await toBlob(canvas, 'image/jpeg', 0.9);
  if (!jpeg) throw new Error('Could not process that image.');
  return jpeg;
}
