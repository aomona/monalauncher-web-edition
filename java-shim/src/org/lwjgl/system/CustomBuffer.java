package org.lwjgl.system;

import java.nio.ByteBuffer;
import java.nio.InvalidMarkException;
import java.util.Objects;

public abstract class CustomBuffer<T extends CustomBuffer<T>> implements Pointer, NativeResource {
    private final long address;
    protected final ByteBuffer container;
    private final int capacity;
    private int position;
    private int limit;
    private int mark;

    protected CustomBuffer(long address, int capacity) {
        this(address, null, -1, 0, capacity, capacity);
    }

    protected CustomBuffer(long address, ByteBuffer container, int mark, int position, int limit, int capacity) {
        if (capacity < 0) throw new IllegalArgumentException("Negative capacity");
        if (limit < 0 || limit > capacity) throw new IllegalArgumentException("Invalid limit");
        if (position < 0 || position > limit) throw new IllegalArgumentException("Invalid position");
        if (mark > position) throw new IllegalArgumentException("Invalid mark");
        this.address = address;
        this.container = container;
        this.mark = mark;
        this.position = position;
        this.limit = limit;
        this.capacity = capacity;
    }

    @SuppressWarnings("unchecked")
    protected T self() { return (T) this; }

    protected T view(long address, int capacity) {
        return create(address, container, -1, 0, capacity, capacity);
    }

    protected T create(long address, ByteBuffer container, int mark, int position, int limit, int capacity) {
        T created = view(address, capacity);
        if (mark >= 0 || position != 0 || limit != capacity) {
            created.limit(limit).position(position);
        }
        return created;
    }

    public abstract int sizeof();

    public long address0() { return address; }
    @Override public long address() { return address + (long) position * sizeof(); }
    public int position() { return position; }
    public int limit() { return limit; }
    public int capacity() { return capacity; }
    public int remaining() { return limit - position; }
    public boolean hasRemaining() { return position < limit; }

    public T position(int newPosition) {
        if (newPosition < 0 || newPosition > limit) throw new IllegalArgumentException("Invalid position");
        position = newPosition;
        if (mark > position) mark = -1;
        return self();
    }
    public T limit(int newLimit) {
        if (newLimit < 0 || newLimit > capacity) throw new IllegalArgumentException("Invalid limit");
        limit = newLimit;
        position = Math.min(position, limit);
        if (mark > position) mark = -1;
        return self();
    }
    public T clear() { limit = capacity; return rewind(); }
    public T flip() { limit = position; return rewind(); }
    public T rewind() { position = 0; mark = -1; return self(); }
    public T mark() { mark = position; return self(); }
    public T reset() {
        if (mark < 0) throw new InvalidMarkException();
        position = mark;
        return self();
    }
    public T slice() { return create(address(), container, -1, 0, remaining(), remaining()); }
    public T slice(int offset, int length) {
        Objects.checkFromIndexSize(offset, length, remaining());
        return create(address() + (long) offset * sizeof(), container, -1, 0, length, length);
    }
    protected final long elementAddress(int index) {
        return address + (long) Objects.checkIndex(index, limit) * sizeof();
    }
    @Override public void free() { MemoryArena.free(address); }
}
