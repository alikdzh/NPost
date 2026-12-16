/**
 * Lightweight Core Web Vitals & route-performance reporter.
 * Observes LCP, CLS, INP/FID, and TTFB using native PerformanceObserver
 * with zero external bundle dependencies, reporting once after page stabilize.
 */

interface WebVitalsPayload {
  lcpMs?: number;
  inpMs?: number;
  cls?: number;
  ttfbMs?: number;
  loadEventMs?: number;
  route?: string;
}

let started = false;
let reported = false;

export function startClientPerfMonitor(): void {
  if (started || typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return;
  }
  started = true;

  const vitals: WebVitalsPayload = {
    route: window.location.pathname || '/home',
  };

  try {
    const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    const nav = navEntries[0];
    if (nav) {
      vitals.ttfbMs = Math.max(0, Math.round(nav.responseStart - nav.requestStart));
      if (nav.loadEventEnd > 0) {
        vitals.loadEventMs = Math.round(nav.loadEventEnd - nav.startTime);
      }
    }
  } catch {
    // Ignore navigation timing errors
  }

  let lcpObserver: PerformanceObserver | null = null;
  let clsObserver: PerformanceObserver | null = null;
  let inpObserver: PerformanceObserver | null = null;

  try {
    lcpObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) {
        vitals.lcpMs = Math.round(last.startTime);
      }
    });
    lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {
    // Unsupported browser
  }

  try {
    let clsValue = 0;
    clsObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<
        PerformanceEntry & { value?: number; hadRecentInput?: boolean }
      >) {
        if (!entry.hadRecentInput && typeof entry.value === 'number') {
          clsValue += entry.value;
        }
      }
      vitals.cls = Math.round(clsValue * 10000) / 10000;
    });
    clsObserver.observe({ type: 'layout-shift', buffered: true });
  } catch {
    // Unsupported browser
  }

  try {
    let worstInteraction = 0;
    inpObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { duration?: number }>) {
        if (typeof entry.duration === 'number' && entry.duration > worstInteraction) {
          worstInteraction = entry.duration;
        }
      }
      if (worstInteraction > 0) {
        vitals.inpMs = Math.round(worstInteraction);
      }
    });
    inpObserver.observe({ type: 'event', buffered: true } as PerformanceObserverInit);
  } catch {
    // Unsupported browser
  }

  const flush = () => {
    if (reported) return;
    reported = true;
    try {
      const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      const nav = navEntries[0];
      if (nav && nav.loadEventEnd > 0) {
        vitals.loadEventMs = Math.round(nav.loadEventEnd - nav.startTime);
      }
    } catch {
      // Ignore
    }

    lcpObserver?.disconnect();
    clsObserver?.disconnect();
    inpObserver?.disconnect();

    const body = JSON.stringify(vitals);
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([body], { type: 'application/json' });
        navigator.sendBeacon('/api/v1/metrics/vitals', blob);
        return;
      }
    } catch {
      // Fallback to fetch
    }
    fetch('/api/v1/metrics/vitals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => undefined);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      flush();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange, { once: true });
  window.addEventListener('pagehide', flush, { once: true });
  window.setTimeout(flush, 6500);
}
