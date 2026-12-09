package org.lwjgl.util.freetype;

public final class FreeTypeBridge {
    private FreeTypeBridge() {}

    public static native long initFreeType();
    public static native int doneLibrary(long lib);
    public static native long newMemoryFace(long lib, byte[] slab, int offset, int len, long faceIndex);
    public static native int doneFace(long face);
    public static native int selectCharmap(long face, int encoding);
    public static native int setPixelSizes(long face, int w, int h);
    public static native String getFontFormat(long face);
    public static native long getFirstChar(long face, int[] outGlyphIndex);
    public static native long getNextChar(long face, long charCode, int[] outGlyphIndex);
    public static native int loadGlyph(long face, int glyphIndex, int loadFlags, int[] outMetrics);
    public static native byte[] getLastGlyphBitmap();
}
