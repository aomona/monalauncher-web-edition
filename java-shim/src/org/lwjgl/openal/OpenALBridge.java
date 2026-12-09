package org.lwjgl.openal;

public final class OpenALBridge {
    private OpenALBridge() {}

    public static native long alcOpenDevice(String devName);
    public static native boolean alcCloseDevice(long dev);
    public static native long alcCreateContext(long dev, int[] attrs);
    public static native boolean alcMakeContextCurrent(long ctx);
    public static native void alcDestroyContext(long ctx);
    public static native int alcGetError(long dev);
    public static native String alcGetString(long dev, int param);
    public static native int alcGetInteger(long dev, int param);
    public static native boolean alcIsExtensionPresent(long dev, String ext);
    public static native void alGenBuffers(int[] out);
    public static native void alDeleteBuffers(int[] bufs);
    public static native void alBufferData(int buf, int format, byte[] slab, int offset, int size, int freq);
    public static native void alGenSources(int[] out);
    public static native void alDeleteSources(int[] srcs);
    public static native void alSourcei(int src, int param, int val);
    public static native void alSourcef(int src, int param, float val);
    public static native void alSourcefv(int src, int param, float[] vals);
    public static native void alSourcePlay(int src);
    public static native void alSourcePause(int src);
    public static native void alSourceStop(int src);
    public static native int alGetSourcei(int src, int param);
    public static native void alSourceQueueBuffers(int src, int[] bufs);
    public static native void alSourceUnqueueBuffers(int src, int[] bufs);
    public static native void alListener3f(int param, float x, float y, float z);
    public static native void alListenerfv(int param, float[] vals);
    public static native int alGetError();
    public static native void alEnable(int cap);
}
