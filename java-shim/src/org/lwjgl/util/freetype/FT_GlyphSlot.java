package org.lwjgl.util.freetype;

public final class FT_GlyphSlot {
    private final FT_Bitmap bitmap = new FT_Bitmap();
    private long advanceX;
    private int left;
    private int top;
    private int offsetX;
    private int offsetY;

    void update(int[] metrics, byte[] data) {
        bitmap.update(metrics[0], metrics[1], data);
        left = metrics[2];
        top = metrics[3];
        advanceX = metrics[4];
    }

    void offset(long x26_6, long y26_6) {
        offsetX = Math.toIntExact(x26_6 >> 6);
        offsetY = Math.toIntExact(y26_6 >> 6);
    }

    public FT_Vector advance() { return FT_Vector.value(advanceX, 0); }
    public FT_Bitmap bitmap() { return bitmap; }
    public int bitmap_left() { return left + offsetX; }
    public int bitmap_top() { return top + offsetY; }
}
