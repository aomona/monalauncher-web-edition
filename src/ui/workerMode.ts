export type ExecutionModePreference = 'auto' | 'worker' | 'main';
export type ResolvedExecutionMode = 'worker' | 'main';

const STORAGE_KEY = 'mineweb.executionMode';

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
