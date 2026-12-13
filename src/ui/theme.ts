export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'monalauncher.theme';

let initialized = false;
let mediaQuery: MediaQueryList | null = null;
let themeColorOverride: string | null = null;

function syncThemeColorMeta(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const color = themeColorOverride ?? (resolved === 'dark' ? '#000000' : '#ffffff');
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length === 0) {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = color;
    document.head?.appendChild(meta);
    return;
  }
  for (const meta of metas) {
    meta.content = color;
  }
}

export function setThemeColorOverride(color: string | null): void {
  themeColorOverride = color;
  syncThemeColorMeta(resolveTheme(getStoredThemePreference()));
}

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === 'light' || raw === 'dark') {
    return raw;
  }
  return 'system';
}

export function getStoredThemePreference(): ThemePreference {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
    }
  } catch {
    // Ignore storage read errors
  }
  return 'system';
}

export function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') {
    return pref;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    syncThemeColorMeta(resolved);
  }
  return resolved;
}

export function setStoredThemePreference(pref: ThemePreference): ResolvedTheme {
  const normalized = parseThemePreference(pref);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write errors
  }
  return applyTheme(normalized);
}

export function initTheme(): ThemePreference {
  const pref = getStoredThemePreference();
  applyTheme(pref);

  if (!initialized && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    initialized = true;
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener('change', () => {
      if (getStoredThemePreference() === 'system') {
        applyTheme('system');
      }
    });
  }

  return pref;
}
