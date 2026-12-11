/**
 * Bit-exact 3D Perlin sample evaluation and SharedArrayBuffer protocol constants
 * shared by ComputePool, compute workers, Wasm kernels, and unit tests.
 * Matches `__mwPerlinLerp` in `src/launcher/boot.ts`.
 */

const GX = [1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0];
const GY = [1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1];
const GZ = [0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1];

export function evalPerlinSample(
  perms: ArrayLike<number>,
  ix: number,
  iy: number,
  iz: number,
  dx: number,
  dy: number,
  dz: number,
  fy0: number,
): number {
  const fr = Math.fround;
  const c0 = perms[ix & 255] & 255;
  const c1 = perms[(ix + 1) & 255] & 255;
  const c00 = perms[(c0 + iy) & 255] & 255;
  const c01 = perms[(c0 + iy + 1) & 255] & 255;
  const c10 = perms[(c1 + iy) & 255] & 255;
  const c11 = perms[(c1 + iy + 1) & 255] & 255;

  const p000 = perms[(c00 + iz) & 255] & 15;
  const p100 = perms[(c10 + iz) & 255] & 15;
  const p010 = perms[(c01 + iz) & 255] & 15;
  const p110 = perms[(c11 + iz) & 255] & 15;
  const p001 = perms[(c00 + iz + 1) & 255] & 15;
  const p101 = perms[(c10 + iz + 1) & 255] & 15;
  const p011 = perms[(c01 + iz + 1) & 255] & 15;
  const p111 = perms[(c11 + iz + 1) & 255] & 15;

  const dxm1 = fr(dx - 1);
  const dym1 = fr(dy - 1);
  const dzm1 = fr(dz - 1);

  const d000 = fr(fr(fr(GX[p000] * dx) + fr(GY[p000] * dy)) + fr(GZ[p000] * dz));
  const d100 = fr(fr(fr(GX[p100] * dxm1) + fr(GY[p100] * dy)) + fr(GZ[p100] * dz));
  const d010 = fr(fr(fr(GX[p010] * dx) + fr(GY[p010] * dym1)) + fr(GZ[p010] * dz));
  const d110 = fr(fr(fr(GX[p110] * dxm1) + fr(GY[p110] * dym1)) + fr(GZ[p110] * dz));
  const d001 = fr(fr(fr(GX[p001] * dx) + fr(GY[p001] * dy)) + fr(GZ[p001] * dzm1));
  const d101 = fr(fr(fr(GX[p101] * dxm1) + fr(GY[p101] * dy)) + fr(GZ[p101] * dzm1));
  const d011 = fr(fr(fr(GX[p011] * dx) + fr(GY[p011] * dym1)) + fr(GZ[p011] * dzm1));
  const d111 = fr(fr(fr(GX[p111] * dxm1) + fr(GY[p111] * dym1)) + fr(GZ[p111] * dzm1));

  const fx = fr(fr(fr(dx * dx) * dx) * fr(fr(dx * fr(fr(dx * 6) - 15)) + 10));
  const fy = fr(fr(fr(fy0 * fy0) * fy0) * fr(fr(fy0 * fr(fr(fy0 * 6) - 15)) + 10));
  const fz = fr(fr(fr(dz * dz) * dz) * fr(fr(dz * fr(fr(dz * 6) - 15)) + 10));

  const x00 = fr(d000 + fr(fx * fr(d100 - d000)));
  const x10 = fr(d010 + fr(fx * fr(d110 - d010)));
  const y0 = fr(x00 + fr(fy * fr(x10 - x00)));
  const x01 = fr(d001 + fr(fx * fr(d101 - d001)));
  const x11 = fr(d011 + fr(fx * fr(d111 - d011)));
  const y1 = fr(x01 + fr(fy * fr(x11 - x01)));

  return fr(y0 + fr(fz * fr(y1 - y0)));
}

// Per-worker control block stride: 16 int32s (64 bytes = 1 cache line to avoid false sharing)
export const SAB_CTRL_STRIDE = 16;

// Worker state transitions (ctrl[base + 0]):
//   0 = booting (not ready yet)
//   1 = idle/ready
//   2 = work dispatched (busy)
//  -1 = shutdown requested
//  -2 = worker fatal error
export const SAB_STATE_BOOTING = 0;
export const SAB_STATE_IDLE = 1;
export const SAB_STATE_BUSY = 2;
export const SAB_STATE_SHUTDOWN = -1;
export const SAB_STATE_ERROR = -2;

// Operations (ctrl[base + 1])
export const SAB_OP_PERLIN_GRID = 1;
export const SAB_OP_PERLIN_VOLUME = 2;
export const SAB_OP_SMEARED_PERLIN_VOLUME = 3;

// Grid op layout inside dataSab (indices in 4-byte i32/f32 words)
export const SAB_PERLIN_MAX_SAMPLES = 16384;
export const SAB_PERLIN_COORDS_INT_OFFSET = 256;
export const SAB_PERLIN_COORDS_FLOAT_OFFSET = 256 + SAB_PERLIN_MAX_SAMPLES * 3;
export const SAB_PERLIN_OUT_FLOAT_OFFSET = SAB_PERLIN_COORDS_FLOAT_OFFSET + SAB_PERLIN_MAX_SAMPLES * 4;

// Volume op layout inside the same dataSab (non-overlapping with perms[0..255] i32s)
// Bytes 0..1023:     perms (256 i32s; low byte of each is perm value)
// Bytes 1024..1087:  int params [sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, sliceBaseX, ...] (i32 offset 256)
// Bytes 1088..1151:  f64 params [ox, oy, oz, xzS, yS, amp, fudgeYScale, 0] (f64 offset 136)
// Bytes 1280..end:   vals float32 slice buffer (f32 offset 320)
export const SAB_VOL_INT_PARAMS_OFFSET = 256; // in i32 units (byte 1024)
export const SAB_VOL_F64_PARAMS_OFFSET = 136; // in f64 units (byte 1088)
export const SAB_VOL_VALS_FLOAT_OFFSET = 320; // in f32 units (byte 1280)
export const SAB_PERLIN_DATA_BYTES = Math.max(
  (SAB_PERLIN_OUT_FLOAT_OFFSET + SAB_PERLIN_MAX_SAMPLES) * 4,
  1024 * 1024, // 1 MB -> 261,824 floats capacity for parallel volume slices
);
export const SAB_VOL_MAX_FLOATS = (SAB_PERLIN_DATA_BYTES >>> 2) - SAB_VOL_VALS_FLOAT_OFFSET;
