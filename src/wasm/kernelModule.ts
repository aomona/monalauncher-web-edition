/**
 * Builds deterministic WebAssembly SIMD128 and scalar fallback compute kernel modules
 * using `wasmEmitter.ts` (zero external build tools required).
 *
 * All floating-point and integer semantics are bit-exact with:
 * - `evalPerlinSample` in `src/natives/perlin.ts`
 * - `PerlinNoise.addToVolume` / `SmearedPerlinNoise.addToVolume` / `Beardifier` / `Climate$RTree` in `src/launcher/boot.ts`
 * - `src/wasm/jsFallback.ts`
 */

import {
  FAST_INV_SQRT_MAGIC,
  SMEAR_FUDGE_EPS,
  WASM_BEARD_KERNEL_OFFSET,
  WASM_INITIAL_PAGES,
  WASM_LIGHT_BORDER_MASK_OFFSET,
  WASM_LIGHT_INQUEUE_OFFSET,
  WASM_LIGHT_NIBBLES_OFFSET,
  WASM_LIGHT_OPACITY_OFFSET,
  WASM_LIGHT_QUEUE_OFFSET,
  WASM_LIGHT_SEEDS_OFFSET,
  WASM_LIGHT_UNPACKED_OFFSET,
  WASM_MAX_PAGES,
  WASM_PERLIN_GX_OFFSET,
  WASM_PERLIN_GY_OFFSET,
  WASM_PERLIN_GZ_OFFSET,
  WASM_PERLIN_PERMS_OFFSET,
  WASM_PERLIN_T00_OFFSET,
  WASM_PERLIN_T01_OFFSET,
  WASM_PERLIN_T10_OFFSET,
  WASM_PERLIN_T11_OFFSET,
  WASM_RTREE_STACK_OFFSET,
} from './memoryLayout.ts';
import { BlockType, FuncEmitter, ValType, WasmModuleBuilder } from './wasmEmitter.ts';

export interface KernelWasmExports {
  memory: WebAssembly.Memory;
  perlinAddToVolume(
    valsPtr: number,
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
    xStart: number,
    xEnd: number,
  ): void;
  smearedPerlinAddToVolume(
    valsPtr: number,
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
    xStart: number,
    xEnd: number,
  ): void;
  perlinEvalGrid(coordsIntPtr: number, coordsFloatPtr: number, outPtr: number, count: number): void;
  beardifierContrib(dx: number, dy: number, dz: number, yToGround: number): number;
  beardifierBatch(
    dxPtr: number,
    dyPtr: number,
    dzPtr: number,
    ytgPtr: number,
    outPtr: number,
    count: number,
    scale: number,
    accumulate: number,
  ): void;
  beardifierEvalPoint(
    x: number,
    y: number,
    z: number,
    boxesPtr: number,
    boxCount: number,
    junctionsPtr: number,
    junctionCount: number,
  ): number;
  rtreeSearch(
    nodesBase: number,
    nodeCount: number,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx: number,
  ): number;
  rtreeSearchBatch(
    nodesBase: number,
    nodeCount: number,
    targetsPtr: number,
    outPtr: number,
    count: number,
    initLastLeaf: number,
  ): void;
  dataLayerUnpack(nibblesPtr: number, outBytesPtr: number): void;
  dataLayerPack(bytesPtr: number, outNibblesPtr: number): void;
  dataLayerFill(nibblesPtr: number, lightLevel: number): void;
  dataLayerIsEmpty(nibblesPtr: number): number;
  lightPropagateBfs(seedCount: number, flags: number): number;
  mat4MulBatch(aPtr: number, bPtr: number, outPtr: number, count: number): void;
  frustumTestAabbBatch(planesPtr: number, aabbsPtr: number, outPtr: number, count: number): void;
}

function emitWrapCoord(f: FuncEmitter, coord: number, out: number): void {
  f.get(coord)
    .f64_const(-16777216.0)
    .f64_ge()
    .get(coord)
    .f64_const(16777216.0)
    .f64_lt()
    .i32_and()
    .if_(BlockType.f64)
    .get(coord)
    .else_()
    .get(coord)
    .get(coord)
    .f64_const(33554432.0)
    .f64_div()
    .f64_const(0.5)
    .f64_add()
    .f64_floor()
    .f64_const(33554432.0)
    .f64_mul()
    .f64_sub()
    .end()
    .set(out);
}

function emitFadeF32(f: FuncEmitter, t: number): void {
  // fr(fr(fr(t*t)*t) * fr(fr(t * fr(fr(t*6) - 15)) + 10))
  f.get(t)
    .get(t)
    .f32_mul()
    .get(t)
    .f32_mul()
    .get(t)
    .get(t)
    .f32_const(6.0)
    .f32_mul()
    .f32_const(15.0)
    .f32_sub()
    .f32_mul()
    .f32_const(10.0)
    .f32_add()
    .f32_mul();
}

function emitFadeF32x4(f: FuncEmitter, v: number, v6: number, v15: number, v10: number): void {
  f.get(v)
    .get(v)
    .f32x4_mul()
    .get(v)
    .f32x4_mul()
    .get(v)
    .get(v)
    .get(v6)
    .f32x4_mul()
    .get(v15)
    .f32x4_sub()
    .f32x4_mul()
    .get(v10)
    .f32x4_add()
    .f32x4_mul();
}

function emitPermByte(f: FuncEmitter, emitIdx: () => void): void {
  emitIdx();
  f.i32_const(255).i32_and().i32_load8_u(WASM_PERLIN_PERMS_OFFSET);
}

/**
 * Compute y-sample parameters for index `yiLocal`:
 * writes `iyOut` (i32), `dyOut` (f32), `fy0Out` (f32).
 */
function emitComputeYCoord(
  f: FuncEmitter,
  isSmeared: boolean,
  mbY: number,
  stY: number,
  yS: number,
  oy: number,
  fudgeYScale: number,
  yiExpr: () => void,
  byTmp: number,
  wyTmp: number,
  syTmp: number,
  flTmp: number,
  dyDTmp: number,
  baseTmp: number,
  iyOut: number,
  dyOut: number,
  fy0Out: number,
): void {
  // by = (mbY + yi * stY) * yS
  f.get(mbY);
  yiExpr();
  f.get(stY).i32_mul().i32_add().f64_convert_i32_s().get(yS).f64_mul().set(byTmp);
  emitWrapCoord(f, byTmp, wyTmp);
  // sy = wy + oy; fl = floor(sy); iy = trunc_sat(fl); dyD = sy - fl
  f.get(wyTmp).get(oy).f64_add().tee(syTmp).f64_floor().tee(flTmp).i32_trunc_sat_f64_s().set(iyOut);
  f.get(syTmp).get(flTmp).f64_sub().set(dyDTmp);

  if (!isSmeared) {
    f.get(dyDTmp).f32_demote_f64().tee(dyOut).set(fy0Out);
  } else {
    f.get(dyDTmp).f32_demote_f64().set(fy0Out);
    // base = (by >= 0 && by < dyD) ? by : dyD
    f.get(byTmp)
      .f64_const(0.0)
      .f64_ge()
      .get(byTmp)
      .get(dyDTmp)
      .f64_lt()
      .i32_and()
      .if_(BlockType.f64)
      .get(byTmp)
      .else_()
      .get(dyDTmp)
      .end()
      .set(baseTmp);
    // fudge = floor(base / fudgeYScale + SMEAR_FUDGE_EPS) * fudgeYScale
    // dy = f32(dyD - fudge)
    f.get(dyDTmp)
      .get(baseTmp)
      .get(fudgeYScale)
      .f64_div()
      .f64_const(SMEAR_FUDGE_EPS)
      .f64_add()
      .f64_floor()
      .get(fudgeYScale)
      .f64_mul()
      .f64_sub()
      .f32_demote_f64()
      .set(dyOut);
  }
}

function buildKernelWasm(useSimd: boolean): Uint8Array {
  const mod = new WasmModuleBuilder(WASM_INITIAL_PAGES, WASM_MAX_PAGES);

  // ---------------------------------------------------------------------------
  // Internal helper: evalPerlinCornerSample (uses precomputed T00..T11 + GY)
  // params: (c0:i32, c1:i32, iz:i32, iy:i32, dy:f32, fx:f32, fy:f32, fz:f32) -> f32
  // ---------------------------------------------------------------------------
  const evalPrecompCornerFn = mod.addFunction(
    '_evalPrecompCorner',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.f32, ValType.f32, ValType.f32, ValType.f32],
    [ValType.f32],
    (f) => {
      const [c0, c1, iz, iy, dy, fx, fy, fz] = [0, 1, 2, 3, 4, 5, 6, 7];
      const [c00, c01, c10, c11, iz1] = f.locals(ValType.i32, 5);
      const [p0, p1, p2, p3, p4, p5, p6, p7] = f.locals(ValType.i32, 8);
      const dym1 = f.local(ValType.f32);

      emitPermByte(f, () => f.get(c0).get(iy).i32_add());
      f.set(c00);
      emitPermByte(f, () => f.get(c0).get(iy).i32_add().i32_const(1).i32_add());
      f.set(c01);
      emitPermByte(f, () => f.get(c1).get(iy).i32_add());
      f.set(c10);
      emitPermByte(f, () => f.get(c1).get(iy).i32_add().i32_const(1).i32_add());
      f.set(c11);
      f.get(iz).i32_const(1).i32_add().set(iz1);

      const loadP = (cx: number, zLoc: number, dst: number) => {
        emitPermByte(f, () => f.get(cx).get(zLoc).i32_add());
        f.i32_const(15).i32_and().i32_const(2).i32_shl().set(dst);
      };
      loadP(c00, iz, p0);
      loadP(c10, iz, p1);
      loadP(c01, iz, p2);
      loadP(c11, iz, p3);
      loadP(c00, iz1, p4);
      loadP(c10, iz1, p5);
      loadP(c01, iz1, p6);
      loadP(c11, iz1, p7);

      f.get(dy).f32_const(1.0).f32_sub().set(dym1);

      if (useSimd) {
        // 4-corner SIMD:
        // vDxzA = [T00[p0], T00[p2], T01[p4], T01[p6]]
        // vDxzB = [T10[p1], T10[p3], T11[p5], T11[p7]]
        // vGyA  = [GY[p0],  GY[p2],  GY[p4],  GY[p6]]
        // vGyB  = [GY[p1],  GY[p3],  GY[p5],  GY[p7]]
        // vY    = [dy, dym1, dy, dym1]
        const [vDxzA, vDxzB, vGyA, vGyB, vY, vA, vB, vX, vYRes] = f.locals(ValType.v128, 9);

        f.get(p0).f32_load(WASM_PERLIN_T00_OFFSET).f32x4_splat()
          .get(p2).f32_load(WASM_PERLIN_T00_OFFSET).f32x4_replace_lane(1)
          .get(p4).f32_load(WASM_PERLIN_T01_OFFSET).f32x4_replace_lane(2)
          .get(p6).f32_load(WASM_PERLIN_T01_OFFSET).f32x4_replace_lane(3)
          .set(vDxzA);

        f.get(p1).f32_load(WASM_PERLIN_T10_OFFSET).f32x4_splat()
          .get(p3).f32_load(WASM_PERLIN_T10_OFFSET).f32x4_replace_lane(1)
          .get(p5).f32_load(WASM_PERLIN_T11_OFFSET).f32x4_replace_lane(2)
          .get(p7).f32_load(WASM_PERLIN_T11_OFFSET).f32x4_replace_lane(3)
          .set(vDxzB);

        f.get(p0).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_splat()
          .get(p2).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_replace_lane(1)
          .get(p4).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_replace_lane(2)
          .get(p6).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_replace_lane(3)
          .set(vGyA);

        f.get(p1).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_splat()
          .get(p3).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_replace_lane(1)
          .get(p5).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_replace_lane(2)
          .get(p7).f32_load(WASM_PERLIN_GY_OFFSET).f32x4_replace_lane(3)
          .set(vGyB);

        f.get(dy).f32x4_splat()
          .get(dym1).f32x4_replace_lane(1)
          .get(dym1).f32x4_replace_lane(3)
          .set(vY);

        // vA = vDxzA + vGyA * vY  = [n000, n010, n001, n011]
        f.get(vDxzA).get(vGyA).get(vY).f32x4_mul().f32x4_add().set(vA);
        // vB = vDxzB + vGyB * vY  = [n100, n110, n101, n111]
        f.get(vDxzB).get(vGyB).get(vY).f32x4_mul().f32x4_add().set(vB);
        // vX = vA + fx * (vB - vA) = [x00, x10, x01, x11]
        f.get(vA).get(fx).f32x4_splat().get(vB).get(vA).f32x4_sub().f32x4_mul().f32x4_add().set(vX);

        // vX0 = [x00, x01, ...], vX1 = [x10, x11, ...]
        // vYRes = vX0 + fy * (vX1 - vX0) = [y0, y1, ...]
        const vX0 = vA;
        const vX1 = vB;
        f.get(vX).get(vX).i32x4_shuffle(0, 2, 0, 2).set(vX0);
        f.get(vX).get(vX).i32x4_shuffle(1, 3, 1, 3).set(vX1);
        f.get(vX0).get(fy).f32x4_splat().get(vX1).get(vX0).f32x4_sub().f32x4_mul().f32x4_add().set(vYRes);

        // return y0 + fz * (y1 - y0)
        f.get(vYRes).f32x4_extract_lane(0)
          .get(fz)
          .get(vYRes).f32x4_extract_lane(1)
          .get(vYRes).f32x4_extract_lane(0)
          .f32_sub()
          .f32_mul()
          .f32_add();
      } else {
        const [n000, n100, n010, n110, n001, n101, n011, n111] = f.locals(ValType.f32, 8);
        const [x00, x10, y0, x01, x11, y1] = f.locals(ValType.f32, 6);

        const dot = (pLoc: number, tblOff: number, yVal: number, dst: number) => {
          f.get(pLoc).f32_load(tblOff)
            .get(pLoc).f32_load(WASM_PERLIN_GY_OFFSET)
            .get(yVal).f32_mul()
            .f32_add()
            .set(dst);
        };
        dot(p0, WASM_PERLIN_T00_OFFSET, dy, n000);
        dot(p1, WASM_PERLIN_T10_OFFSET, dy, n100);
        dot(p2, WASM_PERLIN_T00_OFFSET, dym1, n010);
        dot(p3, WASM_PERLIN_T10_OFFSET, dym1, n110);
        dot(p4, WASM_PERLIN_T01_OFFSET, dy, n001);
        dot(p5, WASM_PERLIN_T11_OFFSET, dy, n101);
        dot(p6, WASM_PERLIN_T01_OFFSET, dym1, n011);
        dot(p7, WASM_PERLIN_T11_OFFSET, dym1, n111);

        f.get(n000).get(fx).get(n100).get(n000).f32_sub().f32_mul().f32_add().set(x00);
        f.get(n010).get(fx).get(n110).get(n010).f32_sub().f32_mul().f32_add().set(x10);
        f.get(x00).get(fy).get(x10).get(x00).f32_sub().f32_mul().f32_add().set(y0);
        f.get(n001).get(fx).get(n101).get(n001).f32_sub().f32_mul().f32_add().set(x01);
        f.get(n011).get(fx).get(n111).get(n011).f32_sub().f32_mul().f32_add().set(x11);
        f.get(x01).get(fy).get(x11).get(x01).f32_sub().f32_mul().f32_add().set(y1);
        f.get(y0).get(fz).get(y1).get(y0).f32_sub().f32_mul().f32_add();
      }
    },
    false,
  );

  // ---------------------------------------------------------------------------
  // 1 & 2. perlinAddToVolume & smearedPerlinAddToVolume
  // ---------------------------------------------------------------------------
  const addPerlinVolumeFunc = (name: string, isSmeared: boolean) => {
    const params: (typeof ValType)[keyof typeof ValType][] = isSmeared
      ? [
          ValType.i32, // 0: valsPtr (start of [xStart..xEnd) slice)
          ValType.i32, // 1: sX
          ValType.i32, // 2: sY
          ValType.i32, // 3: sZ
          ValType.i32, // 4: mbX
          ValType.i32, // 5: mbY
          ValType.i32, // 6: mbZ
          ValType.i32, // 7: stX
          ValType.i32, // 8: stY
          ValType.i32, // 9: stZ
          ValType.f64, // 10: ox
          ValType.f64, // 11: oy
          ValType.f64, // 12: oz
          ValType.f64, // 13: xzS
          ValType.f64, // 14: yS
          ValType.f32, // 15: amp
          ValType.f64, // 16: fudgeYScale
          ValType.i32, // 17: xStart
          ValType.i32, // 18: xEnd
        ]
      : [
          ValType.i32, // 0: valsPtr
          ValType.i32, // 1: sX
          ValType.i32, // 2: sY
          ValType.i32, // 3: sZ
          ValType.i32, // 4: mbX
          ValType.i32, // 5: mbY
          ValType.i32, // 6: mbZ
          ValType.i32, // 7: stX
          ValType.i32, // 8: stY
          ValType.i32, // 9: stZ
          ValType.f64, // 10: ox
          ValType.f64, // 11: oy
          ValType.f64, // 12: oz
          ValType.f64, // 13: xzS
          ValType.f64, // 14: yS
          ValType.f32, // 15: amp
          ValType.i32, // 16: xStart
          ValType.i32, // 17: xEnd
        ];

    mod.addFunction(name, params, [], (f) => {
      const valsPtr = 0;
      const sX = 1, sY = 2, sZ = 3;
      const mbX = 4, mbY = 5, mbZ = 6;
      const stX = 7, stY = 8, stZ = 9;
      const ox = 10, oy = 11, oz = 12;
      const xzS = 13, yS = 14, amp = 15;
      const fudgeYScale = isSmeared ? 16 : 14; // unused if !isSmeared
      const xStart = isSmeared ? 17 : 16;
      const xEnd = isSmeared ? 18 : 17;

      const [xi, zi, yi, outPtr, ix, iz, iz1, c0, c1, prevIy, endX] = f.locals(ValType.i32, 11);
      const [c00, c01, c10, c11, p0, p1, p2, p3, p4, p5, p6, p7] = f.locals(ValType.i32, 12);
      const [bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp] = f.locals(ValType.f64, 6);
      const [dx, dxm1, fx, dz, dzm1, fz, dy0, fy0_0, fyS, nvS] = f.locals(ValType.f32, 10);

      // Clamp xStart / xEnd
      f.get(xStart).i32_const(0).i32_lt_s().if_().i32_const(0).set(xStart).end();
      f.get(xEnd).get(sX).i32_gt_s().if_().get(sX).set(endX).else_().get(xEnd).set(endX).end();
      f.get(xStart).get(endX).i32_ge_s()
        .get(sY).i32_const(0).i32_le_s().i32_or()
        .get(sZ).i32_const(0).i32_le_s().i32_or()
        .if_().return_().end();

      f.get(valsPtr).set(outPtr);

      // Extra locals for SIMD 4-Y-wide fast path
      let vAmp = 0, vOne = 0, v6 = 0, v15 = 0, v10 = 0, vFx = 0, vFz = 0;
      let vDx = 0, vDxm1 = 0, vDz = 0, vDzm1 = 0;
      let vDxz0 = 0, vDxz1 = 0, vDxz2 = 0, vDxz3 = 0, vDxz4 = 0, vDxz5 = 0, vDxz6 = 0, vDxz7 = 0;
      let vGy0 = 0, vGy1 = 0, vGy2 = 0, vGy3 = 0, vGy4 = 0, vGy5 = 0, vGy6 = 0, vGy7 = 0;
      let vDy = 0, vDym1 = 0, vFy0 = 0, vFy = 0;
      let vN000 = 0, vN100 = 0, vN010 = 0, vN110 = 0, vN001 = 0, vN101 = 0, vN011 = 0, vN111 = 0;
      let vX00 = 0, vX10 = 0, vY0 = 0, vX01 = 0, vX11 = 0, vY1 = 0, vNv = 0;
      let iy0 = 0, iy1 = 0, iy2 = 0, iy3 = 0;
      let dy1 = 0, dy2 = 0, dy3 = 0, fy0_1 = 0, fy0_2 = 0, fy0_3 = 0;
      // Scalar cached corners
      let dxz0 = 0, dxz1 = 0, dxz2 = 0, dxz3 = 0, dxz4 = 0, dxz5 = 0, dxz6 = 0, dxz7 = 0;
      let gy0 = 0, gy1 = 0, gy2 = 0, gy3 = 0, gy4 = 0, gy5 = 0, gy6 = 0, gy7 = 0;
      let dym1S = 0, n000S = 0, n100S = 0, n010S = 0, n110S = 0, n001S = 0, n101S = 0, n011S = 0, n111S = 0;
      let x00S = 0, x10S = 0, y0S = 0, x01S = 0, x11S = 0, y1S = 0;

      if (useSimd) {
        [iy0, iy1, iy2, iy3] = f.locals(ValType.i32, 4);
        [dy1, dy2, dy3, fy0_1, fy0_2, fy0_3] = f.locals(ValType.f32, 6);
        [vAmp, vOne, v6, v15, v10, vFx, vFz, vDx, vDxm1, vDz, vDzm1] = f.locals(ValType.v128, 11);
        [vDxz0, vDxz1, vDxz2, vDxz3, vDxz4, vDxz5, vDxz6, vDxz7] = f.locals(ValType.v128, 8);
        [vGy0, vGy1, vGy2, vGy3, vGy4, vGy5, vGy6, vGy7] = f.locals(ValType.v128, 8);
        [vDy, vDym1, vFy0, vFy] = f.locals(ValType.v128, 4);
        [vN000, vN100, vN010, vN110, vN001, vN101, vN011, vN111] = f.locals(ValType.v128, 8);
        [vX00, vX10, vY0, vX01, vX11, vY1, vNv] = f.locals(ValType.v128, 7);

        f.get(amp).f32x4_splat().set(vAmp);
        f.f32_const(1.0).f32x4_splat().set(vOne);
        f.f32_const(6.0).f32x4_splat().set(v6);
        f.f32_const(15.0).f32x4_splat().set(v15);
        f.f32_const(10.0).f32x4_splat().set(v10);
      } else {
        iy0 = f.local(ValType.i32);
        [dxz0, dxz1, dxz2, dxz3, dxz4, dxz5, dxz6, dxz7] = f.locals(ValType.f32, 8);
        [gy0, gy1, gy2, gy3, gy4, gy5, gy6, gy7] = f.locals(ValType.f32, 8);
        [dym1S, n000S, n100S, n010S, n110S, n001S, n101S, n011S, n111S] = f.locals(ValType.f32, 9);
        [x00S, x10S, y0S, x01S, x11S, y1S] = f.locals(ValType.f32, 6);
      }

      // Outer X loop: for (xi = xStart; xi < endX; xi++)
      f.get(xStart).set(xi);
      f.loop();
      {
        // bx = (mbX + xi * stX) * xzS
        f.get(mbX).get(xi).get(stX).i32_mul().i32_add().f64_convert_i32_s().get(xzS).f64_mul().set(bTmp);
        emitWrapCoord(f, bTmp, wTmp);
        f.get(wTmp).get(ox).f64_add().tee(sTmp).f64_floor().tee(flTmp).i32_trunc_sat_f64_s().set(ix);
        f.get(sTmp).get(flTmp).f64_sub().f32_demote_f64().set(dx);
        emitFadeF32(f, dx);
        f.set(fx);
        f.get(dx).f32_const(1.0).f32_sub().set(dxm1);
        emitPermByte(f, () => f.get(ix));
        f.set(c0);
        emitPermByte(f, () => f.get(ix).i32_const(1).i32_add());
        f.set(c1);

        if (useSimd) {
          f.get(fx).f32x4_splat().set(vFx);
          f.get(dx).f32x4_splat().set(vDx);
          f.get(dxm1).f32x4_splat().set(vDxm1);
        }

        // Middle Z loop: for (zi = 0; zi < sZ; zi++)
        f.i32_const(0).set(zi);
        f.loop();
        {
          f.get(mbZ).get(zi).get(stZ).i32_mul().i32_add().f64_convert_i32_s().get(xzS).f64_mul().set(bTmp);
          emitWrapCoord(f, bTmp, wTmp);
          f.get(wTmp).get(oz).f64_add().tee(sTmp).f64_floor().tee(flTmp).i32_trunc_sat_f64_s().set(iz);
          f.get(iz).i32_const(1).i32_add().set(iz1);
          f.get(sTmp).get(flTmp).f64_sub().f32_demote_f64().set(dz);
          emitFadeF32(f, dz);
          f.set(fz);
          f.get(dz).f32_const(1.0).f32_sub().set(dzm1);
          f.i32_const(-2147483648).set(prevIy);

          if (useSimd) {
            f.get(fz).f32x4_splat().set(vFz);
            f.get(dz).f32x4_splat().set(vDz);
            f.get(dzm1).f32x4_splat().set(vDzm1);

            // Precompute T00, T10, T01, T11 for all 16 gradients in 4 SIMD chunks
            const vGx = vN000;
            const vGz = vN100;
            const vGxDx = vN010;
            const vGxDxm1 = vN110;
            const vGzDz = vN001;
            const vGzDzm1 = vN101;
            for (let k = 0; k < 64; k += 16) {
              f.i32_const(WASM_PERLIN_GX_OFFSET + k).v128_load(0, 4).set(vGx);
              f.i32_const(WASM_PERLIN_GZ_OFFSET + k).v128_load(0, 4).set(vGz);
              f.get(vGx).get(vDx).f32x4_mul().set(vGxDx);
              f.get(vGx).get(vDxm1).f32x4_mul().set(vGxDxm1);
              f.get(vGz).get(vDz).f32x4_mul().set(vGzDz);
              f.get(vGz).get(vDzm1).f32x4_mul().set(vGzDzm1);

              f.i32_const(WASM_PERLIN_T00_OFFSET + k).get(vGxDx).get(vGzDz).f32x4_add().v128_store(0, 4);
              f.i32_const(WASM_PERLIN_T10_OFFSET + k).get(vGxDxm1).get(vGzDz).f32x4_add().v128_store(0, 4);
              f.i32_const(WASM_PERLIN_T01_OFFSET + k).get(vGxDx).get(vGzDzm1).f32x4_add().v128_store(0, 4);
              f.i32_const(WASM_PERLIN_T11_OFFSET + k).get(vGxDxm1).get(vGzDzm1).f32x4_add().v128_store(0, 4);
            }

            // Inner Y loop: 4-wide SIMD when yi + 4 <= sY
            f.i32_const(0).set(yi);
            f.block();
            f.loop();
            {
              // if (yi + 4 > sY) break to scalar/4-corner tail
              f.get(yi).i32_const(4).i32_add().get(sY).i32_gt_s().br_if(1);

              // Compute 4 Y samples (iy0..iy3, dy0..dy3, fy0_0..fy0_3)
              emitComputeYCoord(f, isSmeared, mbY, stY, yS, oy, fudgeYScale, () => f.get(yi), bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp, iy0, dy0, fy0_0);
              emitComputeYCoord(f, isSmeared, mbY, stY, yS, oy, fudgeYScale, () => f.get(yi).i32_const(1).i32_add(), bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp, iy1, dy1, fy0_1);
              emitComputeYCoord(f, isSmeared, mbY, stY, yS, oy, fudgeYScale, () => f.get(yi).i32_const(2).i32_add(), bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp, iy2, dy2, fy0_2);
              emitComputeYCoord(f, isSmeared, mbY, stY, yS, oy, fudgeYScale, () => f.get(yi).i32_const(3).i32_add(), bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp, iy3, dy3, fy0_3);

              // Pack vFy0 = [fy0_0, fy0_1, fy0_2, fy0_3] and compute 4-wide vFy
              f.get(fy0_0).f32x4_splat()
                .get(fy0_1).f32x4_replace_lane(1)
                .get(fy0_2).f32x4_replace_lane(2)
                .get(fy0_3).f32x4_replace_lane(3)
                .set(vFy0);
              emitFadeF32x4(f, vFy0, v6, v15, v10);
              f.set(vFy);

              // Check if iy0 == iy1 && iy0 == iy2 && iy0 == iy3
              f.get(iy0).get(iy1).i32_eq()
                .get(iy0).get(iy2).i32_eq().i32_and()
                .get(iy0).get(iy3).i32_eq().i32_and()
                .if_();
              {
                // FAST PATH: all 4 Y samples share the exact same iy!
                f.get(iy0).get(prevIy).i32_ne().if_();
                {
                  emitPermByte(f, () => f.get(c0).get(iy0).i32_add());
                  f.set(c00);
                  emitPermByte(f, () => f.get(c0).get(iy0).i32_add().i32_const(1).i32_add());
                  f.set(c01);
                  emitPermByte(f, () => f.get(c1).get(iy0).i32_add());
                  f.set(c10);
                  emitPermByte(f, () => f.get(c1).get(iy0).i32_add().i32_const(1).i32_add());
                  f.set(c11);

                  const splatCorner = (cx: number, zLoc: number, tblOff: number, vDxz: number, vGy: number) => {
                    emitPermByte(f, () => f.get(cx).get(zLoc).i32_add());
                    f.i32_const(15).i32_and().i32_const(2).i32_shl().tee(p0);
                    f.v128_load32_splat(tblOff).set(vDxz);
                    f.get(p0).v128_load32_splat(WASM_PERLIN_GY_OFFSET).set(vGy);
                  };
                  splatCorner(c00, iz, WASM_PERLIN_T00_OFFSET, vDxz0, vGy0);
                  splatCorner(c10, iz, WASM_PERLIN_T10_OFFSET, vDxz1, vGy1);
                  splatCorner(c01, iz, WASM_PERLIN_T00_OFFSET, vDxz2, vGy2);
                  splatCorner(c11, iz, WASM_PERLIN_T10_OFFSET, vDxz3, vGy3);
                  splatCorner(c00, iz1, WASM_PERLIN_T01_OFFSET, vDxz4, vGy4);
                  splatCorner(c10, iz1, WASM_PERLIN_T11_OFFSET, vDxz5, vGy5);
                  splatCorner(c01, iz1, WASM_PERLIN_T01_OFFSET, vDxz6, vGy6);
                  splatCorner(c11, iz1, WASM_PERLIN_T11_OFFSET, vDxz7, vGy7);
                  f.get(iy0).set(prevIy);
                }
                f.end();

                // Pack vDy = [dy0, dy1, dy2, dy3], vDym1 = vDy - 1
                f.get(dy0).f32x4_splat()
                  .get(dy1).f32x4_replace_lane(1)
                  .get(dy2).f32x4_replace_lane(2)
                  .get(dy3).f32x4_replace_lane(3)
                  .tee(vDy)
                  .get(vOne).f32x4_sub().set(vDym1);

                // 8 corners across 4 Y samples in parallel!
                f.get(vDxz0).get(vGy0).get(vDy).f32x4_mul().f32x4_add().set(vN000);
                f.get(vDxz1).get(vGy1).get(vDy).f32x4_mul().f32x4_add().set(vN100);
                f.get(vDxz2).get(vGy2).get(vDym1).f32x4_mul().f32x4_add().set(vN010);
                f.get(vDxz3).get(vGy3).get(vDym1).f32x4_mul().f32x4_add().set(vN110);
                f.get(vDxz4).get(vGy4).get(vDy).f32x4_mul().f32x4_add().set(vN001);
                f.get(vDxz5).get(vGy5).get(vDy).f32x4_mul().f32x4_add().set(vN101);
                f.get(vDxz6).get(vGy6).get(vDym1).f32x4_mul().f32x4_add().set(vN011);
                f.get(vDxz7).get(vGy7).get(vDym1).f32x4_mul().f32x4_add().set(vN111);

                // Trilinear lerp across all 4 Y samples
                f.get(vN000).get(vFx).get(vN100).get(vN000).f32x4_sub().f32x4_mul().f32x4_add().set(vX00);
                f.get(vN010).get(vFx).get(vN110).get(vN010).f32x4_sub().f32x4_mul().f32x4_add().set(vX10);
                f.get(vX00).get(vFy).get(vX10).get(vX00).f32x4_sub().f32x4_mul().f32x4_add().set(vY0);
                f.get(vN001).get(vFx).get(vN101).get(vN001).f32x4_sub().f32x4_mul().f32x4_add().set(vX01);
                f.get(vN011).get(vFx).get(vN111).get(vN011).f32x4_sub().f32x4_mul().f32x4_add().set(vX11);
                f.get(vX01).get(vFy).get(vX11).get(vX01).f32x4_sub().f32x4_mul().f32x4_add().set(vY1);
                f.get(vY0).get(vFz).get(vY1).get(vY0).f32x4_sub().f32x4_mul().f32x4_add().set(vNv);

                // vals[out..out+3] += amp * vNv (align=2 because sY may not be multiple of 4)
                f.get(outPtr)
                  .get(outPtr).v128_load(0, 2)
                  .get(vAmp).get(vNv).f32x4_mul()
                  .f32x4_add()
                  .v128_store(0, 2);
              }
              f.else_();
              {
                // Varying iy within the 4 samples: evaluate each via 4-corner SIMD helper,
                // then do 4-wide f32x4 accumulate + store.
                f.get(c0).get(c1).get(iz).get(iy0).get(dy0).get(fx).get(vFy).f32x4_extract_lane(0).get(fz).call(evalPrecompCornerFn).f32x4_splat()
                  .get(c0).get(c1).get(iz).get(iy1).get(dy1).get(fx).get(vFy).f32x4_extract_lane(1).get(fz).call(evalPrecompCornerFn).f32x4_replace_lane(1)
                  .get(c0).get(c1).get(iz).get(iy2).get(dy2).get(fx).get(vFy).f32x4_extract_lane(2).get(fz).call(evalPrecompCornerFn).f32x4_replace_lane(2)
                  .get(c0).get(c1).get(iz).get(iy3).get(dy3).get(fx).get(vFy).f32x4_extract_lane(3).get(fz).call(evalPrecompCornerFn).f32x4_replace_lane(3)
                  .set(vNv);

                f.get(outPtr)
                  .get(outPtr).v128_load(0, 2)
                  .get(vAmp).get(vNv).f32x4_mul()
                  .f32x4_add()
                  .v128_store(0, 2);
              }
              f.end();

              f.get(yi).i32_const(4).i32_add().set(yi);
              f.get(outPtr).i32_const(16).i32_add().set(outPtr);
              f.br(0);
            }
            f.end();
            f.end();

            // Tail Y loop: remaining sY % 4 samples
            f.block();
            f.loop();
            {
              f.get(yi).get(sY).i32_ge_s().br_if(1);
              emitComputeYCoord(f, isSmeared, mbY, stY, yS, oy, fudgeYScale, () => f.get(yi), bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp, iy0, dy0, fy0_0);
              emitFadeF32(f, fy0_0);
              f.set(fyS);
              f.get(c0).get(c1).get(iz).get(iy0).get(dy0).get(fx).get(fyS).get(fz).call(evalPrecompCornerFn).set(nvS);
              f.get(outPtr)
                .get(outPtr).f32_load()
                .get(amp).get(nvS).f32_mul()
                .f32_add()
                .f32_store();

              f.get(yi).i32_const(1).i32_add().set(yi);
              f.get(outPtr).i32_const(4).i32_add().set(outPtr);
              f.br(0);
            }
            f.end();
            f.end();
          } else {
            // Scalar Wasm fallback path
            f.i32_const(0).set(yi);
            f.loop();
            {
              emitComputeYCoord(f, isSmeared, mbY, stY, yS, oy, fudgeYScale, () => f.get(yi), bTmp, wTmp, sTmp, flTmp, dyDTmp, baseTmp, iy0, dy0, fy0_0);
              emitFadeF32(f, fy0_0);
              f.set(fyS);

              f.get(iy0).get(prevIy).i32_ne().if_();
              {
                emitPermByte(f, () => f.get(c0).get(iy0).i32_add());
                f.set(c00);
                emitPermByte(f, () => f.get(c0).get(iy0).i32_add().i32_const(1).i32_add());
                f.set(c01);
                emitPermByte(f, () => f.get(c1).get(iy0).i32_add());
                f.set(c10);
                emitPermByte(f, () => f.get(c1).get(iy0).i32_add().i32_const(1).i32_add());
                f.set(c11);

                const loadCorner = (cx: number, zLoc: number, xD: number, zD: number, dxzDst: number, gyDst: number, pLoc: number) => {
                  emitPermByte(f, () => f.get(cx).get(zLoc).i32_add());
                  f.i32_const(15).i32_and().i32_const(2).i32_shl().tee(pLoc);
                  f.f32_load(WASM_PERLIN_GX_OFFSET).get(xD).f32_mul()
                    .get(pLoc).f32_load(WASM_PERLIN_GZ_OFFSET).get(zD).f32_mul()
                    .f32_add().set(dxzDst);
                  f.get(pLoc).f32_load(WASM_PERLIN_GY_OFFSET).set(gyDst);
                };
                loadCorner(c00, iz, dx, dz, dxz0, gy0, p0);
                loadCorner(c10, iz, dxm1, dz, dxz1, gy1, p1);
                loadCorner(c01, iz, dx, dz, dxz2, gy2, p2);
                loadCorner(c11, iz, dxm1, dz, dxz3, gy3, p3);
                loadCorner(c00, iz1, dx, dzm1, dxz4, gy4, p4);
                loadCorner(c10, iz1, dxm1, dzm1, dxz5, gy5, p5);
                loadCorner(c01, iz1, dx, dzm1, dxz6, gy6, p6);
                loadCorner(c11, iz1, dxm1, dzm1, dxz7, gy7, p7);
                f.get(iy0).set(prevIy);
              }
              f.end();

              f.get(dy0).f32_const(1.0).f32_sub().set(dym1S);
              f.get(dxz0).get(gy0).get(dy0).f32_mul().f32_add().set(n000S);
              f.get(dxz1).get(gy1).get(dy0).f32_mul().f32_add().set(n100S);
              f.get(dxz2).get(gy2).get(dym1S).f32_mul().f32_add().set(n010S);
              f.get(dxz3).get(gy3).get(dym1S).f32_mul().f32_add().set(n110S);
              f.get(dxz4).get(gy4).get(dy0).f32_mul().f32_add().set(n001S);
              f.get(dxz5).get(gy5).get(dy0).f32_mul().f32_add().set(n101S);
              f.get(dxz6).get(gy6).get(dym1S).f32_mul().f32_add().set(n011S);
              f.get(dxz7).get(gy7).get(dym1S).f32_mul().f32_add().set(n111S);

              f.get(n000S).get(fx).get(n100S).get(n000S).f32_sub().f32_mul().f32_add().set(x00S);
              f.get(n010S).get(fx).get(n110S).get(n010S).f32_sub().f32_mul().f32_add().set(x10S);
              f.get(x00S).get(fyS).get(x10S).get(x00S).f32_sub().f32_mul().f32_add().set(y0S);
              f.get(n001S).get(fx).get(n101S).get(n001S).f32_sub().f32_mul().f32_add().set(x01S);
              f.get(n011S).get(fx).get(n111S).get(n011S).f32_sub().f32_mul().f32_add().set(x11S);
              f.get(x01S).get(fyS).get(x11S).get(x01S).f32_sub().f32_mul().f32_add().set(y1S);
              f.get(y0S).get(fz).get(y1S).get(y0S).f32_sub().f32_mul().f32_add().set(nvS);

              f.get(outPtr)
                .get(outPtr).f32_load()
                .get(amp).get(nvS).f32_mul()
                .f32_add()
                .f32_store();

              f.get(outPtr).i32_const(4).i32_add().set(outPtr);
              f.get(yi).i32_const(1).i32_add().tee(yi).get(sY).i32_lt_s().br_if(0);
            }
            f.end();
          }

          f.get(zi).i32_const(1).i32_add().tee(zi).get(sZ).i32_lt_s().br_if(0);
        }
        f.end();

        f.get(xi).i32_const(1).i32_add().tee(xi).get(endX).i32_lt_s().br_if(0);
      }
      f.end();
    });
  };

  addPerlinVolumeFunc('perlinAddToVolume', false);
  addPerlinVolumeFunc('smearedPerlinAddToVolume', true);

  // ---------------------------------------------------------------------------
  // 3. perlinEvalGrid(coordsIntPtr, coordsFloatPtr, outPtr, count)
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'perlinEvalGrid',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32],
    [],
    (f) => {
      const [ciPtr, cfPtr, outPtr, count] = [0, 1, 2, 3];
      const [i, ix, iy, iz, iz1, c0, c1, c00, c01, c10, c11] = f.locals(ValType.i32, 11);
      const [p0, p1, p2, p3, p4, p5, p6, p7] = f.locals(ValType.i32, 8);
      const [dx, dy, dz, fy0, dxm1, dym1, dzm1, fx, fy, fz] = f.locals(ValType.f32, 10);

      f.get(count).i32_const(0).i32_le_s().if_().return_().end();

      if (useSimd) {
        const [vOne, v6, v15, v10, vC, vCm1, vFin, vFade] = f.locals(ValType.v128, 8);
        const [vGxA, vGyA, vGzA, vGxB, vGyB, vGzB, vY, vZ, vA, vB, vX, vYRes] = f.locals(ValType.v128, 12);

        f.f32_const(1.0).f32x4_splat().set(vOne);
        f.f32_const(6.0).f32x4_splat().set(v6);
        f.f32_const(15.0).f32x4_splat().set(v15);
        f.f32_const(10.0).f32x4_splat().set(v10);

        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(ciPtr).i32_load(0).set(ix);
          f.get(ciPtr).i32_load(4).set(iy);
          f.get(ciPtr).i32_load(8).set(iz);
          f.get(iz).i32_const(1).i32_add().set(iz1);

          emitPermByte(f, () => f.get(ix));
          f.set(c0);
          emitPermByte(f, () => f.get(ix).i32_const(1).i32_add());
          f.set(c1);
          emitPermByte(f, () => f.get(c0).get(iy).i32_add());
          f.set(c00);
          emitPermByte(f, () => f.get(c0).get(iy).i32_add().i32_const(1).i32_add());
          f.set(c01);
          emitPermByte(f, () => f.get(c1).get(iy).i32_add());
          f.set(c10);
          emitPermByte(f, () => f.get(c1).get(iy).i32_add().i32_const(1).i32_add());
          f.set(c11);

          const loadP = (cx: number, zLoc: number, dst: number) => {
            emitPermByte(f, () => f.get(cx).get(zLoc).i32_add());
            f.i32_const(15).i32_and().i32_const(2).i32_shl().set(dst);
          };
          loadP(c00, iz, p0);
          loadP(c10, iz, p1);
          loadP(c01, iz, p2);
          loadP(c11, iz, p3);
          loadP(c00, iz1, p4);
          loadP(c10, iz1, p5);
          loadP(c01, iz1, p6);
          loadP(c11, iz1, p7);

          // Load [dx, dy, dz, fy0] and compute [dxm1, dym1, dzm1, _] + [fx, fy, fz, _]
          f.get(cfPtr).v128_load(0, 2).tee(vC).get(vOne).f32x4_sub().set(vCm1);
          f.get(vC).get(vC).i32x4_shuffle(0, 3, 2, 0).set(vFin);
          emitFadeF32x4(f, vFin, v6, v15, v10);
          f.set(vFade);

          // vY = [dy, dym1, dy, dym1], vZ = [dz, dz, dzm1, dzm1]
          f.get(vC).get(vCm1).i32x4_shuffle(1, 5, 1, 5).set(vY);
          f.get(vC).get(vCm1).i32x4_shuffle(2, 2, 6, 6).set(vZ);

          // Gather Gx, Gy, Gz for A=[p0,p2,p4,p6] and B=[p1,p3,p5,p7]
          const gather4 = (off: number, l0: number, l1: number, l2: number, l3: number, dst: number) => {
            f.get(l0).f32_load(off).f32x4_splat()
              .get(l1).f32_load(off).f32x4_replace_lane(1)
              .get(l2).f32_load(off).f32x4_replace_lane(2)
              .get(l3).f32_load(off).f32x4_replace_lane(3)
              .set(dst);
          };
          gather4(WASM_PERLIN_GX_OFFSET, p0, p2, p4, p6, vGxA);
          gather4(WASM_PERLIN_GY_OFFSET, p0, p2, p4, p6, vGyA);
          gather4(WASM_PERLIN_GZ_OFFSET, p0, p2, p4, p6, vGzA);
          gather4(WASM_PERLIN_GX_OFFSET, p1, p3, p5, p7, vGxB);
          gather4(WASM_PERLIN_GY_OFFSET, p1, p3, p5, p7, vGyB);
          gather4(WASM_PERLIN_GZ_OFFSET, p1, p3, p5, p7, vGzB);

          // Exact evalPerlinSample order: ((GX*dx + GY*dy) + GZ*dz)
          f.get(vGxA).get(vC).get(vC).i32x4_shuffle(0, 0, 0, 0).f32x4_mul()
            .get(vGyA).get(vY).f32x4_mul().f32x4_add()
            .get(vGzA).get(vZ).f32x4_mul().f32x4_add().set(vA);

          f.get(vGxB).get(vCm1).get(vCm1).i32x4_shuffle(0, 0, 0, 0).f32x4_mul()
            .get(vGyB).get(vY).f32x4_mul().f32x4_add()
            .get(vGzB).get(vZ).f32x4_mul().f32x4_add().set(vB);

          // vX = vA + fx * (vB - vA)
          f.get(vA)
            .get(vFade).get(vFade).i32x4_shuffle(0, 0, 0, 0)
            .get(vB).get(vA).f32x4_sub().f32x4_mul().f32x4_add().set(vX);

          // vYRes = [x00, x01] + fy * ([x10, x11] - [x00, x01])
          f.get(vX).get(vX).i32x4_shuffle(0, 2, 0, 2).set(vA);
          f.get(vX).get(vX).i32x4_shuffle(1, 3, 1, 3).set(vB);
          f.get(vA)
            .get(vFade).get(vFade).i32x4_shuffle(1, 1, 1, 1)
            .get(vB).get(vA).f32x4_sub().f32x4_mul().f32x4_add().set(vYRes);

          // out[i] = y0 + fz * (y1 - y0)
          f.get(outPtr)
            .get(vYRes).f32x4_extract_lane(0)
            .get(vFade).f32x4_extract_lane(2)
            .get(vYRes).f32x4_extract_lane(1)
            .get(vYRes).f32x4_extract_lane(0)
            .f32_sub().f32_mul().f32_add()
            .f32_store();

          f.get(ciPtr).i32_const(12).i32_add().set(ciPtr);
          f.get(cfPtr).i32_const(16).i32_add().set(cfPtr);
          f.get(outPtr).i32_const(4).i32_add().set(outPtr);
          f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
        }
        f.end();
      } else {
        const [d000, d100, d010, d110, d001, d101, d011, d111] = f.locals(ValType.f32, 8);
        const [x00, x10, y0, x01, x11, y1] = f.locals(ValType.f32, 6);

        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(ciPtr).i32_load(0).set(ix);
          f.get(ciPtr).i32_load(4).set(iy);
          f.get(ciPtr).i32_load(8).set(iz);
          f.get(iz).i32_const(1).i32_add().set(iz1);
          f.get(cfPtr).f32_load(0).set(dx);
          f.get(cfPtr).f32_load(4).set(dy);
          f.get(cfPtr).f32_load(8).set(dz);
          f.get(cfPtr).f32_load(12).set(fy0);

          emitPermByte(f, () => f.get(ix));
          f.set(c0);
          emitPermByte(f, () => f.get(ix).i32_const(1).i32_add());
          f.set(c1);
          emitPermByte(f, () => f.get(c0).get(iy).i32_add());
          f.set(c00);
          emitPermByte(f, () => f.get(c0).get(iy).i32_add().i32_const(1).i32_add());
          f.set(c01);
          emitPermByte(f, () => f.get(c1).get(iy).i32_add());
          f.set(c10);
          emitPermByte(f, () => f.get(c1).get(iy).i32_add().i32_const(1).i32_add());
          f.set(c11);

          const loadP = (cx: number, zLoc: number, dst: number) => {
            emitPermByte(f, () => f.get(cx).get(zLoc).i32_add());
            f.i32_const(15).i32_and().i32_const(2).i32_shl().set(dst);
          };
          loadP(c00, iz, p0);
          loadP(c10, iz, p1);
          loadP(c01, iz, p2);
          loadP(c11, iz, p3);
          loadP(c00, iz1, p4);
          loadP(c10, iz1, p5);
          loadP(c01, iz1, p6);
          loadP(c11, iz1, p7);

          f.get(dx).f32_const(1.0).f32_sub().set(dxm1);
          f.get(dy).f32_const(1.0).f32_sub().set(dym1);
          f.get(dz).f32_const(1.0).f32_sub().set(dzm1);

          const dot3 = (pLoc: number, vx: number, vy: number, vz: number, dst: number) => {
            f.get(pLoc).f32_load(WASM_PERLIN_GX_OFFSET).get(vx).f32_mul()
              .get(pLoc).f32_load(WASM_PERLIN_GY_OFFSET).get(vy).f32_mul().f32_add()
              .get(pLoc).f32_load(WASM_PERLIN_GZ_OFFSET).get(vz).f32_mul().f32_add()
              .set(dst);
          };
          dot3(p0, dx, dy, dz, d000);
          dot3(p1, dxm1, dy, dz, d100);
          dot3(p2, dx, dym1, dz, d010);
          dot3(p3, dxm1, dym1, dz, d110);
          dot3(p4, dx, dy, dzm1, d001);
          dot3(p5, dxm1, dy, dzm1, d101);
          dot3(p6, dx, dym1, dzm1, d011);
          dot3(p7, dxm1, dym1, dzm1, d111);

          emitFadeF32(f, dx); f.set(fx);
          emitFadeF32(f, fy0); f.set(fy);
          emitFadeF32(f, dz); f.set(fz);

          f.get(d000).get(fx).get(d100).get(d000).f32_sub().f32_mul().f32_add().set(x00);
          f.get(d010).get(fx).get(d110).get(d010).f32_sub().f32_mul().f32_add().set(x10);
          f.get(x00).get(fy).get(x10).get(x00).f32_sub().f32_mul().f32_add().set(y0);
          f.get(d001).get(fx).get(d101).get(d001).f32_sub().f32_mul().f32_add().set(x01);
          f.get(d011).get(fx).get(d111).get(d011).f32_sub().f32_mul().f32_add().set(x11);
          f.get(x01).get(fy).get(x11).get(x01).f32_sub().f32_mul().f32_add().set(y1);

          f.get(outPtr)
            .get(y0).get(fz).get(y1).get(y0).f32_sub().f32_mul().f32_add()
            .f32_store();

          f.get(ciPtr).i32_const(12).i32_add().set(ciPtr);
          f.get(cfPtr).i32_const(16).i32_add().set(cfPtr);
          f.get(outPtr).i32_const(4).i32_add().set(outPtr);
          f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
        }
        f.end();
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 4. beardifierContrib(dx, dy, dz, yToGround) -> f32
  // ---------------------------------------------------------------------------
  const beardContribFn = mod.addFunction(
    'beardifierContrib',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32],
    [ValType.f32],
    (f) => {
      const [dx, dy, dz, ytg] = [0, 1, 2, 3];
      const [ii, jj, kk] = f.locals(ValType.i32, 3);
      const [yOff, dSq, fac, fx, fz] = f.locals(ValType.f32, 5);
      const [x64, y64] = f.locals(ValType.f64, 2);

      f.get(dx).i32_const(12).i32_add().tee(ii).i32_const(24).i32_ge_u()
        .get(dy).i32_const(12).i32_add().tee(jj).i32_const(24).i32_ge_u().i32_or()
        .get(dz).i32_const(12).i32_add().tee(kk).i32_const(24).i32_ge_u().i32_or()
        .if_()
        .f32_const(0.0).return_()
        .end();

      // yOff = f32(f64(ytg) + 0.5)
      f.get(ytg).f64_convert_i32_s().f64_const(0.5).f64_add().f32_demote_f64().set(yOff);
      f.get(dx).f32_convert_i32_s().set(fx);
      f.get(dz).f32_convert_i32_s().set(fz);
      // dSq = ((fx*fx + yOff*yOff) + fz*fz)
      f.get(fx).get(fx).f32_mul().get(yOff).get(yOff).f32_mul().f32_add().get(fz).get(fz).f32_mul().f32_add().set(dSq);
      // x64 = f64(f32(dSq * 0.5))
      f.get(dSq).f32_const(0.5).f32_mul().f64_promote_f32().set(x64);
      // fastInvSqrt64(x64)
      f.i64_const(FAST_INV_SQRT_MAGIC)
        .get(x64).i64_reinterpret_f64().i64_const(1n).i64_shr_s()
        .i64_sub()
        .f64_reinterpret_i64()
        .tee(y64)
        .f64_const(1.5)
        .f64_const(0.5).get(x64).f64_mul().get(y64).f64_mul().get(y64).f64_mul()
        .f64_sub()
        .f64_mul()
        .f32_demote_f64();
      // fac = (-yOff * invSqrt) * 0.5
      f.get(yOff).f32_neg().f32_mul().f32_const(0.5).f32_mul().set(fac);
      // return fac * kernel[(kk*576 + ii*24 + jj) * 4]
      f.get(fac)
        .get(kk).i32_const(576).i32_mul()
        .get(ii).i32_const(24).i32_mul().i32_add()
        .get(jj).i32_add()
        .i32_const(2).i32_shl()
        .f32_load(WASM_BEARD_KERNEL_OFFSET)
        .f32_mul();
    },
  );

  // ---------------------------------------------------------------------------
  // 5. beardifierBatch(dxPtr, dyPtr, dzPtr, ytgPtr, outPtr, count, scale, accumulate)
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'beardifierBatch',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.f32, ValType.i32],
    [],
    (f) => {
      const [dxPtr, dyPtr, dzPtr, ytgPtr, outPtr, count, scale, accumulate] = [0, 1, 2, 3, 4, 5, 6, 7];
      const [i, ii, jj, kk, useScale] = f.locals(ValType.i32, 5);
      const valS = f.local(ValType.f32);

      f.get(count).i32_const(0).i32_le_s().if_().return_().end();
      f.get(scale).f32_const(1.0).f32_ne().set(useScale);

      f.i32_const(0).set(i);

      if (useSimd) {
        const [vZero32, vHalf32, vScale, vMagic, vHalf64, vOneFive64] = f.locals(ValType.v128, 6);
        const [vDx, vDz, vYOff, vDSq, vHalfDSq, vKern, vX64Lo, vX64Hi, vY64Lo, vY64Hi, vInvLo, vInvHi, vInv4, vRes] =
          f.locals(ValType.v128, 14);
        const [k0, k1, k2, k3] = f.locals(ValType.f32, 4);

        f.v128_const_f32x4(0, 0, 0, 0).set(vZero32);
        f.f32_const(0.5).f32x4_splat().set(vHalf32);
        f.get(scale).f32x4_splat().set(vScale);
        f.v128_const_i64x2(FAST_INV_SQRT_MAGIC, FAST_INV_SQRT_MAGIC).set(vMagic);
        f.v128_const_f64x2(0.5, 0.5).set(vHalf64);
        f.v128_const_f64x2(1.5, 1.5).set(vOneFive64);

        // 4-wide SIMD main loop
        f.block();
        f.loop();
        {
          f.get(i).i32_const(4).i32_add().get(count).i32_gt_s().br_if(1);

          // Gather 4 kernel lookups (0 if out of [0..23]^3)
          const lookupKern = (laneOff: number, kDst: number) => {
            f.get(dxPtr).i32_load(laneOff).i32_const(12).i32_add().tee(ii).i32_const(24).i32_ge_u()
              .get(dyPtr).i32_load(laneOff).i32_const(12).i32_add().tee(jj).i32_const(24).i32_ge_u().i32_or()
              .get(dzPtr).i32_load(laneOff).i32_const(12).i32_add().tee(kk).i32_const(24).i32_ge_u().i32_or()
              .if_(BlockType.f32)
              .f32_const(0.0)
              .else_()
              .get(kk).i32_const(576).i32_mul()
              .get(ii).i32_const(24).i32_mul().i32_add()
              .get(jj).i32_add()
              .i32_const(2).i32_shl()
              .f32_load(WASM_BEARD_KERNEL_OFFSET)
              .end()
              .set(kDst);
          };
          lookupKern(0, k0);
          lookupKern(4, k1);
          lookupKern(8, k2);
          lookupKern(12, k3);

          f.get(k0).f32x4_splat()
            .get(k1).f32x4_replace_lane(1)
            .get(k2).f32x4_replace_lane(2)
            .get(k3).f32x4_replace_lane(3)
            .set(vKern);

          // Skip math if all 4 lanes are out of bounds!
          f.get(vKern).v128_any_true().if_();
          {
            // vDx = f32x4(dx), vDz = f32x4(dz)
            f.get(dxPtr).v128_load(0, 2).f32x4_convert_i32x4_s().set(vDx);
            f.get(dzPtr).v128_load(0, 2).f32x4_convert_i32x4_s().set(vDz);
            // vYOff = f32x4(f64(ytg) + 0.5) via exact f32x4.convert + 0.5 (exact for |ytg| < 2^23,
            // and for full i32 exactness: ytg -> f64 + 0.5 -> f32)
            f.get(ytgPtr).i32_load(0).f64_convert_i32_s().f64_const(0.5).f64_add().f32_demote_f64().f32x4_splat()
              .get(ytgPtr).i32_load(4).f64_convert_i32_s().f64_const(0.5).f64_add().f32_demote_f64().f32x4_replace_lane(1)
              .get(ytgPtr).i32_load(8).f64_convert_i32_s().f64_const(0.5).f64_add().f32_demote_f64().f32x4_replace_lane(2)
              .get(ytgPtr).i32_load(12).f64_convert_i32_s().f64_const(0.5).f64_add().f32_demote_f64().f32x4_replace_lane(3)
              .set(vYOff);

            // vDSq = ((vDx*vDx + vYOff*vYOff) + vDz*vDz)
            f.get(vDx).get(vDx).f32x4_mul()
              .get(vYOff).get(vYOff).f32x4_mul().f32x4_add()
              .get(vDz).get(vDz).f32x4_mul().f32x4_add().set(vDSq);
            f.get(vDSq).get(vHalf32).f32x4_mul().set(vHalfDSq);

            // Promote lanes 0..1 and lanes 2..3 to f64x2 for bit-exact 64-bit fastInvSqrt!
            f.get(vHalfDSq).f64x2_promote_low_f32x4().set(vX64Lo);
            f.get(vHalfDSq).get(vHalfDSq).i32x4_shuffle(2, 3, 2, 3).f64x2_promote_low_f32x4().set(vX64Hi);

            // y64 = magic - (x64 >> 1); res = y64 * (1.5 - (((0.5 * x64) * y64) * y64))
            f.get(vMagic).get(vX64Lo).i32_const(1).i64x2_shr_s().i64x2_sub().set(vY64Lo);
            f.get(vY64Lo)
              .get(vOneFive64)
              .get(vHalf64).get(vX64Lo).f64x2_mul().get(vY64Lo).f64x2_mul().get(vY64Lo).f64x2_mul()
              .f64x2_sub()
              .f64x2_mul()
              .f32x4_demote_f64x2_zero()
              .set(vInvLo);

            f.get(vMagic).get(vX64Hi).i32_const(1).i64x2_shr_s().i64x2_sub().set(vY64Hi);
            f.get(vY64Hi)
              .get(vOneFive64)
              .get(vHalf64).get(vX64Hi).f64x2_mul().get(vY64Hi).f64x2_mul().get(vY64Hi).f64x2_mul()
              .f64x2_sub()
              .f64x2_mul()
              .f32x4_demote_f64x2_zero()
              .set(vInvHi);

            // Combine [inv0, inv1, inv2, inv3]
            f.get(vInvLo).get(vInvHi).i32x4_shuffle(0, 1, 4, 5).set(vInv4);

            // vRes = ((-vYOff * vInv4) * 0.5) * vKern, masked strictly to +0.0 for out-of-bounds lanes
            f.get(vYOff).f32x4_neg().get(vInv4).f32x4_mul().get(vHalf32).f32x4_mul().get(vKern).f32x4_mul()
              .get(vZero32)
              .get(vKern).get(vZero32).f32x4_gt()
              .v128_bitselect()
              .set(vRes);
            f.get(useScale).if_().get(vRes).get(vScale).f32x4_mul().set(vRes).end();

            f.get(accumulate).if_();
            {
              f.get(outPtr).get(outPtr).v128_load(0, 2).get(vRes).f32x4_add().v128_store(0, 2);
            }
            f.else_();
            {
              f.get(outPtr).get(vRes).v128_store(0, 2);
            }
            f.end();
          }
          f.else_();
          {
            // All 4 lanes out-of-bounds: if !accumulate, store 4 zeros
            f.get(accumulate).i32_eqz().if_();
            {
              f.get(outPtr).v128_const_f32x4(0, 0, 0, 0).v128_store(0, 2);
            }
            f.end();
          }
          f.end();

          f.get(dxPtr).i32_const(16).i32_add().set(dxPtr);
          f.get(dyPtr).i32_const(16).i32_add().set(dyPtr);
          f.get(dzPtr).i32_const(16).i32_add().set(dzPtr);
          f.get(ytgPtr).i32_const(16).i32_add().set(ytgPtr);
          f.get(outPtr).i32_const(16).i32_add().set(outPtr);
          f.get(i).i32_const(4).i32_add().set(i);
          f.br(0);
        }
        f.end();
        f.end();
      }

      // Scalar loop (handles all items in scalar module, or tail count % 4 in SIMD module)
      f.block();
      f.loop();
      {
        f.get(i).get(count).i32_ge_s().br_if(1);
        f.get(dxPtr).i32_load()
          .get(dyPtr).i32_load()
          .get(dzPtr).i32_load()
          .get(ytgPtr).i32_load()
          .call(beardContribFn)
          .set(valS);
        f.get(useScale).if_().get(valS).get(scale).f32_mul().set(valS).end();
        f.get(accumulate).if_();
        {
          f.get(outPtr).get(outPtr).f32_load().get(valS).f32_add().f32_store();
        }
        f.else_();
        {
          f.get(outPtr).get(valS).f32_store();
        }
        f.end();
        f.get(dxPtr).i32_const(4).i32_add().set(dxPtr);
        f.get(dyPtr).i32_const(4).i32_add().set(dyPtr);
        f.get(dzPtr).i32_const(4).i32_add().set(dzPtr);
        f.get(ytgPtr).i32_const(4).i32_add().set(ytgPtr);
        f.get(outPtr).i32_const(4).i32_add().set(outPtr);
        f.get(i).i32_const(1).i32_add().set(i);
        f.br(0);
      }
      f.end();
      f.end();
    },
  );

  // ---------------------------------------------------------------------------
  // 6. beardifierEvalPoint(x, y, z, boxesPtr, boxCount, junctionsPtr, junctionCount) -> f64
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'beardifierEvalPoint',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32],
    [ValType.f64],
    (f) => {
      const [x, y, z, boxesPtr, boxCount, juncPtr, juncCount] = [0, 1, 2, 3, 4, 5, 6];
      const [i, mode, minX, minY, minZ, maxX, maxY, maxZ, gd, dx, dy, dz, y0, dyToG, a, b] = f.locals(ValType.i32, 16);
      const [sum, len, dxf, dyf, dzf, bury] = f.locals(ValType.f64, 6);

      const emitMax0 = (exprA: () => void, exprB: () => void, dst: number) => {
        exprA(); f.set(a);
        exprB(); f.set(b);
        f.get(a).get(b).get(a).get(b).i32_gt_s().select().set(a);
        f.get(a).i32_const(0).get(a).i32_const(0).i32_gt_s().select().set(dst);
      };

      f.f64_const(0.0).set(sum);

      // Loop over boxes
      f.i32_const(0).set(i);
      f.block();
      f.loop();
      {
        f.get(i).get(boxCount).i32_ge_s().br_if(1);
        f.get(boxesPtr).i32_load(28).set(mode);
        f.get(mode).if_();
        {
          f.get(boxesPtr).i32_load(0).set(minX);
          f.get(boxesPtr).i32_load(4).set(minY);
          f.get(boxesPtr).i32_load(8).set(minZ);
          f.get(boxesPtr).i32_load(12).set(maxX);
          f.get(boxesPtr).i32_load(16).set(maxY);
          f.get(boxesPtr).i32_load(20).set(maxZ);
          f.get(boxesPtr).i32_load(24).set(gd);

          emitMax0(() => f.get(minX).get(x).i32_sub(), () => f.get(x).get(maxX).i32_sub(), dx);
          emitMax0(() => f.get(minZ).get(z).i32_sub(), () => f.get(z).get(maxZ).i32_sub(), dz);
          f.get(minY).get(gd).i32_add().set(y0);
          f.get(y).get(y0).i32_sub().set(dyToG);

          // mode == 2 (BEARD_THIN)
          f.get(mode).i32_const(2).i32_eq().if_();
          {
            f.get(sum)
              .get(dx).get(dyToG).get(dz).get(dyToG).call(beardContribFn).f64_promote_f32()
              .f64_const(0.8).f64_mul().f64_add().set(sum);
          }
          f.else_();
          {
            // mode == 3 (BEARD_BOX)
            f.get(mode).i32_const(3).i32_eq().if_();
            {
              emitMax0(() => f.get(y0).get(y).i32_sub(), () => f.get(y).get(maxY).i32_sub(), dy);
              f.get(sum)
                .get(dx).get(dy).get(dz).get(dyToG).call(beardContribFn).f64_promote_f32()
                .f64_const(0.8).f64_mul().f64_add().set(sum);
            }
            f.else_();
            {
              // mode == 1 (BURY) or mode == 4 (ENCAPSULATE)
              f.get(mode).i32_const(1).i32_eq().get(mode).i32_const(4).i32_eq().i32_or().if_();
              {
                f.get(mode).i32_const(1).i32_eq().if_();
                {
                  // BURY: MC 26.4 uses unscaled dx, dz and dyToGround * 0.5
                  f.get(dx).f64_convert_i32_s().set(dxf);
                  f.get(dyToG).f64_convert_i32_s().f64_const(0.5).f64_mul().set(dyf);
                  f.get(dz).f64_convert_i32_s().set(dzf);
                }
                f.else_();
                {
                  // ENCAPSULATE: box-clamped dy with all three axes halved
                  emitMax0(() => f.get(minY).get(y).i32_sub(), () => f.get(y).get(maxY).i32_sub(), dy);
                  f.get(dx).f64_convert_i32_s().f64_const(0.5).f64_mul().set(dxf);
                  f.get(dy).f64_convert_i32_s().f64_const(0.5).f64_mul().set(dyf);
                  f.get(dz).f64_convert_i32_s().f64_const(0.5).f64_mul().set(dzf);
                }
                f.end();
                f.get(dxf).get(dxf).f64_mul()
                  .get(dyf).get(dyf).f64_mul().f64_add()
                  .get(dzf).get(dzf).f64_mul().f64_add()
                  .f64_sqrt().set(len);
                f.get(len).f64_const(0.0).f64_le().if_(BlockType.f64)
                  .f64_const(1.0)
                  .else_()
                  .get(len).f64_const(6.0).f64_ge().if_(BlockType.f64)
                  .f64_const(0.0)
                  .else_()
                  .f64_const(1.0).get(len).f64_const(6.0).f64_div().f64_sub()
                  .end()
                  .end()
                  .set(bury);
                f.get(mode).i32_const(4).i32_eq().if_().get(bury).f64_const(0.8).f64_mul().set(bury).end();
                f.get(sum).get(bury).f64_add().set(sum);
              }
              f.end();
            }
            f.end();
          }
          f.end();
        }
        f.end();

        f.get(boxesPtr).i32_const(32).i32_add().set(boxesPtr);
        f.get(i).i32_const(1).i32_add().set(i);
        f.br(0);
      }
      f.end();
      f.end();

      // Loop over junctions
      f.i32_const(0).set(i);
      f.block();
      f.loop();
      {
        f.get(i).get(juncCount).i32_ge_s().br_if(1);
        f.get(x).get(juncPtr).i32_load(0).i32_sub().set(dx);
        f.get(y).get(juncPtr).i32_load(4).i32_sub().set(dy);
        f.get(z).get(juncPtr).i32_load(8).i32_sub().set(dz);
        f.get(sum)
          .get(dx).get(dy).get(dz).get(dy).call(beardContribFn).f64_promote_f32()
          .f64_const(0.4).f64_mul().f64_add().set(sum);
        f.get(juncPtr).i32_const(12).i32_add().set(juncPtr);
        f.get(i).i32_const(1).i32_add().set(i);
        f.br(0);
      }
      f.end();
      f.end();

      f.get(sum);
    },
  );

  // ---------------------------------------------------------------------------
  // 7. rtreeSearch(nodesBase, nodeCount, t0..t5, lastLeafNodeIdx) -> i32
  // ---------------------------------------------------------------------------
  const rtreeSearchFn = mod.addFunction(
    'rtreeSearch',
    [
      ValType.i32, // 0: nodesBase
      ValType.i32, // 1: nodeCount
      ValType.i32, // 2: t0
      ValType.i32, // 3: t1
      ValType.i32, // 4: t2
      ValType.i32, // 5: t3
      ValType.i32, // 6: t4
      ValType.i32, // 7: t5
      ValType.i32, // 8: lastLeafNodeIdx
    ],
    [ValType.i32],
    (f) => {
      const [nodesBase, nodeCount, t0, t1, t2, t3, t4, t5, lastLeaf] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
      const [bestNode, sp, cur, endIdx, ptr, cc, cs] = f.locals(ValType.i32, 7);
      const [bestDist, dist] = f.locals(ValType.i64, 2);

      // SIMD or scalar distance helpers
      let vTLo = 0, vTHi = 0, vOnes = 0, vZeros = 0, vMask3 = 0;
      let vL = 0, vM = 0, vD = 0, vSq0 = 0, vSq1 = 0, vSq2 = 0, vSq3 = 0, vSum2 = 0;
      let lS = 0, dS = 0;
      let d64S = 0;

      if (useSimd) {
        [vTLo, vTHi, vOnes, vZeros, vMask3, vL, vM, vD, vSq0, vSq1, vSq2, vSq3, vSum2] = f.locals(ValType.v128, 13);
      } else {
        [lS, dS] = f.locals(ValType.i32, 2);
        d64S = f.local(ValType.i64);
      }

      const emitComputeDist = (nodeIdxLoc: number, dstI64: number) => {
        f.get(nodesBase).get(nodeIdxLoc).i32_const(6).i32_shl().i32_add().set(ptr);
        if (useSimd) {
          // Lanes 0..3: l = t - max + 1; m = max(min - t, 0); d = l > 0 ? l : m
          f.get(vTLo).get(ptr).v128_load(16, 4).i32x4_sub().get(vOnes).i32x4_add().set(vL);
          f.get(ptr).v128_load(0, 4).get(vTLo).i32x4_sub().get(vZeros).i32x4_max_s().set(vM);
          f.get(vL).get(vM).get(vL).get(vZeros).i32x4_gt_s().v128_bitselect().set(vD);
          f.get(vD).get(vD).i64x2_extmul_low_i32x4_s().set(vSq0);
          f.get(vD).get(vD).i64x2_extmul_high_i32x4_s().set(vSq1);

          // Lanes 4..6 (lane 3 masked to 0!)
          f.get(vTHi).get(ptr).v128_load(48, 4).i32x4_sub().get(vOnes).i32x4_add().set(vL);
          f.get(ptr).v128_load(32, 4).get(vTHi).i32x4_sub().get(vZeros).i32x4_max_s().set(vM);
          f.get(vL).get(vM).get(vL).get(vZeros).i32x4_gt_s().v128_bitselect().get(vMask3).v128_and().set(vD);
          f.get(vD).get(vD).i64x2_extmul_low_i32x4_s().set(vSq2);
          f.get(vD).get(vD).i64x2_extmul_high_i32x4_s().set(vSq3);

          f.get(vSq0).get(vSq1).i64x2_add().get(vSq2).get(vSq3).i64x2_add().i64x2_add().set(vSum2);
          f.get(vSum2).i64x2_extract_lane(0).get(vSum2).i64x2_extract_lane(1).i64_add().set(dstI64);
        } else {
          f.i64_const(0n).set(dstI64);
          const accDim = (tLoc: number | null, minOff: number, maxOff: number) => {
            if (tLoc !== null) {
              f.get(tLoc).get(ptr).i32_load(maxOff).i32_sub().i32_const(1).i32_add().set(lS);
              f.get(lS).i32_const(0).i32_gt_s().if_(BlockType.i32)
                .get(lS)
                .else_()
                .get(ptr).i32_load(minOff).get(tLoc).i32_sub()
                .end().set(dS);
            } else {
              // dim 6 (t6 = 0): l = 1 - max6; d = l > 0 ? l : min6
              f.i32_const(1).get(ptr).i32_load(maxOff).i32_sub().set(lS);
              f.get(lS).i32_const(0).i32_gt_s().if_(BlockType.i32)
                .get(lS)
                .else_()
                .get(ptr).i32_load(minOff)
                .end().set(dS);
            }
            f.get(dS).i32_const(0).i32_gt_s().if_();
            {
              f.get(dS).i64_extend_i32_s().tee(d64S).get(d64S).i64_mul().get(dstI64).i64_add().set(dstI64);
            }
            f.end();
          };
          accDim(t0, 0, 16);
          accDim(t1, 4, 20);
          accDim(t2, 8, 24);
          accDim(t3, 12, 28);
          accDim(t4, 32, 48);
          accDim(t5, 36, 52);
          accDim(null, 40, 56);
        }
      };

      f.get(nodeCount).i32_const(0).i32_le_s().if_().i32_const(-1).return_().end();

      if (useSimd) {
        f.get(t0).i32x4_splat()
          .get(t1).i32x4_replace_lane(1)
          .get(t2).i32x4_replace_lane(2)
          .get(t3).i32x4_replace_lane(3)
          .set(vTLo);
        f.get(t4).i32x4_splat()
          .get(t5).i32x4_replace_lane(1)
          .i32_const(0).i32x4_replace_lane(2)
          .i32_const(0).i32x4_replace_lane(3)
          .set(vTHi);
        f.v128_const_i32x4(1, 1, 1, 1).set(vOnes);
        f.v128_const_i32x4(0, 0, 0, 0).set(vZeros);
        f.v128_const_i32x4(-1, -1, -1, 0).set(vMask3);
      }

      // Check warm-start lastLeafNodeIdx
      f.get(lastLeaf).i32_const(0).i32_ge_s()
        .get(lastLeaf).get(nodeCount).i32_lt_s().i32_and()
        .if_();
      {
        f.get(lastLeaf).set(bestNode);
        emitComputeDist(lastLeaf, bestDist);
        f.get(bestDist).i64_eqz().if_().get(bestNode).return_().end();
      }
      f.else_();
      {
        f.i32_const(-1).set(bestNode);
        f.i64_const(0x7fffffffffffffffn).set(bestDist);
      }
      f.end();

      // Check if root (node 0) is a leaf
      f.get(nodesBase).i32_load(60).tee(cc).i32_const(0).i32_le_s().if_().i32_const(0).return_().end();

      // Push root children frame [cs, cs + cc)
      f.get(nodesBase).i32_load(44).set(cs);
      f.i32_const(WASM_RTREE_STACK_OFFSET).get(cs).i32_store(0);
      f.i32_const(WASM_RTREE_STACK_OFFSET).get(cs).get(cc).i32_add().i32_store(4);
      f.i32_const(8).set(sp);

      // Iterative DFS with exact left-to-right branch-and-bound pruning
      f.block();
      f.loop();
      {
        f.get(sp).i32_const(0).i32_le_s().br_if(1);

        f.i32_const(WASM_RTREE_STACK_OFFSET).get(sp).i32_add().i32_const(8).i32_sub().tee(ptr).i32_load(0).set(cur);
        f.get(ptr).i32_load(4).set(endIdx);

        f.get(cur).get(endIdx).i32_ge_s().if_();
        {
          f.get(sp).i32_const(8).i32_sub().set(sp);
          f.br(1); // continue loop
        }
        f.end();

        // Advance cursor on top frame
        f.get(ptr).get(cur).i32_const(1).i32_add().i32_store(0);

        // Bounds check cur
        f.get(cur).i32_const(0).i32_lt_s().get(cur).get(nodeCount).i32_ge_s().i32_or().br_if(0);

        emitComputeDist(cur, dist);
        f.get(dist).get(bestDist).i64_lt_s().if_();
        {
          // ptr already holds nodesBase + (cur << 6) from emitComputeDist!
          f.get(ptr).i32_load(60).set(cc);
          f.get(cc).i32_const(0).i32_le_s().if_();
          {
            f.get(dist).set(bestDist);
            f.get(cur).set(bestNode);
            f.get(dist).i64_eqz().if_().get(bestNode).return_().end();
          }
          f.else_();
          {
            f.get(sp).i32_const(1016).i32_lt_s().if_();
            {
              f.get(ptr).i32_load(44).set(cs);
              f.i32_const(WASM_RTREE_STACK_OFFSET).get(sp).i32_add().tee(ptr).get(cs).i32_store(0);
              f.get(ptr).get(cs).get(cc).i32_add().i32_store(4);
              f.get(sp).i32_const(8).i32_add().set(sp);
            }
            f.end();
          }
          f.end();
        }
        f.end();

        f.br(0);
      }
      f.end();
      f.end();

      f.get(bestNode);
    },
  );

  // ---------------------------------------------------------------------------
  // 8. rtreeSearchBatch(nodesBase, nodeCount, targetsPtr, outPtr, count, initLastLeaf)
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'rtreeSearchBatch',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32, ValType.i32],
    [],
    (f) => {
      const [nodesBase, nodeCount, targetsPtr, outPtr, count, lastLeaf] = [0, 1, 2, 3, 4, 5];
      const [i, res] = f.locals(ValType.i32, 2);

      f.get(count).i32_const(0).i32_le_s().if_().return_().end();
      f.i32_const(0).set(i);
      f.loop();
      {
        f.get(nodesBase)
          .get(nodeCount)
          .get(targetsPtr).i32_load(0)
          .get(targetsPtr).i32_load(4)
          .get(targetsPtr).i32_load(8)
          .get(targetsPtr).i32_load(12)
          .get(targetsPtr).i32_load(16)
          .get(targetsPtr).i32_load(20)
          .get(lastLeaf)
          .call(rtreeSearchFn)
          .tee(res)
          .set(lastLeaf);
        f.get(outPtr).get(res).i32_store();

        f.get(targetsPtr).i32_const(24).i32_add().set(targetsPtr);
        f.get(outPtr).i32_const(4).i32_add().set(outPtr);
        f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
      }
      f.end();
    },
  );

  // ---------------------------------------------------------------------------
  // 9. dataLayerUnpack(nibblesPtr, outBytesPtr)
  // ---------------------------------------------------------------------------
  const unpackFn = mod.addFunction(
    'dataLayerUnpack',
    [ValType.i32, ValType.i32],
    [],
    (f) => {
      const [inPtr, outPtr] = [0, 1];
      const i = f.local(ValType.i32);

      if (useSimd) {
        const [vMask, vB, vLo, vHi] = f.locals(ValType.v128, 4);
        f.i32_const(0x0f).i8x16_splat().set(vMask);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(inPtr).get(i).i32_add().v128_load(0, 4).set(vB);
          f.get(vB).get(vMask).v128_and().set(vLo);
          f.get(vB).i32_const(4).i8x16_shr_u().set(vHi);

          f.get(outPtr).get(i).i32_const(1).i32_shl().i32_add()
            .get(vLo).get(vHi).i8x16_shuffle([0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23])
            .v128_store(0, 4);
          f.get(outPtr).get(i).i32_const(1).i32_shl().i32_add()
            .get(vLo).get(vHi).i8x16_shuffle([8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31])
            .v128_store(16, 4);

          f.get(i).i32_const(16).i32_add().tee(i).i32_const(2048).i32_lt_s().br_if(0);
        }
        f.end();
      } else {
        const b = f.local(ValType.i32);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(inPtr).get(i).i32_add().i32_load8_u().set(b);
          f.get(outPtr).get(i).i32_const(1).i32_shl().i32_add().get(b).i32_const(15).i32_and().i32_store8(0);
          f.get(outPtr).get(i).i32_const(1).i32_shl().i32_add().get(b).i32_const(4).i32_shr_u().i32_store8(1);
          f.get(i).i32_const(1).i32_add().tee(i).i32_const(2048).i32_lt_s().br_if(0);
        }
        f.end();
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 10. dataLayerPack(bytesPtr, outNibblesPtr)
  // ---------------------------------------------------------------------------
  const packFn = mod.addFunction(
    'dataLayerPack',
    [ValType.i32, ValType.i32],
    [],
    (f) => {
      const [inPtr, outPtr] = [0, 1];
      const i = f.local(ValType.i32);

      if (useSimd) {
        const [vMask, vA, vB, vEven, vOdd] = f.locals(ValType.v128, 5);
        f.i32_const(0x0f).i8x16_splat().set(vMask);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(inPtr).get(i).i32_const(1).i32_shl().i32_add().v128_load(0, 4).get(vMask).v128_and().set(vA);
          f.get(inPtr).get(i).i32_const(1).i32_shl().i32_add().v128_load(16, 4).get(vMask).v128_and().set(vB);

          f.get(vA).get(vB).i8x16_shuffle([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]).set(vEven);
          f.get(vA).get(vB).i8x16_shuffle([1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31]).set(vOdd);

          f.get(outPtr).get(i).i32_add()
            .get(vEven).get(vOdd).i32_const(4).i8x16_shl().v128_or()
            .v128_store(0, 4);

          f.get(i).i32_const(16).i32_add().tee(i).i32_const(2048).i32_lt_s().br_if(0);
        }
        f.end();
      } else {
        const ptr = f.local(ValType.i32);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(inPtr).get(i).i32_const(1).i32_shl().i32_add().set(ptr);
          f.get(outPtr).get(i).i32_add()
            .get(ptr).i32_load8_u(0).i32_const(15).i32_and()
            .get(ptr).i32_load8_u(1).i32_const(15).i32_and().i32_const(4).i32_shl()
            .i32_or()
            .i32_store8(0);
          f.get(i).i32_const(1).i32_add().tee(i).i32_const(2048).i32_lt_s().br_if(0);
        }
        f.end();
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 11. dataLayerFill(nibblesPtr, lightLevel)
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'dataLayerFill',
    [ValType.i32, ValType.i32],
    [],
    (f) => {
      const [ptr, lvl] = [0, 1];
      const packed = f.local(ValType.i32);
      f.get(lvl).i32_const(15).i32_and().tee(lvl).get(lvl).i32_const(4).i32_shl().i32_or().set(packed);
      f.get(ptr).get(packed).i32_const(2048).memory_fill();
    },
  );

  // ---------------------------------------------------------------------------
  // 12. dataLayerIsEmpty(nibblesPtr) -> i32 (1 if all zero, 0 otherwise)
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'dataLayerIsEmpty',
    [ValType.i32],
    [ValType.i32],
    (f) => {
      const ptr = 0;
      const i = f.local(ValType.i32);

      if (useSimd) {
        const vAcc = f.local(ValType.v128);
        f.v128_const_i32x4(0, 0, 0, 0).set(vAcc);
        f.i32_const(0).set(i);
        f.loop();
        {
          // Unrolled 4x = 64 bytes per iteration (32 iterations for 2048 bytes)
          f.get(vAcc)
            .get(ptr).get(i).i32_add().v128_load(0, 4).v128_or()
            .get(ptr).get(i).i32_add().v128_load(16, 4).v128_or()
            .get(ptr).get(i).i32_add().v128_load(32, 4).v128_or()
            .get(ptr).get(i).i32_add().v128_load(48, 4).v128_or()
            .set(vAcc);
          f.get(i).i32_const(64).i32_add().tee(i).i32_const(2048).i32_lt_s().br_if(0);
        }
        f.end();
        f.get(vAcc).v128_any_true().i32_eqz();
      } else {
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(ptr).get(i).i32_add().i64_load(0, 3).i64_eqz().i32_eqz().if_().i32_const(0).return_().end();
          f.get(i).i32_const(8).i32_add().tee(i).i32_const(2048).i32_lt_s().br_if(0);
        }
        f.end();
        f.i32_const(1);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 13. lightPropagateBfs(seedCount, flags) -> i32 (updated count)
  // Uses fixed buffers: WASM_LIGHT_NIBBLES_OFFSET, WASM_LIGHT_UNPACKED_OFFSET,
  // WASM_LIGHT_OPACITY_OFFSET, WASM_LIGHT_QUEUE_OFFSET (u16[8192]),
  // WASM_LIGHT_INQUEUE_OFFSET (u8[4096]), WASM_LIGHT_SEEDS_OFFSET (i32[4096]),
  // WASM_LIGHT_BORDER_MASK_OFFSET (i32[1]).
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'lightPropagateBfs',
    [ValType.i32, ValType.i32],
    [ValType.i32],
    (f) => {
      const [seedCount, flags] = [0, 1];
      const [head, tail, updated, borderMask, skyDown, i, pos, lvl, x, z, y, npos, op, nextLvl] = f.locals(
        ValType.i32,
        14,
      );

      // Unpack 2048 nibbles -> 4096 bytes
      f.i32_const(WASM_LIGHT_NIBBLES_OFFSET).i32_const(WASM_LIGHT_UNPACKED_OFFSET).call(unpackFn);
      // Clear inQueue[4096]
      f.i32_const(WASM_LIGHT_INQUEUE_OFFSET).i32_const(0).i32_const(4096).memory_fill();

      f.i32_const(0).set(head);
      f.i32_const(0).set(tail);
      f.i32_const(0).set(updated);
      f.i32_const(0).set(borderMask);
      f.get(flags).i32_const(1).i32_and().set(skyDown);

      // Seed BFS queue
      f.get(seedCount).i32_const(0).i32_lt_s().if_();
      {
        // Scan all 4096 cells for light > 1
        f.i32_const(0).set(pos);
        f.loop();
        {
          f.get(pos).i32_load8_u(WASM_LIGHT_UNPACKED_OFFSET).i32_const(1).i32_gt_s().if_();
          {
            f.get(tail).i32_const(1).i32_shl().get(pos).i32_store16(WASM_LIGHT_QUEUE_OFFSET);
            f.get(tail).i32_const(1).i32_add().i32_const(8191).i32_and().set(tail);
            f.get(pos).i32_const(1).i32_store8(WASM_LIGHT_INQUEUE_OFFSET);
          }
          f.end();
          f.get(pos).i32_const(1).i32_add().tee(pos).i32_const(4096).i32_lt_s().br_if(0);
        }
        f.end();
      }
      f.else_();
      {
        f.i32_const(0).set(i);
        f.block();
        f.loop();
        {
          f.get(i).get(seedCount).i32_ge_s().br_if(1);
          f.get(i).i32_const(2).i32_shl().i32_load(WASM_LIGHT_SEEDS_OFFSET).set(pos);
          f.get(pos).i32_const(4096).i32_lt_u().if_();
          {
            f.get(pos).i32_load8_u(WASM_LIGHT_INQUEUE_OFFSET).i32_eqz()
              .get(pos).i32_load8_u(WASM_LIGHT_UNPACKED_OFFSET).i32_const(1).i32_gt_s()
              .i32_and()
              .if_();
            {
              f.get(tail).i32_const(1).i32_shl().get(pos).i32_store16(WASM_LIGHT_QUEUE_OFFSET);
              f.get(tail).i32_const(1).i32_add().i32_const(8191).i32_and().set(tail);
              f.get(pos).i32_const(1).i32_store8(WASM_LIGHT_INQUEUE_OFFSET);
            }
            f.end();
          }
          f.end();
          f.get(i).i32_const(1).i32_add().set(i);
          f.br(0);
        }
        f.end();
        f.end();
      }
      f.end();

      const emitRelax = (delta: number, isDownY: boolean) => {
        f.get(pos).i32_const(delta).i32_add().tee(npos).i32_load8_u(WASM_LIGHT_OPACITY_OFFSET).set(op);
        if (isDownY) {
          f.get(skyDown)
            .get(lvl).i32_const(15).i32_eq().i32_and()
            .get(op).i32_eqz().i32_and()
            .if_(BlockType.i32)
            .i32_const(15)
            .else_()
            .get(lvl)
            .get(op).i32_const(1).get(op).i32_const(1).i32_gt_s().select()
            .i32_sub()
            .end()
            .set(nextLvl);
        } else {
          f.get(lvl)
            .get(op).i32_const(1).get(op).i32_const(1).i32_gt_s().select()
            .i32_sub()
            .set(nextLvl);
        }
        f.get(nextLvl).get(npos).i32_load8_u(WASM_LIGHT_UNPACKED_OFFSET).i32_gt_s().if_();
        {
          f.get(npos).get(nextLvl).i32_store8(WASM_LIGHT_UNPACKED_OFFSET);
          f.get(updated).i32_const(1).i32_add().set(updated);
          f.get(nextLvl).i32_const(1).i32_gt_s()
            .get(npos).i32_load8_u(WASM_LIGHT_INQUEUE_OFFSET).i32_eqz()
            .i32_and()
            .if_();
          {
            f.get(npos).i32_const(1).i32_store8(WASM_LIGHT_INQUEUE_OFFSET);
            f.get(tail).i32_const(1).i32_shl().get(npos).i32_store16(WASM_LIGHT_QUEUE_OFFSET);
            f.get(tail).i32_const(1).i32_add().i32_const(8191).i32_and().set(tail);
          }
          f.end();
        }
        f.end();
      };

      // BFS main loop
      f.block();
      f.loop();
      {
        f.get(head).get(tail).i32_eq().br_if(1);

        f.get(head).i32_const(1).i32_shl().i32_load16_u(WASM_LIGHT_QUEUE_OFFSET).set(pos);
        f.get(head).i32_const(1).i32_add().i32_const(8191).i32_and().set(head);
        f.get(pos).i32_const(0).i32_store8(WASM_LIGHT_INQUEUE_OFFSET);

        f.get(pos).i32_load8_u(WASM_LIGHT_UNPACKED_OFFSET).tee(lvl).i32_const(1).i32_le_s().br_if(0);

        f.get(pos).i32_const(15).i32_and().set(x);
        f.get(pos).i32_const(4).i32_shr_u().i32_const(15).i32_and().set(z);
        f.get(pos).i32_const(8).i32_shr_u().set(y);

        // -X
        f.get(x).i32_const(0).i32_gt_s().if_();
        emitRelax(-1, false);
        f.else_();
        f.get(borderMask).i32_const(1).i32_or().set(borderMask);
        f.end();

        // +X
        f.get(x).i32_const(15).i32_lt_s().if_();
        emitRelax(1, false);
        f.else_();
        f.get(borderMask).i32_const(2).i32_or().set(borderMask);
        f.end();

        // -Y
        f.get(y).i32_const(0).i32_gt_s().if_();
        emitRelax(-256, true);
        f.else_();
        f.get(borderMask).i32_const(4).i32_or().set(borderMask);
        f.end();

        // +Y
        f.get(y).i32_const(15).i32_lt_s().if_();
        emitRelax(256, false);
        f.else_();
        f.get(borderMask).i32_const(8).i32_or().set(borderMask);
        f.end();

        // -Z
        f.get(z).i32_const(0).i32_gt_s().if_();
        emitRelax(-16, false);
        f.else_();
        f.get(borderMask).i32_const(16).i32_or().set(borderMask);
        f.end();

        // +Z
        f.get(z).i32_const(15).i32_lt_s().if_();
        emitRelax(16, false);
        f.else_();
        f.get(borderMask).i32_const(32).i32_or().set(borderMask);
        f.end();

        f.br(0);
      }
      f.end();
      f.end();

      f.i32_const(WASM_LIGHT_BORDER_MASK_OFFSET).get(borderMask).i32_store();
      f.get(updated).i32_const(0).i32_gt_s().if_();
      {
        f.i32_const(WASM_LIGHT_UNPACKED_OFFSET).i32_const(WASM_LIGHT_NIBBLES_OFFSET).call(packFn);
      }
      f.end();
      f.get(updated);
    },
  );

  // ---------------------------------------------------------------------------
  // 14. mat4MulBatch(aPtr, bPtr, outPtr, count)
  // Column-major 4x4 float32 multiply matching JOML Matrix4f.mul
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'mat4MulBatch',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32],
    [],
    (f) => {
      const [aPtr, bPtr, outPtr, count] = [0, 1, 2, 3];
      const i = f.local(ValType.i32);
      f.get(count).i32_const(0).i32_le_s().if_().return_().end();

      if (useSimd) {
        const [a0, a1, a2, a3] = f.locals(ValType.v128, 4);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(aPtr).v128_load(0, 2).set(a0);
          f.get(aPtr).v128_load(16, 2).set(a1);
          f.get(aPtr).v128_load(32, 2).set(a2);
          f.get(aPtr).v128_load(48, 2).set(a3);

          for (let col = 0; col < 4; col++) {
            const bo = col * 16;
            f.get(outPtr)
              .get(a0).get(bPtr).v128_load32_splat(bo + 0).f32x4_mul()
              .get(a1).get(bPtr).v128_load32_splat(bo + 4).f32x4_mul().f32x4_add()
              .get(a2).get(bPtr).v128_load32_splat(bo + 8).f32x4_mul().f32x4_add()
              .get(a3).get(bPtr).v128_load32_splat(bo + 12).f32x4_mul().f32x4_add()
              .v128_store(bo, 2);
          }

          f.get(aPtr).i32_const(64).i32_add().set(aPtr);
          f.get(bPtr).i32_const(64).i32_add().set(bPtr);
          f.get(outPtr).i32_const(64).i32_add().set(outPtr);
          f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
        }
        f.end();
      } else {
        const [col, row] = f.locals(ValType.i32, 2);
        const [b0, b1, b2, b3] = f.locals(ValType.f32, 4);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.i32_const(0).set(col);
          f.loop();
          {
            const bo = f.local(ValType.i32);
            f.get(col).i32_const(4).i32_shl().set(bo);
            f.get(bPtr).get(bo).i32_add().f32_load(0).set(b0);
            f.get(bPtr).get(bo).i32_add().f32_load(4).set(b1);
            f.get(bPtr).get(bo).i32_add().f32_load(8).set(b2);
            f.get(bPtr).get(bo).i32_add().f32_load(12).set(b3);

            f.i32_const(0).set(row);
            f.loop();
            {
              f.get(outPtr).get(bo).i32_add().get(row).i32_const(2).i32_shl().i32_add()
                .get(aPtr).get(row).i32_const(2).i32_shl().i32_add().f32_load(0).get(b0).f32_mul()
                .get(aPtr).get(row).i32_const(2).i32_shl().i32_add().f32_load(16).get(b1).f32_mul().f32_add()
                .get(aPtr).get(row).i32_const(2).i32_shl().i32_add().f32_load(32).get(b2).f32_mul().f32_add()
                .get(aPtr).get(row).i32_const(2).i32_shl().i32_add().f32_load(48).get(b3).f32_mul().f32_add()
                .f32_store();
              f.get(row).i32_const(1).i32_add().tee(row).i32_const(4).i32_lt_s().br_if(0);
            }
            f.end();

            f.get(col).i32_const(1).i32_add().tee(col).i32_const(4).i32_lt_s().br_if(0);
          }
          f.end();

          f.get(aPtr).i32_const(64).i32_add().set(aPtr);
          f.get(bPtr).i32_const(64).i32_add().set(bPtr);
          f.get(outPtr).i32_const(64).i32_add().set(outPtr);
          f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
        }
        f.end();
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 15. frustumTestAabbBatch(planesPtr, aabbsPtr, outPtr, count)
  // planesPtr: 6 planes [nx, ny, nz, d] * 6 (96 bytes)
  // aabbsPtr: count * 6 floats [minX, minY, minZ, maxX, maxY, maxZ]
  // outPtr: count * i8 (-2=inside, -1=intersect, 0..5=culled plane index)
  // ---------------------------------------------------------------------------
  mod.addFunction(
    'frustumTestAabbBatch',
    [ValType.i32, ValType.i32, ValType.i32, ValType.i32],
    [],
    (f) => {
      const [planesPtr, aabbsPtr, outPtr, count] = [0, 1, 2, 3];
      const [i, mask0, mask1, res] = f.locals(ValType.i32, 4);
      f.get(count).i32_const(0).i32_le_s().if_().return_().end();

      if (useSimd) {
        const [vZero, nx0, ny0, nz0, d0, nx1, ny1, nz1, d1] = f.locals(ValType.v128, 9);
        const [sx0, sy0, sz0, sx1, sy1, sz1] = f.locals(ValType.v128, 6);
        const [vMinX, vMinY, vMinZ, vMaxX, vMaxY, vMaxZ, dot0, dot1] = f.locals(ValType.v128, 8);

        f.v128_const_f32x4(0, 0, 0, 0).set(vZero);

        // Load 6 planes transposed into SoA: (0..3) and (4..5, dummy inside)
        const loadSoA4 = (compOff: number, dst: number) => {
          f.get(planesPtr).f32_load(0 + compOff).f32x4_splat()
            .get(planesPtr).f32_load(16 + compOff).f32x4_replace_lane(1)
            .get(planesPtr).f32_load(32 + compOff).f32x4_replace_lane(2)
            .get(planesPtr).f32_load(48 + compOff).f32x4_replace_lane(3)
            .set(dst);
        };
        loadSoA4(0, nx0);
        loadSoA4(4, ny0);
        loadSoA4(8, nz0);
        loadSoA4(12, d0);

        const loadSoA2 = (compOff: number, padVal: number, dst: number) => {
          f.get(planesPtr).f32_load(64 + compOff).f32x4_splat()
            .get(planesPtr).f32_load(80 + compOff).f32x4_replace_lane(1)
            .f32_const(padVal).f32x4_replace_lane(2)
            .f32_const(padVal).f32x4_replace_lane(3)
            .set(dst);
        };
        loadSoA2(0, 0.0, nx1);
        loadSoA2(4, 0.0, ny1);
        loadSoA2(8, 0.0, nz1);
        loadSoA2(12, 1.0, d1);

        // Precompute sign masks (n >= 0)
        f.get(nx0).get(vZero).f32x4_ge().set(sx0);
        f.get(ny0).get(vZero).f32x4_ge().set(sy0);
        f.get(nz0).get(vZero).f32x4_ge().set(sz0);
        f.get(nx1).get(vZero).f32x4_ge().set(sx1);
        f.get(ny1).get(vZero).f32x4_ge().set(sy1);
        f.get(nz1).get(vZero).f32x4_ge().set(sz1);

        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(aabbsPtr).v128_load32_splat(0).set(vMinX);
          f.get(aabbsPtr).v128_load32_splat(4).set(vMinY);
          f.get(aabbsPtr).v128_load32_splat(8).set(vMinZ);
          f.get(aabbsPtr).v128_load32_splat(12).set(vMaxX);
          f.get(aabbsPtr).v128_load32_splat(16).set(vMaxY);
          f.get(aabbsPtr).v128_load32_splat(20).set(vMaxZ);

          // P-vertex test planes 0..3
          f.get(nx0).get(vMaxX).get(vMinX).get(sx0).v128_bitselect().f32x4_mul()
            .get(ny0).get(vMaxY).get(vMinY).get(sy0).v128_bitselect().f32x4_mul().f32x4_add()
            .get(nz0).get(vMaxZ).get(vMinZ).get(sz0).v128_bitselect().f32x4_mul().f32x4_add()
            .get(d0).f32x4_add()
            .get(vZero).f32x4_lt().i32x4_bitmask().set(mask0);

          f.get(mask0).if_();
          {
            // Lowest set bit in 0..3
            f.get(mask0).i32_const(1).i32_and().if_(BlockType.i32).i32_const(0)
              .else_().get(mask0).i32_const(2).i32_and().if_(BlockType.i32).i32_const(1)
              .else_().get(mask0).i32_const(4).i32_and().if_(BlockType.i32).i32_const(2)
              .else_().i32_const(3)
              .end().end().end().set(res);
          }
          f.else_();
          {
            // P-vertex test planes 4..5
            f.get(nx1).get(vMaxX).get(vMinX).get(sx1).v128_bitselect().f32x4_mul()
              .get(ny1).get(vMaxY).get(vMinY).get(sy1).v128_bitselect().f32x4_mul().f32x4_add()
              .get(nz1).get(vMaxZ).get(vMinZ).get(sz1).v128_bitselect().f32x4_mul().f32x4_add()
              .get(d1).f32x4_add()
              .get(vZero).f32x4_lt().i32x4_bitmask().i32_const(3).i32_and().set(mask1);

            f.get(mask1).if_();
            {
              f.get(mask1).i32_const(1).i32_and().if_(BlockType.i32).i32_const(4).else_().i32_const(5).end().set(res);
            }
            f.else_();
            {
              // N-vertex test for inside (-2) vs intersect (-1)
              f.get(nx0).get(vMinX).get(vMaxX).get(sx0).v128_bitselect().f32x4_mul()
                .get(ny0).get(vMinY).get(vMaxY).get(sy0).v128_bitselect().f32x4_mul().f32x4_add()
                .get(nz0).get(vMinZ).get(vMaxZ).get(sz0).v128_bitselect().f32x4_mul().f32x4_add()
                .get(d0).f32x4_add().set(dot0);

              f.get(nx1).get(vMinX).get(vMaxX).get(sx1).v128_bitselect().f32x4_mul()
                .get(ny1).get(vMinY).get(vMaxY).get(sy1).v128_bitselect().f32x4_mul().f32x4_add()
                .get(nz1).get(vMinZ).get(vMaxZ).get(sz1).v128_bitselect().f32x4_mul().f32x4_add()
                .get(d1).f32x4_add().set(dot1);

              f.get(dot0).get(vZero).f32x4_lt().i32x4_bitmask()
                .get(dot1).get(vZero).f32x4_lt().i32x4_bitmask().i32_const(3).i32_and()
                .i32_or()
                .if_(BlockType.i32).i32_const(-1).else_().i32_const(-2).end().set(res);
            }
            f.end();
          }
          f.end();

          f.get(outPtr).get(i).i32_add().get(res).i32_store8(0);
          f.get(aabbsPtr).i32_const(24).i32_add().set(aabbsPtr);
          f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
        }
        f.end();
      } else {
        const [p, pOff, inside] = f.locals(ValType.i32, 3);
        const [mnx, mny, mnz, mxx, mxy, mxz, nx, ny, nz, d] = f.locals(ValType.f32, 10);
        f.i32_const(0).set(i);
        f.loop();
        {
          f.get(aabbsPtr).f32_load(0).set(mnx);
          f.get(aabbsPtr).f32_load(4).set(mny);
          f.get(aabbsPtr).f32_load(8).set(mnz);
          f.get(aabbsPtr).f32_load(12).set(mxx);
          f.get(aabbsPtr).f32_load(16).set(mxy);
          f.get(aabbsPtr).f32_load(20).set(mxz);
          f.i32_const(1).set(inside);
          f.i32_const(-2).set(res);

          f.i32_const(0).set(p);
          f.block();
          f.loop();
          {
            f.get(p).i32_const(6).i32_ge_s().br_if(1);
            f.get(planesPtr).get(p).i32_const(4).i32_shl().i32_add().tee(pOff).f32_load(0).set(nx);
            f.get(pOff).f32_load(4).set(ny);
            f.get(pOff).f32_load(8).set(nz);
            f.get(pOff).f32_load(12).set(d);

            // P-vertex
            f.get(nx).get(mxx).get(mnx).get(nx).f32_const(0.0).f32_ge().select().f32_mul()
              .get(ny).get(mxy).get(mny).get(ny).f32_const(0.0).f32_ge().select().f32_mul().f32_add()
              .get(nz).get(mxz).get(mnz).get(nz).f32_const(0.0).f32_ge().select().f32_mul().f32_add()
              .get(d).f32_add()
              .f32_const(0.0).f32_lt().if_();
            {
              f.get(p).set(res);
              f.br(2);
            }
            f.end();

            f.get(inside).if_();
            {
              f.get(nx).get(mnx).get(mxx).get(nx).f32_const(0.0).f32_ge().select().f32_mul()
                .get(ny).get(mny).get(mxy).get(ny).f32_const(0.0).f32_ge().select().f32_mul().f32_add()
                .get(nz).get(mnz).get(mxz).get(nz).f32_const(0.0).f32_ge().select().f32_mul().f32_add()
                .get(d).f32_add()
                .f32_const(0.0).f32_lt().if_();
              {
                f.i32_const(0).set(inside);
                f.i32_const(-1).set(res);
              }
              f.end();
            }
            f.end();

            f.get(p).i32_const(1).i32_add().set(p);
            f.br(0);
          }
          f.end();
          f.end();

          f.get(outPtr).get(i).i32_add().get(res).i32_store8(0);
          f.get(aabbsPtr).i32_const(24).i32_add().set(aabbsPtr);
          f.get(i).i32_const(1).i32_add().tee(i).get(count).i32_lt_s().br_if(0);
        }
        f.end();
      }
    },
  );

  return mod.build();
}

let cachedSimdBytes: Uint8Array | null = null;
let cachedScalarBytes: Uint8Array | null = null;

export function buildSimdKernelWasm(): Uint8Array {
  if (cachedSimdBytes === null) {
    cachedSimdBytes = buildKernelWasm(true);
  }
  return cachedSimdBytes;
}

export function buildScalarKernelWasm(): Uint8Array {
  if (cachedScalarBytes === null) {
    cachedScalarBytes = buildKernelWasm(false);
  }
  return cachedScalarBytes;
}
