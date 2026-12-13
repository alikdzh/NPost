import { apiFetch } from './api';

export type ProfileMediaKind = 'avatar' | 'cover';

/**
 * Resizes and compresses a user-selected image file on the client so large mobile
 * camera photos upload quickly while preserving crisp detail.
 */
export async function prepareProfileImageDataUrl(
  file: File,
  kind: ProfileMediaKind
): Promise<string> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('Please choose a JPG, PNG, WebP, or GIF image.');
  }

  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Image file is too large (max 15 MB).');
  }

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

    let dataUrl = canvas.toDataURL('image/webp', 0.88);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadProfileMedia(
  file: File,
  kind: ProfileMediaKind
): Promise<string> {
  const dataUrl = await prepareProfileImageDataUrl(file, kind);
  const res = await apiFetch<{ url: string }>('/api/v1/profiles/me/media', {
    method: 'POST',
    body: JSON.stringify({ kind, dataUrl }),
  });
  return res.url;
}
