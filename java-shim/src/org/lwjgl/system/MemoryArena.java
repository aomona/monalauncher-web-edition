package org.lwjgl.system;

import org.lwjgl.opengl.WebGLBridge;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.TreeMap;

/** Virtual native addresses point into byte arrays shared with the browser bridges. */
public final class MemoryArena {
    public static final int SLAB_SHIFT = 30;
    public static final long OFFSET_MASK = (1L << SLAB_SHIFT) - 1L;
    private static final int SLAB_SIZE = 1 << SLAB_SHIFT;
    private static final int MIN_SLAB_SIZE = 4 * 1024 * 1024;
    private static final int ALIGNMENT = 16;
    private static final int NUM_BUCKETS = 12;
    private static final int MAX_BUCKET_SIZE = 16 << (NUM_BUCKETS - 1); // 32768 bytes
    private static final int BUCKET_CAP = 64;

    private static final List<Slab> SLABS = new ArrayList<>();
    private static final long[][] FREE_BUCKETS = new long[NUM_BUCKETS][BUCKET_CAP];
    private static final int[] FREE_BUCKET_LEN = new int[NUM_BUCKETS];
    private static volatile byte[][] SLAB_BYTES = new byte[16][];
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
        final TreeMap<Integer, Integer> free = new TreeMap<>();
        final IntIntMap used = new IntIntMap();
        int maxFreeHint;

        Slab(int size) {
            bytes = new byte[size];
            free.put(0, size);
            maxFreeHint = size;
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
        if (slabId == 0 || slabId > SLABS.size()) {
            throw new IllegalArgumentException("Invalid arena address: " + addr);
        }
        return SLABS.get((int) slabId - 1);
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

    public static int offset(long addr) {
        return (int) (addr & OFFSET_MASK);
    }

    private static volatile byte[] LAST_ADDR_SLAB;
    private static volatile int LAST_ADDR_INDEX = -1;

    public static long addressOf(byte[] slab, int offset) {
        if (slab == null) {
            return 0L;
        }
        int lastIdx = LAST_ADDR_INDEX;
        if (lastIdx >= 0 && LAST_ADDR_SLAB == slab) {
            return ((long) (lastIdx + 1) << SLAB_SHIFT) + offset;
        }
        int count = SLAB_COUNT;
        byte[][] arr = SLAB_BYTES;
        for (int i = count - 1; i >= 0; i--) {
            if (arr[i] == slab) {
                LAST_ADDR_SLAB = slab;
                LAST_ADDR_INDEX = i;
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

        for (int i = 0; i < SLABS.size(); i++) {
            Slab slab = SLABS.get(i);
            if (slab.maxFreeHint < allocSize) {
                continue;
            }
            int largest = 0;
            for (var block : slab.free.entrySet()) {
                int blockSize = block.getValue();
                if (blockSize >= allocSize) {
                    return claim(slab, i + 1, block.getKey(), allocSize);
                }
                if (blockSize > largest) {
                    largest = blockSize;
                }
            }
            slab.maxFreeHint = largest;
        }
        if (SLABS.size() >= (1 << 22) - 1) {
            throw new OutOfMemoryError("Arena address space exhausted");
        }
        Slab slab = new Slab(Math.max(MIN_SLAB_SIZE, allocSize));
        SLABS.add(slab);
        int slabId = SLABS.size();
        byte[][] arr = SLAB_BYTES;
        if (slabId > arr.length) {
            arr = Arrays.copyOf(arr, Math.max(arr.length * 2, slabId));
        }
        arr[slabId - 1] = slab.bytes;
        SLAB_BYTES = arr;
        SLAB_COUNT = slabId;
        notifySlabRegistry(slabId - 1, slab.bytes);
        return claim(slab, slabId, 0, allocSize);
    }

    private static long claim(Slab slab, int slabId, int offset, int size) {
        int available = slab.free.remove(offset);
        if (available > size) {
            slab.free.put(offset + size, available - size);
        }
        slab.used.put(offset, size);
        return address(slabId, offset);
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
        var previous = slab.free.lowerEntry(offset);
        if (previous != null && previous.getKey() + previous.getValue() == offset) {
            offset = previous.getKey();
            size += slab.free.remove(offset);
        }
        Integer nextSize = slab.free.remove(offset + size);
        slab.free.put(offset, size + (nextSize == null ? 0 : nextSize));
        slab.maxFreeHint = Integer.MAX_VALUE;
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
        Integer available = slab.free.get(next);
        int growth = newSize - oldSize;
        if (available != null && available >= growth) {
            slab.free.remove(next);
            if (available > growth) {
                slab.free.put(next + growth, available - growth);
            }
            slab.used.put(offset, newSize);
            return addr;
        }
        long replacement = alloc(size);
        System.arraycopy(slab.bytes, offset, slab(replacement), offset(replacement), oldSize);
        free(addr);
        return replacement;
    }
}
