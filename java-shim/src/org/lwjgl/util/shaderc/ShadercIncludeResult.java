package org.lwjgl.util.shaderc;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;

public final class ShadercIncludeResult extends Struct<ShadercIncludeResult> {
    public static final int SIZEOF = 5 * Long.BYTES;
    public static final int SOURCE_NAME = 0;
    public static final int SOURCE_NAME_LENGTH = Long.BYTES;
    public static final int CONTENT = 2 * Long.BYTES;
    public static final int CONTENT_LENGTH = 3 * Long.BYTES;
    public static final int USER_DATA = 4 * Long.BYTES;

    private ShadercIncludeResult(long address) { super(address); }
    public static ShadercIncludeResult calloc() { return create(MemoryArena.calloc(SIZEOF)); }
    public static ShadercIncludeResult create(long address) { return new ShadercIncludeResult(address); }
    @Override public int sizeof() { return SIZEOF; }
    private ByteBuffer data() { return MemoryUtil.memByteBuffer(address(), SIZEOF); }

    public ShadercIncludeResult source_name(ByteBuffer name) {
        data().putLong(SOURCE_NAME, MemoryUtil.memAddress(name)).putLong(SOURCE_NAME_LENGTH, name.remaining());
        return this;
    }
    public ShadercIncludeResult content(ByteBuffer content) {
        data().putLong(CONTENT, MemoryUtil.memAddress(content)).putLong(CONTENT_LENGTH, content.remaining());
        return this;
    }
    String sourceName() { return read(SOURCE_NAME, SOURCE_NAME_LENGTH); }
    String sourceContent() { return read(CONTENT, CONTENT_LENGTH); }
    private String read(int pointer, int length) {
        ByteBuffer data = data();
        long addr = data.getLong(pointer);
        return addr == 0 ? "" : MemoryUtil.memUTF8(addr, Math.toIntExact(data.getLong(length)));
    }
}
