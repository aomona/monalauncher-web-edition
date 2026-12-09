package org.lwjgl.sdl;

import java.nio.ByteBuffer;

public final class SDLSurface {
    private SDLSurface() {}

    public static final int SDL_SURFACE_PREALLOCATED = 1;
    public static final int SDL_SURFACE_LOCK_NEEDED = 2;
    public static final int SDL_SURFACE_LOCKED = 4;
    public static final int SDL_SURFACE_SIMD_ALIGNED = 8;
    public static final int SDL_SCALEMODE_INVALID = -1;
    public static final int SDL_SCALEMODE_NEAREST = 0;
    public static final int SDL_SCALEMODE_LINEAR = 1;
    public static final int SDL_SCALEMODE_PIXELART = 2;
    public static final int SDL_FLIP_NONE = 0;
    public static final int SDL_FLIP_HORIZONTAL = 1;
    public static final int SDL_FLIP_VERTICAL = 2;
    public static final int SDL_FLIP_HORIZONTAL_AND_VERTICAL = 3;
    public static final String SDL_PROP_SURFACE_SDR_WHITE_POINT_FLOAT = "SDL.surface.SDR_white_point";
    public static final String SDL_PROP_SURFACE_HDR_HEADROOM_FLOAT = "SDL.surface.HDR_headroom";
    public static final String SDL_PROP_SURFACE_TONEMAP_OPERATOR_STRING = "SDL.surface.tonemap";
    public static final String SDL_PROP_SURFACE_HOTSPOT_X_NUMBER = "SDL.surface.hotspot.x";
    public static final String SDL_PROP_SURFACE_HOTSPOT_Y_NUMBER = "SDL.surface.hotspot.y";
    public static final String SDL_PROP_SURFACE_ROTATION_FLOAT = "SDL.surface.rotation";

    public static boolean SDL_AddSurfaceAlternateImage(SDL_Surface surface, SDL_Surface alternate) {
        return surface != null && alternate != null;
    }
    public static SDL_Surface SDL_CreateSurfaceFrom(int width, int height, int format, ByteBuffer pixels, int pitch) {
        if (width < 0 || height < 0 || pitch < 0) return null;
        return new SDL_Surface(width, height, format, pixels, pitch);
    }
    public static void SDL_DestroySurface(SDL_Surface surface) {
        if (surface != null) surface.free();
    }
}
