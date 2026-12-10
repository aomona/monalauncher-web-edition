import { encode as encodePngBytes } from 'fast-png';
import type { NativeRegistry } from './contracts';
import { decodeImageBytes } from './imageDecode';
import type { ComputePool } from '../workers/computePool';

/**
 * Create the STB image bridge (`org.lwjgl.stb.StbBridge`) backed by `fast-png` and `jpeg-js`.
 * When `computePool` is supplied, decodes images >= 1 KB off-thread on the compute pool.
 */
export function createStbNatives(computePool?: ComputePool): NativeRegistry {
  let failureReason: string | null = null;

  return {
    Java_org_lwjgl_stb_StbBridge_loadFromMemory(
      _lib: unknown,
      slab: Int8Array | null,
      offset: number,
      len: number,
      outXYComp: Int32Array | null,
      desiredComp: number,
    ): Int8Array | Promise<Int8Array | null> | null {
      failureReason = null;
      if (!slab || offset < 0 || len <= 0 || offset + len > slab.byteLength) {
        failureReason =
          !slab || len <= 0
            ? 'Empty image buffer'
            : `Image buffer out of bounds: off=${offset}, len=${len}, slab=${slab.byteLength}`;
        return null;
      }
      if (desiredComp < 0 || desiredComp > 4) {
        failureReason = `Unsupported desired component count: ${desiredComp}`;
        return null;
      }

      const view = new Uint8Array(slab.buffer, slab.byteOffset + offset, len);

      if (computePool && len >= 1024 && computePool.getStats().workerCount > 0) {
        const bytesCopy = new Uint8Array(len);
        bytesCopy.set(view);
        return computePool
          .decodeImage(bytesCopy, desiredComp, true)
          .then((res) => {
            if (outXYComp && outXYComp.length >= 3) {
              outXYComp[0] = res.width;
              outXYComp[1] = res.height;
              outXYComp[2] = res.srcChannels;
            }
            return new Int8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
          })
          .catch((err) => {
            failureReason = err instanceof Error ? err.message : String(err);
            return null;
          });
      }

      try {
        const res = decodeImageBytes(view, desiredComp);
        if (outXYComp && outXYComp.length >= 3) {
          outXYComp[0] = res.width;
          outXYComp[1] = res.height;
          outXYComp[2] = res.srcChannels;
        }
        return new Int8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
      } catch (err) {
        failureReason = err instanceof Error ? err.message : String(err);
        return null;
      }
    },

    Java_org_lwjgl_stb_StbBridge_getFailureReason(_lib: unknown): string | null {
      return failureReason;
    },

    Java_org_lwjgl_stb_StbBridge_resizeLinear(
      _lib: unknown,
      srcSlab: Int8Array | null,
      srcOff: number,
      srcW: number,
      srcH: number,
      srcStride: number,
      dstW: number,
      dstH: number,
      dstStride: number,
      numChannels: number,
    ): Int8Array | null {
      failureReason = null;
      if (
        !srcSlab ||
        srcOff < 0 ||
        srcW <= 0 ||
        srcH <= 0 ||
        dstW <= 0 ||
        dstH <= 0 ||
        numChannels <= 0
      ) {
        failureReason = 'Invalid resize arguments';
        return null;
      }

      try {
        const srcRowBytes = srcW * numChannels;
        const dstRowBytes = dstW * numChannels;
        const effectiveSrcStride = srcStride > 0 ? srcStride : srcRowBytes;
        const effectiveDstStride = dstStride > 0 ? dstStride : dstRowBytes;
        if (effectiveSrcStride < srcRowBytes || effectiveDstStride < dstRowBytes) {
          failureReason = 'Invalid resize stride';
          return null;
        }

        const neededSrcBytes = (srcH - 1) * effectiveSrcStride + srcRowBytes;
        if (neededSrcBytes <= 0 || srcOff + neededSrcBytes > srcSlab.byteLength) {
          failureReason = `Resize source out of bounds: off=${srcOff}, needed=${neededSrcBytes}, slab=${srcSlab.byteLength}`;
          return null;
        }

        const srcU8 = new Uint8Array(srcSlab.buffer, srcSlab.byteOffset + srcOff, neededSrcBytes);
        const dstU8 = new Uint8Array(dstH * effectiveDstStride);

        const scaleX = srcW / dstW;
        const scaleY = srcH / dstH;

        for (let dy = 0; dy < dstH; dy++) {
          const sy = Math.max(0, Math.min(srcH - 1, (dy + 0.5) * scaleY - 0.5));
          const y0 = Math.floor(sy);
          const y1 = Math.min(y0 + 1, srcH - 1);
          const fy = sy - y0;
          const invFy = 1 - fy;
          const row0 = y0 * effectiveSrcStride;
          const row1 = y1 * effectiveSrcStride;
          const dstRow = dy * effectiveDstStride;

          for (let dx = 0; dx < dstW; dx++) {
            const sx = Math.max(0, Math.min(srcW - 1, (dx + 0.5) * scaleX - 0.5));
            const x0 = Math.floor(sx);
            const x1 = Math.min(x0 + 1, srcW - 1);
            const fx = sx - x0;
            const invFx = 1 - fx;

            const w00 = invFx * invFy;
            const w10 = fx * invFy;
            const w01 = invFx * fy;
            const w11 = fx * fy;

            const p00 = row0 + x0 * numChannels;
            const p10 = row0 + x1 * numChannels;
            const p01 = row1 + x0 * numChannels;
            const p11 = row1 + x1 * numChannels;
            const dp = dstRow + dx * numChannels;

            for (let c = 0; c < numChannels; c++) {
              const val = Math.round(
                srcU8[p00 + c] * w00 +
                  srcU8[p10 + c] * w10 +
                  srcU8[p01 + c] * w01 +
                  srcU8[p11 + c] * w11,
              );
              dstU8[dp + c] = val < 0 ? 0 : val > 255 ? 255 : val;
            }
          }
        }

        return new Int8Array(dstU8.buffer, dstU8.byteOffset, dstU8.byteLength);
      } catch (err) {
        failureReason = err instanceof Error ? err.message : String(err);
        return null;
      }
    },

    Java_org_lwjgl_stb_StbBridge_encodePng(
      _lib: unknown,
      slab: Int8Array | null,
      offset: number,
      w: number,
      h: number,
      comp: number,
      strideBytes: number,
    ): Int8Array | null {
      failureReason = null;
      if (
        !slab ||
        offset < 0 ||
        w <= 0 ||
        h <= 0 ||
        (comp !== 1 && comp !== 2 && comp !== 3 && comp !== 4)
      ) {
        failureReason = 'Invalid PNG encode arguments';
        return null;
      }

      try {
        const rowBytes = w * comp;
        const effectiveStride = strideBytes > 0 ? strideBytes : rowBytes;
        if (effectiveStride < rowBytes) {
          failureReason = `Invalid PNG encode stride: ${effectiveStride} < ${rowBytes}`;
          return null;
        }
        const neededBytes = (h - 1) * effectiveStride + rowBytes;
        if (neededBytes <= 0 || offset + neededBytes > slab.byteLength) {
          failureReason = `PNG encode source out of bounds: off=${offset}, needed=${neededBytes}, slab=${slab.byteLength}`;
          return null;
        }
        let packed: Uint8Array;

        if (effectiveStride === rowBytes) {
          packed = new Uint8Array(slab.buffer, slab.byteOffset + offset, neededBytes);
        } else {
          const srcU8 = new Uint8Array(slab.buffer, slab.byteOffset + offset, neededBytes);
          packed = new Uint8Array(h * rowBytes);
          for (let y = 0; y < h; y++) {
            const srcStart = y * effectiveStride;
            packed.set(srcU8.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
          }
        }

        const encoded = encodePngBytes({
          width: w,
          height: h,
          data: packed,
          channels: comp,
          depth: 8,
        });
        return new Int8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
      } catch (err) {
        failureReason = err instanceof Error ? err.message : String(err);
        return null;
      }
    },
  };
}
