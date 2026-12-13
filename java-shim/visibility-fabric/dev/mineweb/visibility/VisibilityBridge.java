package dev.mineweb.visibility;

public final class VisibilityBridge {
    private VisibilityBridge() {}

    // Returns the upper triangle of the symmetric 6x6 matrix, or -1 to defer to Java.
    public static native int resolve(long[] cells);
}
