import { apiFetch } from './api';

export type ProfileMediaKind = 'avatar' | 'cover';

export interface UploadedProfileMedia {
  url: string;
  mimeType: string;
}

const ALLOWED_STATIC_IMAGES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ALLOWED_COVER_VIDEOS = new Set(['video/mp4', 'video/webm']);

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
