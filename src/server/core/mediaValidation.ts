export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
export type AllowedVideoMime = 'video/mp4' | 'video/webm';
export type AllowedMediaMime = AllowedImageMime | AllowedVideoMime;

export type ParsedImageResult =
  | { ok: true; mimeType: AllowedImageMime; buffer: Buffer }
  | { ok: false; error: string };

export type ParsedMediaResult =
  | { ok: true; mimeType: AllowedMediaMime; buffer: Buffer }
  | { ok: false; error: string };

const DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;
const INTERNAL_MEDIA_RE = /^\/api\/v1\/media\/med_[A-Za-z0-9_-]{6,48}$/;

export function detectMagicMediaMime(buf: Buffer): AllowedMediaMime | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // GIF: GIF87a / GIF89a
  const header6 = buf.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return 'image/gif';
  }

  // WEBP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // MP4: ISO Base Media File Format ([4..7] === 'ftyp')
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'video/mp4';
  }

  // WebM: EBML header 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'video/webm';
  }

  return null;
}

/**
 * Validates raw uploaded image or cover video buffers using strict MIME allowlisting
 * and binary magic-byte verification. Videos (MP4/WebM) are permitted only for profile covers.
 */
export function parseAndValidateMediaBuffer(
  buffer: Buffer,
  declaredMimeRaw: string,
  kind: 'avatar' | 'cover' | 'post'
): ParsedMediaResult {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'Uploaded media is empty.' };
  }

  const normalized = declaredMimeRaw.split(';')[0].trim().toLowerCase();
  const declaredMime = normalized === 'image/jpg' ? 'image/jpeg' : normalized;

  const detectedMime = detectMagicMediaMime(buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    return { ok: false, error: 'File signature does not match declared media type.' };
  }

  const isVideo = detectedMime === 'video/mp4' || detectedMime === 'video/webm';
  if (kind !== 'cover' && isVideo) {
    return { ok: false, error: 'Videos are supported for profile covers only.' };
  }

  const maxBytes =
    isVideo
      ? 10 * 1024 * 1024
      : detectedMime === 'image/gif'
        ? 5 * 1024 * 1024
        : 2 * 1024 * 1024;

  if (buffer.length > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `Media exceeds maximum allowed size (${mb} MB).` };
  }

  return { ok: true, mimeType: detectedMime, buffer };
}

/**
 * Validates and decodes an uploaded base64 image data URL using strict MIME allowlisting
 * and binary magic-byte verification (never trusting SVG or unverified MIME headers).
 */
export function parseAndValidateImageDataUrl(
  dataUrl: string,
  maxBytes: number = 5 * 1024 * 1024
): ParsedImageResult {
  if (typeof dataUrl !== 'string') {
    return { ok: false, error: 'Image payload must be a string.' };
  }

  const trimmed = dataUrl.trim();
  const match = DATA_URL_RE.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Unsupported image format. Please use JPG, PNG, WebP, or GIF.' };
  }

  const declaredRaw = match[1].toLowerCase();
  const declaredMime: AllowedImageMime =
    declaredRaw === 'image/jpg' ? 'image/jpeg' : (declaredRaw as AllowedImageMime);

  const base64Body = match[2];
  const approxBytes = Math.floor((base64Body.length * 3) / 4);
  if (approxBytes > maxBytes + 64) {
    return { ok: false, error: 'Image exceeds maximum allowed size.' };
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return { ok: false, error: 'Image size is empty or exceeds limit.' };
  }

  const detectedMime = detectMagicMediaMime(buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    return { ok: false, error: 'Image file signature does not match declared image type.' };
  }

  return { ok: true, mimeType: declaredMime, buffer };
}

/**
 * Validates profile avatar/cover URLs before storing them in the database.
 */
export function isAllowedProfileMediaUrl(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return false;

  if (INTERNAL_MEDIA_RE.test(trimmed)) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 't.me' ||
      host.endsWith('.t.me') ||
      host === 'telegram.org' ||
      host.endsWith('.telegram.org') ||
      host.endsWith('.telegram-cdn.org') ||
      host.endsWith('.cdn-telegram.org') ||
      host.endsWith('.telesco.pe')
    );
  } catch {
    return false;
  }
}

/**
 * Computes which avatar_url should be stored when a Telegram user logs in.
 * Preserves any custom uploaded avatar, while keeping default Telegram photos synced.
 */
export function resolveTelegramLoginAvatarUpdate(params: {
  existingAvatarUrl: string | null;
  existingTelegramPhotoUrl: string | null;
  incomingTelegramPhotoUrl: string | null;
}): { nextTelegramPhotoUrl: string | null; nextAvatarUrl: string | null } {
  const nextTelegramPhotoUrl = params.incomingTelegramPhotoUrl ?? params.existingTelegramPhotoUrl ?? null;

  const hasCustomAvatar =
    Boolean(params.existingAvatarUrl) &&
    params.existingAvatarUrl !== params.existingTelegramPhotoUrl;

  if (hasCustomAvatar) {
    return {
      nextTelegramPhotoUrl,
      nextAvatarUrl: params.existingAvatarUrl,
    };
  }

  return {
    nextTelegramPhotoUrl,
    nextAvatarUrl: nextTelegramPhotoUrl,
  };
}
