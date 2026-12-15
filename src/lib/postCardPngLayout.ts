import type { PostDTO } from '../shared/types';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function formatCardExportTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const month = MONTH_NAMES[d.getMonth()] ?? 'January';
  const yyyy = d.getFullYear();
  return `${hh}:${mm} · ${dd} ${month} ${yyyy}`;
}

export function formatRelativeShortTime(iso: string, nowMs = Date.now()): string {
  const targetMs = new Date(iso).getTime();
  if (!Number.isFinite(targetMs)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - targetMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} Min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} Hr ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  const d = new Date(targetMs);
  const dd = String(d.getDate()).padStart(2, '0');
  const mon = (MONTH_NAMES[d.getMonth()] ?? 'Jan').slice(0, 3);
  return `${dd} ${mon} ${d.getFullYear()}`;
}

export function wrapTextLines(
  text: string,
  maxWidth: number,
  measureWidth: (str: string) => number,
  maxLines?: number
): string[] {
  const rawParagraphs = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const paragraph of rawParagraphs) {
    if (paragraph.trim() === '') {
      if (lines.length > 0 && lines[lines.length - 1] !== '') {
        lines.push('');
      }
      continue;
    }

    const words = paragraph.split(/\s+/).filter(Boolean);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (measureWidth(candidate) <= maxWidth) {
        currentLine = candidate;
      } else if (currentLine) {
        lines.push(currentLine);
        if (measureWidth(word) <= maxWidth) {
          currentLine = word;
        } else {
          // Break ultra-long unbroken word/URL by character
          let chunk = '';
          for (const ch of word) {
            if (measureWidth(chunk + ch) <= maxWidth) {
              chunk += ch;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          currentLine = chunk;
        }
      } else {
        // Single long word on an empty line
        let chunk = '';
        for (const ch of word) {
          if (measureWidth(chunk + ch) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        currentLine = chunk;
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  if (maxLines && maxLines > 0 && lines.length > maxLines) {
    const clipped = lines.slice(0, maxLines);
    let last = clipped[maxLines - 1];
    while (last.length > 1 && measureWidth(`${last}...`) > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    clipped[maxLines - 1] = `${last}...`;
    return clipped;
  }

  return lines;
}

export interface CardMediaPartition {
  hasHighlightCard: boolean;
  primaryImages: string[];
  sideThumbnails: string[];
  overflowCount: number;
}

export function partitionCardMedia(mediaUrls: string[]): CardMediaPartition {
  const valid = (mediaUrls ?? []).filter((u) => typeof u === 'string' && u.trim().length > 0);
  const hasHighlightCard = valid.some((u) => u.startsWith('card://'));
  const images = valid.filter((u) => !u.startsWith('card://'));

  if (images.length <= 2) {
    return {
      hasHighlightCard,
      primaryImages: images,
      sideThumbnails: [],
      overflowCount: 0,
    };
  }

  const primaryImages = images.slice(0, 2);
  const rest = images.slice(2);
  const sideThumbnails = rest.slice(0, 3);
  const overflowCount = Math.max(0, rest.length - 3);

  return {
    hasHighlightCard,
    primaryImages,
    sideThumbnails,
    overflowCount,
  };
}

export function buildPostPngFilename(
  post: Pick<PostDTO, 'id' | 'isAnonymous'> & { author: Pick<PostDTO['author'], 'id' | 'username'> }
): string {
  const isAnon = Boolean(post.isAnonymous || post.author.id === 'anonymous');
  const rawHandle = isAnon ? 'anonymous' : post.author.username || 'npost';
  const safeHandle = rawHandle.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'npost';
  const safeId = String(post.id || 'card').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18);
  return `npost-${safeHandle}-${safeId}.png`;
}
