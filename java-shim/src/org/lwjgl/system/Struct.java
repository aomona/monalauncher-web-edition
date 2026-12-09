package org.lwjgl.system;

import java.nio.ByteBuffer;

public abstract class Struct<T extends Struct<T>> implements Pointer, NativeResource {
    private final long address;
    protected final ByteBuffer container;

    protected Struct(long address) { this(address, null); }

    protected Struct(long address, ByteBuffer container) {
        this.address = address;
        this.container = container;
    }

    @Override
    public long address() { return address; }

    public abstract int sizeof();

    protected T create(long address, ByteBuffer container) {
        throw new UnsupportedOperationException("Struct.create not implemented for " + getClass().getName());
    }

    @Override
    public void free() { MemoryArena.free(address); }

    public interface StructValidation {
        void validate(long struct);
    }

    public static class Member {
        final int size;
        final int alignment;
        int offset;

        Member(int size, int alignment) {
            this.size = size;
            this.alignment = Math.max(1, alignment);
        }

        public int getSize() { return size; }
        public int getAlignment() { return alignment; }
    }

    public static class Layout extends Member {
        final Member[] members;

        Layout(int size, int alignment, Member[] members) {
            super(size, alignment);
            this.members = members;
        }

        public int offsetof(int member) {
            return members[member].offset;
        }
    }

    protected static Member __member(int size) {
        return __member(size, size);
    }

    protected static Member __member(int size, int alignment) {
        return __member(size, alignment, false);
    }

    protected static Member __member(int size, int alignment, boolean forceAlignment) {
        int align = forceAlignment ? alignment : Math.min(Math.max(1, alignment), POINTER_SIZE);
        return new Member(size, align);
    }

    protected static Member __array(int size, int length) {
        return __array(size, size, length);
    }

    protected static Member __array(int size, int alignment, int length) {
        return __member(Math.multiplyExact(size, length), alignment);
    }

    protected static Member __array(int size, int alignment, boolean forceAlignment, int length) {
        return __member(Math.multiplyExact(size, length), alignment, forceAlignment);
    }

    protected static Member __padding(int num, boolean condition) {
        return __padding(num, 1, condition);
    }

    protected static Member __padding(int num, int size, boolean condition) {
        return condition ? __member(Math.multiplyExact(num, size), size) : new Member(0, 1);
    }

    private static int alignUp(int value, int alignment) {
        int mask = alignment - 1;
        return (value + mask) & ~mask;
    }

    protected static Layout __struct(Member... members) {
        int alignment = 1;
        int size = 0;
        for (Member member : members) {
            int mAlign = member.alignment;
            size = alignUp(size, mAlign);
            member.offset = size;
            size += member.size;
            if (mAlign > alignment) {
                alignment = mAlign;
            }
        }
        size = alignUp(size, alignment);
        return new Layout(size, alignment, members);
    }

    protected static Layout __union(Member... members) {
        int alignment = 1;
        int size = 0;
        for (Member member : members) {
            member.offset = 0;
            if (member.size > size) {
                size = member.size;
            }
            if (member.alignment > alignment) {
                alignment = member.alignment;
            }
        }
        size = alignUp(size, alignment);
        return new Layout(size, alignment, members);
    }

    protected static ByteBuffer __checkContainer(ByteBuffer container, int sizeof) {
        if (Checks.CHECKS) {
            Checks.check(container, sizeof);
        }
        return container;
    }

    protected static long __checkMalloc(int capacity, int sizeof) {
        if (capacity < 0) {
            throw new IllegalArgumentException("Negative capacity: " + capacity);
        }
        return (long) capacity * sizeof;
    }

    protected static ByteBuffer __create(int capacity, int sizeof) {
        if (capacity < 0) {
            throw new IllegalArgumentException("Negative capacity: " + capacity);
        }
        return MemoryUtil.memAlloc(Math.multiplyExact(capacity, sizeof));
    }

    public static void validate(long array, int count, int SIZEOF, StructValidation validation) {
        if (array == 0L || validation == null) {
            return;
        }
        for (int i = 0; i < count; i++) {
            validation.validate(array + Integer.toUnsignedLong(i) * SIZEOF);
        }
    }
}
