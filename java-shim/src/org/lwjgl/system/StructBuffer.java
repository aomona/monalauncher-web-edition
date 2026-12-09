package org.lwjgl.system;

import java.nio.BufferUnderflowException;
import java.nio.ByteBuffer;

public abstract class StructBuffer<T extends Struct<T>, B extends StructBuffer<T, B>> extends CustomBuffer<B> {
    protected StructBuffer(long address, int capacity) {
        super(address, capacity);
    }

    protected StructBuffer(ByteBuffer container, int remaining) {
        super(MemoryUtil.memAddress(container), container, -1, 0, remaining, remaining);
    }

    protected StructBuffer(long address, ByteBuffer container, int mark, int position, int limit, int capacity) {
        super(address, container, mark, position, limit, capacity);
    }

    protected T getElementFactory() {
        throw new UnsupportedOperationException("getElementFactory not implemented for " + getClass().getName());
    }

    protected T element(long address) {
        return getElementFactory().create(address, container);
    }

    @Override
    public int sizeof() {
        return getElementFactory().sizeof();
    }

    public T get(int index) { return element(elementAddress(index)); }

    public T get() {
        if (!hasRemaining()) throw new BufferUnderflowException();
        T value = get(position());
        position(position() + 1);
        return value;
    }
}
