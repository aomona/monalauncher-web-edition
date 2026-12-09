export type RenderScaleMode = '1' | '1.5' | 'auto';

const STORAGE_KEY = 'mineweb.renderScale';
const listeners = new Set<(mode: RenderScaleMode) => void>();

export function parseRenderScale(raw: string | null | undefined): RenderScaleMode {
  if (raw === '1' || raw === '1.5' || raw === 'auto') {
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

export function getEffectiveDpr(mode: RenderScaleMode = getStoredRenderScale()): number {
  const rawDpr =
    typeof window !== 'undefined' && window.devicePixelRatio ? Math.max(window.devicePixelRatio, 1) : 1;
  if (mode === '1') {
    return 1;
  }
  if (mode === '1.5') {
    return Math.min(1.5, rawDpr);
  }
  return Math.min(2, rawDpr);
}

export function subscribeRenderScale(cb: (mode: RenderScaleMode) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
