/**
 * Bit-exact pure-JS reference & tier-3 fallback implementations for every compute kernel.
 * Matches `src/natives/perlin.ts` and `src/launcher/boot.ts` bit-for-bit.
 */

import { evalPerlinSample } from '../natives/perlin.ts';
import { PERLIN_GX_F32, PERLIN_GY_F32, PERLIN_GZ_F32, RTREE_NODE_STRIDE, SMEAR_FUDGE_EPS } from './memoryLayout.ts';

const fr = Math.fround;
const invSqrtBuf = new ArrayBuffer(8);
const invSqrtF64 = new Float64Array(invSqrtBuf);
const invSqrtI32 = new Int32Array(invSqrtBuf);

let cachedBeardKernel: Float32Array | null = null;

export function getBeardKernelJs(): Float32Array {
  if (cachedBeardKernel !== null) return cachedBeardKernel;
  const k = new Float32Array(13824);
  let idx = 0;
  for (let iz = 0; iz < 24; iz++) {
    const dz = iz - 12;
    for (let ix = 0; ix < 24; ix++) {
      const dx = ix - 12;
      for (let iy = 0; iy < 24; iy++) {
        const dy = iy - 12 + 0.5;
        k[idx++] = fr(Math.pow(2.718281828459045, -(dx * dx + dy * dy + dz * dz) / 16.0));
      }
    }
  }
  cachedBeardKernel = k;
  return k;
}

export function fastInvSqrtJs(x: number): number {
  invSqrtF64[0] = x;
  const lo = invSqrtI32[0] >>> 0;
  const hi = invSqrtI32[1] | 0;
  const rlo = ((lo >>> 1) | ((hi & 1) << 31)) >>> 0;
  const rhi = hi >> 1;
  const dlo = 3350542250 - rlo;
  const b = dlo < 0 ? 1 : 0;
  invSqrtI32[0] = dlo | 0;
  invSqrtI32[1] = (1608969040 - rhi - b) | 0;
  const y = invSqrtF64[0];
  return +(y * (1.5 - 0.5 * x * y * y));
}

export function perlinAddToVolumeJs(
  perms: ArrayLike<number>,
  vals: Float32Array,
  sX: number,
  sY: number,
  sZ: number,
  mbX: number,
  mbY: number,
  mbZ: number,
  stX: number,
  stY: number,
  stZ: number,
  ox: number,
  oy: number,
  oz: number,
  xzS: number,
  yS: number,
  amp: number,
  xStart = 0,
  xEnd = sX,
): void {
  const ampF = fr(amp);
  const start = Math.max(0, xStart | 0);
  const end = Math.min(sX | 0, xEnd | 0);
  let out = start * sZ * sY;

  let dxz0 = 0, dxz1 = 0, dxz2 = 0, dxz3 = 0, dxz4 = 0, dxz5 = 0, dxz6 = 0, dxz7 = 0;
  let gy0 = 0, gy1 = 0, gy2 = 0, gy3 = 0, gy4 = 0, gy5 = 0, gy6 = 0, gy7 = 0;

  for (let xi = start; xi < end; xi++) {
    const bx = (mbX + Math.imul(xi, stX)) * xzS;
    const wx = bx >= -16777216 && bx < 16777216 ? bx : bx - Math.floor(bx / 33554432 + 0.5) * 33554432;
    const sx = wx + ox;
    const ix = Math.floor(sx) | 0;
    const dx = fr(sx - ix);
    const fx = fr(fr(fr(dx * dx) * dx) * fr(fr(dx * fr(fr(dx * 6) - 15)) + 10));
    const dxm1 = fr(dx - 1);
    const c0 = perms[ix & 255] & 255;
    const c1 = perms[(ix + 1) & 255] & 255;

    for (let zi = 0; zi < sZ; zi++) {
      const bz = (mbZ + Math.imul(zi, stZ)) * xzS;
      const wz = bz >= -16777216 && bz < 16777216 ? bz : bz - Math.floor(bz / 33554432 + 0.5) * 33554432;
      const sz = wz + oz;
      const iz = Math.floor(sz) | 0;
      const dz = fr(sz - iz);
      const fz = fr(fr(fr(dz * dz) * dz) * fr(fr(dz * fr(fr(dz * 6) - 15)) + 10));
      const dzm1 = fr(dz - 1);
      let prevIy = -2147483648;

      for (let yi = 0; yi < sY; yi++) {
        const by = (mbY + Math.imul(yi, stY)) * yS;
        const wy = by >= -16777216 && by < 16777216 ? by : by - Math.floor(by / 33554432 + 0.5) * 33554432;
        const sy = wy + oy;
        const iy = Math.floor(sy) | 0;
        const dy = fr(sy - iy);
        const fy = fr(fr(fr(dy * dy) * dy) * fr(fr(dy * fr(fr(dy * 6) - 15)) + 10));

        if (iy !== prevIy) {
          const c00 = perms[(c0 + iy) & 255] & 255;
          const c01 = perms[(c0 + iy + 1) & 255] & 255;
          const c10 = perms[(c1 + iy) & 255] & 255;
          const c11 = perms[(c1 + iy + 1) & 255] & 255;
          const p0 = perms[(c00 + iz) & 255] & 15;
          const p1 = perms[(c10 + iz) & 255] & 15;
          const p2 = perms[(c01 + iz) & 255] & 15;
          const p3 = perms[(c11 + iz) & 255] & 15;
          const p4 = perms[(c00 + iz + 1) & 255] & 15;
          const p5 = perms[(c10 + iz + 1) & 255] & 15;
          const p6 = perms[(c01 + iz + 1) & 255] & 15;
          const p7 = perms[(c11 + iz + 1) & 255] & 15;

          dxz0 = fr(fr(PERLIN_GX_F32[p0] * dx) + fr(PERLIN_GZ_F32[p0] * dz));
          gy0 = PERLIN_GY_F32[p0];
          dxz1 = fr(fr(PERLIN_GX_F32[p1] * dxm1) + fr(PERLIN_GZ_F32[p1] * dz));
          gy1 = PERLIN_GY_F32[p1];
          dxz2 = fr(fr(PERLIN_GX_F32[p2] * dx) + fr(PERLIN_GZ_F32[p2] * dz));
          gy2 = PERLIN_GY_F32[p2];
          dxz3 = fr(fr(PERLIN_GX_F32[p3] * dxm1) + fr(PERLIN_GZ_F32[p3] * dz));
          gy3 = PERLIN_GY_F32[p3];
          dxz4 = fr(fr(PERLIN_GX_F32[p4] * dx) + fr(PERLIN_GZ_F32[p4] * dzm1));
          gy4 = PERLIN_GY_F32[p4];
          dxz5 = fr(fr(PERLIN_GX_F32[p5] * dxm1) + fr(PERLIN_GZ_F32[p5] * dzm1));
          gy5 = PERLIN_GY_F32[p5];
          dxz6 = fr(fr(PERLIN_GX_F32[p6] * dx) + fr(PERLIN_GZ_F32[p6] * dzm1));
          gy6 = PERLIN_GY_F32[p6];
          dxz7 = fr(fr(PERLIN_GX_F32[p7] * dxm1) + fr(PERLIN_GZ_F32[p7] * dzm1));
          gy7 = PERLIN_GY_F32[p7];
          prevIy = iy;
        }

        const dym1 = fr(dy - 1);
        const n000 = fr(dxz0 + fr(gy0 * dy));
        const n100 = fr(dxz1 + fr(gy1 * dy));
        const n010 = fr(dxz2 + fr(gy2 * dym1));
        const n110 = fr(dxz3 + fr(gy3 * dym1));
        const n001 = fr(dxz4 + fr(gy4 * dy));
        const n101 = fr(dxz5 + fr(gy5 * dy));
        const n011 = fr(dxz6 + fr(gy6 * dym1));
        const n111 = fr(dxz7 + fr(gy7 * dym1));
        const x00 = fr(n000 + fr(fx * fr(n100 - n000)));
        const x10 = fr(n010 + fr(fx * fr(n110 - n010)));
        const y0 = fr(x00 + fr(fy * fr(x10 - x00)));
        const x01 = fr(n001 + fr(fx * fr(n101 - n001)));
        const x11 = fr(n011 + fr(fx * fr(n111 - n011)));
        const y1 = fr(x01 + fr(fy * fr(x11 - x01)));
        const nv = fr(y0 + fr(fz * fr(y1 - y0)));
        vals[out] = fr(vals[out] + fr(ampF * nv));
        out++;
      }
    }
  }
}

export function smearedPerlinAddToVolumeJs(
  perms: ArrayLike<number>,
  vals: Float32Array,
  sX: number,
  sY: number,
  sZ: number,
  mbX: number,
  mbY: number,
  mbZ: number,
  stX: number,
  stY: number,
  stZ: number,
  ox: number,
  oy: number,
  oz: number,
  xzS: number,
  yS: number,
  amp: number,
  fudgeYScale: number,
  xStart = 0,
  xEnd = sX,
): void {
  const ampF = fr(amp);
  const start = Math.max(0, xStart | 0);
  const end = Math.min(sX | 0, xEnd | 0);
  let out = start * sZ * sY;

  let dxz0 = 0, dxz1 = 0, dxz2 = 0, dxz3 = 0, dxz4 = 0, dxz5 = 0, dxz6 = 0, dxz7 = 0;
  let gy0 = 0, gy1 = 0, gy2 = 0, gy3 = 0, gy4 = 0, gy5 = 0, gy6 = 0, gy7 = 0;

  for (let xi = start; xi < end; xi++) {
    const bx = (mbX + Math.imul(xi, stX)) * xzS;
    const wx = bx >= -16777216 && bx < 16777216 ? bx : bx - Math.floor(bx / 33554432 + 0.5) * 33554432;
    const sx = wx + ox;
    const ix = Math.floor(sx) | 0;
    const dx = fr(sx - ix);
    const fx = fr(fr(fr(dx * dx) * dx) * fr(fr(dx * fr(fr(dx * 6) - 15)) + 10));
    const dxm1 = fr(dx - 1);
    const c0 = perms[ix & 255] & 255;
    const c1 = perms[(ix + 1) & 255] & 255;

    for (let zi = 0; zi < sZ; zi++) {
      const bz = (mbZ + Math.imul(zi, stZ)) * xzS;
      const wz = bz >= -16777216 && bz < 16777216 ? bz : bz - Math.floor(bz / 33554432 + 0.5) * 33554432;
      const sz = wz + oz;
      const iz = Math.floor(sz) | 0;
      const dz = fr(sz - iz);
      const fz = fr(fr(fr(dz * dz) * dz) * fr(fr(dz * fr(fr(dz * 6) - 15)) + 10));
      const dzm1 = fr(dz - 1);
      let prevIy = -2147483648;

      for (let yi = 0; yi < sY; yi++) {
        const by = (mbY + Math.imul(yi, stY)) * yS;
        const wy = by >= -16777216 && by < 16777216 ? by : by - Math.floor(by / 33554432 + 0.5) * 33554432;
        const sy = wy + oy;
        const iy = Math.floor(sy) | 0;
        const dyD = sy - iy;
        const fy0 = fr(dyD);
        const fy = fr(fr(fr(fy0 * fy0) * fy0) * fr(fr(fy0 * fr(fr(fy0 * 6) - 15)) + 10));

        if (iy !== prevIy) {
          const c00 = perms[(c0 + iy) & 255] & 255;
          const c01 = perms[(c0 + iy + 1) & 255] & 255;
          const c10 = perms[(c1 + iy) & 255] & 255;
          const c11 = perms[(c1 + iy + 1) & 255] & 255;
          const p0 = perms[(c00 + iz) & 255] & 15;
          const p1 = perms[(c10 + iz) & 255] & 15;
          const p2 = perms[(c01 + iz) & 255] & 15;
          const p3 = perms[(c11 + iz) & 255] & 15;
          const p4 = perms[(c00 + iz + 1) & 255] & 15;
          const p5 = perms[(c10 + iz + 1) & 255] & 15;
          const p6 = perms[(c01 + iz + 1) & 255] & 15;
          const p7 = perms[(c11 + iz + 1) & 255] & 15;

          dxz0 = fr(fr(PERLIN_GX_F32[p0] * dx) + fr(PERLIN_GZ_F32[p0] * dz));
          gy0 = PERLIN_GY_F32[p0];
          dxz1 = fr(fr(PERLIN_GX_F32[p1] * dxm1) + fr(PERLIN_GZ_F32[p1] * dz));
          gy1 = PERLIN_GY_F32[p1];
          dxz2 = fr(fr(PERLIN_GX_F32[p2] * dx) + fr(PERLIN_GZ_F32[p2] * dz));
          gy2 = PERLIN_GY_F32[p2];
          dxz3 = fr(fr(PERLIN_GX_F32[p3] * dxm1) + fr(PERLIN_GZ_F32[p3] * dz));
          gy3 = PERLIN_GY_F32[p3];
          dxz4 = fr(fr(PERLIN_GX_F32[p4] * dx) + fr(PERLIN_GZ_F32[p4] * dzm1));
          gy4 = PERLIN_GY_F32[p4];
          dxz5 = fr(fr(PERLIN_GX_F32[p5] * dxm1) + fr(PERLIN_GZ_F32[p5] * dzm1));
          gy5 = PERLIN_GY_F32[p5];
          dxz6 = fr(fr(PERLIN_GX_F32[p6] * dx) + fr(PERLIN_GZ_F32[p6] * dzm1));
          gy6 = PERLIN_GY_F32[p6];
          dxz7 = fr(fr(PERLIN_GX_F32[p7] * dxm1) + fr(PERLIN_GZ_F32[p7] * dzm1));
          gy7 = PERLIN_GY_F32[p7];
          prevIy = iy;
        }

        const base = by >= 0 && by < dyD ? by : dyD;
        const fudge = Math.floor(base / fudgeYScale + SMEAR_FUDGE_EPS) * fudgeYScale;
        const dy = fr(dyD - fudge);
        const dym1 = fr(dy - 1);
        const n000 = fr(dxz0 + fr(gy0 * dy));
        const n100 = fr(dxz1 + fr(gy1 * dy));
        const n010 = fr(dxz2 + fr(gy2 * dym1));
        const n110 = fr(dxz3 + fr(gy3 * dym1));
        const n001 = fr(dxz4 + fr(gy4 * dy));
        const n101 = fr(dxz5 + fr(gy5 * dy));
        const n011 = fr(dxz6 + fr(gy6 * dym1));
        const n111 = fr(dxz7 + fr(gy7 * dym1));
        const x00 = fr(n000 + fr(fx * fr(n100 - n000)));
        const x10 = fr(n010 + fr(fx * fr(n110 - n010)));
        const y0 = fr(x00 + fr(fy * fr(x10 - x00)));
        const x01 = fr(n001 + fr(fx * fr(n101 - n001)));
        const x11 = fr(n011 + fr(fx * fr(n111 - n011)));
        const y1 = fr(x01 + fr(fy * fr(x11 - x01)));
        const nv = fr(y0 + fr(fz * fr(y1 - y0)));
        vals[out] = fr(vals[out] + fr(ampF * nv));
        out++;
      }
    }
  }
}

export function perlinEvalGridJs(
  perms: ArrayLike<number>,
  coordsInt: Int32Array,
  coordsFloat: Float32Array,
  count: number,
  out: Float32Array,
): void {
  for (let i = 0; i < count; i++) {
    const ci = i * 3;
    const cf = i * 4;
    out[i] = evalPerlinSample(
      perms,
      coordsInt[ci],
      coordsInt[ci + 1],
      coordsInt[ci + 2],
      coordsFloat[cf],
      coordsFloat[cf + 1],
      coordsFloat[cf + 2],
      coordsFloat[cf + 3],
    );
  }
}

export function beardifierContribJs(dx: number, dy: number, dz: number, yToGround: number): number {
  const i = (dx + 12) | 0;
  const j = (dy + 12) | 0;
  const k = (dz + 12) | 0;
  if (i >>> 0 >= 24 || j >>> 0 >= 24 || k >>> 0 >= 24) return 0;
  const yOff = fr((yToGround | 0) + 0.5);
  const dSq = fr(fr(fr(fr(dx | 0) * fr(dx | 0)) + fr(yOff * yOff)) + fr(fr(dz | 0) * fr(dz | 0)));
  const fac = fr(fr(-yOff * fr(fastInvSqrtJs(fr(dSq * 0.5)))) * 0.5);
  return fr(fac * getBeardKernelJs()[k * 576 + i * 24 + j]);
}

export function beardifierBatchJs(
  dx: Int32Array,
  dy: Int32Array,
  dz: Int32Array,
  yToGround: Int32Array,
  count: number,
  out: Float32Array,
  scale = 1.0,
  accumulate = false,
): void {
  const kernel = getBeardKernelJs();
  const s = fr(scale);
  const useScale = s !== 1.0;
  for (let n = 0; n < count; n++) {
    const vx = dx[n] | 0;
    const vy = dy[n] | 0;
    const vz = dz[n] | 0;
    const i = (vx + 12) | 0;
    const j = (vy + 12) | 0;
    const k = (vz + 12) | 0;
    let c = 0;
    if (i >>> 0 < 24 && j >>> 0 < 24 && k >>> 0 < 24) {
      const yOff = fr((yToGround[n] | 0) + 0.5);
      const fx = fr(vx);
      const fz = fr(vz);
      const dSq = fr(fr(fr(fx * fx) + fr(yOff * yOff)) + fr(fz * fz));
      const fac = fr(fr(-yOff * fr(fastInvSqrtJs(fr(dSq * 0.5)))) * 0.5);
      c = fr(fac * kernel[k * 576 + i * 24 + j]);
    }
    if (useScale) c = fr(c * s);
    out[n] = accumulate ? fr(out[n] + c) : c;
  }
}

export function beardifierBuryContribJs(dx: number, dy: number, dz: number): number {
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len <= 0) return 1.0;
  if (len >= 6.0) return 0.0;
  return 1.0 - len / 6.0;
}

export function beardifierEvalPointJs(
  x: number,
  y: number,
  z: number,
  boxes: Int32Array,
  boxCount: number,
  junctions?: Int32Array | null,
  junctionCount = 0,
): number {
  let sum = 0.0;
  for (let b = 0; b < boxCount; b++) {
    const off = b << 3;
    const mode = boxes[off + 7] | 0;
    if (mode === 0) continue;
    const minX = boxes[off] | 0;
    const minY = boxes[off + 1] | 0;
    const minZ = boxes[off + 2] | 0;
    const maxX = boxes[off + 3] | 0;
    const maxY = boxes[off + 4] | 0;
    const maxZ = boxes[off + 5] | 0;
    const groundDelta = boxes[off + 6] | 0;

    const dx = Math.max(0, Math.max(minX - x, x - maxX));
    const dz = Math.max(0, Math.max(minZ - z, z - maxZ));
    const y0 = (minY + groundDelta) | 0;
    const dyToGround = (y - y0) | 0;

    if (mode === 2) {
      // BEARD_THIN
      sum += beardifierContribJs(dx, dyToGround, dz, dyToGround) * 0.8;
    } else if (mode === 3) {
      // BEARD_BOX
      const dy = Math.max(0, Math.max(y0 - y, y - maxY));
      sum += beardifierContribJs(dx, dy, dz, dyToGround) * 0.8;
    } else if (mode === 1) {
      // BURY: MC 26.4 Beardifier.sampleValueUnchecked uses unscaled dx, dz and dyToGround * 0.5
      sum += beardifierBuryContribJs(dx, dyToGround * 0.5, dz);
    } else if (mode === 4) {
      // ENCAPSULATE: box-clamped dy with all three axes halved and 0.8 weight
      const dy = Math.max(0, Math.max(minY - y, y - maxY));
      sum += beardifierBuryContribJs(dx * 0.5, dy * 0.5, dz * 0.5) * 0.8;
    }
  }
  if (junctions && junctionCount > 0) {
    for (let j = 0; j < junctionCount; j++) {
      const off = j * 3;
      const dx = (x - (junctions[off] | 0)) | 0;
      const dy = (y - (junctions[off + 1] | 0)) | 0;
      const dz = (z - (junctions[off + 2] | 0)) | 0;
      sum += beardifierContribJs(dx, dy, dz, dy) * 0.4;
    }
  }
  return sum;
}

export function rtreeNodeDistJs(
  nodes: Int32Array,
  nodeIdx: number,
  t0: number,
  t1: number,
  t2: number,
  t3: number,
  t4: number,
  t5: number,
): number {
  const o = nodeIdx * RTREE_NODE_STRIDE;
  let s = 0;
  let l: number, d: number;
  l = t0 - nodes[o + 4] + 1; d = l > 0 ? l : nodes[o + 0] - t0; if (d > 0) s += d * d;
  l = t1 - nodes[o + 5] + 1; d = l > 0 ? l : nodes[o + 1] - t1; if (d > 0) s += d * d;
  l = t2 - nodes[o + 6] + 1; d = l > 0 ? l : nodes[o + 2] - t2; if (d > 0) s += d * d;
  l = t3 - nodes[o + 7] + 1; d = l > 0 ? l : nodes[o + 3] - t3; if (d > 0) s += d * d;
  l = t4 - nodes[o + 12] + 1; d = l > 0 ? l : nodes[o + 8] - t4; if (d > 0) s += d * d;
  l = t5 - nodes[o + 13] + 1; d = l > 0 ? l : nodes[o + 9] - t5; if (d > 0) s += d * d;
  l = 1 - nodes[o + 14]; d = l > 0 ? l : nodes[o + 10]; if (d > 0) s += d * d;
  return s;
}

const rtreeJsStack = new Int32Array(256);

export function rtreeSearchJs(
  nodes: Int32Array,
  nodeCount: number,
  t0: number,
  t1: number,
  t2: number,
  t3: number,
  t4: number,
  t5: number,
  lastLeafNodeIdx = -1,
): number {
  if (nodeCount <= 0) return -1;
  let bestNode = -1;
  let bestDist = 9007199254740991;
  if (lastLeafNodeIdx >= 0 && lastLeafNodeIdx < nodeCount) {
    bestNode = lastLeafNodeIdx;
    bestDist = rtreeNodeDistJs(nodes, lastLeafNodeIdx, t0, t1, t2, t3, t4, t5);
    if (bestDist === 0) return bestNode;
  }
  const rootChildCount = nodes[15] | 0;
  if (rootChildCount <= 0) return 0;

  let sp = 0;
  const rootStart = nodes[11] | 0;
  rtreeJsStack[sp++] = rootStart;
  rtreeJsStack[sp++] = rootStart + rootChildCount;

  while (sp > 0) {
    const cur = rtreeJsStack[sp - 2];
    const end = rtreeJsStack[sp - 1];
    if (cur >= end) {
      sp -= 2;
      continue;
    }
    rtreeJsStack[sp - 2] = cur + 1;
    if (cur < 0 || cur >= nodeCount) continue;

    const d = rtreeNodeDistJs(nodes, cur, t0, t1, t2, t3, t4, t5);
    if (d < bestDist) {
      const cc = nodes[cur * RTREE_NODE_STRIDE + 15] | 0;
      if (cc <= 0) {
        bestDist = d;
        bestNode = cur;
        if (d === 0) return bestNode;
      } else if (sp < 254) {
        const cs = nodes[cur * RTREE_NODE_STRIDE + 11] | 0;
        rtreeJsStack[sp++] = cs;
        rtreeJsStack[sp++] = cs + cc;
      }
    }
  }
  return bestNode;
}

export function dataLayerUnpackJs(nibbles: Uint8Array | Int8Array, outBytes: Uint8Array): void {
  for (let i = 0; i < 2048; i++) {
    const b = nibbles[i] & 0xff;
    outBytes[i << 1] = b & 15;
    outBytes[(i << 1) | 1] = (b >>> 4) & 15;
  }
}

export function dataLayerPackJs(bytes: Uint8Array, outNibbles: Uint8Array | Int8Array): void {
  for (let i = 0; i < 2048; i++) {
    outNibbles[i] = (bytes[i << 1] & 15) | ((bytes[(i << 1) | 1] & 15) << 4);
  }
}

export function dataLayerFillJs(nibbles: Uint8Array | Int8Array, lightLevel: number): void {
  const v = lightLevel & 15;
  const packed = v | (v << 4);
  nibbles.fill(packed, 0, 2048);
}

export function dataLayerIsEmptyJs(nibbles: Uint8Array | Int8Array): boolean {
  for (let i = 0; i < 2048; i++) {
    if (nibbles[i] !== 0) return false;
  }
  return true;
}

const lightUnpackedScratch = new Uint8Array(4096);
const lightQueueScratch = new Uint16Array(8192);
const lightInQueueScratch = new Uint8Array(4096);

export function lightPropagateBfsJs(
  nibbles: Uint8Array | Int8Array,
  opacity: Uint8Array,
  seedPositions: Int32Array | null,
  seedCount: number,
  flags = 0,
  outBorderMask?: Int32Array | null,
): number {
  const light = lightUnpackedScratch;
  const queue = lightQueueScratch;
  const inQueue = lightInQueueScratch;
  dataLayerUnpackJs(nibbles, light);
  inQueue.fill(0);

  let head = 0;
  let tail = 0;
  if (seedPositions === null || seedCount < 0) {
    for (let pos = 0; pos < 4096; pos++) {
      if (light[pos] > 1) {
        queue[tail] = pos;
        tail = (tail + 1) & 8191;
        inQueue[pos] = 1;
      }
    }
  } else {
    for (let i = 0; i < seedCount; i++) {
      const pos = seedPositions[i] | 0;
      if (pos >>> 0 < 4096 && inQueue[pos] === 0 && light[pos] > 1) {
        queue[tail] = pos;
        tail = (tail + 1) & 8191;
        inQueue[pos] = 1;
      }
    }
  }

  const skyDown = (flags & 1) !== 0;
  let updated = 0;
  let borderMask = 0;

  while (head !== tail) {
    const pos = queue[head];
    head = (head + 1) & 8191;
    inQueue[pos] = 0;

    const lvl = light[pos];
    if (lvl <= 1) continue;

    const x = pos & 15;
    const z = (pos >>> 4) & 15;
    const y = pos >>> 8;

    // -X
    if (x > 0) {
      const npos = pos - 1;
      const op = opacity[npos];
      const nextLvl = lvl - (op > 1 ? op : 1);
      if (nextLvl > light[npos]) {
        light[npos] = nextLvl;
        updated++;
        if (nextLvl > 1 && inQueue[npos] === 0) {
          inQueue[npos] = 1;
          queue[tail] = npos;
          tail = (tail + 1) & 8191;
        }
      }
    } else {
      borderMask |= 1;
    }

    // +X
    if (x < 15) {
      const npos = pos + 1;
      const op = opacity[npos];
      const nextLvl = lvl - (op > 1 ? op : 1);
      if (nextLvl > light[npos]) {
        light[npos] = nextLvl;
        updated++;
        if (nextLvl > 1 && inQueue[npos] === 0) {
          inQueue[npos] = 1;
          queue[tail] = npos;
          tail = (tail + 1) & 8191;
        }
      }
    } else {
      borderMask |= 2;
    }

    // -Y
    if (y > 0) {
      const npos = pos - 256;
      const op = opacity[npos];
      const nextLvl = skyDown && lvl === 15 && op === 0 ? 15 : lvl - (op > 1 ? op : 1);
      if (nextLvl > light[npos]) {
        light[npos] = nextLvl;
        updated++;
        if (nextLvl > 1 && inQueue[npos] === 0) {
          inQueue[npos] = 1;
          queue[tail] = npos;
          tail = (tail + 1) & 8191;
        }
      }
    } else {
      borderMask |= 4;
    }

    // +Y
    if (y < 15) {
      const npos = pos + 256;
      const op = opacity[npos];
      const nextLvl = lvl - (op > 1 ? op : 1);
      if (nextLvl > light[npos]) {
        light[npos] = nextLvl;
        updated++;
        if (nextLvl > 1 && inQueue[npos] === 0) {
          inQueue[npos] = 1;
          queue[tail] = npos;
          tail = (tail + 1) & 8191;
        }
      }
    } else {
      borderMask |= 8;
    }

    // -Z
    if (z > 0) {
      const npos = pos - 16;
      const op = opacity[npos];
      const nextLvl = lvl - (op > 1 ? op : 1);
      if (nextLvl > light[npos]) {
        light[npos] = nextLvl;
        updated++;
        if (nextLvl > 1 && inQueue[npos] === 0) {
          inQueue[npos] = 1;
          queue[tail] = npos;
          tail = (tail + 1) & 8191;
        }
      }
    } else {
      borderMask |= 16;
    }

    // +Z
    if (z < 15) {
      const npos = pos + 16;
      const op = opacity[npos];
      const nextLvl = lvl - (op > 1 ? op : 1);
      if (nextLvl > light[npos]) {
        light[npos] = nextLvl;
        updated++;
        if (nextLvl > 1 && inQueue[npos] === 0) {
          inQueue[npos] = 1;
          queue[tail] = npos;
          tail = (tail + 1) & 8191;
        }
      }
    } else {
      borderMask |= 32;
    }
  }

  if (outBorderMask && outBorderMask.length > 0) {
    outBorderMask[0] = borderMask;
  }
  if (updated > 0) {
    dataLayerPackJs(light, nibbles);
  }
  return updated;
}

export function mat4MulJs(
  a: Float32Array,
  b: Float32Array,
  out: Float32Array,
  aOff = 0,
  bOff = 0,
  outOff = 0,
): void {
  const a00 = a[aOff], a01 = a[aOff + 1], a02 = a[aOff + 2], a03 = a[aOff + 3];
  const a10 = a[aOff + 4], a11 = a[aOff + 5], a12 = a[aOff + 6], a13 = a[aOff + 7];
  const a20 = a[aOff + 8], a21 = a[aOff + 9], a22 = a[aOff + 10], a23 = a[aOff + 11];
  const a30 = a[aOff + 12], a31 = a[aOff + 13], a32 = a[aOff + 14], a33 = a[aOff + 15];

  const b00 = b[bOff], b01 = b[bOff + 1], b02 = b[bOff + 2], b03 = b[bOff + 3];
  const b10 = b[bOff + 4], b11 = b[bOff + 5], b12 = b[bOff + 6], b13 = b[bOff + 7];
  const b20 = b[bOff + 8], b21 = b[bOff + 9], b22 = b[bOff + 10], b23 = b[bOff + 11];
  const b30 = b[bOff + 12], b31 = b[bOff + 13], b32 = b[bOff + 14], b33 = b[bOff + 15];

  out[outOff + 0] = fr(fr(fr(fr(a00 * b00) + fr(a10 * b01)) + fr(a20 * b02)) + fr(a30 * b03));
  out[outOff + 1] = fr(fr(fr(fr(a01 * b00) + fr(a11 * b01)) + fr(a21 * b02)) + fr(a31 * b03));
  out[outOff + 2] = fr(fr(fr(fr(a02 * b00) + fr(a12 * b01)) + fr(a22 * b02)) + fr(a32 * b03));
  out[outOff + 3] = fr(fr(fr(fr(a03 * b00) + fr(a13 * b01)) + fr(a23 * b02)) + fr(a33 * b03));

  out[outOff + 4] = fr(fr(fr(fr(a00 * b10) + fr(a10 * b11)) + fr(a20 * b12)) + fr(a30 * b13));
  out[outOff + 5] = fr(fr(fr(fr(a01 * b10) + fr(a11 * b11)) + fr(a21 * b12)) + fr(a31 * b13));
  out[outOff + 6] = fr(fr(fr(fr(a02 * b10) + fr(a12 * b11)) + fr(a22 * b12)) + fr(a32 * b13));
  out[outOff + 7] = fr(fr(fr(fr(a03 * b10) + fr(a13 * b11)) + fr(a23 * b12)) + fr(a33 * b13));

  out[outOff + 8] = fr(fr(fr(fr(a00 * b20) + fr(a10 * b21)) + fr(a20 * b22)) + fr(a30 * b23));
  out[outOff + 9] = fr(fr(fr(fr(a01 * b20) + fr(a11 * b21)) + fr(a21 * b22)) + fr(a31 * b23));
  out[outOff + 10] = fr(fr(fr(fr(a02 * b20) + fr(a12 * b21)) + fr(a22 * b22)) + fr(a32 * b23));
  out[outOff + 11] = fr(fr(fr(fr(a03 * b20) + fr(a13 * b21)) + fr(a23 * b22)) + fr(a33 * b23));

  out[outOff + 12] = fr(fr(fr(fr(a00 * b30) + fr(a10 * b31)) + fr(a20 * b32)) + fr(a30 * b33));
  out[outOff + 13] = fr(fr(fr(fr(a01 * b30) + fr(a11 * b31)) + fr(a21 * b32)) + fr(a31 * b33));
  out[outOff + 14] = fr(fr(fr(fr(a02 * b30) + fr(a12 * b31)) + fr(a22 * b32)) + fr(a32 * b33));
  out[outOff + 15] = fr(fr(fr(fr(a03 * b30) + fr(a13 * b31)) + fr(a23 * b32)) + fr(a33 * b33));
}

export function mat4MulBatchJs(
  a: Float32Array,
  b: Float32Array,
  out: Float32Array,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    const off = i << 4;
    mat4MulJs(a, b, out, off, off, off);
  }
}

export function frustumTestAabbJs(
  planes: Float32Array,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): number {
  const mnx = fr(minX), mny = fr(minY), mnz = fr(minZ);
  const mxx = fr(maxX), mxy = fr(maxY), mxz = fr(maxZ);
  let inside = true;
  for (let p = 0; p < 6; p++) {
    const o = p << 2;
    const nx = planes[o], ny = planes[o + 1], nz = planes[o + 2], d = planes[o + 3];
    const px = nx >= 0 ? mxx : mnx;
    const py = ny >= 0 ? mxy : mny;
    const pz = nz >= 0 ? mxz : mnz;
    const dotP = fr(fr(fr(fr(nx * px) + fr(ny * py)) + fr(nz * pz)) + d);
    if (dotP < 0) return p;
    if (inside) {
      const qx = nx >= 0 ? mnx : mxx;
      const qy = ny >= 0 ? mny : mxy;
      const qz = nz >= 0 ? mnz : mxz;
      const dotN = fr(fr(fr(fr(nx * qx) + fr(ny * qy)) + fr(nz * qz)) + d);
      if (dotN < 0) inside = false;
    }
  }
  return inside ? -2 : -1;
}

export function frustumTestAabbBatchJs(
  planes: Float32Array,
  aabbs: Float32Array,
  count: number,
  outResults: Int8Array,
): void {
  for (let i = 0; i < count; i++) {
    const o = i * 6;
    outResults[i] = frustumTestAabbJs(
      planes,
      aabbs[o],
      aabbs[o + 1],
      aabbs[o + 2],
      aabbs[o + 3],
      aabbs[o + 4],
      aabbs[o + 5],
    );
  }
}
