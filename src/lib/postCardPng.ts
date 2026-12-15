import type { PostDTO } from '../shared/types';
import {
  buildPostPngFilename,
  formatCardExportTimestamp,
  formatRelativeShortTime,
  partitionCardMedia,
  wrapTextLines,
} from './postCardPngLayout';

export interface PostPngExportOptions {
  includeStats?: boolean;
  scale?: number;
}

export interface PostPngExportResult {
  blob: Blob;
  dataUrl: string;
  filename: string;
  width: number;
  height: number;
}

const CARD_WIDTH = 640;
const OUTER_PAD = 4;
const INNER_PAD_X = 28;
const INNER_PAD_TOP = 28;
const INNER_PAD_BOTTOM = 18;
const CARD_RADIUS = 28;
const CONTENT_WIDTH = CARD_WIDTH - INNER_PAD_X * 2;
const FONT_DISPLAY =
  "'Plus Jakarta Sans', 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const FONT_BODY =
  "'DM Sans', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  radius: number
) {
  const sw = img.naturalWidth || img.width || dw;
  const sh = img.naturalHeight || img.height || dh;
  if (!sw || !sh) return;

  const targetRatio = dw / dh;
  const sourceRatio = sw / sh;
  let sx = 0;
  let sy = 0;
  let cropW = sw;
  let cropH = sh;

  if (sourceRatio > targetRatio) {
    cropW = sh * targetRatio;
    sx = (sw - cropW) / 2;
  } else {
    cropH = sw / targetRatio;
    sy = (sh - cropH) / 2;
  }

  ctx.save();
  drawRoundedRectPath(ctx, dx, dy, dw, dh, radius);
  ctx.clip();
  ctx.drawImage(img, sx, sy, cropW, cropH, dx, dy, dw, dh);
  ctx.restore();
}

async function loadImageSafe(url: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!url || typeof url !== 'string' || url.startsWith('card://')) return null;

  const tryLoad = (src: string, useCors: boolean) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      if (useCors) img.crossOrigin = 'anonymous';
      const timer = window.setTimeout(() => resolve(null), 4000);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = src;
    });

  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('/')) {
    return tryLoad(url, false);
  }

  // Try fetch with CORS first to guarantee an untainted canvas
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(url, { mode: 'cors', signal: controller.signal });
    window.clearTimeout(timer);
    if (resp.ok) {
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const img = await tryLoad(objUrl, false);
      URL.revokeObjectURL(objUrl);
      if (img) return img;
    }
  } catch {
    // Fallback below
  }

  return tryLoad(url, true);
}

function drawAvatarCircle(
  ctx: CanvasRenderingContext2D,
  params: {
    cx: number;
    cy: number;
    size: number;
    avatarUrl?: string | null;
    loadedImage?: HTMLImageElement | null;
    avatarColor: string;
    initials: string;
    isAnonymous?: boolean;
  }
) {
  const { cx, cy, size, loadedImage, avatarColor, initials, isAnonymous } = params;
  const r = size / 2;
  const x = cx - r;
  const y = cy - r;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();

  if (loadedImage && !isAnonymous) {
    drawCoverImage(ctx, loadedImage, x, y, size, size, r);
  } else {
    ctx.fillStyle = isAnonymous ? '#7C3AED' : avatarColor || '#B14AFF';
    ctx.fillRect(x, y, size, size);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.round(size * 0.42)}px ${FONT_DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = isAnonymous ? '?' : (initials || '?').slice(0, 2).toUpperCase();
    ctx.fillText(label, cx, cy + 1);
  }
  ctx.restore();
}

function drawLucideVector(
  ctx: CanvasRenderingContext2D,
  paths: string[],
  x: number,
  y: number,
  size: number,
  color: string,
  lineWidth = 1.75,
  fill = false
) {
  ctx.save();
  ctx.translate(x, y);
  const scale = size / 24;
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth / scale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const d of paths) {
    const p = new Path2D(d);
    if (fill) ctx.fill(p);
    ctx.stroke(p);
  }
  ctx.restore();
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

export async function renderPostCardToPng(
  post: PostDTO,
  options: PostPngExportOptions = {}
): Promise<PostPngExportResult> {
  const includeStats = Boolean(options.includeStats);
  const dpr = options.scale ?? 2;

  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise((resolve) => window.setTimeout(resolve, 400)),
    ]);
  }

  const isAnon = Boolean(post.isAnonymous || post.author.id === 'anonymous');
  const isQuotedAnon = Boolean(post.quotedPost && post.quotedPost.author.id === 'anonymous');
  const mediaPart = partitionCardMedia(post.mediaUrls);

  const [authorAvatarImg, quotedAvatarImg, primaryImgs, sideThumbImgs] = await Promise.all([
    isAnon ? Promise.resolve(null) : loadImageSafe(post.author.avatarUrl),
    post.quotedPost && !isQuotedAnon
      ? loadImageSafe(post.quotedPost.author.avatarUrl)
      : Promise.resolve(null),
    Promise.all(mediaPart.primaryImages.map((u) => loadImageSafe(u))),
    Promise.all(mediaPart.sideThumbnails.map((u) => loadImageSafe(u))),
  ]);

  // Measure pass using a scratch canvas
  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) {
    throw new Error('Canvas 2D context is not available in this browser.');
  }

  mCtx.font = `400 17px ${FONT_BODY}`;
  const bodyLines = wrapTextLines(post.content, CONTENT_WIDTH, (s) => mCtx.measureText(s).width);
  const extraTags = post.hashtags.filter(
    (tag) => !post.content.toLowerCase().includes(tag.toLowerCase())
  );
  const tagLineText = extraTags.join('  ');
  const tagLines = tagLineText
    ? wrapTextLines(tagLineText, CONTENT_WIDTH, (s) => mCtx.measureText(s).width)
    : [];

  let quotedLines: string[] = [];
  const QUOTED_INNER_W = CONTENT_WIDTH - 32;
  if (post.quotedPost) {
    mCtx.font = `400 13.5px ${FONT_BODY}`;
    quotedLines = wrapTextLines(
      post.quotedPost.content,
      QUOTED_INNER_W,
      (s) => mCtx.measureText(s).width,
      5
    );
  }

  // Compute exact dynamic card height
  let yCursor = INNER_PAD_TOP;
  const HEADER_H = 54;
  yCursor += HEADER_H;

  if (bodyLines.length > 0) {
    yCursor += 20 + bodyLines.length * 25;
  }
  if (tagLines.length > 0) {
    yCursor += 8 + tagLines.length * 22;
  }

  const hasAnyMedia =
    mediaPart.hasHighlightCard || mediaPart.primaryImages.length > 0;
  let mediaBlockH = 0;
  if (mediaPart.primaryImages.length === 1) {
    const img = primaryImgs[0];
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const naturalH = Math.round((CONTENT_WIDTH * img.naturalHeight) / img.naturalWidth);
      mediaBlockH = Math.max(180, Math.min(340, naturalH));
    } else {
      mediaBlockH = 240;
    }
  } else if (mediaPart.primaryImages.length >= 2) {
    mediaBlockH = 186;
  }

  if (hasAnyMedia) {
    if (mediaPart.primaryImages.length > 0) {
      yCursor += 16 + mediaBlockH;
    }
    if (mediaPart.hasHighlightCard) {
      yCursor += 14 + 94;
    }
  }

  let quotedBoxH = 0;
  if (post.quotedPost) {
    quotedBoxH = 14 + 24 + 10 + Math.max(1, quotedLines.length) * 20 + 14;
    yCursor += 16 + quotedBoxH;
  }

  const TIMESTAMP_GAP = 18;
  const TIMESTAMP_H = 16;
  const DIVIDER_GAP = 12;
  const FOOTER_H = 44;
  yCursor += TIMESTAMP_GAP + TIMESTAMP_H + DIVIDER_GAP + FOOTER_H + INNER_PAD_BOTTOM;

  const cardHeight = yCursor;
  const canvasWidth = CARD_WIDTH + OUTER_PAD * 2;
  const canvasHeight = cardHeight + OUTER_PAD * 2;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(canvasWidth * dpr);
  canvas.height = Math.round(canvasHeight * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create PNG drawing surface.');
  }
  ctx.scale(dpr, dpr);

  // Card Background & Border (clean transparent corners outside card border)
  ctx.save();
  drawRoundedRectPath(ctx, OUTER_PAD, OUTER_PAD, CARD_WIDTH, cardHeight, CARD_RADIUS);
  ctx.fillStyle = '#141416';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.stroke();
  ctx.restore();

  const leftX = OUTER_PAD + INNER_PAD_X;
  const rightX = OUTER_PAD + CARD_WIDTH - INNER_PAD_X;
  let curY = OUTER_PAD + INNER_PAD_TOP;

  // 1. Header: Avatar + Name + @Handle + Three-Dot Icon
  const avatarSize = 54;
  drawAvatarCircle(ctx, {
    cx: leftX + avatarSize / 2,
    cy: curY + avatarSize / 2,
    size: avatarSize,
    avatarUrl: post.author.avatarUrl,
    loadedImage: authorAvatarImg,
    avatarColor: post.author.avatarColor || '#C86BFF',
    initials: post.author.avatarInitials,
    isAnonymous: isAnon,
  });

  const nameX = leftX + avatarSize + 14;
  const authorName = isAnon ? 'Anonymous' : post.author.displayName;
  const authorHandle = isAnon ? 'Hidden identity' : `@${post.author.username}`;

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 18px ${FONT_DISPLAY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(authorName, nameX, curY + 7);

  if (!isAnon && (post.author.telegramVerified || post.author.isPremium)) {
    const nameWidth = ctx.measureText(authorName).width;
    const badgeX = nameX + nameWidth + 8;
    const badgeY = curY + 10;
    ctx.save();
    ctx.beginPath();
    ctx.arc(badgeX + 7, badgeY + 7, 7, 0, Math.PI * 2);
    ctx.fillStyle = post.author.isPremium ? '#A855F7' : '#38BDF8';
    ctx.fill();
    drawLucideVector(
      ctx,
      ['M20 6 9 17l-5-5'],
      badgeX + 2.5,
      badgeY + 2.5,
      9,
      '#FFFFFF',
      2.4
    );
    ctx.restore();
  }

  ctx.fillStyle = '#8C8C98';
  ctx.font = `400 14px ${FONT_BODY}`;
  ctx.fillText(authorHandle, nameX, curY + 31);

  // Three horizontal dots on top-right matching reference
  const dotsY = curY + 18;
  ctx.fillStyle = '#B8B8C4';
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(rightX - 22 + i * 8, dotsY, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  curY += HEADER_H;

  // 2. Post Body Text
  if (bodyLines.length > 0) {
    curY += 20;
    ctx.fillStyle = '#F3F3F6';
    ctx.font = `400 17px ${FONT_BODY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (const line of bodyLines) {
      if (line.length > 0) {
        ctx.fillText(line, leftX, curY);
      }
      curY += 25;
    }
  }

  if (tagLines.length > 0) {
    curY += 8;
    ctx.fillStyle = '#C084FC';
    ctx.font = `500 14.5px ${FONT_BODY}`;
    for (const line of tagLines) {
      ctx.fillText(line, leftX, curY);
      curY += 22;
    }
  }

  // 3. Media Section
  if (mediaPart.primaryImages.length > 0) {
    curY += 16;
    const thumbRailW = mediaPart.sideThumbnails.length > 0 ? 50 : 0;
    const thumbRailGap = mediaPart.sideThumbnails.length > 0 ? 10 : 0;
    const mainMediaW = CONTENT_WIDTH - thumbRailW - thumbRailGap;

    if (mediaPart.primaryImages.length === 1) {
      const img = primaryImgs[0];
      if (img) {
        drawCoverImage(ctx, img, leftX, curY, CONTENT_WIDTH, mediaBlockH, 16);
      } else {
        ctx.save();
        drawRoundedRectPath(ctx, leftX, curY, CONTENT_WIDTH, mediaBlockH, 16);
        ctx.fillStyle = '#1D1A2B';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.1)';
        ctx.stroke();
        ctx.fillStyle = '#8C8C98';
        ctx.font = `500 13px ${FONT_BODY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Attached media', leftX + CONTENT_WIDTH / 2, curY + mediaBlockH / 2);
        ctx.restore();
      }
    } else {
      const colGap = 10;
      const singleW = Math.floor((mainMediaW - colGap) / 2);
      for (let i = 0; i < 2; i++) {
        const slotX = leftX + i * (singleW + colGap);
        const img = primaryImgs[i];
        if (img) {
          drawCoverImage(ctx, img, slotX, curY, singleW, mediaBlockH, 14);
        } else {
          ctx.save();
          drawRoundedRectPath(ctx, slotX, curY, singleW, mediaBlockH, 14);
          ctx.fillStyle = '#1D1A2B';
          ctx.fill();
          ctx.restore();
        }
      }

      if (mediaPart.sideThumbnails.length > 0) {
        const thumbX = leftX + mainMediaW + thumbRailGap;
        const thumbCount = mediaPart.sideThumbnails.length;
        const thumbGap = 8;
        const thumbSize = Math.min(
          50,
          Math.floor((mediaBlockH - thumbGap * (thumbCount - 1)) / thumbCount)
        );
        for (let i = 0; i < thumbCount; i++) {
          const ty = curY + i * (thumbSize + thumbGap);
          const tImg = sideThumbImgs[i];
          if (tImg) {
            drawCoverImage(ctx, tImg, thumbX, ty, thumbSize, thumbSize, 10);
          } else {
            ctx.save();
            drawRoundedRectPath(ctx, thumbX, ty, thumbSize, thumbSize, 10);
            ctx.fillStyle = '#242033';
            ctx.fill();
            ctx.restore();
          }

          if (i === thumbCount - 1 && mediaPart.overflowCount > 0) {
            ctx.save();
            drawRoundedRectPath(ctx, thumbX, ty, thumbSize, thumbSize, 10);
            ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
            ctx.fill();
            ctx.fillStyle = '#FFFFFF';
            ctx.font = `600 13px ${FONT_DISPLAY}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`+${mediaPart.overflowCount}`, thumbX + thumbSize / 2, ty + thumbSize / 2);
            ctx.restore();
          }
        }
      }
    }

    curY += mediaBlockH;
  }

  if (mediaPart.hasHighlightCard) {
    curY += 14;
    ctx.save();
    drawRoundedRectPath(ctx, leftX, curY, CONTENT_WIDTH, 94, 16);
    const grad = ctx.createLinearGradient(leftX, curY, leftX + CONTENT_WIDTH, curY + 94);
    grad.addColorStop(0, '#211B32');
    grad.addColorStop(0.55, '#181525');
    grad.addColorStop(1, '#12101C');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#B14AFF';
    ctx.font = `600 12px ${FONT_BODY}`;
    ctx.fillText('Daily Momentum Highlight', leftX + 18, curY + 18);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 16px ${FONT_DISPLAY}`;
    ctx.fillText('Consistency compounds quietly.', leftX + 18, curY + 38);

    ctx.fillStyle = '#A5A0B5';
    ctx.font = `400 12px ${FONT_BODY}`;
    ctx.fillText('Shared via NPost Telegram Mini App', leftX + 18, curY + 64);
    ctx.restore();
    curY += 94;
  }

  // 4. Quoted Post Box
  if (post.quotedPost) {
    curY += 16;
    const qp = post.quotedPost;
    ctx.save();
    drawRoundedRectPath(ctx, leftX, curY, CONTENT_WIDTH, quotedBoxH, 16);
    ctx.fillStyle = '#17171A';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const qPadX = leftX + 16;
    const qTopY = curY + 14;
    const qAvatarSize = 24;

    drawAvatarCircle(ctx, {
      cx: qPadX + qAvatarSize / 2,
      cy: qTopY + qAvatarSize / 2,
      size: qAvatarSize,
      avatarUrl: qp.author.avatarUrl,
      loadedImage: quotedAvatarImg,
      avatarColor: qp.author.avatarColor || '#22C55E',
      initials: qp.author.avatarInitials,
      isAnonymous: isQuotedAnon,
    });

    const qAuthorName = isQuotedAnon ? 'Anonymous' : qp.author.displayName;
    const qHandle = isQuotedAnon ? 'Hidden identity' : `@${qp.author.username}`;
    const qTime = formatRelativeShortTime(qp.createdAt);

    let qTextX = qPadX + qAvatarSize + 10;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const qRowCy = qTopY + qAvatarSize / 2;

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 13.5px ${FONT_DISPLAY}`;
    ctx.fillText(qAuthorName, qTextX, qRowCy);
    qTextX += ctx.measureText(qAuthorName).width + 8;

    ctx.fillStyle = '#8C8C98';
    ctx.font = `400 12px ${FONT_BODY}`;
    const metaLabel = qTime ? `${qHandle}  ·  ${qTime}` : qHandle;
    ctx.fillText(metaLabel, qTextX, qRowCy);

    // Optional right-aligned Repost / Likes counters on quoted card
    if (qp.repostsCount != null || qp.likesCount != null) {
      const qRightX = leftX + CONTENT_WIDTH - 16;
      const likesVal = formatCompactCount(qp.likesCount ?? 0);
      const repostsVal = formatCompactCount(qp.repostsCount ?? 0);

      ctx.textAlign = 'right';
      ctx.font = `400 11.5px ${FONT_BODY}`;
      ctx.fillStyle = '#8C8C98';
      const likesSuffix = ' Likes';
      ctx.fillText(likesSuffix, qRightX, qRowCy);
      let cursorRight = qRightX - ctx.measureText(likesSuffix).width;

      ctx.font = `600 11.5px ${FONT_DISPLAY}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(likesVal, cursorRight, qRowCy);
      cursorRight -= ctx.measureText(likesVal).width + 10;

      ctx.font = `400 11.5px ${FONT_BODY}`;
      ctx.fillStyle = '#8C8C98';
      const repSuffix = ' Repost';
      ctx.fillText(repSuffix, cursorRight, qRowCy);
      cursorRight -= ctx.measureText(repSuffix).width;

      ctx.font = `600 11.5px ${FONT_DISPLAY}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(repostsVal, cursorRight, qRowCy);
    }

    let qBodyY = qTopY + qAvatarSize + 10;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#E5E5EC';
    ctx.font = `400 13.5px ${FONT_BODY}`;
    for (const line of quotedLines) {
      if (line.length > 0) {
        ctx.fillText(line, qPadX, qBodyY);
      }
      qBodyY += 20;
    }

    curY += quotedBoxH;
  }

  // 5. Timestamp Row
  curY += TIMESTAMP_GAP;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#8C8C98';
  ctx.font = `400 12px ${FONT_BODY}`;
  ctx.fillText(formatCardExportTimestamp(post.createdAt), leftX, curY);

  if (includeStats) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#706B80';
    ctx.font = `500 11.5px ${FONT_DISPLAY}`;
    ctx.fillText('NPost', rightX, curY);
  }

  curY += TIMESTAMP_H + DIVIDER_GAP;

  // 6. Hairline Divider
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(leftX, curY, CONTENT_WIDTH, 1);

  // 7. Bottom 4-Icon Row
  const footerCenterY = curY + FOOTER_H / 2 + 2;
  const colW = CONTENT_WIDTH / 4;
  const iconSize = 20;

  const replyPaths = ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'];
  const repostPaths = [
    'm2 9 3-3 3 3',
    'M13 18H7a2 2 0 0 1-2-2V6',
    'm22 15-3 3-3-3',
    'M11 6h6a2 2 0 0 1 2 2v10',
  ];
  const heartPaths = [
    'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
  ];
  const bookmarkPaths = ['m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z'];

  const footerItems: Array<{
    paths: string[];
    count: number;
    color: string;
    filled?: boolean;
  }> = [
    { paths: replyPaths, count: post.commentsCount, color: '#B8B8C4' },
    {
      paths: repostPaths,
      count: post.repostsCount,
      color: includeStats && post.isReposted ? '#B14AFF' : '#B8B8C4',
    },
    {
      paths: heartPaths,
      count: post.likesCount,
      color: includeStats && post.isLiked ? '#FB7185' : '#B8B8C4',
      filled: includeStats && post.isLiked,
    },
    {
      paths: bookmarkPaths,
      count: 0,
      color: includeStats && post.isSaved ? '#B14AFF' : '#B8B8C4',
      filled: includeStats && post.isSaved,
    },
  ];

  footerItems.forEach((item, idx) => {
    const colCx = leftX + colW * idx + colW / 2;
    if (includeStats && idx < 3) {
      const countText = formatCompactCount(item.count);
      ctx.font = `500 13px ${FONT_BODY}`;
      const textW = ctx.measureText(countText).width;
      const totalW = iconSize + 7 + textW;
      const startX = colCx - totalW / 2;
      drawLucideVector(
        ctx,
        item.paths,
        startX,
        footerCenterY - iconSize / 2,
        iconSize,
        item.color,
        1.75,
        Boolean(item.filled)
      );
      ctx.fillStyle = item.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(countText, startX + iconSize + 7, footerCenterY + 0.5);
    } else {
      drawLucideVector(
        ctx,
        item.paths,
        colCx - iconSize / 2,
        footerCenterY - iconSize / 2,
        iconSize,
        item.color,
        1.75,
        Boolean(item.filled)
      );
    }
  });

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Could not encode post card as PNG.'));
    }, 'image/png');
  });

  const dataUrl = canvas.toDataURL('image/png');

  return {
    blob,
    dataUrl,
    filename: buildPostPngFilename(post),
    width: canvas.width,
    height: canvas.height,
  };
}
