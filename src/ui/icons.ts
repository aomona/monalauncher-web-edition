/**
 * Minimal, consistent 1.75px-stroke outline icons (currentColor) and
 * lightweight deterministic pixel-art Minecraft avatar helpers.
 */

const SVG_ATTRS =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

function icon(body: string, size = 16, extraClass = ''): string {
  const cls = extraClass ? ` class="ml-ico ${extraClass}"` : ' class="ml-ico"';
  return `<svg${cls} width="${size}" height="${size}" ${SVG_ATTRS}>${body}</svg>`;
}

/** Minimal geometric isometric cube brand mark */
export function brandMarkSvg(size = 24): string {
  return `<svg class="ml-brand-mark" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 2.5L20.5 7.25V16.75L12 21.5L3.5 16.75V7.25L12 2.5Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
    <path d="M12 12L20.5 7.25M12 12L3.5 7.25M12 12V21.5" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
    <path d="M12 2.5L20.5 7.25L12 12L3.5 7.25L12 2.5Z" fill="currentColor" fill-opacity="0.12"/>
  </svg>`;
}

/** Optically centered Play triangle (+1px right optical shift) */
export const icoPlay = (size = 15): string =>
  `<svg class="ml-ico ml-ico-play" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.5 5.14C7.5 4.28 8.44 3.76 9.17 4.2L19.47 10.56C20.16 10.99 20.16 12.01 19.47 12.44L9.17 18.8C8.44 19.24 7.5 18.72 7.5 17.86V5.14Z"/></svg>`;

export const icoSettings = (size = 16): string =>
  icon(
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
    size,
  );

export const icoSun = (size = 16): string =>
  icon(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    size,
  );

export const icoMoon = (size = 16): string =>
  icon('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>', size);

export const icoMonitor = (size = 16): string =>
  icon('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>', size);

export const icoBookOpen = (size = 16): string =>
  icon(
    '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    size,
  );

export const icoGlobe = (size = 15): string =>
  icon(
    '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    size,
  );

export const icoLogOut = (size = 15): string =>
  icon(
    '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    size,
  );

export const icoFolder = (size = 15): string =>
  icon(
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    size,
  );

export const icoMaximize = (size = 15): string =>
  icon(
    '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
    size,
  );

export const icoMinimize = (size = 15): string =>
  icon(
    '<path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>',
    size,
  );

export const icoTerminal = (size = 15): string =>
  icon('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>', size);

export const icoArrowLeft = (size = 15): string =>
  icon('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>', size);

export const icoCopy = (size = 14): string =>
  icon(
    '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    size,
  );

export const icoCheck = (size = 14): string =>
  icon('<polyline points="20 6 9 17 4 12"/>', size);

export const icoX = (size = 16): string =>
  icon('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', size);

export const icoSparkles = (size = 15): string =>
  icon(
    '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
    size,
  );

export const icoBox = (size = 15): string =>
  icon(
    '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
    size,
  );

export const icoServer = (size = 13): string =>
  icon(
    '<rect x="2" y="2" width="20" height="8" rx="2" ry="2"/><rect x="2" y="14" width="20" height="8" rx="2" ry="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/>',
    size,
  );

export const icoCpu = (size = 13): string =>
  icon(
    '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3m6-3v3M9 20v3m6-3v3M20 9h3m-3 5h3M1 9h3m-3 5h3"/>',
    size,
  );

export const icoSliders = (size = 13): string =>
  icon(
    '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
    size,
  );

export const icoGamepad = (size = 15): string =>
  icon(
    '<rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4"/><circle cx="15.5" cy="11" r="0.75" fill="currentColor"/><circle cx="18" cy="13" r="0.75" fill="currentColor"/>',
    size,
  );

export const icoKeyboard = (size = 15): string =>
  icon(
    '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M7 15h10"/>',
    size,
  );

export const icoMoreHorizontal = (size = 15): string =>
  icon(
    '<circle cx="5" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="19" cy="12" r="1.25" fill="currentColor"/>',
    size,
  );

export const icoChevronLeft = (size = 14): string =>
  icon('<polyline points="15 18 9 12 15 6"/>', size);

export const icoChevronRight = (size = 14): string =>
  icon('<polyline points="9 18 15 12 9 6"/>', size);

export const icoCornerDownLeft = (size = 14): string =>
  icon('<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>', size);

export const icoDelete = (size = 14): string =>
  icon(
    '<path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/>',
    size,
  );

export const icoPackage = (size = 15): string =>
  icon(
    '<path d="M16.5 9.4 7.55 4.24"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" y1="22" x2="12" y2="12"/>',
    size,
  );

export const icoSearch = (size = 15): string =>
  icon('<circle cx="11" cy="11" r="7.5"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>', size);

export const icoDownload = (size = 15): string =>
  icon(
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    size,
  );

export const icoUpload = (size = 15): string =>
  icon(
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    size,
  );

export const icoTrash = (size = 14): string =>
  icon(
    '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    size,
  );

export const icoRefresh = (size = 14): string =>
  icon(
    '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
    size,
  );

export const icoExternalLink = (size = 13): string =>
  icon(
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    size,
  );

export const icoAlertTriangle = (size = 14): string =>
  icon(
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    size,
  );

export const icoCompass = (size = 15): string =>
  icon(
    '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
    size,
  );

/**
 * Generates an inline data-URI 8x8 pixel-art Steve/Alex-inspired monochrome/muted head
 * deterministically from a seed string so offline/demo/fallback avatars always look crisp.
 */
export function buildPixelAvatarDataUri(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const palettes = [
    ['#d4d4d4', '#a3a3a3', '#525252', '#262626'],
    ['#c7d2fe', '#818cf8', '#4338ca', '#1e1b4b'],
    ['#bbf7d0', '#4ade80', '#15803d', '#14532d'],
    ['#fde68a', '#f59e0b', '#b45309', '#451a03'],
    ['#e5e5e5', '#737373', '#404040', '#171717'],
  ];
  const pal = palettes[Math.abs(h) % palettes.length];
  const hair = pal[2];
  const hairDark = pal[3];
  const skin = pal[0];
  const accent = pal[1];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges">
    <rect width="8" height="8" fill="${skin}"/>
    <rect width="8" height="2" fill="${hair}"/>
    <rect x="0" y="2" width="1" height="2" fill="${hairDark}"/>
    <rect x="7" y="2" width="1" height="2" fill="${hairDark}"/>
    <rect x="1" y="4" width="2" height="1" fill="${hairDark}"/>
    <rect x="5" y="4" width="2" height="1" fill="${hairDark}"/>
    <rect x="2" y="4" width="1" height="1" fill="#ffffff"/>
    <rect x="5" y="4" width="1" height="1" fill="#ffffff"/>
    <rect x="3" y="5" width="2" height="1" fill="${accent}"/>
    <rect x="2" y="6" width="4" height="1" fill="${hair}"/>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
