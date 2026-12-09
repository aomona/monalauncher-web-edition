// Pure 32-bit T-table FIPS-197 AES-128 + CFB-8 stream engine for CheerpJ Javax Crypto acceleration.

const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const RCON = new Uint32Array([
  0x01000000, 0x02000000, 0x04000000, 0x08000000, 0x10000000,
  0x20000000, 0x40000000, 0x80000000, 0x1b000000, 0x36000000,
]);

const T0 = new Uint32Array(256);
const T1 = new Uint32Array(256);
const T2 = new Uint32Array(256);
const T3 = new Uint32Array(256);

for (let i = 0; i < 256; i++) {
  const s = SBOX[i];
  const s2 = ((s << 1) ^ (s & 0x80 ? 0x1b : 0)) & 0xff;
  const s3 = s2 ^ s;
  const t0 = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
  T0[i] = t0;
  T1[i] = ((t0 >>> 8) | (t0 << 24)) >>> 0;
  T2[i] = ((t0 >>> 16) | (t0 << 16)) >>> 0;
  T3[i] = ((t0 >>> 24) | (t0 << 8)) >>> 0;
}

function expandKey128(keyBytes: ArrayLike<number>): Uint32Array {
  const rk = new Uint32Array(44);
  for (let i = 0; i < 4; i++) {
    const k = i * 4;
    rk[i] =
      (((keyBytes[k] & 0xff) << 24) |
        ((keyBytes[k + 1] & 0xff) << 16) |
        ((keyBytes[k + 2] & 0xff) << 8) |
        (keyBytes[k + 3] & 0xff)) >>>
      0;
  }
  for (let i = 4; i < 44; i++) {
    let temp = rk[i - 1];
    if ((i & 3) === 0) {
      temp =
        ((SBOX[(temp >>> 16) & 0xff] << 24) |
          (SBOX[(temp >>> 8) & 0xff] << 16) |
          (SBOX[temp & 0xff] << 8) |
          SBOX[(temp >>> 24) & 0xff]) ^
        RCON[(i >>> 2) - 1];
    }
    rk[i] = (rk[i - 4] ^ temp) >>> 0;
  }
  return rk;
}

export interface Aes128Cfb8Engine {
  update(
    inArr: Int8Array | Uint8Array,
    inOff: number,
    len: number,
    outArr: Int8Array | Uint8Array,
    outOff: number,
  ): number;
}

/**
 * Create a streaming AES-128/CFB-8 cipher engine matching Java's `AES/CFB8/NoPadding`.
 */
export function createAes128Cfb8(
  keyBytes: ArrayLike<number>,
  encrypt: boolean,
  ivBytes?: ArrayLike<number>,
): Aes128Cfb8Engine {
  if (keyBytes.length !== 16) {
    throw new Error(`Expected 16-byte AES-128 key, got ${keyBytes.length}`);
  }
  const iv = ivBytes ?? keyBytes;
  if (iv.length !== 16) {
    throw new Error(`Expected 16-byte AES-128 IV, got ${iv.length}`);
  }

  const rk = expandKey128(keyBytes);
  const rk0 = rk[0], rk1 = rk[1], rk2 = rk[2], rk3 = rk[3];
  const rk4 = rk[4], rk5 = rk[5], rk6 = rk[6], rk7 = rk[7];
  const rk8 = rk[8], rk9 = rk[9], rk10 = rk[10], rk11 = rk[11];
  const rk12 = rk[12], rk13 = rk[13], rk14 = rk[14], rk15 = rk[15];
  const rk16 = rk[16], rk17 = rk[17], rk18 = rk[18], rk19 = rk[19];
  const rk20 = rk[20], rk21 = rk[21], rk22 = rk[22], rk23 = rk[23];
  const rk24 = rk[24], rk25 = rk[25], rk26 = rk[26], rk27 = rk[27];
  const rk28 = rk[28], rk29 = rk[29], rk30 = rk[30], rk31 = rk[31];
  const rk32 = rk[32], rk33 = rk[33], rk34 = rk[34], rk35 = rk[35];
  const rk36 = rk[36], rk37 = rk[37], rk38 = rk[38], rk39 = rk[39];
  const rk40Top = (rk[40] >>> 24) & 0xff;

  let w0 =
    (((iv[0] & 0xff) << 24) | ((iv[1] & 0xff) << 16) | ((iv[2] & 0xff) << 8) | (iv[3] & 0xff)) >>> 0;
  let w1 =
    (((iv[4] & 0xff) << 24) | ((iv[5] & 0xff) << 16) | ((iv[6] & 0xff) << 8) | (iv[7] & 0xff)) >>> 0;
  let w2 =
    (((iv[8] & 0xff) << 24) | ((iv[9] & 0xff) << 16) | ((iv[10] & 0xff) << 8) | (iv[11] & 0xff)) >>> 0;
  let w3 =
    (((iv[12] & 0xff) << 24) | ((iv[13] & 0xff) << 16) | ((iv[14] & 0xff) << 8) | (iv[15] & 0xff)) >>> 0;

  return {
    update(inArr, inOff, len, outArr, outOff) {
      for (let i = 0; i < len; i++) {
        // Compute only the MSB byte of AES(shiftReg) needed by CFB-8.
        let s0 = w0 ^ rk0;
        let s1 = w1 ^ rk1;
        let s2 = w2 ^ rk2;
        let s3 = w3 ^ rk3;

        let t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ rk4;
        let t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s0 & 255] ^ rk5;
        let t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s1 & 255] ^ rk6;
        let t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s2 & 255] ^ rk7;

        s0 = T0[t0 >>> 24] ^ T1[(t1 >>> 16) & 255] ^ T2[(t2 >>> 8) & 255] ^ T3[t3 & 255] ^ rk8;
        s1 = T0[t1 >>> 24] ^ T1[(t2 >>> 16) & 255] ^ T2[(t3 >>> 8) & 255] ^ T3[t0 & 255] ^ rk9;
        s2 = T0[t2 >>> 24] ^ T1[(t3 >>> 16) & 255] ^ T2[(t0 >>> 8) & 255] ^ T3[t1 & 255] ^ rk10;
        s3 = T0[t3 >>> 24] ^ T1[(t0 >>> 16) & 255] ^ T2[(t1 >>> 8) & 255] ^ T3[t2 & 255] ^ rk11;

        t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ rk12;
        t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s0 & 255] ^ rk13;
        t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s1 & 255] ^ rk14;
        t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s2 & 255] ^ rk15;

        s0 = T0[t0 >>> 24] ^ T1[(t1 >>> 16) & 255] ^ T2[(t2 >>> 8) & 255] ^ T3[t3 & 255] ^ rk16;
        s1 = T0[t1 >>> 24] ^ T1[(t2 >>> 16) & 255] ^ T2[(t3 >>> 8) & 255] ^ T3[t0 & 255] ^ rk17;
        s2 = T0[t2 >>> 24] ^ T1[(t3 >>> 16) & 255] ^ T2[(t0 >>> 8) & 255] ^ T3[t1 & 255] ^ rk18;
        s3 = T0[t3 >>> 24] ^ T1[(t0 >>> 16) & 255] ^ T2[(t1 >>> 8) & 255] ^ T3[t2 & 255] ^ rk19;

        t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ rk20;
        t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s0 & 255] ^ rk21;
        t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s1 & 255] ^ rk22;
        t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s2 & 255] ^ rk23;

        s0 = T0[t0 >>> 24] ^ T1[(t1 >>> 16) & 255] ^ T2[(t2 >>> 8) & 255] ^ T3[t3 & 255] ^ rk24;
        s1 = T0[t1 >>> 24] ^ T1[(t2 >>> 16) & 255] ^ T2[(t3 >>> 8) & 255] ^ T3[t0 & 255] ^ rk25;
        s2 = T0[t2 >>> 24] ^ T1[(t3 >>> 16) & 255] ^ T2[(t0 >>> 8) & 255] ^ T3[t1 & 255] ^ rk26;
        s3 = T0[t3 >>> 24] ^ T1[(t0 >>> 16) & 255] ^ T2[(t1 >>> 8) & 255] ^ T3[t2 & 255] ^ rk27;

        t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ rk28;
        t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s0 & 255] ^ rk29;
        t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s1 & 255] ^ rk30;
        t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s2 & 255] ^ rk31;

        s0 = T0[t0 >>> 24] ^ T1[(t1 >>> 16) & 255] ^ T2[(t2 >>> 8) & 255] ^ T3[t3 & 255] ^ rk32;
        s1 = T0[t1 >>> 24] ^ T1[(t2 >>> 16) & 255] ^ T2[(t3 >>> 8) & 255] ^ T3[t0 & 255] ^ rk33;
        s2 = T0[t2 >>> 24] ^ T1[(t3 >>> 16) & 255] ^ T2[(t0 >>> 8) & 255] ^ T3[t1 & 255] ^ rk34;
        s3 = T0[t3 >>> 24] ^ T1[(t0 >>> 16) & 255] ^ T2[(t1 >>> 8) & 255] ^ T3[t2 & 255] ^ rk35;

        t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ rk36;
        // Final round byte 0 only depends on t0>>>24 and rk40Top (ShiftRows keeps col 0 row 0 at 0).
        void rk37; void rk38; void rk39;
        const ks = SBOX[(t0 >>> 24) & 0xff] ^ rk40Top;
        const inByte = inArr[inOff + i] & 0xff;
        const outByte = inByte ^ ks;
        outArr[outOff + i] = outByte;

        const cByte = encrypt ? outByte : inByte;
        w0 = ((w0 << 8) | (w1 >>> 24)) >>> 0;
        w1 = ((w1 << 8) | (w2 >>> 24)) >>> 0;
        w2 = ((w2 << 8) | (w3 >>> 24)) >>> 0;
        w3 = ((w3 << 8) | cByte) >>> 0;
      }
      return len;
    },
  };
}
