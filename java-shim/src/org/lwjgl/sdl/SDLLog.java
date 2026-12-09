package org.lwjgl.sdl;

import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;

public final class SDLLog {
    private SDLLog() {}

    public static final int SDL_LOG_CATEGORY_APPLICATION = 0;
    public static final int SDL_LOG_CATEGORY_ERROR = 1;
    public static final int SDL_LOG_CATEGORY_ASSERT = 2;
    public static final int SDL_LOG_CATEGORY_SYSTEM = 3;
    public static final int SDL_LOG_CATEGORY_AUDIO = 4;
    public static final int SDL_LOG_CATEGORY_VIDEO = 5;
    public static final int SDL_LOG_CATEGORY_RENDER = 6;
    public static final int SDL_LOG_CATEGORY_INPUT = 7;
    public static final int SDL_LOG_CATEGORY_TEST = 8;
    public static final int SDL_LOG_CATEGORY_GPU = 9;
    public static final int SDL_LOG_CATEGORY_RESERVED2 = 10;
    public static final int SDL_LOG_CATEGORY_RESERVED3 = 11;
    public static final int SDL_LOG_CATEGORY_RESERVED4 = 12;
    public static final int SDL_LOG_CATEGORY_RESERVED5 = 13;
    public static final int SDL_LOG_CATEGORY_RESERVED6 = 14;
    public static final int SDL_LOG_CATEGORY_RESERVED7 = 15;
    public static final int SDL_LOG_CATEGORY_RESERVED8 = 16;
    public static final int SDL_LOG_CATEGORY_RESERVED9 = 17;
    public static final int SDL_LOG_CATEGORY_RESERVED10 = 18;
    public static final int SDL_LOG_CATEGORY_CUSTOM = 19;
    public static final int SDL_LOG_PRIORITY_INVALID = 0;
    public static final int SDL_LOG_PRIORITY_TRACE = 1;
    public static final int SDL_LOG_PRIORITY_VERBOSE = 2;
    public static final int SDL_LOG_PRIORITY_DEBUG = 3;
    public static final int SDL_LOG_PRIORITY_INFO = 4;
    public static final int SDL_LOG_PRIORITY_WARN = 5;
    public static final int SDL_LOG_PRIORITY_ERROR = 6;
    public static final int SDL_LOG_PRIORITY_CRITICAL = 7;
    public static final int SDL_LOG_PRIORITY_COUNT = 8;

    private static SDL_LogOutputFunctionI output;
    private static long userdata;
    private static int priority = SDL_LOG_PRIORITY_INFO;

    public static void SDL_SetLogOutputFunction(SDL_LogOutputFunctionI callback, long context) {
        output = callback;
        userdata = context;
    }
    public static void SDL_SetLogPriorities(int minimumPriority) { priority = minimumPriority; }

    static void log(int category, int severity, String message) {
        if (severity < priority) return;
        if (output == null) {
            System.err.println(message);
            return;
        }
        try (MemoryStack stack = MemoryStack.stackPush()) {
            output.invoke(userdata, category, severity, MemoryUtil.memAddress(stack.UTF8(message)));
        }
    }
}
