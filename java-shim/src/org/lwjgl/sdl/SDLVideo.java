package org.lwjgl.sdl;

import org.lwjgl.PointerBuffer;
import org.lwjgl.system.MemoryUtil;
import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

public final class SDLVideo {
    private SDLVideo() {}

    public static final String SDL_PROP_GLOBAL_VIDEO_WAYLAND_WL_DISPLAY_POINTER = "SDL.video.wayland.wl_display";
    public static final int SDL_SYSTEM_THEME_UNKNOWN = 0;
    public static final int SDL_SYSTEM_THEME_LIGHT = 1;
    public static final int SDL_SYSTEM_THEME_DARK = 2;
    public static final int SDL_ORIENTATION_UNKNOWN = 0;
    public static final int SDL_ORIENTATION_LANDSCAPE = 1;
    public static final int SDL_ORIENTATION_LANDSCAPE_FLIPPED = 2;
    public static final int SDL_ORIENTATION_PORTRAIT = 3;
    public static final int SDL_ORIENTATION_PORTRAIT_FLIPPED = 4;
    public static final long SDL_WINDOW_FULLSCREEN = 1l;
    public static final long SDL_WINDOW_OPENGL = 2l;
    public static final long SDL_WINDOW_OCCLUDED = 4l;
    public static final long SDL_WINDOW_HIDDEN = 8l;
    public static final long SDL_WINDOW_BORDERLESS = 16l;
    public static final long SDL_WINDOW_RESIZABLE = 32l;
    public static final long SDL_WINDOW_MINIMIZED = 64l;
    public static final long SDL_WINDOW_MAXIMIZED = 128l;
    public static final long SDL_WINDOW_MOUSE_GRABBED = 256l;
    public static final long SDL_WINDOW_INPUT_FOCUS = 512l;
    public static final long SDL_WINDOW_MOUSE_FOCUS = 1024l;
    public static final long SDL_WINDOW_EXTERNAL = 2048l;
    public static final long SDL_WINDOW_MODAL = 4096l;
    public static final long SDL_WINDOW_HIGH_PIXEL_DENSITY = 8192l;
    public static final long SDL_WINDOW_MOUSE_CAPTURE = 16384l;
    public static final long SDL_WINDOW_MOUSE_RELATIVE_MODE = 32768l;
    public static final long SDL_WINDOW_ALWAYS_ON_TOP = 65536l;
    public static final long SDL_WINDOW_UTILITY = 131072l;
    public static final long SDL_WINDOW_TOOLTIP = 262144l;
    public static final long SDL_WINDOW_POPUP_MENU = 524288l;
    public static final long SDL_WINDOW_KEYBOARD_GRABBED = 1048576l;
    public static final long SDL_WINDOW_FILL_DOCUMENT = 2097152l;
    public static final long SDL_WINDOW_VULKAN = 268435456l;
    public static final long SDL_WINDOW_METAL = 536870912l;
    public static final long SDL_WINDOW_TRANSPARENT = 1073741824l;
    public static final long SDL_WINDOW_NOT_FOCUSABLE = 2147483648l;
    public static final int SDL_WINDOWPOS_UNDEFINED_MASK = 536805376;
    public static final int SDL_WINDOWPOS_CENTERED_MASK = 805240832;
    public static final int SDL_FLASH_CANCEL = 0;
    public static final int SDL_FLASH_BRIEFLY = 1;
    public static final int SDL_FLASH_UNTIL_FOCUSED = 2;
    public static final int SDL_PROGRESS_STATE_INVALID = -1;
    public static final int SDL_PROGRESS_STATE_NONE = 0;
    public static final int SDL_PROGRESS_STATE_INDETERMINATE = 1;
    public static final int SDL_PROGRESS_STATE_NORMAL = 2;
    public static final int SDL_PROGRESS_STATE_PAUSED = 3;
    public static final int SDL_PROGRESS_STATE_ERROR = 4;
    public static final int SDL_GL_RED_SIZE = 0;
    public static final int SDL_GL_GREEN_SIZE = 1;
    public static final int SDL_GL_BLUE_SIZE = 2;
    public static final int SDL_GL_ALPHA_SIZE = 3;
    public static final int SDL_GL_BUFFER_SIZE = 4;
    public static final int SDL_GL_DOUBLEBUFFER = 5;
    public static final int SDL_GL_DEPTH_SIZE = 6;
    public static final int SDL_GL_STENCIL_SIZE = 7;
    public static final int SDL_GL_ACCUM_RED_SIZE = 8;
    public static final int SDL_GL_ACCUM_GREEN_SIZE = 9;
    public static final int SDL_GL_ACCUM_BLUE_SIZE = 10;
    public static final int SDL_GL_ACCUM_ALPHA_SIZE = 11;
    public static final int SDL_GL_STEREO = 12;
    public static final int SDL_GL_MULTISAMPLEBUFFERS = 13;
    public static final int SDL_GL_MULTISAMPLESAMPLES = 14;
    public static final int SDL_GL_ACCELERATED_VISUAL = 15;
    public static final int SDL_GL_RETAINED_BACKING = 16;
    public static final int SDL_GL_CONTEXT_MAJOR_VERSION = 17;
    public static final int SDL_GL_CONTEXT_MINOR_VERSION = 18;
    public static final int SDL_GL_CONTEXT_FLAGS = 19;
    public static final int SDL_GL_CONTEXT_PROFILE_MASK = 20;
    public static final int SDL_GL_SHARE_WITH_CURRENT_CONTEXT = 21;
    public static final int SDL_GL_FRAMEBUFFER_SRGB_CAPABLE = 22;
    public static final int SDL_GL_CONTEXT_RELEASE_BEHAVIOR = 23;
    public static final int SDL_GL_CONTEXT_RESET_NOTIFICATION = 24;
    public static final int SDL_GL_CONTEXT_NO_ERROR = 25;
    public static final int SDL_GL_FLOATBUFFERS = 26;
    public static final int SDL_GL_EGL_PLATFORM = 27;
    public static final int SDL_GL_CONTEXT_PROFILE_CORE = 1;
    public static final int SDL_GL_CONTEXT_PROFILE_COMPATIBILITY = 2;
    public static final int SDL_GL_CONTEXT_PROFILE_ES = 4;
    public static final int SDL_GL_CONTEXT_DEBUG_FLAG = 1;
    public static final int SDL_GL_CONTEXT_FORWARD_COMPATIBLE_FLAG = 2;
    public static final int SDL_GL_CONTEXT_ROBUST_ACCESS_FLAG = 4;
    public static final int SDL_GL_CONTEXT_RESET_ISOLATION_FLAG = 8;
    public static final int SDL_GL_CONTEXT_RELEASE_BEHAVIOR_NONE = 0;
    public static final int SDL_GL_CONTEXT_RELEASE_BEHAVIOR_FLUSH = 1;
    public static final int SDL_GL_CONTEXT_RESET_NO_NOTIFICATION = 0;
    public static final int SDL_GL_CONTEXT_RESET_LOSE_CONTEXT = 1;
    public static final String SDL_PROP_DISPLAY_HDR_ENABLED_BOOLEAN = "SDL.display.HDR_enabled";
    public static final String SDL_PROP_DISPLAY_KMSDRM_PANEL_ORIENTATION_NUMBER = "SDL.display.KMSDRM.panel_orientation";
    public static final String SDL_PROP_DISPLAY_WAYLAND_WL_OUTPUT_POINTER = "SDL.display.wayland.wl_output";
    public static final String SDL_PROP_DISPLAY_WINDOWS_HMONITOR_POINTER = "SDL.display.windows.hmonitor";
    public static final String SDL_PROP_WINDOW_CREATE_ALWAYS_ON_TOP_BOOLEAN = "SDL.window.create.always_on_top";
    public static final String SDL_PROP_WINDOW_CREATE_BORDERLESS_BOOLEAN = "SDL.window.create.borderless";
    public static final String SDL_PROP_WINDOW_CREATE_CONSTRAIN_POPUP_BOOLEAN = "SDL.window.create.constrain_popup";
    public static final String SDL_PROP_WINDOW_CREATE_FOCUSABLE_BOOLEAN = "SDL.window.create.focusable";
    public static final String SDL_PROP_WINDOW_CREATE_EXTERNAL_GRAPHICS_CONTEXT_BOOLEAN = "SDL.window.create.external_graphics_context";
    public static final String SDL_PROP_WINDOW_CREATE_FLAGS_NUMBER = "SDL.window.create.flags";
    public static final String SDL_PROP_WINDOW_CREATE_FULLSCREEN_BOOLEAN = "SDL.window.create.fullscreen";
    public static final String SDL_PROP_WINDOW_CREATE_HEIGHT_NUMBER = "SDL.window.create.height";
    public static final String SDL_PROP_WINDOW_CREATE_HIDDEN_BOOLEAN = "SDL.window.create.hidden";
    public static final String SDL_PROP_WINDOW_CREATE_HIGH_PIXEL_DENSITY_BOOLEAN = "SDL.window.create.high_pixel_density";
    public static final String SDL_PROP_WINDOW_CREATE_MAXIMIZED_BOOLEAN = "SDL.window.create.maximized";
    public static final String SDL_PROP_WINDOW_CREATE_MENU_BOOLEAN = "SDL.window.create.menu";
    public static final String SDL_PROP_WINDOW_CREATE_METAL_BOOLEAN = "SDL.window.create.metal";
    public static final String SDL_PROP_WINDOW_CREATE_MINIMIZED_BOOLEAN = "SDL.window.create.minimized";
    public static final String SDL_PROP_WINDOW_CREATE_MODAL_BOOLEAN = "SDL.window.create.modal";
    public static final String SDL_PROP_WINDOW_CREATE_MOUSE_GRABBED_BOOLEAN = "SDL.window.create.mouse_grabbed";
    public static final String SDL_PROP_WINDOW_CREATE_OPENGL_BOOLEAN = "SDL.window.create.opengl";
    public static final String SDL_PROP_WINDOW_CREATE_PARENT_POINTER = "SDL.window.create.parent";
    public static final String SDL_PROP_WINDOW_CREATE_RESIZABLE_BOOLEAN = "SDL.window.create.resizable";
    public static final String SDL_PROP_WINDOW_CREATE_TITLE_STRING = "SDL.window.create.title";
    public static final String SDL_PROP_WINDOW_CREATE_TRANSPARENT_BOOLEAN = "SDL.window.create.transparent";
    public static final String SDL_PROP_WINDOW_CREATE_TOOLTIP_BOOLEAN = "SDL.window.create.tooltip";
    public static final String SDL_PROP_WINDOW_CREATE_UTILITY_BOOLEAN = "SDL.window.create.utility";
    public static final String SDL_PROP_WINDOW_CREATE_VULKAN_BOOLEAN = "SDL.window.create.vulkan";
    public static final String SDL_PROP_WINDOW_CREATE_WIDTH_NUMBER = "SDL.window.create.width";
    public static final String SDL_PROP_WINDOW_CREATE_X_NUMBER = "SDL.window.create.x";
    public static final String SDL_PROP_WINDOW_CREATE_Y_NUMBER = "SDL.window.create.y";
    public static final String SDL_PROP_WINDOW_CREATE_COCOA_WINDOW_POINTER = "SDL.window.create.cocoa.window";
    public static final String SDL_PROP_WINDOW_CREATE_COCOA_VIEW_POINTER = "SDL.window.create.cocoa.view";
    public static final String SDL_PROP_WINDOW_CREATE_WINDOWSCENE_POINTER = "SDL.window.create.uikit.windowscene";
    public static final String SDL_PROP_WINDOW_CREATE_WAYLAND_SURFACE_ROLE_CUSTOM_BOOLEAN = "SDL.window.create.wayland.surface_role_custom";
    public static final String SDL_PROP_WINDOW_CREATE_WAYLAND_CREATE_EGL_WINDOW_BOOLEAN = "SDL.window.create.wayland.create_egl_window";
    public static final String SDL_PROP_WINDOW_CREATE_WAYLAND_WL_SURFACE_POINTER = "SDL.window.create.wayland.wl_surface";
    public static final String SDL_PROP_WINDOW_CREATE_WIN32_HWND_POINTER = "SDL.window.create.win32.hwnd";
    public static final String SDL_PROP_WINDOW_CREATE_WIN32_PIXEL_FORMAT_HWND_POINTER = "SDL.window.create.win32.pixel_format_hwnd";
    public static final String SDL_PROP_WINDOW_CREATE_X11_WINDOW_NUMBER = "SDL.window.create.x11.window";
    public static final String SDL_PROP_WINDOW_CREATE_EMSCRIPTEN_CANVAS_ID_STRING = "SDL.window.create.emscripten.canvas_id";
    public static final String SDL_PROP_WINDOW_CREATE_EMSCRIPTEN_KEYBOARD_ELEMENT_STRING = "SDL.window.create.emscripten.keyboard_element";
    public static final String SDL_PROP_WINDOW_SHAPE_POINTER = "SDL.window.shape";
    public static final String SDL_PROP_WINDOW_HDR_ENABLED_BOOLEAN = "SDL.window.HDR_enabled";
    public static final String SDL_PROP_WINDOW_SDR_WHITE_LEVEL_FLOAT = "SDL.window.SDR_white_level";
    public static final String SDL_PROP_WINDOW_HDR_HEADROOM_FLOAT = "SDL.window.HDR_headroom";
    public static final String SDL_PROP_WINDOW_ANDROID_WINDOW_POINTER = "SDL.window.android.window";
    public static final String SDL_PROP_WINDOW_ANDROID_SURFACE_POINTER = "SDL.window.android.surface";
    public static final String SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER = "SDL.window.uikit.window";
    public static final String SDL_PROP_WINDOW_UIKIT_METAL_VIEW_TAG_NUMBER = "SDL.window.uikit.metal_view_tag";
    public static final String SDL_PROP_WINDOW_UIKIT_OPENGL_FRAMEBUFFER_NUMBER = "SDL.window.uikit.opengl.framebuffer";
    public static final String SDL_PROP_WINDOW_UIKIT_OPENGL_RENDERBUFFER_NUMBER = "SDL.window.uikit.opengl.renderbuffer";
    public static final String SDL_PROP_WINDOW_UIKIT_OPENGL_RESOLVE_FRAMEBUFFER_NUMBER = "SDL.window.uikit.opengl.resolve_framebuffer";
    public static final String SDL_PROP_WINDOW_KMSDRM_DEVICE_INDEX_NUMBER = "SDL.window.kmsdrm.dev_index";
    public static final String SDL_PROP_WINDOW_KMSDRM_DRM_FD_NUMBER = "SDL.window.kmsdrm.drm_fd";
    public static final String SDL_PROP_WINDOW_KMSDRM_GBM_DEVICE_POINTER = "SDL.window.kmsdrm.gbm_dev";
    public static final String SDL_PROP_WINDOW_COCOA_WINDOW_POINTER = "SDL.window.cocoa.window";
    public static final String SDL_PROP_WINDOW_COCOA_METAL_VIEW_TAG_NUMBER = "SDL.window.cocoa.metal_view_tag";
    public static final String SDL_PROP_WINDOW_OPENVR_OVERLAY_ID_NUMBER = "SDL.window.openvr.overlay_id";
    public static final String SDL_PROP_WINDOW_VIVANTE_DISPLAY_POINTER = "SDL.window.vivante.display";
    public static final String SDL_PROP_WINDOW_VIVANTE_WINDOW_POINTER = "SDL.window.vivante.window";
    public static final String SDL_PROP_WINDOW_VIVANTE_SURFACE_POINTER = "SDL.window.vivante.surface";
    public static final String SDL_PROP_WINDOW_WIN32_HWND_POINTER = "SDL.window.win32.hwnd";
    public static final String SDL_PROP_WINDOW_WIN32_HDC_POINTER = "SDL.window.win32.hdc";
    public static final String SDL_PROP_WINDOW_WIN32_INSTANCE_POINTER = "SDL.window.win32.instance";
    public static final String SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER = "SDL.window.wayland.display";
    public static final String SDL_PROP_WINDOW_WAYLAND_SURFACE_POINTER = "SDL.window.wayland.surface";
    public static final String SDL_PROP_WINDOW_WAYLAND_VIEWPORT_POINTER = "SDL.window.wayland.viewport";
    public static final String SDL_PROP_WINDOW_WAYLAND_EGL_WINDOW_POINTER = "SDL.window.wayland.egl_window";
    public static final String SDL_PROP_WINDOW_WAYLAND_XDG_SURFACE_POINTER = "SDL.window.wayland.xdg_surface";
    public static final String SDL_PROP_WINDOW_WAYLAND_XDG_TOPLEVEL_POINTER = "SDL.window.wayland.xdg_toplevel";
    public static final String SDL_PROP_WINDOW_WAYLAND_XDG_TOPLEVEL_EXPORT_HANDLE_STRING = "SDL.window.wayland.xdg_toplevel_export_handle";
    public static final String SDL_PROP_WINDOW_WAYLAND_XDG_POPUP_POINTER = "SDL.window.wayland.xdg_popup";
    public static final String SDL_PROP_WINDOW_WAYLAND_XDG_POSITIONER_POINTER = "SDL.window.wayland.xdg_positioner";
    public static final String SDL_PROP_WINDOW_X11_DISPLAY_POINTER = "SDL.window.x11.display";
    public static final String SDL_PROP_WINDOW_X11_SCREEN_NUMBER = "SDL.window.x11.screen";
    public static final String SDL_PROP_WINDOW_X11_WINDOW_NUMBER = "SDL.window.x11.window";
    public static final String SDL_PROP_WINDOW_EMSCRIPTEN_CANVAS_ID_STRING = "SDL.window.emscripten.canvas_id";
    public static final String SDL_PROP_WINDOW_EMSCRIPTEN_KEYBOARD_ELEMENT_STRING = "SDL.window.emscripten.keyboard_element";
    public static final int SDL_WINDOW_SURFACE_VSYNC_DISABLED = 0;
    public static final int SDL_WINDOW_SURFACE_VSYNC_ADAPTIVE = -1;
    public static final int SDL_HITTEST_NORMAL = 0;
    public static final int SDL_HITTEST_DRAGGABLE = 1;
    public static final int SDL_HITTEST_RESIZE_TOPLEFT = 2;
    public static final int SDL_HITTEST_RESIZE_TOP = 3;
    public static final int SDL_HITTEST_RESIZE_TOPRIGHT = 4;
    public static final int SDL_HITTEST_RESIZE_RIGHT = 5;
    public static final int SDL_HITTEST_RESIZE_BOTTOMRIGHT = 6;
    public static final int SDL_HITTEST_RESIZE_BOTTOM = 7;
    public static final int SDL_HITTEST_RESIZE_BOTTOMLEFT = 8;
    public static final int SDL_HITTEST_RESIZE_LEFT = 9;

    public static final int SDL_WINDOWPOS_UNDEFINED = SDL_WINDOWPOS_UNDEFINED_MASK;
    public static final int SDL_WINDOWPOS_CENTERED = SDL_WINDOWPOS_CENTERED_MASK;

    private static final Set<Long> WINDOWS = new LinkedHashSet<>();
    private static final Map<Integer, SDL_DisplayMode> DISPLAY_MODES = new HashMap<>();

    public static long SDL_CreateWindow(CharSequence title, int width, int height, long flags) {
        long handle = SdlBridge.createWindow(title.toString(), width, height, flags);
        if (handle != 0) WINDOWS.add(handle);
        return handle;
    }
    public static void SDL_DestroyWindow(long window) {
        SdlBridge.destroyWindow(window);
        WINDOWS.remove(window);
    }

    static long windowForId(int id) {
        if (id == 0) return 0;
        long unsignedId = Integer.toUnsignedLong(id);
        if (WINDOWS.contains(unsignedId)) return unsignedId;
        return WINDOWS.size() == 1 ? WINDOWS.iterator().next() : 0;
    }

    static void clear() {
        WINDOWS.clear();
        DISPLAY_MODES.values().forEach(SDL_DisplayMode::free);
        DISPLAY_MODES.clear();
    }

    public static long SDL_GL_CreateContext(long window) { return SdlBridge.glCreateContext(window); }
    public static boolean SDL_GL_DestroyContext(long context) { return SdlBridge.glDestroyContext(context); }
    public static boolean SDL_GL_GetAttribute(int attr, IntBuffer value) {
        value.put(value.position(), SdlBridge.glGetAttribute(attr));
        return true;
    }
    public static long SDL_GL_GetProcAddress(CharSequence name) {
        return "glGetError".contentEquals(name) ? 1L : SdlBridge.glGetProcAddress(name.toString());
    }
    public static long SDL_GL_GetProcAddress(ByteBuffer name) {
        if (name == null) return 0L;
        String decoded = MemoryUtil.memASCII(name);
        int nul = decoded.indexOf('\0');
        return SDL_GL_GetProcAddress(nul >= 0 ? decoded.substring(0, nul) : decoded);
    }
    public static boolean SDL_GL_LoadLibrary(CharSequence path) {
        return SdlBridge.glLoadLibrary(path == null ? null : path.toString());
    }
    public static boolean SDL_GL_LoadLibrary(ByteBuffer path) {
        if (path == null) return SdlBridge.glLoadLibrary(null);
        String decoded = MemoryUtil.memUTF8(path);
        int nul = decoded.indexOf('\0');
        return SdlBridge.glLoadLibrary(nul >= 0 ? decoded.substring(0, nul) : decoded);
    }
    public static boolean SDL_GL_MakeCurrent(long window, long context) { return SdlBridge.glMakeCurrent(window, context); }
    public static boolean SDL_GL_SetAttribute(int attr, int value) { return SdlBridge.glSetAttribute(attr, value); }
    public static boolean SDL_GL_SetSwapInterval(int interval) { return SdlBridge.glSetSwapInterval(interval); }
    public static boolean SDL_GL_SwapWindow(long window) {
        org.lwjgl.opengl.GL33C.flushCommands();
        return SdlBridge.glSwapWindow(window);
    }
    public static void SDL_GL_UnloadLibrary() {}
    public static String SDL_GetCurrentVideoDriver() { return SdlBridge.getCurrentVideoDriver(); }

    public static int SDL_GetPrimaryDisplay() { return SdlBridge.getPrimaryDisplay(); }
    public static IntBuffer SDL_GetDisplays() {
        int[] displays = SdlBridge.getDisplays();
        return displays == null ? null : MemoryUtil.memAllocInt(displays.length).put(displays).flip();
    }
    public static int SDL_GetDisplayForWindow(long window) { return SDL_GetPrimaryDisplay(); }
    public static String SDL_GetDisplayName(int display) { return SdlBridge.getDisplayName(display); }
    public static boolean SDL_GetDisplayBounds(int display, SDL_Rect rect) {
        int[] bounds = new int[4];
        SdlBridge.getDisplayBounds(display, bounds);
        rect.set(bounds[0], bounds[1], bounds[2], bounds[3]);
        return bounds[2] > 0 && bounds[3] > 0;
    }
    public static SDL_DisplayMode SDL_GetCurrentDisplayMode(int display) { return SDL_GetDesktopDisplayMode(display); }
    public static SDL_DisplayMode SDL_GetDesktopDisplayMode(int display) {
        int[] values = new int[3];
        float[] refresh = new float[1];
        SdlBridge.getDesktopDisplayMode(display, values, refresh);
        if (values[0] <= 0 || values[1] <= 0) return null;
        SDL_DisplayMode mode = DISPLAY_MODES.computeIfAbsent(display, id -> SDL_DisplayMode.calloc());
        return mode.set(display, values[2], values[0], values[1], refresh[0]);
    }
    public static PointerBuffer SDL_GetFullscreenDisplayModes(int display) {
        SDL_DisplayMode mode = SDL_GetDesktopDisplayMode(display);
        return mode == null ? null : MemoryUtil.memAllocPointer(1).put(0, mode.address());
    }
    public static boolean SDL_GetClosestFullscreenDisplayMode(int display, int width, int height,
                                                               float refresh, boolean includeHighDensityModes,
                                                               SDL_DisplayMode outMode) {
        SDL_DisplayMode mode = SDL_GetDesktopDisplayMode(display);
        if (mode == null || mode.w() < width || mode.h() < height) return false;
        outMode.set(display, mode.format(), mode.w(), mode.h(), mode.refresh_rate());
        return true;
    }

    public static SDL_DisplayMode SDL_GetWindowFullscreenMode(long window) { return null; }
    public static boolean SDL_SetWindowFullscreenMode(long window, SDL_DisplayMode mode) { return mode == null; }
    public static long SDL_GetWindowFlags(long window) { return SdlBridge.getWindowFlags(window); }
    public static int SDL_GetWindowProperties(long window) { return 0; }
    public static float SDL_GetWindowPixelDensity(long window) { return SdlBridge.getWindowPixelDensity(window); }
    public static boolean SDL_GetWindowPosition(long window, IntBuffer x, IntBuffer y) {
        int[] position = new int[2];
        SdlBridge.getWindowPosition(window, position);
        putPair(x, y, position);
        return true;
    }
    public static boolean SDL_GetWindowSizeInPixels(long window, IntBuffer width, IntBuffer height) {
        int[] size = new int[2];
        SdlBridge.getWindowSizeInPixels(window, size);
        putPair(width, height, size);
        return true;
    }
    private static void putPair(IntBuffer first, IntBuffer second, int[] values) {
        if (first != null) first.put(first.position(), values[0]);
        if (second != null) second.put(second.position(), values[1]);
    }

    public static boolean SDL_RestoreWindow(long window) { return true; }
    public static boolean SDL_SetWindowBordered(long window, boolean bordered) {
        SdlBridge.setWindowBordered(window, bordered);
        return true;
    }
    public static boolean SDL_SetWindowFullscreen(long window, boolean fullscreen) {
        SdlBridge.setWindowFullscreen(window, fullscreen);
        return true;
    }
    public static boolean SDL_SetWindowIcon(long window, SDL_Surface icon) { return icon != null; }
    public static boolean SDL_SetWindowMaximumSize(long window, int width, int height) {
        SdlBridge.setWindowMaximumSize(window, width, height);
        return true;
    }
    public static boolean SDL_SetWindowMinimumSize(long window, int width, int height) {
        SdlBridge.setWindowMinimumSize(window, width, height);
        return true;
    }
    public static boolean SDL_SetWindowMouseGrab(long window, boolean grabbed) {
        SdlBridge.setWindowMouseGrab(window, grabbed);
        return true;
    }
    public static boolean SDL_SetWindowPosition(long window, int x, int y) {
        SdlBridge.setWindowPosition(window, x, y);
        return true;
    }
    public static boolean SDL_SetWindowSize(long window, int width, int height) {
        SdlBridge.setWindowSize(window, width, height);
        return true;
    }
    public static boolean SDL_SetWindowTitle(long window, CharSequence title) {
        SdlBridge.setWindowTitle(window, title.toString());
        return true;
    }
    public static boolean SDL_ShowWindow(long window) { return SdlBridge.showWindow(window); }
    public static boolean SDL_SyncWindow(long window) { return true; }
}
