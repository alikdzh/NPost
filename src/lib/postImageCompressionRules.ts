export const MAX_POST_RAW_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_POST_GIF_BYTES = 1_200_000; // 1.2 MB passthrough for animated GIFs
export const MAX_POST_DATA_URL_LENGTH = 850_000; // ~635 KB binary per image so 4 images fit < 4 MB JSON
export const MAX_POST_TOTAL_MEDIA_CHARS = 3_500_000;
export const MAX_POST_IMAGES_COUNT = 4;

export interface CompressionPass {
  maxDimension: number;
  quality: number;
}

export const POST_IMAGE_COMPRESSION_PASSES: readonly CompressionPass[] = [
  { maxDimension: 1440, quality: 0.86 },
  { maxDimension: 1200, quality: 0.78 },
  { maxDimension: 1024, quality: 0.7 },
  { maxDimension: 800, quality: 0.62 },
];

export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number
): { width: number; height: number } {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
    return { width: 1, height: 1 };
  }
  const largest = Math.max(srcWidth, srcHeight);
  if (largest <= maxDimension) {
    return { width: Math.round(srcWidth), height: Math.round(srcHeight) };
  }
  const scale = maxDimension / largest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

export function validatePostImageInput(file: {
  type: string;
  size: number;
}): { ok: true; mode: 'PASSTHROUGH_GIF' | 'COMPRESS_STATIC' } | { ok: false; error: string } {
  const mime = (file.type || '').trim().toLowerCase();
  if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
    return { ok: false, error: 'Only JPG, PNG, WebP, or GIF image files are supported.' };
  }
  if (file.size <= 0) {
    return { ok: false, error: 'Selected image file is empty.' };
  }
  if (mime === 'image/gif') {
    if (file.size > MAX_POST_GIF_BYTES) {
      return { ok: false, error: 'Animated GIF must be under 1.2 MB.' };
    }
    return { ok: true, mode: 'PASSTHROUGH_GIF' };
  }
  if (file.size > MAX_POST_RAW_IMAGE_BYTES) {
    return { ok: false, error: 'Image file is too large (max 15 MB).' };
  }
  return { ok: true, mode: 'COMPRESS_STATIC' };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function canFitPostMediaBudget(existingUrls: string[], newUrl: string): boolean {
  if (existingUrls.length >= MAX_POST_IMAGES_COUNT) return false;
  const total = existingUrls.reduce((sum, u) => sum + u.length, 0) + newUrl.length;
  return total <= MAX_POST_TOTAL_MEDIA_CHARS;
}
