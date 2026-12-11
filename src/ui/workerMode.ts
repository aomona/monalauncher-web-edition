export type ExecutionModePreference = 'auto' | 'worker' | 'main';
export type ResolvedExecutionMode = 'worker' | 'main';

const STORAGE_KEY = 'mineweb.executionMode';
const DUAL_JVM_STORAGE_KEY = 'mineweb.dualJvm';

export function parseExecutionMode(raw: string | null | undefined): ExecutionModePreference {
  const val = raw?.trim().toLowerCase();
  if (val === 'worker' || val === 'main') {
    return val;
  }
  return 'auto';
}

export function getStoredExecutionMode(): ExecutionModePreference {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return parseExecutionMode(window.localStorage.getItem(STORAGE_KEY));
    }
  } catch {
    // Ignore storage access errors in private browsing or Workers.
  }
  return 'auto';
}

export function setStoredExecutionMode(mode: ExecutionModePreference): void {
  const normalized = parseExecutionMode(mode);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage access errors in private browsing or Workers.
  }
}

export function isGameWorkerSupported(): boolean {
  return (
    typeof Worker !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
  );
}

/**
 * Dual-JVM Local Server requires Dedicated Workers, OffscreenCanvas, MessageChannel,
 * Cross-Origin Isolation, and SharedArrayBuffer for zero-copy SAB loopback transport.
 */
export function isDualJvmSupported(): boolean {
  const g = globalThis as unknown as { crossOriginIsolated?: boolean };
  return (
    isGameWorkerSupported() &&
    typeof SharedArrayBuffer !== 'undefined' &&
    typeof MessageChannel !== 'undefined' &&
    Boolean(g.crossOriginIsolated)
  );
}

export function parseDualJvmEnabled(raw: string | null | undefined): boolean {
  const val = raw?.trim().toLowerCase();
  return val === '1' || val === 'true' || val === 'on' || val === 'yes';
}

export function getStoredDualJvmEnabled(): boolean {
  if (!isDualJvmSupported()) return false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return parseDualJvmEnabled(window.localStorage.getItem(DUAL_JVM_STORAGE_KEY));
    }
  } catch {
    // Ignore storage access errors in private browsing or Workers.
  }
  return false;
}

export function setStoredDualJvmEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DUAL_JVM_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage access errors in private browsing or Workers.
  }
}
