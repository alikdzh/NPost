import zlib from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^(application\/json|application\/javascript|text\/|image\/svg\+xml)/i;

function selectAcceptedEncoding(req: Request): 'br' | 'gzip' | null {
  const raw = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (raw.includes('br')) return 'br';
  if (raw.includes('gzip')) return 'gzip';
  return null;
}

/**
 * Lightweight Express response compression middleware using Node's native zlib.
 * Compresses JSON & text responses >= 1 KB with Brotli or Gzip while skipping
 * binary media streams, partial range responses, and small payloads.
 */
export function responseCompressionMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.method === 'HEAD') {
    next();
    return;
  }

  const encoding = selectAcceptedEncoding(req);
  if (!encoding) {
    next();
    return;
  }

  const originalSend = res.send.bind(res);

  res.send = ((body?: unknown): Response => {
    if (res.headersSent) {
      return originalSend(body);
    }

    if (
      res.statusCode === 204 ||
      res.statusCode === 206 ||
      res.statusCode === 304 ||
      res.getHeader('Content-Encoding')
    ) {
      return originalSend(body);
    }

    const cacheCtrl = String(res.getHeader('Cache-Control') || '');
    if (cacheCtrl.includes('no-transform')) {
      return originalSend(body);
    }

    let buf: Buffer | null = null;
    if (Buffer.isBuffer(body)) {
      buf = body;
    } else if (typeof body === 'string') {
      buf = Buffer.from(body, 'utf8');
    }

    if (!buf || buf.length < MIN_COMPRESS_BYTES) {
      return originalSend(body);
    }

    const contentType = String(res.getHeader('Content-Type') || '');
    if (!COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType)) {
      return originalSend(body);
    }

    try {
      const compressed =
        encoding === 'br'
          ? zlib.brotliCompressSync(buf, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
              },
            })
          : zlib.gzipSync(buf, { level: 6 });

      if (compressed.length >= buf.length) {
        return originalSend(body);
      }

      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      return originalSend(compressed);
    } catch {
      return originalSend(body);
    }
  }) as Response['send'];

  next();
}
