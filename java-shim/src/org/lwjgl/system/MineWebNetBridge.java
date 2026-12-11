package org.lwjgl.system;

/**
 * JNI bridge declarations linking MineWeb's standard JDK SelectorProvider
 * implementation directly to browser WebSocket primitives in src/natives/net.ts.
 */
public final class MineWebNetBridge {
    private MineWebNetBridge() {}

    public static native int selectorCreate();

    public static native void selectorClose(int selectorId);

    public static native void selectorSetInterest(int selectorId, int chId, int interestOps);

    public static native void selectorWakeup(int selectorId);

    public static native int selectorPollReady(int selectorId, int[] chIdsOut, int[] readyOpsOut);

    public static native int selectorWait(int selectorId, long timeoutMs);

    public static native int socketCreate();

    public static native int socketConnect(int chId, byte[] hostUtf8, int port);

    public static native int socketFinishConnect(int chId);

    public static native int socketWaitConnect(int chId);

    public static native int socketRead(int chId, byte[] dst, int off, int len);

    public static native int socketReadBlocking(int chId, byte[] dst, int off, int len);

    public static native int socketWrite(int chId, byte[] src, int off, int len);

    public static native void socketShutdown(int chId, int how);

    public static native void socketClose(int chId);

    public static native int socketLocalPort(int chId);

    public static native byte[] socketLastError(int chId);
}
