package org.lwjgl.util.spvc;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;
import org.lwjgl.system.StructBuffer;

public final class SpvcReflectedResource extends Struct<SpvcReflectedResource> {
    public static final int SIZEOF = 24;

    private SpvcReflectedResource(long address) { super(address); }
    public static Buffer create(long address, int capacity) { return new Buffer(address, capacity); }
    @Override public int sizeof() { return SIZEOF; }
    public int id() { return MemoryUtil.memGetInt(address()); }
    public int base_type_id() { return MemoryUtil.memGetInt(address() + 4); }
    public int type_id() { return MemoryUtil.memGetInt(address() + 8); }
    public String nameString() { return MemoryUtil.memUTF8(MemoryUtil.memGetAddress(address() + 16)); }

    static void write(long address, int id, int baseType, int type, long name) {
        ByteBuffer bytes = MemoryUtil.memByteBuffer(address, SIZEOF);
        bytes.putInt(0, id).putInt(4, baseType).putInt(8, type).putLong(16, name);
    }

    public static final class Buffer extends StructBuffer<SpvcReflectedResource, Buffer> {
        private Buffer(long address, int capacity) { super(address, capacity); }
        @Override protected Buffer view(long address, int capacity) { return new Buffer(address, capacity); }
        @Override protected SpvcReflectedResource element(long address) { return new SpvcReflectedResource(address); }
        @Override public int sizeof() { return SIZEOF; }
    }
}
