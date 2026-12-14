package org.lwjgl.sdl;

import java.nio.IntBuffer;

public class SDLGamepad {
    public static final String SDL_PROP_GAMEPAD_CAP_MONO_LED_BOOLEAN = "SDL.joystick.cap.mono_led";
    public static final String SDL_PROP_GAMEPAD_CAP_RGB_LED_BOOLEAN = "SDL.joystick.cap.rgb_led";
    public static final String SDL_PROP_GAMEPAD_CAP_PLAYER_LED_BOOLEAN = "SDL.joystick.cap.player_led";
    public static final String SDL_PROP_GAMEPAD_CAP_RUMBLE_BOOLEAN = "SDL.joystick.cap.rumble";
    public static final String SDL_PROP_GAMEPAD_CAP_TRIGGER_RUMBLE_BOOLEAN = "SDL.joystick.cap.trigger_rumble";

    public static final int SDL_GAMEPAD_TYPE_UNKNOWN = 0;
    public static final int SDL_GAMEPAD_TYPE_STANDARD = 1;
    public static final int SDL_GAMEPAD_TYPE_XBOX360 = 2;
    public static final int SDL_GAMEPAD_TYPE_XBOXONE = 3;
    public static final int SDL_GAMEPAD_TYPE_PS3 = 4;
    public static final int SDL_GAMEPAD_TYPE_PS4 = 5;
    public static final int SDL_GAMEPAD_TYPE_PS5 = 6;
    public static final int SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_PRO = 7;
    public static final int SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_JOYCON_LEFT = 8;
    public static final int SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_JOYCON_RIGHT = 9;
    public static final int SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_JOYCON_PAIR = 10;
    public static final int SDL_GAMEPAD_TYPE_GAMECUBE = 11;
    public static final int SDL_GAMEPAD_TYPE_COUNT = 12;

    public static final int SDL_GAMEPAD_BUTTON_INVALID = -1;
    public static final int SDL_GAMEPAD_BUTTON_SOUTH = 0;
    public static final int SDL_GAMEPAD_BUTTON_EAST = 1;
    public static final int SDL_GAMEPAD_BUTTON_WEST = 2;
    public static final int SDL_GAMEPAD_BUTTON_NORTH = 3;
    public static final int SDL_GAMEPAD_BUTTON_BACK = 4;
    public static final int SDL_GAMEPAD_BUTTON_GUIDE = 5;
    public static final int SDL_GAMEPAD_BUTTON_START = 6;
    public static final int SDL_GAMEPAD_BUTTON_LEFT_STICK = 7;
    public static final int SDL_GAMEPAD_BUTTON_RIGHT_STICK = 8;
    public static final int SDL_GAMEPAD_BUTTON_LEFT_SHOULDER = 9;
    public static final int SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER = 10;
    public static final int SDL_GAMEPAD_BUTTON_DPAD_UP = 11;
    public static final int SDL_GAMEPAD_BUTTON_DPAD_DOWN = 12;
    public static final int SDL_GAMEPAD_BUTTON_DPAD_LEFT = 13;
    public static final int SDL_GAMEPAD_BUTTON_DPAD_RIGHT = 14;
    public static final int SDL_GAMEPAD_BUTTON_MISC1 = 15;
    public static final int SDL_GAMEPAD_BUTTON_RIGHT_PADDLE1 = 16;
    public static final int SDL_GAMEPAD_BUTTON_LEFT_PADDLE1 = 17;
    public static final int SDL_GAMEPAD_BUTTON_RIGHT_PADDLE2 = 18;
    public static final int SDL_GAMEPAD_BUTTON_LEFT_PADDLE2 = 19;
    public static final int SDL_GAMEPAD_BUTTON_TOUCHPAD = 20;
    public static final int SDL_GAMEPAD_BUTTON_MISC2 = 21;
    public static final int SDL_GAMEPAD_BUTTON_MISC3 = 22;
    public static final int SDL_GAMEPAD_BUTTON_MISC4 = 23;
    public static final int SDL_GAMEPAD_BUTTON_MISC5 = 24;
    public static final int SDL_GAMEPAD_BUTTON_MISC6 = 25;
    public static final int SDL_GAMEPAD_BUTTON_COUNT = 26;

    public static final int SDL_GAMEPAD_BUTTON_LABEL_UNKNOWN = 0;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_A = 1;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_B = 2;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_X = 3;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_Y = 4;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_CROSS = 5;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_CIRCLE = 6;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_SQUARE = 7;
    public static final int SDL_GAMEPAD_BUTTON_LABEL_TRIANGLE = 8;

    public static final int SDL_GAMEPAD_AXIS_INVALID = -1;
    public static final int SDL_GAMEPAD_AXIS_LEFTX = 0;
    public static final int SDL_GAMEPAD_AXIS_LEFTY = 1;
    public static final int SDL_GAMEPAD_AXIS_RIGHTX = 2;
    public static final int SDL_GAMEPAD_AXIS_RIGHTY = 3;
    public static final int SDL_GAMEPAD_AXIS_LEFT_TRIGGER = 4;
    public static final int SDL_GAMEPAD_AXIS_RIGHT_TRIGGER = 5;
    public static final int SDL_GAMEPAD_AXIS_COUNT = 6;

    public static final int SDL_GAMEPAD_BINDTYPE_NONE = 0;
    public static final int SDL_GAMEPAD_BINDTYPE_BUTTON = 1;
    public static final int SDL_GAMEPAD_BINDTYPE_AXIS = 2;
    public static final int SDL_GAMEPAD_BINDTYPE_HAT = 3;

    protected SDLGamepad() {}

    public static boolean SDL_HasGamepad() { return false; }
    public static IntBuffer SDL_GetGamepads() { return null; }
    public static boolean SDL_IsGamepad(int instance_id) { return false; }
    public static long SDL_OpenGamepad(int instance_id) { return 0L; }
    public static void SDL_CloseGamepad(long gamepad) {}
    public static long SDL_GetGamepadFromID(int instance_id) { return 0L; }
    public static long SDL_GetGamepadFromPlayerIndex(int player_index) { return 0L; }
    public static int SDL_GetGamepadID(long gamepad) { return 0; }
    public static String SDL_GetGamepadName(long gamepad) { return null; }
    public static String SDL_GetGamepadNameForID(int instance_id) { return null; }
    public static int SDL_GetGamepadType(long gamepad) { return SDL_GAMEPAD_TYPE_UNKNOWN; }
    public static int SDL_GetGamepadTypeForID(int instance_id) { return SDL_GAMEPAD_TYPE_UNKNOWN; }
    public static int SDL_GetRealGamepadType(long gamepad) { return SDL_GAMEPAD_TYPE_UNKNOWN; }
    public static int SDL_GetRealGamepadTypeForID(int instance_id) { return SDL_GAMEPAD_TYPE_UNKNOWN; }
    public static int SDL_GetGamepadPlayerIndex(long gamepad) { return -1; }
    public static int SDL_GetGamepadPlayerIndexForID(int instance_id) { return -1; }
    public static boolean SDL_GamepadConnected(long gamepad) { return false; }
    public static short SDL_GetGamepadAxis(long gamepad, int axis) { return 0; }
    public static boolean SDL_GetGamepadButton(long gamepad, int button) { return false; }
    public static int SDL_GetGamepadButtonLabel(long gamepad, int button) { return SDL_GAMEPAD_BUTTON_LABEL_UNKNOWN; }
    public static int SDL_GetGamepadButtonLabelForType(int type, int button) { return SDL_GAMEPAD_BUTTON_LABEL_UNKNOWN; }
    public static void SDL_UpdateGamepads() {}
    public static boolean SDL_ReloadGamepadMappings() { return false; }
}
