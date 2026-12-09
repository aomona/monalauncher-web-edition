package org.lwjgl.openal;

import java.nio.IntBuffer;

public class ALC10 {
    protected ALC10() {}

    public static final int ALC_INVALID = -1;
    public static final int ALC_FALSE = 0;
    public static final int ALC_TRUE = 1;
    public static final int ALC_FREQUENCY = 4103;
    public static final int ALC_REFRESH = 4104;
    public static final int ALC_SYNC = 4105;
    public static final int ALC_NO_ERROR = 0;
    public static final int ALC_INVALID_DEVICE = 40961;
    public static final int ALC_INVALID_CONTEXT = 40962;
    public static final int ALC_INVALID_ENUM = 40963;
    public static final int ALC_INVALID_VALUE = 40964;
    public static final int ALC_OUT_OF_MEMORY = 40965;
    public static final int ALC_DEFAULT_DEVICE_SPECIFIER = 4100;
    public static final int ALC_DEVICE_SPECIFIER = 4101;
    public static final int ALC_EXTENSIONS = 4102;
    public static final int ALC_MAJOR_VERSION = 4096;
    public static final int ALC_MINOR_VERSION = 4097;
    public static final int ALC_ATTRIBUTES_SIZE = 4098;
    public static final int ALC_ALL_ATTRIBUTES = 4099;

    private static final int DEFAULT_MONO_SOURCES = 256;

    public static long alcOpenDevice(CharSequence name) {
        return OpenALBridge.alcOpenDevice(name == null ? null : name.toString());
    }
    public static boolean alcCloseDevice(long device) { return OpenALBridge.alcCloseDevice(device); }
    public static long alcCreateContext(long device, IntBuffer attributes) {
        int[] values = null;
        if (attributes != null) {
            values = new int[attributes.remaining()];
            attributes.duplicate().get(values);
        }
        return OpenALBridge.alcCreateContext(device, values);
    }
    public static boolean alcMakeContextCurrent(long context) { return OpenALBridge.alcMakeContextCurrent(context); }
    public static void alcDestroyContext(long context) { OpenALBridge.alcDestroyContext(context); }
    public static int alcGetError(long device) { return OpenALBridge.alcGetError(device); }
    public static String alcGetString(long device, int param) { return OpenALBridge.alcGetString(device, param); }
    public static boolean alcIsExtensionPresent(long device, CharSequence extension) {
        return !"ALC_SOFT_system_events".contentEquals(extension)
            && OpenALBridge.alcIsExtensionPresent(device, extension.toString());
    }
    public static int alcGetInteger(long device, int param) {
        return param == ALC_ATTRIBUTES_SIZE ? 3 : OpenALBridge.alcGetInteger(device, param);
    }
    public static void alcGetIntegerv(long device, int param, IntBuffer output) {
        if (!output.hasRemaining()) return;
        int pos = output.position();
        if (param == ALC_ALL_ATTRIBUTES) {
            int count = OpenALBridge.alcGetInteger(device, ALC11.ALC_MONO_SOURCES);
            if (output.remaining() >= 3) {
                output.put(pos, ALC11.ALC_MONO_SOURCES).put(pos + 1, count > 0 ? count : DEFAULT_MONO_SOURCES)
                    .put(pos + 2, 0);
            } else {
                output.put(pos, 0);
            }
        } else {
            output.put(pos, alcGetInteger(device, param));
        }
    }
}
