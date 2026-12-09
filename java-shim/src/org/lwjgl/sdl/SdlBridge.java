package org.lwjgl.sdl;

public final class SdlBridge {
    private SdlBridge() {}

    public static native boolean init(int flags);
    public static native void quit();
    public static native String getPlatform();
    public static native String getCurrentVideoDriver();
    public static native long createWindow(String title, int w, int h, long flags);
    public static native boolean showWindow(long win);
    public static native void destroyWindow(long win);
    public static native long glCreateContext(long win);
    public static native boolean glDestroyContext(long ctx);
    public static native boolean glMakeCurrent(long win, long ctx);
    public static native boolean glLoadLibrary(String path);
    public static native long glGetProcAddress(String name);
    public static native boolean glSetAttribute(int attr, int val);
    public static native int glGetAttribute(int attr);
    public static native boolean glSetSwapInterval(int interval);
    public static native boolean glSwapWindow(long win);
    public static native long getTicksNS();
    public static native void setWindowTitle(long win, String title);
    public static native void setWindowSize(long win, int w, int h);
    public static native void setWindowMinimumSize(long win, int w, int h);
    public static native void setWindowMaximumSize(long win, int w, int h);
    public static native void setWindowPosition(long win, int x, int y);
    public static native void setWindowBordered(long win, boolean bordered);
    public static native void setWindowFullscreen(long win, boolean fs);
    public static native void setWindowMouseGrab(long win, boolean grab);
    public static native void getWindowSizeInPixels(long win, int[] outWH);
    public static native void getWindowPosition(long win, int[] outXY);
    public static native float getWindowPixelDensity(long win);
    public static native long getWindowFlags(long win);
    public static native int getPrimaryDisplay();
    public static native int[] getDisplays();
    public static native void getDisplayBounds(int displayId, int[] outXYWH);
    public static native void getDesktopDisplayMode(int displayId, int[] outWHFmt, float[] outRefresh);
    public static native String getDisplayName(int displayId);
    public static native boolean setWindowRelativeMouseMode(long win, boolean enabled);
    public static native void warpMouseInWindow(long win, float x, float y);
    public static native int getMouseState(float[] outXY);
    public static native boolean pollEvent(int[] outInts, float[] outFloats);
    public static native String getLastEventText();
    public static native void pumpEvents();
    public static native void flushEvents(int minType, int maxType);
    public static native byte[] getKeyboardState();
    public static native short getModState();
    public static native int getKeyFromScancode(int scancode, int modstate, boolean keyEvent);
    public static native String getKeyName(int key);
    public static native void startTextInput(long win);
    public static native void stopTextInput(long win);
    public static native void clearComposition(long win);
    public static native String getClipboardText();
    public static native boolean setClipboardText(String text);
    public static native boolean openURL(String url);
    public static native String getError();
}
