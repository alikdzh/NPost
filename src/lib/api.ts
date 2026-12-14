// Client-side API client with in-memory Bearer token (never persisted to localStorage)

let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (
    !headers.has('Content-Type') &&
    options.body &&
    !(options.body instanceof FormData) &&
    !(options.body instanceof Blob)
  ) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }

  if (!res.ok) {
    throw new ApiError(
      String(json.error || json.reason || `Request failed (${res.status})`),
      res.status,
      json
    );
  }
  return json as T;
}

export interface TelegramWebAppInterface {
  initData?: string;
  initDataUnsafe?: { user?: { id?: number; username?: string; first_name?: string } };
  isVersionAtLeast?: (version: string) => boolean;
  ready?: () => void;
  expand?: () => void;
  disableVerticalSwipes?: () => void;
  openInvoice?: (url: string, cb?: (status: string) => void) => void;
  themeParams?: Record<string, string>;
}

export function getTelegramWebApp(): TelegramWebAppInterface | null {
  const w = window as unknown as { Telegram?: { WebApp?: TelegramWebAppInterface } };
  return w.Telegram?.WebApp ?? null;
}

export function getTelegramInitData(): string {
  const direct = getTelegramWebApp()?.initData;
  if (direct && direct.length > 10) return direct;

  try {
    const hash = window.location.hash?.startsWith('#')
      ? window.location.hash.slice(1)
      : window.location.hash || '';
    if (hash) {
      const hashData = new URLSearchParams(hash).get('tgWebAppData');
      if (hashData && hashData.length > 10) return hashData;
    }
    const searchData = new URLSearchParams(window.location.search).get('tgWebAppData');
    if (searchData && searchData.length > 10) return searchData;
  } catch {
    // Ignore URL parsing errors
  }

  return '';
}

