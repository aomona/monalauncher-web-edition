package org.lwjgl.system;

import org.lwjgl.opengl.WebGLBridge;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/** Virtual native addresses point into byte arrays shared with the browser bridges. */
public final class MemoryArena {
    public static final int SLAB_SHIFT = 30;
    public static final long OFFSET_MASK = (1L << SLAB_SHIFT) - 1L;
    private static final int SLAB_SIZE = 1 << SLAB_SHIFT;
    private static final int MIN_SLAB_SIZE = 4 * 1024 * 1024;
    private static final int ALIGNMENT = 16;
    private static final int NUM_BUCKETS = 12;
    private static final int MAX_BUCKET_SIZE = 16 << (NUM_BUCKETS - 1); // 32768 bytes
    private static final int BUCKET_CAP = 128;
    private static final ByteOrder NATIVE_ORDER = ByteOrder.nativeOrder();

    private static final long[][] FREE_BUCKETS = new long[NUM_BUCKETS][BUCKET_CAP];
    private static final int[] FREE_BUCKET_LEN = new int[NUM_BUCKETS];
    private static Slab[] SLABS = new Slab[16];
    private static volatile byte[][] SLAB_BYTES = new byte[16][];
    private static volatile ByteBuffer[] SLAB_BUFFERS = new ByteBuffer[16];
    private static volatile int SLAB_COUNT = 0;

    private MemoryArena() {}

    /** Primitive int -> int open-addressed map to avoid Integer boxing on every alloc/free. */
    private static final class IntIntMap {
        private static final int EMPTY = -1;
        private static final int TOMB = -2;
        private int[] keys;
        private int[] vals;
        private int mask;
        private int size;
        private int occupied;

        IntIntMap() {
            int cap = 64;
            keys = new int[cap];
            vals = new int[cap];
            Arrays.fill(keys, EMPTY);
            mask = cap - 1;
        }

        int get(int key) {
            int idx = mix(key) & mask;
            while (true) {
                int k = keys[idx];
                if (k == key) return vals[idx];
                if (k == EMPTY) return 0;
                idx = (idx + 1) & mask;
            }
        }

        void put(int key, int val) {
            if ((occupied + 1) * 10 >= keys.length * 7) {
                rehash();
            }
            int idx = mix(key) & mask;
            int firstTomb = -1;
            while (true) {
                int k = keys[idx];
                if (k == key) {
                    vals[idx] = val;
                    return;
                }
                if (k == EMPTY) {
                    int target = firstTomb >= 0 ? firstTomb : idx;
                    if (firstTomb < 0) occupied++;
                    keys[target] = key;
                    vals[target] = val;
                    size++;
                    return;
                }
                if (k == TOMB && firstTomb < 0) {
                    firstTomb = idx;
                }
                idx = (idx + 1) & mask;
            }
        }

        int remove(int key) {
            int idx = mix(key) & mask;
            while (true) {
                int k = keys[idx];
                if (k == key) {
                    int old = vals[idx];
                    keys[idx] = TOMB;
                    vals[idx] = 0;
                    size--;
                    return old;
                }
                if (k == EMPTY) return 0;
                idx = (idx + 1) & mask;
            }
        }

        private void rehash() {
            int newCap = Math.max(64, Integer.highestOneBit(Math.max(32, size * 2) - 1) << 2);
            int[] oldKeys = keys;
            int[] oldVals = vals;
            keys = new int[newCap];
            vals = new int[newCap];
            Arrays.fill(keys, EMPTY);
            mask = newCap - 1;
            size = 0;
            occupied = 0;
            for (int i = 0; i < oldKeys.length; i++) {
                int k = oldKeys[i];
                if (k >= 0) {
                    put(k, oldVals[i]);
                }
            }
        }

        private static int mix(int x) {
            x ^= x >>> 16;
            x *= 0x7feb352d;
            x ^= x >>> 15;
            return x;
        }
    }

    private static final class Slab {
        final byte[] bytes;
        final ByteBuffer baseBuffer;
        final IntIntMap used = new IntIntMap();
        // Primitive sorted coalesced free extents (zero Integer boxing / TreeMap$Entry allocs).
        int[] freeOff;
        int[] freeLen;
        int freeCount;
        int maxFreeHint;

        Slab(int size) {
            bytes = new byte[size];
            baseBuffer = ByteBuffer.wrap(bytes).order(NATIVE_ORDER);
            freeOff = new int[16];
            freeLen = new int[16];
            freeOff[0] = 0;
            freeLen[0] = size;
            freeCount = 1;
            maxFreeHint = size;
        }

        int tryClaim(int allocSize) {
            if (maxFreeHint < allocSize || freeCount == 0) {
                return -1;
            }
            // Fast path: bump from tail free block in O(1).
            int last = freeCount - 1;
            int tailLen = freeLen[last];
            if (tailLen >= allocSize) {
                int off = freeOff[last];
                int rem = tailLen - allocSize;
                if (rem == 0) {
                    freeCount = last;
                } else {
                    freeOff[last] = off + allocSize;
                    freeLen[last] = rem;
                }
                used.put(off, allocSize);
                return off;
            }
            int largest = tailLen;
            for (int i = 0; i < last; i++) {
                int len = freeLen[i];
                if (len >= allocSize) {
                    int off = freeOff[i];
                    int rem = len - allocSize;
                    if (rem == 0) {
                        int move = freeCount - i - 1;
                        if (move > 0) {
                            System.arraycopy(freeOff, i + 1, freeOff, i, move);
                            System.arraycopy(freeLen, i + 1, freeLen, i, move);
                        }
                        freeCount--;
                    } else {
                        freeOff[i] = off + allocSize;
                        freeLen[i] = rem;
                    }
                    used.put(off, allocSize);
                    return off;
                }
                if (len > largest) {
                    largest = len;
                }
            }
            maxFreeHint = largest;
            return -1;
        }

        void recycleExtent(int offset, int size) {
            int lo = 0;
            int hi = freeCount;
            while (lo < hi) {
                int mid = (lo + hi) >>> 1;
                if (freeOff[mid] < offset) {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            int idx = lo;
            boolean mergeLeft = idx > 0 && freeOff[idx - 1] + freeLen[idx - 1] == offset;
            boolean mergeRight = idx < freeCount && offset + size == freeOff[idx];
            if (mergeLeft && mergeRight) {
                int merged = freeLen[idx - 1] + size + freeLen[idx];
                freeLen[idx - 1] = merged;
                int move = freeCount - idx - 1;
                if (move > 0) {
                    System.arraycopy(freeOff, idx + 1, freeOff, idx, move);
                    System.arraycopy(freeLen, idx + 1, freeLen, idx, move);
                }
                freeCount--;
                if (merged > maxFreeHint) maxFreeHint = merged;
            } else if (mergeLeft) {
                int merged = freeLen[idx - 1] + size;
                freeLen[idx - 1] = merged;
                if (merged > maxFreeHint) maxFreeHint = merged;
            } else if (mergeRight) {
                int merged = freeLen[idx] + size;
                freeOff[idx] = offset;
                freeLen[idx] = merged;
                if (merged > maxFreeHint) maxFreeHint = merged;
            } else {
                if (freeCount == freeOff.length) {
                    int newCap = freeOff.length << 1;
                    freeOff = Arrays.copyOf(freeOff, newCap);
                    freeLen = Arrays.copyOf(freeLen, newCap);
                }
                int move = freeCount - idx;
                if (move > 0) {
                    System.arraycopy(freeOff, idx, freeOff, idx + 1, move);
                    System.arraycopy(freeLen, idx, freeLen, idx + 1, move);
                }
                freeOff[idx] = offset;
                freeLen[idx] = size;
                freeCount++;
                if (size > maxFreeHint) maxFreeHint = size;
            }
        }

        boolean tryGrowNext(int nextOffset, int growth) {
            int lo = 0;
            int hi = freeCount - 1;
            while (lo <= hi) {
                int mid = (lo + hi) >>> 1;
                int k = freeOff[mid];
                if (k < nextOffset) {
                    lo = mid + 1;
                } else if (k > nextOffset) {
                    hi = mid - 1;
                } else {
                    int avail = freeLen[mid];
                    if (avail < growth) {
                        return false;
                    }
                    int rem = avail - growth;
                    if (rem == 0) {
                        int move = freeCount - mid - 1;
                        if (move > 0) {
                            System.arraycopy(freeOff, mid + 1, freeOff, mid, move);
                            System.arraycopy(freeLen, mid + 1, freeLen, mid, move);
                        }
                        freeCount--;
                    } else {
                        freeOff[mid] = nextOffset + growth;
                        freeLen[mid] = rem;
                    }
                    return true;
                }
            }
            return false;
        }
    }

    private static int aligned(int size) {
        if (size < 0 || size > SLAB_SIZE) {
            throw new IllegalArgumentException("Invalid arena allocation size: " + size);
        }
        int rounded = (size + ALIGNMENT - 1) & -ALIGNMENT;
        if (rounded < 0 || rounded > SLAB_SIZE) {
            throw new IllegalArgumentException("Invalid arena allocation size: " + size);
        }
        return Math.max(ALIGNMENT, rounded);
    }

    private static int bucketIndex(int alignedSize) {
        return alignedSize <= 16 ? 0 : 28 - Integer.numberOfLeadingZeros(alignedSize - 1);
    }

    private static void notifySlabRegistry(int slabIndex, byte[] slabBytes) {
        try {
            WebGLBridge.registerMemorySlab(slabIndex, slabBytes);
        } catch (UnsatisfiedLinkError | NoClassDefFoundError ignored) {
            // Standalone unit tests without CheerpJ natives ignore slab registration.
        }
    }

    private static long address(int slabId, int offset) {
        return ((long) slabId << SLAB_SHIFT) | (long) offset;
    }

    private static Slab findSlab(long addr) {
        long slabId = addr >>> SLAB_SHIFT;
        int count = SLAB_COUNT;
        if (slabId == 0 || slabId > count) {
            throw new IllegalArgumentException("Invalid arena address: " + addr);
        }
        return SLABS[(int) slabId - 1];
    }

    public static byte[] slab(long addr) {
        int idx = (int) (addr >>> SLAB_SHIFT) - 1;
        byte[][] arr = SLAB_BYTES;
        if (idx >= 0 && idx < arr.length) {
            byte[] bytes = arr[idx];
            if (bytes != null) {
                return bytes;
            }
        }
        throw new IllegalArgumentException("Invalid arena address: " + addr);
    }

    static ByteBuffer slabBuffer(long addr) {
        int idx = (int) (addr >>> SLAB_SHIFT) - 1;
        ByteBuffer[] arr = SLAB_BUFFERS;
        if (idx >= 0 && idx < arr.length) {
            ByteBuffer buf = arr[idx];
            if (buf != null) {
                return buf;
            }
        }
        throw new IllegalArgumentException("Invalid arena address: " + addr);
    }

    public static int offset(long addr) {
        return (int) (addr & OFFSET_MASK);
    }

    private static volatile byte[] LAST_ADDR_SLAB_0;
    private static volatile int LAST_ADDR_INDEX_0 = -1;
    private static volatile byte[] LAST_ADDR_SLAB_1;
    private static volatile int LAST_ADDR_INDEX_1 = -1;

    public static long addressOf(byte[] slab, int offset) {
        if (slab == null) {
            return 0L;
        }
        int lastIdx0 = LAST_ADDR_INDEX_0;
        if (lastIdx0 >= 0 && LAST_ADDR_SLAB_0 == slab) {
            return ((long) (lastIdx0 + 1) << SLAB_SHIFT) + offset;
        }
        int lastIdx1 = LAST_ADDR_INDEX_1;
        if (lastIdx1 >= 0 && LAST_ADDR_SLAB_1 == slab) {
            return ((long) (lastIdx1 + 1) << SLAB_SHIFT) + offset;
        }
        int count = SLAB_COUNT;
        byte[][] arr = SLAB_BYTES;
        for (int i = count - 1; i >= 0; i--) {
            if (arr[i] == slab) {
                LAST_ADDR_SLAB_1 = LAST_ADDR_SLAB_0;
                LAST_ADDR_INDEX_1 = LAST_ADDR_INDEX_0;
                LAST_ADDR_SLAB_0 = slab;
                LAST_ADDR_INDEX_0 = i;
                return ((long) (i + 1) << SLAB_SHIFT) + offset;
            }
        }
        return 0L;
    }

    public static synchronized long alloc(int size) {
        int alignedSize = aligned(size);
        int allocSize = alignedSize;
        if (alignedSize <= MAX_BUCKET_SIZE) {
            int b = bucketIndex(alignedSize);
            allocSize = 16 << b;
            int len = FREE_BUCKET_LEN[b];
            if (len > 0) {
                long addr = FREE_BUCKETS[b][--len];
                FREE_BUCKET_LEN[b] = len;
                Slab slab = findSlab(addr);
                slab.used.put(offset(addr), allocSize);
                return addr;
            }
        }

        int count = SLAB_COUNT;
        for (int i = count - 1; i >= 0; i--) {
            Slab slab = SLABS[i];
            int off = slab.tryClaim(allocSize);
            if (off >= 0) {
                return address(i + 1, off);
            }
        }
        if (count >= (1 << 22) - 1) {
            throw new OutOfMemoryError("Arena address space exhausted");
        }
        Slab slab = new Slab(Math.max(MIN_SLAB_SIZE, allocSize));
        int slabId = count + 1;
        if (slabId > SLABS.length) {
            int newCap = Math.max(SLABS.length * 2, slabId);
            Slab[] newSlabs = Arrays.copyOf(SLABS, newCap);
            byte[][] newBytes = Arrays.copyOf(SLAB_BYTES, newCap);
            ByteBuffer[] newBufs = Arrays.copyOf(SLAB_BUFFERS, newCap);
            newSlabs[count] = slab;
            newBytes[count] = slab.bytes;
            newBufs[count] = slab.baseBuffer;
            SLABS = newSlabs;
            SLAB_BYTES = newBytes;
            SLAB_BUFFERS = newBufs;
        } else {
            SLABS[count] = slab;
            SLAB_BYTES[count] = slab.bytes;
            SLAB_BUFFERS[count] = slab.baseBuffer;
        }
        SLAB_COUNT = slabId;
        notifySlabRegistry(count, slab.bytes);
        int off = slab.tryClaim(allocSize);
        return address(slabId, off);
    }

    public static long calloc(int size) {
        long addr = alloc(size);
        int offset = offset(addr);
        Arrays.fill(slab(addr), offset, offset + size, (byte) 0);
        return addr;
    }

    public static long allocAndCopy(byte[] src) {
        long addr = alloc(src.length);
        System.arraycopy(src, 0, slab(addr), offset(addr), src.length);
        return addr;
    }

    public static synchronized void free(long addr) {
        if (addr == 0) {
            return;
        }
        Slab slab = findSlab(addr);
        int offset = offset(addr);
        int size = slab.used.get(offset);
        if (size <= 0) {
            throw new IllegalArgumentException("Address is not an allocated arena block: " + addr);
        }
        if (size <= MAX_BUCKET_SIZE && (size & (size - 1)) == 0) {
            int b = Integer.numberOfTrailingZeros(size) - 4;
            if (b >= 0 && b < NUM_BUCKETS && FREE_BUCKET_LEN[b] < BUCKET_CAP) {
                slab.used.put(offset, -size);
                FREE_BUCKETS[b][FREE_BUCKET_LEN[b]++] = addr;
                return;
            }
        }
        slab.used.remove(offset);
        recycle(slab, offset, size);
    }

    private static void recycle(Slab slab, int offset, int size) {
        slab.recycleExtent(offset, size);
    }

    public static synchronized long realloc(long addr, int size) {
        if (addr == 0) {
            return alloc(size);
        }
        int newSize = aligned(size);
        Slab slab = findSlab(addr);
        int offset = offset(addr);
        int oldSize = slab.used.get(offset);
        if (oldSize <= 0) {
            throw new IllegalArgumentException("Address is not an allocated arena block: " + addr);
        }
        if (newSize <= oldSize) {
            if (oldSize > MAX_BUCKET_SIZE && newSize < oldSize) {
                slab.used.put(offset, newSize);
                recycle(slab, offset + newSize, oldSize - newSize);
            }
            return addr;
        }
        int next = offset + oldSize;
        int growth = newSize - oldSize;
        if (slab.tryGrowNext(next, growth)) {
            slab.used.put(offset, newSize);
            return addr;
        }
        long replacement = alloc(size);
        System.arraycopy(slab.bytes, offset, slab(replacement), offset(replacement), oldSize);
        free(addr);
        return replacement;
    }
}
