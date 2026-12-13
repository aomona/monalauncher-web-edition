export type RenderScaleMode = '0.75' | '1' | '1.5' | 'auto';

const STORAGE_KEY = 'mineweb.renderScale';
const listeners = new Set<(mode: RenderScaleMode) => void>();

export function parseRenderScale(raw: string | null | undefined): RenderScaleMode {
  if (raw === '0.75' || raw === '1' || raw === '1.5' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function getStoredRenderScale(): RenderScaleMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return parseRenderScale(window.localStorage.getItem(STORAGE_KEY));
    }
  } catch {
    // Ignore storage access failures in restricted contexts.
  }
  return 'auto';
}

export function setRenderScale(mode: RenderScaleMode): void {
  const normalized = parseRenderScale(mode);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write failures in restricted contexts.
  }
  for (const listener of listeners) {
    try {
      listener(normalized);
    } catch {
      // Keep notifying other subscribers.
    }
  }
}

function isCoarseMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      return true;
    }
  } catch {
    // Ignore unsupported matchMedia
  }
  return false;
}

export function getEffectiveDpr(mode: RenderScaleMode = getStoredRenderScale()): number {
  const rawDpr =
    typeof window !== 'undefined' && window.devicePixelRatio ? Math.max(window.devicePixelRatio, 1) : 1;
  if (mode === '0.75') {
    return 0.75;
  }
  if (mode === '1') {
    return 1;
  }
  if (mode === '1.5') {
    return Math.min(1.5, rawDpr);
  }
  // On mobile phones/tablets with high-DPR screens (2.5x–3.5x), cap Auto at 1.0x for smooth FPS & memory headroom.
  if (isCoarseMobileViewport()) {
    return 1;
  }
  return Math.min(2, rawDpr);
}

export function subscribeRenderScale(cb: (mode: RenderScaleMode) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
