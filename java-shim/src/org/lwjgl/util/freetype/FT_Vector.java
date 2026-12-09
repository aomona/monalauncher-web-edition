package org.lwjgl.util.freetype;

import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;

public final class FT_Vector extends Struct<FT_Vector> {
    public static final int SIZEOF = 2 * Long.BYTES;
    private long x;
    private long y;

    private FT_Vector(long address) { super(address); }
    static FT_Vector value(long x, long y) { return new FT_Vector(0).set(x, y); }
    public static FT_Vector malloc(MemoryStack stack) { return new FT_Vector(stack.nmalloc(8, SIZEOF)); }
    @Override public int sizeof() { return SIZEOF; }
    public FT_Vector set(long x, long y) {
        this.x = x;
        this.y = y;
        if (address() != 0) {
            MemoryUtil.memPutAddress(address(), x);
            MemoryUtil.memPutAddress(address() + Long.BYTES, y);
        }
        return this;
    }
    public long x() { return x; }
    public long y() { return y; }
}
