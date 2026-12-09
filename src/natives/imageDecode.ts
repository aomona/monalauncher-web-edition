import { convertIndexedToRgb, decode as decodePng, type DecodedPng } from 'fast-png';
import jpegJs from 'jpeg-js';

interface JpegDecodeOptions {
  colorTransform?: boolean;
  useTArray?: boolean;
  formatAsRGBA?: boolean;
  tolerantDecoding?: boolean;
  maxResolutionInMP?: number;
  maxMemoryUsageInMB?: number;
}

interface JpegDecodeResult {
  width: number;
  height: number;
  data: Uint8Array;
}

interface JpegModule {
  decode: (data: Uint8Array, opts?: JpegDecodeOptions) => JpegDecodeResult;
}

const decodeJpeg: JpegModule['decode'] =
  (jpegJs as JpegModule).decode ?? (jpegJs as { default?: JpegModule }).default!.decode;

export interface DecodedImageResult {
  width: number;
  height: number;
  srcChannels: number;
  outputChannels: number;
  data: Uint8Array;
}

function isPngMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isJpegMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function normalizePngToUint8(decoded: DecodedPng): { data: Uint8Array; channels: number } {
  const { width, height, depth, channels, palette, transparency } = decoded;
  const pixelCount = width * height;

  if (palette && palette.length > 0) {
    const rgb = convertIndexedToRgb(decoded);
    const outChannels = palette[0]?.length ?? 3;
    return { data: rgb, channels: outChannels };
  }

  if (depth === 16) {
    const src = decoded.data as Uint16Array;
    if (transparency && channels === 1 && transparency.length >= 1) {
      const transGray = transparency[0];
      const out = new Uint8Array(pixelCount * 2);
      for (let i = 0; i < pixelCount; i++) {
        const g = src[i];
        out[i * 2] = g >> 8;
        out[i * 2 + 1] = g === transGray ? 0 : 255;
      }
      return { data: out, channels: 2 };
    }
    if (transparency && channels === 3 && transparency.length >= 3) {
      const tr = transparency[0];
      const tg = transparency[1];
      const tb = transparency[2];
      const out = new Uint8Array(pixelCount * 4);
      for (let i = 0; i < pixelCount; i++) {
        const si = i * 3;
        const r = src[si];
        const g = src[si + 1];
        const b = src[si + 2];
        const di = i * 4;
        out[di] = r >> 8;
        out[di + 1] = g >> 8;
        out[di + 2] = b >> 8;
        out[di + 3] = r === tr && g === tg && b === tb ? 0 : 255;
      }
      return { data: out, channels: 4 };
    }
    const out = new Uint8Array(pixelCount * channels);
    for (let i = 0; i < out.length; i++) {
      out[i] = src[i] >> 8;
    }
    return { data: out, channels };
  }

  if (depth < 8) {
    const src = decoded.data as Uint8Array;
    const rowBytes = Math.ceil((width * depth) / 8);
    const maxSample = (1 << depth) - 1;
    const hasTrans = Boolean(transparency && channels === 1 && transparency.length >= 1);
    const outChannels = hasTrans ? 2 : channels;
    const transVal = hasTrans ? transparency![0] & maxSample : -1;
    const out = new Uint8Array(pixelCount * outChannels);

    for (let y = 0; y < height; y++) {
      const rowOffset = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const bitIndex = x * depth;
        const byteVal = src[rowOffset + (bitIndex >> 3)];
        const shift = 8 - depth - (bitIndex & 7);
        const sample = (byteVal >> shift) & maxSample;
        const gray8 = Math.round((sample * 255) / maxSample);
        const dstIdx = (y * width + x) * outChannels;
        out[dstIdx] = gray8;
        if (hasTrans) {
          out[dstIdx + 1] = sample === transVal ? 0 : 255;
        }
      }
    }
    return { data: out, channels: outChannels };
  }

  const src =
    decoded.data instanceof Uint8Array
      ? decoded.data
      : new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);

  if (transparency && channels === 1 && transparency.length >= 1) {
    const transGray = transparency[0] & 0xff;
    const out = new Uint8Array(pixelCount * 2);
    for (let i = 0; i < pixelCount; i++) {
      const g = src[i];
      out[i * 2] = g;
      out[i * 2 + 1] = g === transGray ? 0 : 255;
    }
    return { data: out, channels: 2 };
  }

  if (transparency && channels === 3 && transparency.length >= 3) {
    const tr = transparency[0] & 0xff;
    const tg = transparency[1] & 0xff;
    const tb = transparency[2] & 0xff;
    const out = new Uint8Array(pixelCount * 4);
    for (let i = 0; i < pixelCount; i++) {
      const si = i * 3;
      const r = src[si];
      const g = src[si + 1];
      const b = src[si + 2];
      const di = i * 4;
      out[di] = r;
      out[di + 1] = g;
      out[di + 2] = b;
      out[di + 3] = r === tr && g === tg && b === tb ? 0 : 255;
    }
    return { data: out, channels: 4 };
  }

  return { data: src, channels };
}

function convertChannels(
  src: Uint8Array,
  pixelCount: number,
  srcComp: number,
  dstComp: number,
): Uint8Array {
  if (srcComp === dstComp) {
    if (src.byteOffset === 0 && src.byteLength === src.buffer.byteLength && src.buffer instanceof ArrayBuffer) {
      return src;
    }
    return new Uint8Array(src);
  }
  const out = new Uint8Array(pixelCount * dstComp);
  for (let i = 0; i < pixelCount; i++) {
    const si = i * srcComp;
    const di = i * dstComp;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;

    if (srcComp === 1) {
      r = g = b = src[si];
    } else if (srcComp === 2) {
      r = g = b = src[si];
      a = src[si + 1];
    } else if (srcComp === 3) {
      r = src[si];
      g = src[si + 1];
      b = src[si + 2];
    } else {
      r = src[si];
      g = src[si + 1];
      b = src[si + 2];
      a = src[si + 3];
    }

    if (dstComp === 1) {
      out[di] = srcComp <= 2 ? r : (r * 77 + g * 150 + b * 29) >> 8;
    } else if (dstComp === 2) {
      out[di] = srcComp <= 2 ? r : (r * 77 + g * 150 + b * 29) >> 8;
      out[di + 1] = a;
    } else if (dstComp === 3) {
      out[di] = r;
      out[di + 1] = g;
      out[di + 2] = b;
    } else {
      out[di] = r;
      out[di + 1] = g;
      out[di + 2] = b;
      out[di + 3] = a;
    }
  }
  return out;
}

/**
 * Decode PNG or JPEG bytes to tightly packed 8-bit pixels in Main Thread or Compute Worker.
 */
export function decodeImageBytes(bytes: Uint8Array, desiredComp: number): DecodedImageResult {
  if (desiredComp < 0 || desiredComp > 4) {
    throw new Error(`Unsupported desired component count: ${desiredComp}`);
  }
  let width: number;
  let height: number;
  let srcChannels: number;
  let srcBuf: Uint8Array;
  let srcBufChannels: number;

  if (isPngMagic(bytes)) {
    const decoded = decodePng(bytes);
    width = decoded.width;
    height = decoded.height;
    const normalized = normalizePngToUint8(decoded);
    srcBuf = normalized.data;
    srcBufChannels = normalized.channels;
    srcChannels = normalized.channels;
  } else if (isJpegMagic(bytes)) {
    const decoded = decodeJpeg(bytes, { useTArray: true, formatAsRGBA: true });
    width = decoded.width;
    height = decoded.height;
    srcBuf = decoded.data;
    srcBufChannels = 4;
    srcChannels = 3;
  } else {
    throw new Error('Unknown image format (expected PNG or JPEG)');
  }

  const outputChannels = desiredComp === 0 ? srcChannels : desiredComp;
  const converted = convertChannels(srcBuf, width * height, srcBufChannels, outputChannels);
  return {
    width,
    height,
    srcChannels,
    outputChannels,
    data: converted,
  };
}
