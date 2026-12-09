package org.lwjgl.openal;

import java.nio.ByteBuffer;

public final class AL10 {
    private AL10() {}

    public static final int AL_INVALID = -1;
    public static final int AL_NONE = 0;
    public static final int AL_FALSE = 0;
    public static final int AL_TRUE = 1;
    public static final int AL_NO_ERROR = 0;
    public static final int AL_INVALID_NAME = 40961;
    public static final int AL_INVALID_ENUM = 40962;
    public static final int AL_INVALID_VALUE = 40963;
    public static final int AL_INVALID_OPERATION = 40964;
    public static final int AL_OUT_OF_MEMORY = 40965;
    public static final int AL_DOPPLER_FACTOR = 49152;
    public static final int AL_DISTANCE_MODEL = 53248;
    public static final int AL_VENDOR = 45057;
    public static final int AL_VERSION = 45058;
    public static final int AL_RENDERER = 45059;
    public static final int AL_EXTENSIONS = 45060;
    public static final int AL_INVERSE_DISTANCE = 53249;
    public static final int AL_INVERSE_DISTANCE_CLAMPED = 53250;
    public static final int AL_SOURCE_ABSOLUTE = 513;
    public static final int AL_SOURCE_RELATIVE = 514;
    public static final int AL_POSITION = 4100;
    public static final int AL_VELOCITY = 4102;
    public static final int AL_GAIN = 4106;
    public static final int AL_CONE_INNER_ANGLE = 4097;
    public static final int AL_CONE_OUTER_ANGLE = 4098;
    public static final int AL_PITCH = 4099;
    public static final int AL_DIRECTION = 4101;
    public static final int AL_LOOPING = 4103;
    public static final int AL_BUFFER = 4105;
    public static final int AL_SOURCE_STATE = 4112;
    public static final int AL_CONE_OUTER_GAIN = 4130;
    public static final int AL_SOURCE_TYPE = 4135;
    public static final int AL_INITIAL = 4113;
    public static final int AL_PLAYING = 4114;
    public static final int AL_PAUSED = 4115;
    public static final int AL_STOPPED = 4116;
    public static final int AL_ORIENTATION = 4111;
    public static final int AL_BUFFERS_QUEUED = 4117;
    public static final int AL_BUFFERS_PROCESSED = 4118;
    public static final int AL_MIN_GAIN = 4109;
    public static final int AL_MAX_GAIN = 4110;
    public static final int AL_REFERENCE_DISTANCE = 4128;
    public static final int AL_ROLLOFF_FACTOR = 4129;
    public static final int AL_MAX_DISTANCE = 4131;
    public static final int AL_FREQUENCY = 8193;
    public static final int AL_BITS = 8194;
    public static final int AL_CHANNELS = 8195;
    public static final int AL_SIZE = 8196;
    public static final int AL_FORMAT_MONO8 = 4352;
    public static final int AL_FORMAT_MONO16 = 4353;
    public static final int AL_FORMAT_STEREO8 = 4354;
    public static final int AL_FORMAT_STEREO16 = 4355;
    public static final int AL_UNUSED = 8208;
    public static final int AL_PENDING = 8209;
    public static final int AL_PROCESSED = 8210;

    public static void alBufferData(int buffer, int format, ByteBuffer data, int frequency) {
        int bytes = data.remaining();
        if (data.hasArray()) {
            OpenALBridge.alBufferData(buffer, format, data.array(), data.arrayOffset() + data.position(), bytes, frequency);
        } else {
            byte[] copy = new byte[bytes];
            data.duplicate().get(copy);
            OpenALBridge.alBufferData(buffer, format, copy, 0, bytes, frequency);
        }
    }

    public static void alGenBuffers(int[] out) {
        OpenALBridge.alGenBuffers(out);
    }

    public static void alDeleteBuffers(int[] bufs) {
        OpenALBridge.alDeleteBuffers(bufs);
    }

    public static void alGenSources(int[] out) {
        OpenALBridge.alGenSources(out);
    }

    public static void alDeleteSources(int[] srcs) {
        OpenALBridge.alDeleteSources(srcs);
    }

    public static void alSourcei(int src, int param, int val) {
        OpenALBridge.alSourcei(src, param, val);
    }

    public static void alSourcef(int src, int param, float val) {
        OpenALBridge.alSourcef(src, param, val);
    }

    public static void alSourcefv(int src, int param, float[] vals) {
        OpenALBridge.alSourcefv(src, param, vals);
    }

    public static void alSourcePlay(int src) {
        OpenALBridge.alSourcePlay(src);
    }

    public static void alSourcePause(int src) {
        OpenALBridge.alSourcePause(src);
    }

    public static void alSourceStop(int src) {
        OpenALBridge.alSourceStop(src);
    }

    public static int alGetSourcei(int src, int param) {
        return OpenALBridge.alGetSourcei(src, param);
    }

    public static void alSourceQueueBuffers(int src, int[] bufs) {
        OpenALBridge.alSourceQueueBuffers(src, bufs);
    }

    public static void alSourceUnqueueBuffers(int src, int[] bufs) {
        OpenALBridge.alSourceUnqueueBuffers(src, bufs);
    }

    public static void alListener3f(int param, float x, float y, float z) {
        OpenALBridge.alListener3f(param, x, y, z);
    }

    public static void alListenerfv(int param, float[] vals) {
        OpenALBridge.alListenerfv(param, vals);
    }

    public static int alGetError() {
        return OpenALBridge.alGetError();
    }

    public static void alEnable(int cap) {
        OpenALBridge.alEnable(cap);
    }
}
