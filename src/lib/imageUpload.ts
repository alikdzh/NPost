import { apiFetch } from './api';
import {
  computeScaledDimensions,
  MAX_POST_DATA_URL_LENGTH,
  POST_IMAGE_COMPRESSION_PASSES,
  validatePostImageInput,
} from './postImageCompressionRules';

export type ProfileMediaKind = 'avatar' | 'cover';

export interface UploadedProfileMedia {
  url: string;
  mimeType: string;
}

export interface CompressedPostImageResult {
  dataUrl: string;
  mimeType: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
}

const ALLOWED_STATIC_IMAGES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ALLOWED_COVER_VIDEOS = new Set(['video/mp4', 'video/webm']);

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode compressed image.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image data.'));
    reader.readAsDataURL(blob);
  });
}

async function compressStaticImageToBlob(
  file: File,
  kind: ProfileMediaKind
): Promise<{ blob: Blob; mimeType: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to read image file.'));
      el.src = objectUrl;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('Invalid image dimensions.');
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas image processing is unavailable.');
    }

    if (kind === 'avatar') {
      const side = Math.min(512, Math.max(128, Math.min(srcW, srcH)));
      const cropSize = Math.min(srcW, srcH);
      const sx = Math.floor((srcW - cropSize) / 2);
      const sy = Math.floor((srcH - cropSize) / 2);
      canvas.width = side;
      canvas.height = side;
      ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, side, side);
    } else {
      const maxW = 1280;
      const maxH = 640;
      const scale = Math.min(1, maxW / srcW, maxH / srcH);
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    }

    const toBlob = (mime: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), mime, 0.88));

    let blob = await toBlob('image/webp');
    let mimeType = 'image/webp';
    if (!blob || blob.type !== 'image/webp') {
      blob = await toBlob('image/jpeg');
      mimeType = 'image/jpeg';
    }
    if (!blob) {
      throw new Error('Failed to process image.');
    }
    return { blob, mimeType };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface UploadedPostMediaResult {
  url: string;
  mimeType: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
  storage: 'blob' | 'db' | 'inline';
}

async function encodePostImageToBlob(file: File): Promise<{
  blob: Blob;
  mimeType: string;
  width: number;
  height: number;
}> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode selected image.'));
      el.src = objectUrl;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('Invalid image dimensions.');
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas image compression is unavailable.');
    }

    const encodePass = (mime: string, quality: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));

    let best: { blob: Blob; mimeType: string; width: number; height: number } | null = null;

    for (const pass of POST_IMAGE_COMPRESSION_PASSES) {
      const { width, height } = computeScaledDimensions(srcW, srcH, pass.maxDimension);
      canvas.width = width;
      canvas.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      let blob = await encodePass('image/webp', pass.quality);
      let mimeType = 'image/webp';
      if (!blob || blob.type !== 'image/webp') {
        blob = await encodePass('image/jpeg', pass.quality);
        mimeType = 'image/jpeg';
      }
      if (!blob) continue;

      best = { blob, mimeType, width, height };
      // Target <= ~620 KB binary so uploads are fast over mobile Telegram WebViews
      if (blob.size <= Math.floor(MAX_POST_DATA_URL_LENGTH * 0.73)) {
        return best;
      }
    }

    if (!best) {
      throw new Error('Failed to compress image.');
    }
    return best;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Automatically compresses static post photos (up to 15 MB) in the browser using
 * WebP/JPEG Canvas encoding so multiple high-res photos fit quickly inside post payloads.
 * Preserves small animated GIFs without stripping frames.
 */
export async function compressPostImageToDataUrl(file: File): Promise<CompressedPostImageResult> {
  const check = validatePostImageInput(file);
  if (!check.ok) {
    throw new Error(check.error);
  }

  if (check.mode === 'PASSTHROUGH_GIF') {
    const dataUrl = await blobToDataUrl(file);
    return {
      dataUrl,
      mimeType: 'image/gif',
      originalBytes: file.size,
      compressedBytes: file.size,
      width: 0,
      height: 0,
    };
  }

  const encoded = await encodePostImageToBlob(file);
  const dataUrl = await blobToDataUrl(encoded.blob);
  return {
    dataUrl,
    mimeType: encoded.mimeType,
    originalBytes: file.size,
    compressedBytes: encoded.blob.size,
    width: encoded.width,
    height: encoded.height,
  };
}

/**
 * Compresses post media in browser (WebP with JPEG fallback, resized <= 1440px)
 * and uploads binary directly to external object storage / cached /api/v1/media/:id endpoint
 * so posts store short CDN/media URLs instead of Base64 bloat. Falls back to inline data URL
 * only if binary upload is rejected/unavailable.
 */
export async function uploadPostImage(file: File): Promise<UploadedPostMediaResult> {
  const check = validatePostImageInput(file);
  if (!check.ok) {
    throw new Error(check.error);
  }

  let uploadBlob: Blob = file;
  let mimeType = 'image/gif';
  let width = 0;
  let height = 0;

  if (check.mode === 'COMPRESS_STATIC') {
    const encoded = await encodePostImageToBlob(file);
    uploadBlob = encoded.blob;
    mimeType = encoded.mimeType;
    width = encoded.width;
    height = encoded.height;
  }

  try {
    const uploaded = await apiFetch<{
      url: string;
      mimeType: string;
      byteSize: number;
      storage: 'blob' | 'db';
    }>('/api/v1/posts/media-upload', {
      method: 'POST',
      headers: { 'Content-Type': mimeType },
      body: uploadBlob,
    });

    return {
      url: uploaded.url,
      mimeType: uploaded.mimeType || mimeType,
      originalBytes: file.size,
      compressedBytes: uploadBlob.size,
      width,
      height,
      storage: uploaded.storage,
    };
  } catch {
    const dataUrl = await blobToDataUrl(uploadBlob);
    return {
      url: dataUrl,
      mimeType,
      originalBytes: file.size,
      compressedBytes: uploadBlob.size,
      width,
      height,
      storage: 'inline',
    };
  }
}

/**
 * Prepares and uploads profile avatars (JPG/PNG/WebP/GIF) or profile covers
 * (JPG/PNG/WebP/animated GIF/MP4/WebM) directly to binary storage.
 */
export async function uploadProfileMedia(
  file: File,
  kind: ProfileMediaKind
): Promise<UploadedProfileMedia> {
  const mime = (file.type || '').toLowerCase();

  if (ALLOWED_COVER_VIDEOS.has(mime)) {
    if (kind !== 'cover') {
      throw new Error('Videos can only be used for your profile cover.');
    }
    if (file.size > 10 * 1024 * 1024) {
      throw new Error('Cover video must be under 10 MB.');
    }
    return apiFetch<UploadedProfileMedia>(`/api/v1/profiles/me/media-upload?kind=${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': mime },
      body: file,
    });
  }

  if (mime === 'image/gif') {
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('GIF file must be under 5 MB.');
    }
    return apiFetch<UploadedProfileMedia>(`/api/v1/profiles/me/media-upload?kind=${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/gif' },
      body: file,
    });
  }

  if (!ALLOWED_STATIC_IMAGES.has(mime)) {
    throw new Error(
      kind === 'cover'
        ? 'Please choose JPG, PNG, WebP, GIF, MP4, or WebM.'
        : 'Please choose a JPG, PNG, WebP, or GIF image.'
    );
  }

  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Image file is too large (max 15 MB).');
  }

  const { blob, mimeType } = await compressStaticImageToBlob(file, kind);
  return apiFetch<UploadedProfileMedia>(`/api/v1/profiles/me/media-upload?kind=${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': mimeType },
    body: blob,
  });
}
