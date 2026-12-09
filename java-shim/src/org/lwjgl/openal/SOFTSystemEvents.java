package org.lwjgl.openal;

public final class SOFTSystemEvents {
    private SOFTSystemEvents() {}

    public static final int ALC_EVENT_TYPE_DEFAULT_DEVICE_CHANGED_SOFT = 6614;
    public static final int ALC_EVENT_TYPE_DEVICE_ADDED_SOFT = 6615;
    public static final int ALC_EVENT_TYPE_DEVICE_REMOVED_SOFT = 6616;
    public static final int ALC_PLAYBACK_DEVICE_SOFT = 6612;
    public static final int ALC_CAPTURE_DEVICE_SOFT = 6613;
    public static final int ALC_EVENT_SUPPORTED_SOFT = 6617;
    public static final int ALC_EVENT_NOT_SUPPORTED_SOFT = 6618;

    public static void alcEventCallbackSOFT(SOFTSystemEventProcI callback, long userParam) {}
    public static boolean alcEventControlSOFT(int[] eventTypes, boolean enabled) { return false; }
    public static int alcEventIsSupportedSOFT(int eventType, int deviceType) { return ALC_EVENT_NOT_SUPPORTED_SOFT; }
}
