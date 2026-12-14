package org.lwjgl;

import org.lwjgl.system.CustomBuffer;
import org.lwjgl.system.MemoryUtil;
import java.nio.BufferOverflowException;
import java.nio.BufferUnderflowException;
import java.nio.ByteBuffer;

public final class PointerBuffer extends CustomBuffer<PointerBuffer> {
    private PointerBuffer(long address, int capacity) { super(address, capacity); }
    public static PointerBuffer create(long address, int capacity) { return new PointerBuffer(address, capacity); }
    public static PointerBuffer allocateDirect(int capacity) {
        return create(MemoryUtil.nmemCalloc(capacity, POINTER_SIZE), capacity);
    }
    @Override protected PointerBuffer view(long address, int capacity) { return create(address, capacity); }
    @Override public int sizeof() { return POINTER_SIZE; }

    public long get(int index) { return MemoryUtil.memGetAddress(elementAddress(index)); }
    public long get() {
        if (!hasRemaining()) throw new BufferUnderflowException();
        long value = get(position());
        position(position() + 1);
        return value;
    }
    public PointerBuffer get(long[] values) {
        if (values.length > remaining()) throw new BufferUnderflowException();
        for (int i = 0; i < values.length; i++) values[i] = get();
        return this;
    }
    public PointerBuffer put(int index, long address) {
        MemoryUtil.memPutAddress(elementAddress(index), address);
        return this;
    }
    public PointerBuffer put(long address) {
        if (!hasRemaining()) throw new BufferOverflowException();
        put(position(), address);
        return position(position() + 1);
    }
    public PointerBuffer put(int index, ByteBuffer buffer) {
        return put(index, buffer == null ? 0 : MemoryUtil.memAddress(buffer));
    }
    public PointerBuffer put(ByteBuffer buffer) {
        return put(buffer == null ? 0 : MemoryUtil.memAddress(buffer));
    }
}
