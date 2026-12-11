/**
 * Shared linear memory layout constants for Wasm SIMD128 and scalar compute modules.
 * All regions are 16-byte aligned for optimal v128 load/store instructions.
 */

// Fixed low memory region [0x00000 .. 0x18000)
export const WASM_PERLIN_PERMS_OFFSET = 0x00000; // 256 B: u8[256]
export const WASM_PERLIN_GX_OFFSET = 0x00100; // 64 B: f32[16]
export const WASM_PERLIN_GY_OFFSET = 0x00140; // 64 B: f32[16]
export const WASM_PERLIN_GZ_OFFSET = 0x00180; // 64 B: f32[16]
export const WASM_PERLIN_T00_OFFSET = 0x001c0; // 64 B: f32[16] (GX*dx   + GZ*dz)
export const WASM_PERLIN_T10_OFFSET = 0x00200; // 64 B: f32[16] (GX*dxm1 + GZ*dz)
export const WASM_PERLIN_T01_OFFSET = 0x00240; // 64 B: f32[16] (GX*dx   + GZ*dzm1)
export const WASM_PERLIN_T11_OFFSET = 0x00280; // 64 B: f32[16] (GX*dxm1 + GZ*dzm1)

export const WASM_BEARD_KERNEL_OFFSET = 0x00300; // 55,296 B: f32[13824] (24*24*24), ends 0x0DB00

export const WASM_LIGHT_NIBBLES_OFFSET = 0x0db00; // 2,048 B: u8[2048]
export const WASM_LIGHT_UNPACKED_OFFSET = 0x0e300; // 4,096 B: u8[4096]
export const WASM_LIGHT_OPACITY_OFFSET = 0x0f300; // 4,096 B: u8[4096]
export const WASM_LIGHT_QUEUE_OFFSET = 0x10300; // 16,384 B: u16[8192] (ring buffer, mask 8191)
export const WASM_LIGHT_INQUEUE_OFFSET = 0x14300; // 4,096 B: u8[4096]
export const WASM_LIGHT_SEEDS_OFFSET = 0x15300; // 16,384 B: i32[4096]
export const WASM_RTREE_STACK_OFFSET = 0x19300; // 1,024 B: i32[256] (128 DFS frames)
export const WASM_LIGHT_BORDER_MASK_OFFSET = 0x19700; // 16 B: i32[4]
export const WASM_FRUSTUM_PLANES_OFFSET = 0x19710; // 96 B: f32[24] (6 planes * 4)

// Persistent RTree node slab [0x1A000 .. 0x9A000): 512 KB = 8,192 nodes * 64 bytes/node
export const WASM_RTREE_SLAB_OFFSET = 0x1a000;
export const WASM_RTREE_SLAB_BYTES = 0x80000; // 512 KB
export const RTREE_NODE_STRIDE = 16; // 16 int32s per node
export const RTREE_NODE_BYTES = 64; // 64 bytes per node

// Dynamic transient scratch heap [0xA0000 .. memory.buffer.byteLength)
export const WASM_SCRATCH_OFFSET = 0xa0000; // 640 KB
export const WASM_INITIAL_PAGES = 16; // 1 MB (384 KB initial transient scratch)
export const WASM_MAX_PAGES = 512; // 32 MB ceiling

export const PERLIN_GX_F32 = new Float32Array([1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0]);
export const PERLIN_GY_F32 = new Float32Array([1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1]);
export const PERLIN_GZ_F32 = new Float32Array([0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1]);

export const SMEAR_FUDGE_EPS = 1.0000000116860974e-7; // Math.fround(1e-7)
export const FAST_INV_SQRT_MAGIC = 0x5fe6eb50c7b537aan;
