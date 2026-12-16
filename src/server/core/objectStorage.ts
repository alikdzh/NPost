import crypto from 'node:crypto';
import { getCollections, toStorageBinary } from '../db/database';

export interface StoredMediaResult {
  id: string;
  url: string;
  mimeType: string;
  byteSize: number;
  storage: 'vercel-blob' | 'database';
}

function resolveBlobToken(): string {
  return (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
}

function extensionForMime(mimeType: string): string {
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/gif') return 'gif';
  if (mimeType === 'video/mp4') return 'mp4';
  if (mimeType === 'video/webm') return 'webm';
  return 'jpg';
}

/**
 * Stores binary media into external Vercel Blob / CDN object storage when
 * BLOB_READ_WRITE_TOKEN is configured, transparently falling back to
 * MongoDB media_assets + cached `/api/v1/media/:id` delivery otherwise.
 */
export async function storeMediaObject(params: {
  userId: string;
  kind: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<StoredMediaResult> {
  const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const token = resolveBlobToken();

  if (token) {
    try {
      const ext = extensionForMime(params.mimeType);
      const pathname = `npost/${params.kind}/${mediaId}.${ext}`;
      const res = await fetch(`https://blob.vercel-storage.com/${pathname}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': params.mimeType,
          'x-content-type': params.mimeType,
          'x-cache-control-max-age': '31536000',
        },
        body: new Uint8Array(params.buffer),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const json = (await res.json()) as { url?: string };
        if (json.url && /^https:\/\//i.test(json.url)) {
          return {
            id: mediaId,
            url: json.url,
            mimeType: params.mimeType,
            byteSize: params.buffer.length,
            storage: 'vercel-blob',
          };
        }
      }
    } catch {
      // Fallback safely to internal media_assets collection on transient external storage failures
    }
  }

  const db = await getCollections();
  await db.media_assets.insertOne({
    _id: mediaId,
    userId: params.userId,
    kind: params.kind,
    mimeType: params.mimeType,
    data: toStorageBinary(params.buffer),
    byteSize: params.buffer.length,
    createdAt: new Date().toISOString(),
  });

  return {
    id: mediaId,
    url: `/api/v1/media/${mediaId}`,
    mimeType: params.mimeType,
    byteSize: params.buffer.length,
    storage: 'database',
  };
}
