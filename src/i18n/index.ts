export type Locale = 'ja' | 'en';

export const LOCALE_STORAGE_KEY = 'monalauncher.locale.v1';

type LocaleListener = (locale: Locale) => void;

const listeners = new Set<LocaleListener>();

export function parseLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'ja' || norm.startsWith('ja-')) return 'ja';
  if (norm === 'en' || norm.startsWith('en-')) return 'en';
  return null;
}

function detectBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const candidates = Array.isArray(navigator.languages) && navigator.languages.length > 0
    ? navigator.languages
    : [navigator.language];
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.toLowerCase().startsWith('ja')) return 'ja';
    if (cand.toLowerCase().startsWith('en')) return 'en';
  }
  return 'en';
}

function resolveInitialLocale(): Locale {
  if (typeof window !== 'undefined') {
    try {
      const q = new URLSearchParams(window.location.search).get('lang');
      const fromQuery = parseLocale(q);
      if (fromQuery) return fromQuery;
    } catch {
      // Ignore invalid URL
    }
    try {
      const stored = parseLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
      if (stored) return stored;
    } catch {
      // Ignore storage restriction
    }
  }
  return detectBrowserLocale();
}

let currentLocale: Locale = resolveInitialLocale();

function syncDocumentLang(locale: Locale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export function initLocale(): Locale {
  currentLocale = resolveInitialLocale();
  syncDocumentLang(currentLocale);
  return currentLocale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function isEnglish(): boolean {
  return currentLocale === 'en';
}

export function getDateLocale(): string {
  return currentLocale === 'en' ? 'en-US' : 'ja-JP';
}

export function setLocale(next: Locale, opts?: { persist?: boolean }): void {
  const persist = opts?.persist !== false;
  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage restriction
    }
  }
  if (currentLocale === next) {
    syncDocumentLang(next);
    return;
  }
  currentLocale = next;
  syncDocumentLang(next);
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // Ignore listener errors
    }
  }
}

export function toggleLocale(): Locale {
  const next: Locale = currentLocale === 'ja' ? 'en' : 'ja';
  setLocale(next);
  return next;
}

export function onLocaleChange(listener: LocaleListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Inline bilingual text helper (Japanese / English). */
export function L(ja: string, en: string): string {
  return currentLocale === 'en' ? en : ja;
}
