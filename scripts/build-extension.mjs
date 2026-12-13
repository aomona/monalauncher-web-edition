import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const EXT_DIR = path.join(ROOT_DIR, 'extension');
const ICONS_DIR = path.join(EXT_DIR, 'icons');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const STORE_ASSETS_DIR = path.join(ROOT_DIR, 'store-assets');

// CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type 0
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distPointToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const b = c1 / c2;
  const projX = ax + b * vx;
  const projY = ay + b * vy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Generates a monochrome rounded-square icon with crisp geometric "M" monogram.
 * When outerPadPx is specified (e.g. 16 for Chrome Web Store 128x128 icon), centers a smaller square with transparent padding.
 */
function renderMonogramIcon(size, outerPadPx = null) {
  const rgba = Buffer.alloc(size * size * 4);
  const margin = outerPadPx ?? size * 0.06;
  const contentSize = outerPadPx !== null ? size - outerPadPx * 2 : size;
  const radius = contentSize * 0.22;
  const halfInner = size * 0.5 - margin - radius;
  const cx = size * 0.5;
  const cy = size * 0.5;

  // M stroke segments normalized in [0, 1]
  const strokeHalf = 0.075;
  const segments = [
    [0.27, 0.72, 0.27, 0.28],
    [0.27, 0.28, 0.50, 0.54],
    [0.50, 0.54, 0.73, 0.28],
    [0.73, 0.28, 0.73, 0.72],
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Signed distance to rounded rect
      const dx = Math.max(Math.abs(px - cx) - halfInner, 0);
      const dy = Math.max(Math.abs(py - cy) - halfInner, 0);
      const bgDist = Math.hypot(dx, dy) - radius;

      const idx = (y * size + x) * 4;
      if (bgDist > 0.75) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      const bgAlpha = Math.max(0, Math.min(1, 0.75 - bgDist));

      const nx = outerPadPx !== null ? (px - outerPadPx) / contentSize : px / size;
      const ny = outerPadPx !== null ? (py - outerPadPx) / contentSize : py / size;
      let minSeg = Infinity;
      for (const [ax, ay, bx, by] of segments) {
        minSeg = Math.min(minSeg, distPointToSegment(nx, ny, ax, ay, bx, by));
      }

      const aaWidth = 1.0 / contentSize;
      const fgMix = Math.max(0, Math.min(1, (strokeHalf + aaWidth * 0.5 - minSeg) / aaWidth));

      // Border highlight on outer 1px
      const borderMix = bgDist > -1.25 && bgDist <= 0.75 ? 0.15 : 0;
      const lum = Math.round(fgMix * 255 + (1 - fgMix) * (borderMix * 255));

      rgba[idx] = lum;
      rgba[idx + 1] = lum;
      rgba[idx + 2] = lum;
      rgba[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  return encodePng(size, size, rgba);
}

/**
 * Minimal zero-dependency ZIP archive writer (Deflate + Store).
 */
function buildZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf);
    const deflated = zlib.deflateRawSync(dataBuf, { level: 9 });
    const useDeflate = deflated.length < dataBuf.length;
    const compBuf = useDeflate ? deflated : dataBuf;
    const method = useDeflate ? 8 : 0;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // time
    localHeader.writeUInt16LE(0x5421, 12); // fixed reproducible date (2022-01-01)
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, compBuf);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const LOCAL_HOST_PATTERN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$)/i;
const LOCAL_DOMAIN_SET = new Set(['localhost', '127.0.0.1']);

function buildProductionFiles(manifest, rules, backgroundRaw) {
  const prodManifest = {
    ...manifest,
    host_permissions: Array.isArray(manifest.host_permissions)
      ? manifest.host_permissions.filter((p) => !LOCAL_HOST_PATTERN.test(p))
      : undefined,
    content_scripts: Array.isArray(manifest.content_scripts)
      ? manifest.content_scripts.map((cs) => ({
          ...cs,
          matches: Array.isArray(cs.matches)
            ? cs.matches.filter((m) => !LOCAL_HOST_PATTERN.test(m))
            : cs.matches,
        }))
      : undefined,
  };

  const prodRules = rules.map((rule) => {
    if (!rule?.condition?.initiatorDomains) return rule;
    return {
      ...rule,
      condition: {
        ...rule.condition,
        initiatorDomains: rule.condition.initiatorDomains.filter((d) => !LOCAL_DOMAIN_SET.has(d)),
      },
    };
  });

  const prodBackground = backgroundRaw.replace(/^\s*'(?:localhost|127\.0\.0\.1)',?\r?\n/gm, '');

  const prodManifestRaw = `${JSON.stringify(prodManifest, null, 2)}\n`;
  const prodRulesRaw = `${JSON.stringify(prodRules, null, 2)}\n`;
  if (
    /localhost|127\.0\.0\.1/.test(prodManifestRaw) ||
    /localhost|127\.0\.0\.1/.test(prodRulesRaw) ||
    /localhost|127\.0\.0\.1/.test(prodBackground)
  ) {
    throw new Error('Production extension package still contains localhost/127.0.0.1 references');
  }

  return { prodManifest, prodManifestRaw, prodRulesRaw, prodBackground };
}

function main() {
  fs.mkdirSync(ICONS_DIR, { recursive: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  fs.mkdirSync(STORE_ASSETS_DIR, { recursive: true });

  // 1. Generate icons (+ Chrome Web Store 128x128 icon with 16px transparent margin)
  for (const size of [16, 48, 128]) {
    const png = renderMonogramIcon(size);
    fs.writeFileSync(path.join(ICONS_DIR, `icon-${size}.png`), png);
  }
  const storeIconPng = renderMonogramIcon(128, 16);
  fs.writeFileSync(path.join(STORE_ASSETS_DIR, 'store-icon-128.png'), storeIconPng);

  // 2. Validate manifest.json, rules.json & _locales/*/messages.json
  const manifestRaw = fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  if (manifest.manifest_version !== 3 || !manifest.name || !manifest.version) {
    throw new Error('Invalid extension/manifest.json');
  }
  const rulesRaw = fs.readFileSync(path.join(EXT_DIR, 'rules.json'), 'utf8');
  const rules = JSON.parse(rulesRaw);
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error('Invalid extension/rules.json');
  }
  const backgroundRaw = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');

  const localeEntries = [];
  for (const locale of ['en', 'ja']) {
    const localeRel = `_locales/${locale}/messages.json`;
    const localeBytes = fs.readFileSync(path.join(EXT_DIR, localeRel));
    const parsedLocale = JSON.parse(localeBytes.toString('utf8'));
    const descLen = parsedLocale?.extDescription?.message?.length ?? 0;
    if (!parsedLocale?.extName?.message || descLen === 0 || descLen > 132) {
      throw new Error(`Invalid locale ${localeRel}: extDescription length=${descLen} (must be 1..132)`);
    }
    localeEntries.push({ name: localeRel, data: localeBytes });
  }

  const { prodManifest, prodManifestRaw, prodRulesRaw, prodBackground } = buildProductionFiles(
    manifest,
    rules,
    backgroundRaw,
  );

  const prodBaseEntries = [
    { name: 'rules.json', data: Buffer.from(prodRulesRaw, 'utf8') },
    { name: 'background.js', data: Buffer.from(prodBackground, 'utf8') },
    { name: 'content.js', data: fs.readFileSync(path.join(EXT_DIR, 'content.js')) },
    ...localeEntries,
    { name: 'icons/icon-16.png', data: fs.readFileSync(path.join(ICONS_DIR, 'icon-16.png')) },
    { name: 'icons/icon-48.png', data: fs.readFileSync(path.join(ICONS_DIR, 'icon-48.png')) },
    { name: 'icons/icon-128.png', data: fs.readFileSync(path.join(ICONS_DIR, 'icon-128.png')) },
  ];
  const readmeEntry = { name: 'README.md', data: fs.readFileSync(path.join(EXT_DIR, 'README.md')) };

  const buildFirefoxManifestRaw = (baseManifest) => {
    const ffManifest = {
      ...baseManifest,
      background: {
        scripts: ['background.js'],
      },
      browser_specific_settings: {
        gecko: {
          id: 'web-helper@monalauncher.app',
          strict_min_version: '140.0',
          data_collection_permissions: {
            required: ['none'],
          },
        },
        gecko_android: {
          strict_min_version: '142.0',
        },
      },
    };
    return `${JSON.stringify(ffManifest, null, 2)}\n`;
  };

  const ffManifestRaw = buildFirefoxManifestRaw(prodManifest);

  // 3. Self-download archives in public/ (production hosts + README.md)
  const chromeZip = buildZipArchive([
    { name: 'manifest.json', data: Buffer.from(prodManifestRaw, 'utf8') },
    readmeEntry,
    ...prodBaseEntries,
  ]);
  const chromeZipPath = path.join(PUBLIC_DIR, 'monalauncher-web-helper.zip');
  fs.writeFileSync(chromeZipPath, chromeZip);

  const firefoxZip = buildZipArchive([
    { name: 'manifest.json', data: Buffer.from(ffManifestRaw, 'utf8') },
    readmeEntry,
    ...prodBaseEntries,
  ]);
  const firefoxZipPath = path.join(PUBLIC_DIR, 'monalauncher-web-helper-firefox.zip');
  fs.writeFileSync(firefoxZipPath, firefoxZip);

  // 4. Web Store submission archives in store-assets/ (production hosts, clean package without README.md)
  const chromeStoreZip = buildZipArchive([
    { name: 'manifest.json', data: Buffer.from(prodManifestRaw, 'utf8') },
    ...prodBaseEntries,
  ]);
  const chromeStoreZipPath = path.join(STORE_ASSETS_DIR, 'monalauncher-web-helper-chrome-store.zip');
  fs.writeFileSync(chromeStoreZipPath, chromeStoreZip);

  const firefoxAmoZip = buildZipArchive([
    { name: 'manifest.json', data: Buffer.from(ffManifestRaw, 'utf8') },
    ...prodBaseEntries,
  ]);
  const firefoxAmoZipPath = path.join(STORE_ASSETS_DIR, 'monalauncher-web-helper-firefox-amo.zip');
  fs.writeFileSync(firefoxAmoZipPath, firefoxAmoZip);

  console.log(
    `Built extension packages: public=${chromeZip.length} B / ${firefoxZip.length} B, store=${chromeStoreZip.length} B / ${firefoxAmoZip.length} B`,
  );
}

main();
