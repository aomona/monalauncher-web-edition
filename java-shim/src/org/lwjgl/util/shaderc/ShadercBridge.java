package org.lwjgl.util.shaderc;

public final class ShadercBridge {
    private ShadercBridge() {}

    public static native long compileToIr(String source, int stage, String filename, String entryPoint, String macroPairsJoined);
    public static native int getStatus(long res);
    public static native String getErrorMessage(long res);
    public static native byte[] getIrBytes(long res);
    public static native void releaseResult(long res);
}
