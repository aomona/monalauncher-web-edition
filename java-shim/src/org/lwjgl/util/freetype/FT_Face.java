package org.lwjgl.util.freetype;

import org.lwjgl.system.Pointer;

public final class FT_Face implements Pointer {
    private final long address;
    private final FT_GlyphSlot glyph = new FT_GlyphSlot();
    private FT_Face(long address) { this.address = address; }

    public static FT_Face create(long address) { return new FT_Face(address); }
    public long address() { return address; }
    public FT_GlyphSlot glyph() { return glyph; }
}
