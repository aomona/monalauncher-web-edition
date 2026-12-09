export type GraphicsBackendPreference = 'auto' | 'webgpu' | 'webgl2';
export type ResolvedGraphicsBackend = 'webgpu' | 'webgl2';

const STORAGE_KEY = 'mineweb:graphicsBackend';

export function parseGraphicsBackend(raw: string | null | undefined): GraphicsBackendPreference {
  if (raw === 'webgpu' || raw === 'webgl2' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function getStoredGraphicsBackend(): GraphicsBackendPreference {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return parseGraphicsBackend(window.localStorage.getItem(STORAGE_KEY));
    }
  } catch {
    // Ignore storage access failures in restricted contexts.
  }
  return 'auto';
}

export function setStoredGraphicsBackend(pref: GraphicsBackendPreference): void {
  const normalized = parseGraphicsBackend(pref);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write failures in restricted contexts.
  }
}

export function isWebGpuSupported(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu);
}
