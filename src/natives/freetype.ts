import * as opentypeNS from 'opentype.js';
import type { Font as OpenTypeFont } from 'opentype.js';
import { asLongNumber, type NativeRegistry } from './contracts';

function resolveOpenTypeParse(): (buffer: ArrayBuffer, opt?: { lowMemory: boolean }) => OpenTypeFont {
  if (typeof opentypeNS.parse === 'function') {
    return opentypeNS.parse;
  }
  for (const val of Object.values(opentypeNS)) {
    if (val && typeof (val as unknown as { parse?: unknown }).parse === 'function') {
      return (val as unknown as { parse: typeof opentypeNS.parse }).parse;
    }
  }
  throw new Error('opentype.js parse function not found');
}

const parseOpenTypeFont = resolveOpenTypeParse();

type Long = bigint | number;

const FT_LOAD_RENDER = 0x4;
const FT_LOAD_BITMAP_METRICS_ONLY = 0x400000;
const MAX_RASTER_DIM = 2048;

interface CharmapEntry {
  cp: number;
  gid: number;
}

interface FaceRecord {
  id: number;
  libId: number;
  font: OpenTypeFont;
  pixelWidth: number;
  pixelHeight: number;
  charmap: CharmapEntry[];
  lastCharmapIdx: number;
  metricsCache: Map<number, [number, number, number, number, number]>;
  bitmapCache: Map<number, Int8Array<ArrayBuffer>>;
}

function buildSortedCharmap(font: OpenTypeFont): CharmapEntry[] {
  const byCodepoint = new Map<number, number>();
  const cmapTable = (font.tables as Record<string, { glyphIndexMap?: Record<string, number> }>)?.cmap;
  const glyphIndexMap = cmapTable?.glyphIndexMap;

  if (glyphIndexMap) {
    for (const [cpKey, gid] of Object.entries(glyphIndexMap)) {
      const cp = Number(cpKey);
      if (Number.isInteger(cp) && cp >= 0 && typeof gid === 'number' && gid > 0) {
        if (!byCodepoint.has(cp)) {
          byCodepoint.set(cp, gid);
        }
      }
    }
  }

  if (byCodepoint.size === 0 && font.glyphs) {
    const count = font.glyphs.length;
    for (let gid = 1; gid < count; gid++) {
      const glyph = font.glyphs.get(gid);
      if (!glyph) continue;
      const codes =
        glyph.unicodes && glyph.unicodes.length > 0
          ? glyph.unicodes
          : glyph.unicode !== undefined
            ? [glyph.unicode]
            : [];
      for (const cp of codes) {
        if (Number.isInteger(cp) && cp >= 0 && !byCodepoint.has(cp)) {
          byCodepoint.set(cp, gid);
        }
      }
    }
  }

  const entries: CharmapEntry[] = [];
  for (const [cp, gid] of byCodepoint.entries()) {
    entries.push({ cp, gid });
  }
  entries.sort((a, b) => a.cp - b.cp);
  return entries;
}

/**
 * Create the FreeType bridge (`org.lwjgl.util.freetype.FreeTypeBridge`) backed by `opentype.js` + Canvas2D.
 */
export function createFreeTypeNatives(): NativeRegistry {
  let nextLibId = 1;
  let nextFaceId = 1;
  const libraries = new Set<number>();
  const faces = new Map<number, FaceRecord>();
  let lastGlyphBitmap = new Int8Array(0);

  let scratchCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  let scratchCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

  function ensureRasterContext(
    minW: number,
    minH: number,
  ): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
    const reqW = Math.min(MAX_RASTER_DIM, Math.max(128, minW));
    const reqH = Math.min(MAX_RASTER_DIM, Math.max(128, minH));

    if (!scratchCanvas) {
      if (typeof OffscreenCanvas !== 'undefined') {
        scratchCanvas = new OffscreenCanvas(reqW, reqH);
      } else if (typeof document !== 'undefined') {
        const el = document.createElement('canvas');
        el.width = reqW;
        el.height = reqH;
        scratchCanvas = el;
      } else {
        throw new Error('No 2D canvas available for FreeType glyph rasterization');
      }
      scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true }) as
        | OffscreenCanvasRenderingContext2D
        | CanvasRenderingContext2D
        | null;
      if (!scratchCtx) {
        throw new Error('Failed to acquire 2D context for glyph rasterization');
      }
    } else if (scratchCanvas.width < reqW || scratchCanvas.height < reqH) {
      scratchCanvas.width = Math.max(scratchCanvas.width, reqW);
      scratchCanvas.height = Math.max(scratchCanvas.height, reqH);
    }

    return scratchCtx!;
  }

  function writeMetrics(
    outMetrics: Int32Array | null,
    metrics: [number, number, number, number, number],
  ): void {
    if (!outMetrics || outMetrics.length < 5) return;
    outMetrics[0] = metrics[0];
    outMetrics[1] = metrics[1];
    outMetrics[2] = metrics[2];
    outMetrics[3] = metrics[3];
    outMetrics[4] = metrics[4];
  }

  return {
    Java_org_lwjgl_util_freetype_FreeTypeBridge_initFreeType(_lib: unknown): number {
      const id = nextLibId++;
      libraries.add(id);
      return id;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_doneLibrary(_lib: unknown, lib: Long): number {
      const libId = asLongNumber(lib);
      libraries.delete(libId);
      for (const [faceId, record] of faces.entries()) {
        if (record.libId === libId) {
          faces.delete(faceId);
        }
      }
      return 0;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_newMemoryFace(
      _lib: unknown,
      ftLib: Long,
      slab: Int8Array | null,
      offset: number,
      len: number,
      _faceIndex: Long,
    ): number {
      if (!slab || len <= 0) return 0;
      try {
        const copy = new Uint8Array(len);
        copy.set(new Uint8Array(slab.buffer, slab.byteOffset + offset, len));
        const font = parseOpenTypeFont(copy.buffer, { lowMemory: true });
        const charmap = buildSortedCharmap(font);
        const id = nextFaceId++;
        faces.set(id, {
          id,
          libId: asLongNumber(ftLib),
          font,
          pixelWidth: 16,
          pixelHeight: 16,
          charmap,
          lastCharmapIdx: 0,
          metricsCache: new Map(),
          bitmapCache: new Map(),
        });
        return id;
      } catch {
        return 0;
      }
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_doneFace(_lib: unknown, face: Long): number {
      const faceId = asLongNumber(face);
      faces.delete(faceId);
      return 0;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_selectCharmap(
      _lib: unknown,
      face: Long,
      _encoding: number,
    ): number {
      return faces.has(asLongNumber(face)) ? 0 : 6;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_setPixelSizes(
      _lib: unknown,
      face: Long,
      w: number,
      h: number,
    ): number {
      const record = faces.get(asLongNumber(face));
      if (!record) return 6;
      const resolvedH = h > 0 ? h : w > 0 ? w : 16;
      const resolvedW = w > 0 ? w : resolvedH;
      if (record.pixelWidth !== resolvedW || record.pixelHeight !== resolvedH) {
        record.pixelWidth = resolvedW;
        record.pixelHeight = resolvedH;
        record.metricsCache.clear();
        record.bitmapCache.clear();
      }
      return 0;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_getFontFormat(_lib: unknown, face: Long): string {
      const record = faces.get(asLongNumber(face));
      if (!record) return 'TrueType';
      return record.font.outlinesFormat === 'cff' ? 'CFF' : 'TrueType';
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_getFirstChar(
      _lib: unknown,
      face: Long,
      outGlyphIndex: Int32Array | null,
    ): number {
      const record = faces.get(asLongNumber(face));
      if (!record || record.charmap.length === 0) {
        if (outGlyphIndex && outGlyphIndex.length > 0) outGlyphIndex[0] = 0;
        return 0;
      }
      const first = record.charmap[0];
      record.lastCharmapIdx = 0;
      if (outGlyphIndex && outGlyphIndex.length > 0) {
        outGlyphIndex[0] = first.gid;
      }
      return first.cp;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_getNextChar(
      _lib: unknown,
      face: Long,
      charCode: Long,
      outGlyphIndex: Int32Array | null,
    ): number {
      const record = faces.get(asLongNumber(face));
      const map = record?.charmap;
      if (!record || !map || map.length === 0) {
        if (outGlyphIndex && outGlyphIndex.length > 0) outGlyphIndex[0] = 0;
        return 0;
      }
      const target = asLongNumber(charCode);
      const prevIdx = record.lastCharmapIdx;
      let lo: number;
      if (prevIdx >= 0 && prevIdx < map.length && map[prevIdx].cp === target) {
        lo = prevIdx + 1;
      } else {
        lo = 0;
        let hi = map.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (map[mid].cp <= target) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
      }
      if (lo >= map.length) {
        record.lastCharmapIdx = map.length;
        if (outGlyphIndex && outGlyphIndex.length > 0) outGlyphIndex[0] = 0;
        return 0;
      }
      record.lastCharmapIdx = lo;
      const entry = map[lo];
      if (outGlyphIndex && outGlyphIndex.length > 0) {
        outGlyphIndex[0] = entry.gid;
      }
      return entry.cp;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_loadGlyph(
      _lib: unknown,
      face: Long,
      glyphIndex: number,
      loadFlags: number,
      outMetrics: Int32Array | null,
    ): number {
      const record = faces.get(asLongNumber(face));
      if (!record) {
        lastGlyphBitmap = new Int8Array(0);
        writeMetrics(outMetrics, [0, 0, 0, 0, 0]);
        return 6;
      }

      const metricsOnly =
        (loadFlags & FT_LOAD_BITMAP_METRICS_ONLY) !== 0 && (loadFlags & FT_LOAD_RENDER) === 0;

      if (metricsOnly) {
        const cached = record.metricsCache.get(glyphIndex);
        if (cached) {
          lastGlyphBitmap = new Int8Array(0);
          writeMetrics(outMetrics, cached);
          return 0;
        }
      } else {
        const cachedMetrics = record.metricsCache.get(glyphIndex);
        const cachedBmp = record.bitmapCache.get(glyphIndex);
        if (cachedMetrics && cachedBmp) {
          lastGlyphBitmap = cachedBmp;
          writeMetrics(outMetrics, cachedMetrics);
          return 0;
        }
      }

      const glyph = record.font.glyphs.get(glyphIndex);
      if (!glyph) {
        lastGlyphBitmap = new Int8Array(0);
        writeMetrics(outMetrics, [0, 0, 0, 0, 0]);
        return 16; // FT_Err_Invalid_Glyph_Index
      }

      const unitsPerEm = record.font.unitsPerEm || 1000;
      const xScale = record.pixelWidth / unitsPerEm;
      const yScale = record.pixelHeight / unitsPerEm;
      const advanceX26_6 = Math.round((glyph.advanceWidth ?? 0) * xScale * 64);

      const zeroPath = glyph.getPath(0, 0, record.pixelHeight, { xScale, yScale }, record.font);
      const bb = zeroPath.getBoundingBox();

      if (
        !Number.isFinite(bb.x1) ||
        !Number.isFinite(bb.y1) ||
        !Number.isFinite(bb.x2) ||
        !Number.isFinite(bb.y2) ||
        zeroPath.commands.length === 0 ||
        (bb.x2 <= bb.x1 && bb.y2 <= bb.y1)
      ) {
        const emptyMetrics: [number, number, number, number, number] = [0, 0, 0, 0, advanceX26_6];
        record.metricsCache.set(glyphIndex, emptyMetrics);
        lastGlyphBitmap = new Int8Array(0);
        writeMetrics(outMetrics, emptyMetrics);
        return 0;
      }

      const padX0 = Math.floor(bb.x1) - 1;
      const padY0 = Math.floor(bb.y1) - 1;
      const padX1 = Math.ceil(bb.x2) + 1;
      const padY1 = Math.ceil(bb.y2) + 1;
      const boxW = Math.min(MAX_RASTER_DIM, Math.max(1, padX1 - padX0));
      const boxH = Math.min(MAX_RASTER_DIM, Math.max(1, padY1 - padY0));
      const originX = -padX0;
      const originY = -padY0;

      const ctx = ensureRasterContext(boxW, boxH);
      ctx.clearRect(0, 0, boxW, boxH);

      // Reuse zeroPath via Canvas2D translate instead of rebuilding glyph.getPath() a second time
      ctx.save();
      ctx.translate(originX, originY);
      zeroPath.fill = '#ffffff';
      zeroPath.stroke = null;
      zeroPath.draw(ctx as unknown as CanvasRenderingContext2D);
      ctx.restore();

      const imageData = ctx.getImageData(0, 0, boxW, boxH);
      const pixels = imageData.data;

      let minX = boxW;
      let minY = boxH;
      let maxX = -1;
      let maxY = -1;

      for (let py = 0; py < boxH; py++) {
        const rowBase = py * boxW * 4;
        for (let px = 0; px < boxW; px++) {
          if (pixels[rowBase + px * 4 + 3] > 0) {
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
          }
        }
      }

      if (maxX < minX || maxY < minY) {
        const emptyMetrics: [number, number, number, number, number] = [0, 0, 0, 0, advanceX26_6];
        record.metricsCache.set(glyphIndex, emptyMetrics);
        lastGlyphBitmap = new Int8Array(0);
        writeMetrics(outMetrics, emptyMetrics);
        return 0;
      }

      const width = maxX - minX + 1;
      const rows = maxY - minY + 1;
      const left = minX - originX;
      const top = originY - minY;
      const metrics: [number, number, number, number, number] = [
        width,
        rows,
        left,
        top,
        advanceX26_6,
      ];
      record.metricsCache.set(glyphIndex, metrics);
      writeMetrics(outMetrics, metrics);

      const alpha = new Uint8Array(width * rows);
      for (let ry = 0; ry < rows; ry++) {
        const srcRow = ((minY + ry) * boxW + minX) * 4;
        const dstRow = ry * width;
        for (let rx = 0; rx < width; rx++) {
          alpha[dstRow + rx] = pixels[srcRow + rx * 4 + 3];
        }
      }
      const bmp = new Int8Array(alpha.buffer, alpha.byteOffset, alpha.byteLength);
      if (record.bitmapCache.size >= 512) {
        record.bitmapCache.clear();
      }
      record.bitmapCache.set(glyphIndex, bmp);
      lastGlyphBitmap = metricsOnly ? new Int8Array(0) : bmp;

      return 0;
    },

    Java_org_lwjgl_util_freetype_FreeTypeBridge_getLastGlyphBitmap(_lib: unknown): Int8Array {
      return lastGlyphBitmap;
    },
  };
}
