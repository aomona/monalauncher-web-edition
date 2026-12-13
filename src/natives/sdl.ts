import { L } from '../i18n';
import {
  asLongNumber,
  maybeFinishWorldLoading,
  type MineWebCanvasHost,
  type NativeRegistry,
  type VfsBridge,
  type VfsEntry,
  type VfsListResult,
  type WorkerInputEvent,
} from './contracts';
import { getEffectiveDpr, subscribeRenderScale } from '../ui/renderScale';
import { attachGamepadController, type GamepadControllerHandle } from '../ui/gamepad';

type Long = bigint | number;

// SDL3 Window Flags (from org.lwjgl.sdl.SDLVideo)
const SDL_WINDOW_FULLSCREEN = 0x1;
const SDL_WINDOW_OPENGL = 0x2;
const SDL_WINDOW_OCCLUDED = 0x4;
const SDL_WINDOW_HIDDEN = 0x8;
const SDL_WINDOW_BORDERLESS = 0x10;
const SDL_WINDOW_RESIZABLE = 0x20;
const SDL_WINDOW_MINIMIZED = 0x40;
const SDL_WINDOW_MOUSE_GRABBED = 0x100;
const SDL_WINDOW_INPUT_FOCUS = 0x200;
const SDL_WINDOW_MOUSE_FOCUS = 0x400;
const SDL_WINDOW_MOUSE_RELATIVE_MODE = 0x8000;

// SDL3 Event Types (from org.lwjgl.sdl.SDLEvents)
const SDL_EVENT_QUIT = 0x100;
const SDL_EVENT_WINDOW_SHOWN = 0x202;
const SDL_EVENT_WINDOW_EXPOSED = 0x204;
const SDL_EVENT_WINDOW_RESIZED = 0x206;
const SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED = 0x207;
const SDL_EVENT_WINDOW_MOUSE_ENTER = 0x20c;
const SDL_EVENT_WINDOW_MOUSE_LEAVE = 0x20d;
const SDL_EVENT_WINDOW_FOCUS_GAINED = 0x20e;
const SDL_EVENT_WINDOW_FOCUS_LOST = 0x20f;
const SDL_EVENT_WINDOW_ENTER_FULLSCREEN = 0x217;
const SDL_EVENT_WINDOW_LEAVE_FULLSCREEN = 0x218;
const SDL_EVENT_KEY_DOWN = 0x300;
const SDL_EVENT_KEY_UP = 0x301;
const SDL_EVENT_TEXT_EDITING = 0x302;
const SDL_EVENT_TEXT_INPUT = 0x303;
const SDL_EVENT_MOUSE_MOTION = 0x400;
const SDL_EVENT_MOUSE_BUTTON_DOWN = 0x401;
const SDL_EVENT_MOUSE_BUTTON_UP = 0x402;
const SDL_EVENT_MOUSE_WHEEL = 0x403;
const SDL_EVENT_DROP_FILE = 0x1000;
const SDL_EVENT_DROP_BEGIN = 0x1002;
const SDL_EVENT_DROP_COMPLETE = 0x1003;

const SDL_SYSTEM_CURSOR_TO_CSS: readonly string[] = [
  'default',      // 0: DEFAULT
  'text',         // 1: TEXT
  'wait',         // 2: WAIT
  'crosshair',    // 3: CROSSHAIR
  'progress',     // 4: PROGRESS
  'nwse-resize',  // 5: NWSE_RESIZE
  'nesw-resize',  // 6: NESW_RESIZE
  'ew-resize',    // 7: EW_RESIZE
  'ns-resize',    // 8: NS_RESIZE
  'move',         // 9: MOVE
  'not-allowed',  // 10: NOT_ALLOWED
  'pointer',      // 11: POINTER
  'nw-resize',    // 12: NW_RESIZE
  'n-resize',     // 13: N_RESIZE
  'ne-resize',    // 14: NE_RESIZE
  'e-resize',     // 15: E_RESIZE
  'se-resize',    // 16: SE_RESIZE
  's-resize',     // 17: S_RESIZE
  'sw-resize',    // 18: SW_RESIZE
  'w-resize',     // 19: W_RESIZE
];

// SDL3 Mouse Buttons (from org.lwjgl.sdl.SDLMouse)
const SDL_BUTTON_LEFT = 1;
const SDL_BUTTON_MIDDLE = 2;
const SDL_BUTTON_RIGHT = 3;
const SDL_BUTTON_X1 = 4;
const SDL_BUTTON_X2 = 5;

// SDL3 Keymods (from org.lwjgl.sdl.SDLKeycode)
const SDL_KMOD_NONE = 0;
const SDL_KMOD_LSHIFT = 0x1;
const SDL_KMOD_RSHIFT = 0x2;
const SDL_KMOD_SHIFT = 0x3;
const SDL_KMOD_LCTRL = 0x40;
const SDL_KMOD_RCTRL = 0x80;
const SDL_KMOD_LALT = 0x100;
const SDL_KMOD_RALT = 0x200;
const SDL_KMOD_LGUI = 0x400;
const SDL_KMOD_RGUI = 0x800;
const SDL_KMOD_NUM = 0x1000;
const SDL_KMOD_CAPS = 0x2000;
const SDL_KMOD_SCROLL = 0x8000;

// SDL3 Pixel Format (ABGR8888 / RGBA32 little-endian, from org.lwjgl.sdl.SDLPixels)
const SDL_PIXELFORMAT_ABGR8888 = 376840196;

// SDL3 Keycode scancode bitmask (from org.lwjgl.sdl.SDLKeycode)
const SDLK_SCANCODE_MASK = 0x40000000;

const MAX_EVENT_QUEUE = 2048;
const PRIMARY_DISPLAY_ID = 1;

interface KeyMapping {
  scancode: number;
  keycode: number;
  name: string;
}

const DOM_CODE_TO_SDL: Record<string, KeyMapping> = {
  // Letters (A-Z: scancodes 4..29, keycodes 'a'..'z' 97..122)
  KeyA: { scancode: 4, keycode: 97, name: 'A' },
  KeyB: { scancode: 5, keycode: 98, name: 'B' },
  KeyC: { scancode: 6, keycode: 99, name: 'C' },
  KeyD: { scancode: 7, keycode: 100, name: 'D' },
  KeyE: { scancode: 8, keycode: 101, name: 'E' },
  KeyF: { scancode: 9, keycode: 102, name: 'F' },
  KeyG: { scancode: 10, keycode: 103, name: 'G' },
  KeyH: { scancode: 11, keycode: 104, name: 'H' },
  KeyI: { scancode: 12, keycode: 105, name: 'I' },
  KeyJ: { scancode: 13, keycode: 106, name: 'J' },
  KeyK: { scancode: 14, keycode: 107, name: 'K' },
  KeyL: { scancode: 15, keycode: 108, name: 'L' },
  KeyM: { scancode: 16, keycode: 109, name: 'M' },
  KeyN: { scancode: 17, keycode: 110, name: 'N' },
  KeyO: { scancode: 18, keycode: 111, name: 'O' },
  KeyP: { scancode: 19, keycode: 112, name: 'P' },
  KeyQ: { scancode: 20, keycode: 113, name: 'Q' },
  KeyR: { scancode: 21, keycode: 114, name: 'R' },
  KeyS: { scancode: 22, keycode: 115, name: 'S' },
  KeyT: { scancode: 23, keycode: 116, name: 'T' },
  KeyU: { scancode: 24, keycode: 117, name: 'U' },
  KeyV: { scancode: 25, keycode: 118, name: 'V' },
  KeyW: { scancode: 26, keycode: 119, name: 'W' },
  KeyX: { scancode: 27, keycode: 120, name: 'X' },
  KeyY: { scancode: 28, keycode: 121, name: 'Y' },
  KeyZ: { scancode: 29, keycode: 122, name: 'Z' },

  // Digits (1-9: scancodes 30..38, keycodes '1'..'9' 49..57; 0: scancode 39, keycode 48)
  Digit1: { scancode: 30, keycode: 49, name: '1' },
  Digit2: { scancode: 31, keycode: 50, name: '2' },
  Digit3: { scancode: 32, keycode: 51, name: '3' },
  Digit4: { scancode: 33, keycode: 52, name: '4' },
  Digit5: { scancode: 34, keycode: 53, name: '5' },
  Digit6: { scancode: 35, keycode: 54, name: '6' },
  Digit7: { scancode: 36, keycode: 55, name: '7' },
  Digit8: { scancode: 37, keycode: 56, name: '8' },
  Digit9: { scancode: 38, keycode: 57, name: '9' },
  Digit0: { scancode: 39, keycode: 48, name: '0' },

  // Control & whitespace
  Enter: { scancode: 40, keycode: 13, name: 'Return' },
  Escape: { scancode: 41, keycode: 27, name: 'Escape' },
  Backspace: { scancode: 42, keycode: 8, name: 'Backspace' },
  Tab: { scancode: 43, keycode: 9, name: 'Tab' },
  Space: { scancode: 44, keycode: 32, name: 'Space' },

  // Punctuation
  Minus: { scancode: 45, keycode: 45, name: '-' },
  Equal: { scancode: 46, keycode: 61, name: '=' },
  BracketLeft: { scancode: 47, keycode: 91, name: '[' },
  BracketRight: { scancode: 48, keycode: 93, name: ']' },
  Backslash: { scancode: 49, keycode: 92, name: '\\' },
  IntlHash: { scancode: 50, keycode: 35, name: '#' },
  Semicolon: { scancode: 51, keycode: 59, name: ';' },
  Quote: { scancode: 52, keycode: 39, name: "'" },
  Backquote: { scancode: 53, keycode: 96, name: '`' },
  Comma: { scancode: 54, keycode: 44, name: ',' },
  Period: { scancode: 55, keycode: 46, name: '.' },
  Slash: { scancode: 56, keycode: 47, name: '/' },
  CapsLock: { scancode: 57, keycode: SDLK_SCANCODE_MASK | 57, name: 'CapsLock' },

  // Function keys F1-F12
  F1: { scancode: 58, keycode: SDLK_SCANCODE_MASK | 58, name: 'F1' },
  F2: { scancode: 59, keycode: SDLK_SCANCODE_MASK | 59, name: 'F2' },
  F3: { scancode: 60, keycode: SDLK_SCANCODE_MASK | 60, name: 'F3' },
  F4: { scancode: 61, keycode: SDLK_SCANCODE_MASK | 61, name: 'F4' },
  F5: { scancode: 62, keycode: SDLK_SCANCODE_MASK | 62, name: 'F5' },
  F6: { scancode: 63, keycode: SDLK_SCANCODE_MASK | 63, name: 'F6' },
  F7: { scancode: 64, keycode: SDLK_SCANCODE_MASK | 64, name: 'F7' },
  F8: { scancode: 65, keycode: SDLK_SCANCODE_MASK | 65, name: 'F8' },
  F9: { scancode: 66, keycode: SDLK_SCANCODE_MASK | 66, name: 'F9' },
  F10: { scancode: 67, keycode: SDLK_SCANCODE_MASK | 67, name: 'F10' },
  F11: { scancode: 68, keycode: SDLK_SCANCODE_MASK | 68, name: 'F11' },
  F12: { scancode: 69, keycode: SDLK_SCANCODE_MASK | 69, name: 'F12' },

  // Navigation & editing
  PrintScreen: { scancode: 70, keycode: SDLK_SCANCODE_MASK | 70, name: 'PrintScreen' },
  ScrollLock: { scancode: 71, keycode: SDLK_SCANCODE_MASK | 71, name: 'ScrollLock' },
  Pause: { scancode: 72, keycode: SDLK_SCANCODE_MASK | 72, name: 'Pause' },
  Insert: { scancode: 73, keycode: SDLK_SCANCODE_MASK | 73, name: 'Insert' },
  Home: { scancode: 74, keycode: SDLK_SCANCODE_MASK | 74, name: 'Home' },
  PageUp: { scancode: 75, keycode: SDLK_SCANCODE_MASK | 75, name: 'PageUp' },
  Delete: { scancode: 76, keycode: 127, name: 'Delete' },
  End: { scancode: 77, keycode: SDLK_SCANCODE_MASK | 77, name: 'End' },
  PageDown: { scancode: 78, keycode: SDLK_SCANCODE_MASK | 78, name: 'PageDown' },
  ArrowRight: { scancode: 79, keycode: SDLK_SCANCODE_MASK | 79, name: 'Right' },
  ArrowLeft: { scancode: 80, keycode: SDLK_SCANCODE_MASK | 80, name: 'Left' },
  ArrowDown: { scancode: 81, keycode: SDLK_SCANCODE_MASK | 81, name: 'Down' },
  ArrowUp: { scancode: 82, keycode: SDLK_SCANCODE_MASK | 82, name: 'Up' },

  // Keypad
  NumLock: { scancode: 83, keycode: SDLK_SCANCODE_MASK | 83, name: 'Numlock' },
  NumpadDivide: { scancode: 84, keycode: SDLK_SCANCODE_MASK | 84, name: 'Keypad /' },
  NumpadMultiply: { scancode: 85, keycode: SDLK_SCANCODE_MASK | 85, name: 'Keypad *' },
  NumpadSubtract: { scancode: 86, keycode: SDLK_SCANCODE_MASK | 86, name: 'Keypad -' },
  NumpadAdd: { scancode: 87, keycode: SDLK_SCANCODE_MASK | 87, name: 'Keypad +' },
  NumpadEnter: { scancode: 88, keycode: SDLK_SCANCODE_MASK | 88, name: 'Keypad Enter' },
  Numpad1: { scancode: 89, keycode: SDLK_SCANCODE_MASK | 89, name: 'Keypad 1' },
  Numpad2: { scancode: 90, keycode: SDLK_SCANCODE_MASK | 90, name: 'Keypad 2' },
  Numpad3: { scancode: 91, keycode: SDLK_SCANCODE_MASK | 91, name: 'Keypad 3' },
  Numpad4: { scancode: 92, keycode: SDLK_SCANCODE_MASK | 92, name: 'Keypad 4' },
  Numpad5: { scancode: 93, keycode: SDLK_SCANCODE_MASK | 93, name: 'Keypad 5' },
  Numpad6: { scancode: 94, keycode: SDLK_SCANCODE_MASK | 94, name: 'Keypad 6' },
  Numpad7: { scancode: 95, keycode: SDLK_SCANCODE_MASK | 95, name: 'Keypad 7' },
  Numpad8: { scancode: 96, keycode: SDLK_SCANCODE_MASK | 96, name: 'Keypad 8' },
  Numpad9: { scancode: 97, keycode: SDLK_SCANCODE_MASK | 97, name: 'Keypad 9' },
  Numpad0: { scancode: 98, keycode: SDLK_SCANCODE_MASK | 98, name: 'Keypad 0' },
  NumpadDecimal: { scancode: 99, keycode: SDLK_SCANCODE_MASK | 99, name: 'Keypad .' },
  IntlBackslash: { scancode: 100, keycode: 92, name: '\\' },
  ContextMenu: { scancode: 101, keycode: SDLK_SCANCODE_MASK | 101, name: 'Application' },
  Power: { scancode: 102, keycode: SDLK_SCANCODE_MASK | 102, name: 'Power' },
  NumpadEqual: { scancode: 103, keycode: SDLK_SCANCODE_MASK | 103, name: 'Keypad =' },

  // Extended function keys F13-F24
  F13: { scancode: 104, keycode: SDLK_SCANCODE_MASK | 104, name: 'F13' },
  F14: { scancode: 105, keycode: SDLK_SCANCODE_MASK | 105, name: 'F14' },
  F15: { scancode: 106, keycode: SDLK_SCANCODE_MASK | 106, name: 'F15' },
  F16: { scancode: 107, keycode: SDLK_SCANCODE_MASK | 107, name: 'F16' },
  F17: { scancode: 108, keycode: SDLK_SCANCODE_MASK | 108, name: 'F17' },
  F18: { scancode: 109, keycode: SDLK_SCANCODE_MASK | 109, name: 'F18' },
  F19: { scancode: 110, keycode: SDLK_SCANCODE_MASK | 110, name: 'F19' },
  F20: { scancode: 111, keycode: SDLK_SCANCODE_MASK | 111, name: 'F20' },
  F21: { scancode: 112, keycode: SDLK_SCANCODE_MASK | 112, name: 'F21' },
  F22: { scancode: 113, keycode: SDLK_SCANCODE_MASK | 113, name: 'F22' },
  F23: { scancode: 114, keycode: SDLK_SCANCODE_MASK | 114, name: 'F23' },
  F24: { scancode: 115, keycode: SDLK_SCANCODE_MASK | 115, name: 'F24' },

  Help: { scancode: 117, keycode: SDLK_SCANCODE_MASK | 117, name: 'Help' },
  NumpadComma: { scancode: 133, keycode: SDLK_SCANCODE_MASK | 133, name: 'Keypad ,' },
  IntlRo: { scancode: 135, keycode: SDLK_SCANCODE_MASK | 135, name: 'International1' },
  KanaMode: { scancode: 136, keycode: SDLK_SCANCODE_MASK | 136, name: 'International2' },
  IntlYen: { scancode: 137, keycode: SDLK_SCANCODE_MASK | 137, name: 'International3' },
  Convert: { scancode: 138, keycode: SDLK_SCANCODE_MASK | 138, name: 'International4' },
  NonConvert: { scancode: 139, keycode: SDLK_SCANCODE_MASK | 139, name: 'International5' },
  Lang1: { scancode: 144, keycode: SDLK_SCANCODE_MASK | 144, name: 'Lang1' },
  Lang2: { scancode: 145, keycode: SDLK_SCANCODE_MASK | 145, name: 'Lang2' },

  // Modifiers (scancodes 224..231)
  ControlLeft: { scancode: 224, keycode: SDLK_SCANCODE_MASK | 224, name: 'Left Ctrl' },
  ShiftLeft: { scancode: 225, keycode: SDLK_SCANCODE_MASK | 225, name: 'Left Shift' },
  AltLeft: { scancode: 226, keycode: SDLK_SCANCODE_MASK | 226, name: 'Left Alt' },
  MetaLeft: { scancode: 227, keycode: SDLK_SCANCODE_MASK | 227, name: 'Left GUI' },
  OSLeft: { scancode: 227, keycode: SDLK_SCANCODE_MASK | 227, name: 'Left GUI' },
  ControlRight: { scancode: 228, keycode: SDLK_SCANCODE_MASK | 228, name: 'Right Ctrl' },
  ShiftRight: { scancode: 229, keycode: SDLK_SCANCODE_MASK | 229, name: 'Right Shift' },
  AltRight: { scancode: 230, keycode: SDLK_SCANCODE_MASK | 230, name: 'Right Alt' },
  MetaRight: { scancode: 231, keycode: SDLK_SCANCODE_MASK | 231, name: 'Right GUI' },
  OSRight: { scancode: 231, keycode: SDLK_SCANCODE_MASK | 231, name: 'Right GUI' },
};

const SCANCODE_TO_KEYCODE = new Map<number, number>();
const KEYCODE_TO_NAME = new Map<number, string>();
for (const entry of Object.values(DOM_CODE_TO_SDL)) {
  if (!SCANCODE_TO_KEYCODE.has(entry.scancode)) {
    SCANCODE_TO_KEYCODE.set(entry.scancode, entry.keycode);
  }
  if (!KEYCODE_TO_NAME.has(entry.keycode)) {
    KEYCODE_TO_NAME.set(entry.keycode, entry.name);
  }
}

const US_SHIFT_KEYCODE = new Map<number, number>([
  [49, 33], // 1 -> !
  [50, 64], // 2 -> @
  [51, 35], // 3 -> #
  [52, 36], // 4 -> $
  [53, 37], // 5 -> %
  [54, 94], // 6 -> ^
  [55, 38], // 7 -> &
  [56, 42], // 8 -> *
  [57, 40], // 9 -> (
  [48, 41], // 0 -> )
  [45, 95], // - -> _
  [61, 43], // = -> +
  [91, 123], // [ -> {
  [93, 125], // ] -> }
  [92, 124], // \ -> |
  [59, 58], // ; -> :
  [39, 34], // ' -> "
  [96, 126], // ` -> ~
  [44, 60], // , -> <
  [46, 62], // . -> >
  [47, 63], // / -> ?
]);

export const GAME_PREVENT_DEFAULT_CODES = new Set<string>([
  'Space',
  'Tab',
  'Backspace',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]);

/** Decide whether a keyboard event should suppress browser defaults and stay in the game. */
export function shouldPreventGameKeyDefault(e: KeyboardEvent, pointerLocked: boolean): boolean {
  if (GAME_PREVENT_DEFAULT_CODES.has(e.code) || e.code === 'Escape') {
    return true;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) {
    // Allow standard Ctrl/Cmd+V paste event when pointer lock is off (e.g. chat/server input)
    if (!pointerLocked && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyV') {
      return false;
    }
    return true;
  }
  return false;
}

interface WindowRecord {
  id: number;
  title: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  maxWidth: number;
  maxHeight: number;
  x: number;
  y: number;
  flags: number;
  hidden: boolean;
  textInputActive: boolean;
}

interface QueuedSdlEvent {
  type: number;
  windowId: number;
  scancode: number;
  keycode: number;
  mod: number;
  repeat: number;
  button: number;
  clicks: number;
  data1: number;
  data2: number;
  start: number;
  length: number;
  displayId: number;
  x: number;
  y: number;
  xrel: number;
  yrel: number;
  wheelX: number;
  wheelY: number;
  text: string | null;
}

function defaultGlAttributes(): Map<number, number> {
  return new Map<number, number>([
    [0, 8], // SDL_GL_RED_SIZE
    [1, 8], // SDL_GL_GREEN_SIZE
    [2, 8], // SDL_GL_BLUE_SIZE
    [3, 8], // SDL_GL_ALPHA_SIZE
    [4, 32], // SDL_GL_BUFFER_SIZE
    [5, 1], // SDL_GL_DOUBLEBUFFER
    [6, 24], // SDL_GL_DEPTH_SIZE
    [7, 8], // SDL_GL_STENCIL_SIZE
    [15, 1], // SDL_GL_ACCELERATED_VISUAL
    [17, 3], // SDL_GL_CONTEXT_MAJOR_VERSION
    [18, 3], // SDL_GL_CONTEXT_MINOR_VERSION
    [19, 0], // SDL_GL_CONTEXT_FLAGS
    [20, 1], // SDL_GL_CONTEXT_PROFILE_MASK = SDL_GL_CONTEXT_PROFILE_CORE
    [21, 0], // SDL_GL_SHARE_WITH_CURRENT_CONTEXT
    [22, 0], // SDL_GL_FRAMEBUFFER_SRGB_CAPABLE
  ]);
}

function mapDomButtonToSdl(domButton: number): number {
  switch (domButton) {
    case 0:
      return SDL_BUTTON_LEFT;
    case 1:
      return SDL_BUTTON_MIDDLE;
    case 2:
      return SDL_BUTTON_RIGHT;
    case 3:
      return SDL_BUTTON_X1;
    case 4:
      return SDL_BUTTON_X2;
    default:
      return 0;
  }
}

function mapDomButtonsMaskToSdl(domMask: number): number {
  let sdlMask = 0;
  if (domMask & 1) sdlMask |= 1 << (SDL_BUTTON_LEFT - 1);
  if (domMask & 2) sdlMask |= 1 << (SDL_BUTTON_RIGHT - 1);
  if (domMask & 4) sdlMask |= 1 << (SDL_BUTTON_MIDDLE - 1);
  if (domMask & 8) sdlMask |= 1 << (SDL_BUTTON_X1 - 1);
  if (domMask & 16) sdlMask |= 1 << (SDL_BUTTON_X2 - 1);
  return sdlMask;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isDomCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): canvas is HTMLCanvasElement {
  return typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
}

function getClampedDpr(): number {
  return getEffectiveDpr();
}

/**
 * Create the SDL3 bridge for CheerpJ 5.0 (`org.lwjgl.sdl.SdlBridge`).
 */
export function createSdlNatives(host: MineWebCanvasHost): NativeRegistry {
  let initialized = false;
  let lastError = '';
  let nextWindowId = 1;
  let nextContextId = 1;
  let visibleWindowId = 0;
  let currentContextId = 0;
  let swapInterval = 1;

  const windows = new Map<number, WindowRecord>();
  const contexts = new Map<number, { id: number; windowId: number }>();
  let glAttributes = defaultGlAttributes();

  const glProcAddresses = new Map<string, number>([['glGetError', 1]]);
  let nextProcAddr = 2;

  const keyState = new Uint8Array(512);
  let modState = SDL_KMOD_NONE;
  let mouseX = 0;
  let mouseY = 0;
  let mouseButtonMask = 0;
  let desiredRelativeMode = false;
  let pointerLocked = false;
  let clipboardMirror = '';
  let lastEventText: string | null = null;
  let listenersInstalled = false;
  let unsubscribeInputBridge: (() => void) | null = null;
  let domGamepadHandle: GamepadControllerHandle | null = null;
  let isPageVisible = host.inputBridge ? host.inputBridge.getMetrics().visible : true;
  let resizeObserver: ResizeObserver | null = null;
  let unsubscribeRenderScale: (() => void) | null = null;
  let swappedFramesInWindow = 0;
  let hasReportedFirstFps = false;
  let fpsWindowStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let lastSwapTimeMs = fpsWindowStart;
  let lastSwapTris = 0;
  let markedRenderThread = false;

  const eventQueue: QueuedSdlEvent[] = [];

  function pushEvent(partial: Partial<QueuedSdlEvent> & { type: number }): void {
    if (eventQueue.length >= MAX_EVENT_QUEUE) {
      eventQueue.shift();
    }
    eventQueue.push({
      windowId: visibleWindowId,
      scancode: 0,
      keycode: 0,
      mod: 0,
      repeat: 0,
      button: 0,
      clicks: 0,
      data1: 0,
      data2: 0,
      start: 0,
      length: 0,
      displayId: PRIMARY_DISPLAY_ID,
      x: mouseX,
      y: mouseY,
      xrel: 0,
      yrel: 0,
      wheelX: 0,
      wheelY: 0,
      text: null,
      ...partial,
    });
  }

  interface ModifierFlags {
    shiftKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    capsLock?: boolean;
    numLock?: boolean;
    scrollLock?: boolean;
  }

  function updateModifiersFromState(flags: ModifierFlags): number {
    let mod = SDL_KMOD_NONE;
    if (keyState[225]) mod |= SDL_KMOD_LSHIFT;
    if (keyState[229]) mod |= SDL_KMOD_RSHIFT;
    if (flags.shiftKey && !(mod & SDL_KMOD_SHIFT)) mod |= SDL_KMOD_LSHIFT;

    if (keyState[224]) mod |= SDL_KMOD_LCTRL;
    if (keyState[228]) mod |= SDL_KMOD_RCTRL;
    if (flags.ctrlKey && !(mod & (SDL_KMOD_LCTRL | SDL_KMOD_RCTRL))) mod |= SDL_KMOD_LCTRL;

    if (keyState[226]) mod |= SDL_KMOD_LALT;
    if (keyState[230]) mod |= SDL_KMOD_RALT;
    if (flags.altKey && !(mod & (SDL_KMOD_LALT | SDL_KMOD_RALT))) mod |= SDL_KMOD_LALT;

    if (keyState[227]) mod |= SDL_KMOD_LGUI;
    if (keyState[231]) mod |= SDL_KMOD_RGUI;
    if (flags.metaKey && !(mod & (SDL_KMOD_LGUI | SDL_KMOD_RGUI))) mod |= SDL_KMOD_LGUI;

    if (flags.capsLock) mod |= SDL_KMOD_CAPS;
    if (flags.numLock) mod |= SDL_KMOD_NUM;
    if (flags.scrollLock) mod |= SDL_KMOD_SCROLL;
    modState = mod;
    return mod;
  }

  function updateModifiersFromEvent(e: KeyboardEvent | MouseEvent): number {
    return updateModifiersFromState({
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      capsLock: e.getModifierState('CapsLock'),
      numLock: e.getModifierState('NumLock'),
      scrollLock: e.getModifierState('ScrollLock'),
    });
  }

  function mapKeyFields(code: string, key: string): KeyMapping {
    const mapped = DOM_CODE_TO_SDL[code];
    if (mapped) return mapped;
    if (key && key.length === 1) {
      const cp = key.toLowerCase().codePointAt(0) ?? 0;
      if (cp >= 97 && cp <= 122) {
        return { scancode: 4 + (cp - 97), keycode: cp, name: key.toUpperCase() };
      }
      if (cp >= 48 && cp <= 57) {
        const scancode = cp === 48 ? 39 : 30 + (cp - 49);
        return { scancode, keycode: cp, name: key };
      }
      return { scancode: 0, keycode: cp, name: key.toUpperCase() };
    }
    return { scancode: 0, keycode: 0, name: '' };
  }

  function getTargetCanvasSize(fallbackW?: number, fallbackH?: number): { width: number; height: number } {
    const canvas = host.canvas;
    if (host.inputBridge) {
      const m = host.inputBridge.getMetrics();
      const dpr = m.dpr || 1;
      const w = m.rectWidth > 0 ? m.rectWidth * dpr : fallbackW && fallbackW > 0 ? fallbackW : m.bufferWidth || canvas.width || 854;
      const h = m.rectHeight > 0 ? m.rectHeight * dpr : fallbackH && fallbackH > 0 ? fallbackH : m.bufferHeight || canvas.height || 480;
      return {
        width: Math.max(320, Math.round(w)),
        height: Math.max(240, Math.round(h)),
      };
    }
    if (isDomCanvas(canvas)) {
      const rect = canvas.getBoundingClientRect();
      const dpr = getClampedDpr();
      const w =
        rect.width > 0
          ? rect.width * dpr
          : fallbackW && fallbackW > 0
            ? fallbackW
            : canvas.clientWidth
              ? canvas.clientWidth * dpr
              : canvas.width || 854;
      const h =
        rect.height > 0
          ? rect.height * dpr
          : fallbackH && fallbackH > 0
            ? fallbackH
            : canvas.clientHeight
              ? canvas.clientHeight * dpr
              : canvas.height || 480;
      return {
        width: Math.max(320, Math.round(w)),
        height: Math.max(240, Math.round(h)),
      };
    }
    return {
      width: Math.max(320, (fallbackW && fallbackW > 0 ? fallbackW : canvas.width) || 854),
      height: Math.max(240, (fallbackH && fallbackH > 0 ? fallbackH : canvas.height) || 480),
    };
  }

  function syncCanvasBufferSize(emitResize: boolean): { width: number; height: number } {
    const canvas = host.canvas;
    const { width, height } = getTargetCanvasSize();

    const changed = canvas.width !== width || canvas.height !== height;
    if (changed) {
      canvas.width = width;
      canvas.height = height;
      host.inputBridge?.setCanvasBufferSize(width, height);
    }

    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (win) {
      const dimChanged = win.width !== width || win.height !== height;
      win.width = width;
      win.height = height;
      if (emitResize && (changed || dimChanged)) {
        pushEvent({ type: SDL_EVENT_WINDOW_RESIZED, windowId: win.id, data1: width, data2: height });
        pushEvent({
          type: SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED,
          windowId: win.id,
          data1: width,
          data2: height,
        });
      }
    }
    return { width, height };
  }

  function clientToCanvasCoordsFromClient(clientX: number, clientY: number): { x: number; y: number } {
    const canvas = host.canvas;
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (host.inputBridge) {
      const m = host.inputBridge.getMetrics();
      const cw = win?.width || canvas.width || m.bufferWidth || 1;
      const ch = win?.height || canvas.height || m.bufferHeight || 1;
      const scaleX = m.rectWidth > 0 ? cw / m.rectWidth : 1;
      const scaleY = m.rectHeight > 0 ? ch / m.rectHeight : 1;
      return {
        x: Math.max(0, Math.min(cw, (clientX - m.rectLeft) * scaleX)),
        y: Math.max(0, Math.min(ch, (clientY - m.rectTop) * scaleY)),
      };
    }
    if (!isDomCanvas(canvas)) {
      return { x: mouseX, y: mouseY };
    }
    const rect = canvas.getBoundingClientRect();
    const cw = win?.width || canvas.width || 1;
    const ch = win?.height || canvas.height || 1;
    const scaleX = rect.width > 0 ? cw / rect.width : 1;
    const scaleY = rect.height > 0 ? ch / rect.height : 1;
    return {
      x: Math.max(0, Math.min(cw, (clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(ch, (clientY - rect.top) * scaleY)),
    };
  }

  function tryRequestPointerLock(): void {
    if (host.inputBridge) {
      if (!pointerLocked) {
        host.inputBridge.requestPointerLock();
      }
      return;
    }
    const canvas = host.canvas;
    if (
      !isDomCanvas(canvas) ||
      typeof document === 'undefined' ||
      document.pointerLockElement === canvas ||
      typeof canvas.requestPointerLock !== 'function'
    ) {
      return;
    }
    try {
      const maybePromise = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Will automatically retry on the next canvas mousedown gesture.
        });
      }
    } catch {
      // Missing user gesture; retried on next canvas mousedown.
    }
  }

  function tryExitPointerLock(): void {
    if (host.inputBridge) {
      host.inputBridge.exitPointerLock();
      return;
    }
    if (typeof document !== 'undefined' && document.pointerLockElement === host.canvas) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore pointer lock exit errors.
      }
    }
  }

  function processKeyInput(ev: {
    down: boolean;
    code: string;
    key: string;
    repeat: boolean;
    modFlags: ModifierFlags;
    isComposing: boolean;
  }): void {
    const { scancode, keycode } = mapKeyFields(ev.code, ev.key);
    if (scancode > 0 && scancode < keyState.length) {
      keyState[scancode] = ev.down ? 1 : 0;
    }
    const mod = updateModifiersFromState(ev.modFlags);

    if (scancode !== 0 || keycode !== 0) {
      pushEvent({
        type: ev.down ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP,
        scancode,
        keycode,
        mod,
        repeat: ev.down && ev.repeat ? 1 : 0,
      });
    }

    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (
      ev.down &&
      win?.textInputActive &&
      !ev.modFlags.ctrlKey &&
      !ev.modFlags.metaKey &&
      !ev.modFlags.altKey &&
      !ev.isComposing &&
      ev.key &&
      Array.from(ev.key).length === 1
    ) {
      pushEvent({
        type: SDL_EVENT_TEXT_INPUT,
        windowId: win.id,
        text: ev.key,
      });
    }
  }

  function processMouseMove(ev: {
    clientX: number;
    clientY: number;
    movementX: number;
    movementY: number;
    domButtons?: number;
    isTargetCanvas: boolean;
    relative?: boolean;
  }): void {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (pointerLocked || (ev.relative && desiredRelativeMode)) {
      const dx = ev.movementX || 0;
      const dy = ev.movementY || 0;
      if (dx === 0 && dy === 0) return;
      const maxW = win?.width ?? host.canvas.width;
      const maxH = win?.height ?? host.canvas.height;
      mouseX = Math.max(0, Math.min(maxW, mouseX + dx));
      mouseY = Math.max(0, Math.min(maxH, mouseY + dy));
      if (ev.domButtons !== undefined) {
        mouseButtonMask = mapDomButtonsMaskToSdl(ev.domButtons);
      }
      pushEvent({
        type: SDL_EVENT_MOUSE_MOTION,
        x: mouseX,
        y: mouseY,
        xrel: dx,
        yrel: dy,
        data1: mouseButtonMask,
      });
      return;
    }

    if (!ev.isTargetCanvas && mouseButtonMask === 0) return;
    const { x, y } = clientToCanvasCoordsFromClient(ev.clientX, ev.clientY);
    const hasButtons = ev.domButtons !== undefined ? ev.domButtons !== 0 : mouseButtonMask !== 0;
    const xrel = hasButtons && ev.movementX ? ev.movementX : x - mouseX;
    const yrel = hasButtons && ev.movementY ? ev.movementY : y - mouseY;
    mouseX = x;
    mouseY = y;
    if (ev.domButtons !== undefined) {
      mouseButtonMask = mapDomButtonsMaskToSdl(ev.domButtons);
    }
    pushEvent({
      type: SDL_EVENT_MOUSE_MOTION,
      x,
      y,
      xrel,
      yrel,
      data1: mouseButtonMask,
    });
  }

  function processMouseButton(ev: {
    down: boolean;
    button: number;
    clicks: number;
    clientX: number;
    clientY: number;
    isTargetCanvas: boolean;
    relative?: boolean;
  }): void {
    const sdlButton = mapDomButtonToSdl(ev.button);
    if (sdlButton === 0) return;
    const bit = 1 << (sdlButton - 1);

    if (ev.down) {
      if (desiredRelativeMode && !pointerLocked && !ev.relative) {
        tryRequestPointerLock();
      }
      if (!pointerLocked && !ev.relative) {
        const coords = clientToCanvasCoordsFromClient(ev.clientX, ev.clientY);
        const dx = coords.x - mouseX;
        const dy = coords.y - mouseY;
        mouseX = coords.x;
        mouseY = coords.y;
        pushEvent({
          type: SDL_EVENT_MOUSE_MOTION,
          x: mouseX,
          y: mouseY,
          xrel: dx,
          yrel: dy,
          data1: mouseButtonMask,
        });
      }
      mouseButtonMask |= bit;
      pushEvent({
        type: SDL_EVENT_MOUSE_BUTTON_DOWN,
        button: sdlButton,
        clicks: ev.clicks,
        x: mouseX,
        y: mouseY,
      });
      return;
    }

    if ((mouseButtonMask & bit) === 0 && !ev.isTargetCanvas) return;
    if (!pointerLocked && !ev.relative && ev.isTargetCanvas) {
      const coords = clientToCanvasCoordsFromClient(ev.clientX, ev.clientY);
      mouseX = coords.x;
      mouseY = coords.y;
    }
    mouseButtonMask &= ~bit;
    pushEvent({
      type: SDL_EVENT_MOUSE_BUTTON_UP,
      button: sdlButton,
      clicks: ev.clicks,
      x: mouseX,
      y: mouseY,
    });
  }

  function applyPointerLockState(locked: boolean): void {
    const wasLocked = pointerLocked;
    pointerLocked = locked;
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (win) {
      if (pointerLocked) {
        win.flags |= SDL_WINDOW_MOUSE_RELATIVE_MODE | SDL_WINDOW_MOUSE_GRABBED | SDL_WINDOW_INPUT_FOCUS;
      } else {
        win.flags &= ~(SDL_WINDOW_MOUSE_RELATIVE_MODE | SDL_WINDOW_MOUSE_GRABBED);
      }
    }
    host.onPointerLockChange?.(pointerLocked);
    host.onStats?.({ pointerLocked });

    // Browser consumes Escape when exiting Pointer Lock without firing keydown.
    // Synthesize Escape press/release so Minecraft pauses immediately on single Escape.
    if (wasLocked && !pointerLocked && desiredRelativeMode) {
      pushEvent({ type: SDL_EVENT_KEY_DOWN, scancode: 41, keycode: 27, mod: modState, repeat: 0 });
      pushEvent({ type: SDL_EVENT_KEY_UP, scancode: 41, keycode: 27, mod: modState, repeat: 0 });
    }
  }

  function applyFullscreenState(isFs: boolean): void {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (!win) return;
    if (isFs) {
      win.flags |= SDL_WINDOW_FULLSCREEN;
      pushEvent({ type: SDL_EVENT_WINDOW_ENTER_FULLSCREEN, windowId: win.id });
    } else {
      win.flags &= ~SDL_WINDOW_FULLSCREEN;
      pushEvent({ type: SDL_EVENT_WINDOW_LEAVE_FULLSCREEN, windowId: win.id });
    }
    syncCanvasBufferSize(true);
  }

  function applyFocusState(focused: boolean): void {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (focused) {
      if (win) {
        win.flags |= SDL_WINDOW_INPUT_FOCUS;
        pushEvent({ type: SDL_EVENT_WINDOW_FOCUS_GAINED, windowId: win.id });
      }
      return;
    }
    keyState.fill(0);
    modState = SDL_KMOD_NONE;
    mouseButtonMask = 0;
    if (win) {
      win.flags &= ~SDL_WINDOW_INPUT_FOCUS;
      pushEvent({ type: SDL_EVENT_WINDOW_FOCUS_LOST, windowId: win.id });
    }
  }

  function handleWorkerInputEvent(ev: WorkerInputEvent): void {
    switch (ev.kind) {
      case 'key':
        processKeyInput({
          down: ev.down,
          code: ev.code,
          key: ev.key,
          repeat: ev.repeat,
          isComposing: ev.isComposing,
          modFlags: {
            shiftKey: ev.shiftKey,
            ctrlKey: ev.ctrlKey,
            altKey: ev.altKey,
            metaKey: ev.metaKey,
          },
        });
        break;
      case 'composition': {
        const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
        if (win?.textInputActive && ev.text) {
          pushEvent({ type: SDL_EVENT_TEXT_INPUT, windowId: win.id, text: ev.text });
        }
        break;
      }
      case 'textinput': {
        const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
        if (win && ev.text) {
          pushEvent({ type: SDL_EVENT_TEXT_INPUT, windowId: win.id, text: ev.text });
        }
        break;
      }
      case 'paste':
      case 'clipboard':
        clipboardMirror = ev.text;
        break;
      case 'mousemove':
        processMouseMove({
          clientX: ev.clientX,
          clientY: ev.clientY,
          movementX: ev.movementX,
          movementY: ev.movementY,
          relative: ev.relative,
          isTargetCanvas: true,
        });
        break;
      case 'mousebutton':
        processMouseButton({
          down: ev.down,
          button: ev.button,
          clicks: 1,
          clientX: ev.clientX,
          clientY: ev.clientY,
          isTargetCanvas: ev.isTargetCanvas,
          relative: ev.relative,
        });
        break;
      case 'wheel':
        pushEvent({
          type: SDL_EVENT_MOUSE_WHEEL,
          x: mouseX,
          y: mouseY,
          wheelX: ev.deltaX,
          wheelY: ev.deltaY,
        });
        break;
      case 'focus':
        applyFocusState(ev.focused);
        break;
      case 'pointerlock':
        applyPointerLockState(ev.locked);
        break;
      case 'fullscreen':
        applyFullscreenState(ev.active);
        break;
      case 'visibility':
        isPageVisible = ev.visible;
        break;
      case 'metrics':
        if (visibleWindowId !== 0) {
          syncCanvasBufferSize(true);
        }
        break;
      case 'dropFiles':
        enqueueDroppedFiles(ev.files);
        break;
    }
  }

  let dropBatchSeq = 0;
  function sanitizeDropName(raw: string): string {
    const base = raw.split(/[\\/]/).pop() || 'dropped-file';
    const cleaned = base.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
    return cleaned || 'dropped-file';
  }

  function enqueueDroppedFiles(files: { name: string; data: ArrayBuffer }[]): void {
    if (!files || files.length === 0) return;
    const winId = visibleWindowId || 1;
    dropBatchSeq++;
    const mountedPaths: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const safeName = sanitizeDropName(f.name);
      const vfsPath = `/str/dropped/${dropBatchSeq}/${safeName}`;
      const bytes = new Uint8Array(f.data);
      if (host.mountVfsFile) {
        host.mountVfsFile(vfsPath, bytes);
      } else if (typeof (globalThis as unknown as { cheerpOSAddStringFile?: (p: string, d: Uint8Array) => void }).cheerpOSAddStringFile === 'function') {
        (globalThis as unknown as { cheerpOSAddStringFile: (p: string, d: Uint8Array) => void }).cheerpOSAddStringFile(vfsPath, bytes);
      }
      mountedPaths.push(vfsPath);
    }
    if (mountedPaths.length === 0) return;
    pushEvent({ type: SDL_EVENT_DROP_BEGIN, windowId: winId, x: mouseX, y: mouseY });
    for (const p of mountedPaths) {
      pushEvent({ type: SDL_EVENT_DROP_FILE, windowId: winId, x: mouseX, y: mouseY, text: p });
    }
    pushEvent({ type: SDL_EVENT_DROP_COMPLETE, windowId: winId, x: mouseX, y: mouseY });
    host.onLog?.(
      'info',
      L(
        `[Drop] ${mountedPaths.length} 件のファイルを Minecraft へドロップしました: ${mountedPaths.join(', ')}`,
        `[Drop] Dropped ${mountedPaths.length} file(s) into Minecraft: ${mountedPaths.join(', ')}`,
      ),
    );
  }

  let currentCursorCss = 'default';
  let cursorVisible = true;
  let lastAppliedCursor = '';
  function applyCursorStyle(): void {
    const effective = cursorVisible ? currentCursorCss : 'none';
    if (effective === lastAppliedCursor) return;
    lastAppliedCursor = effective;
    if (host.inputBridge?.setCursor) {
      host.inputBridge.setCursor(effective);
    } else if (isDomCanvas(host.canvas)) {
      host.canvas.style.cursor = effective;
    }
  }

  // Live CheerpJ /files/.minecraft VFS bridge queue (drained by MineWebVfsHelper on SDL poll/pump)
  interface PendingVfsOp {
    id: number;
    opCode: number;
    path: string;
    bytes?: Int8Array;
    resolve: (res: { text: string; data: Uint8Array | null }) => void;
    reject: (err: Error) => void;
  }
  const pendingVfsQueue: PendingVfsOp[] = [];
  const inflightVfsOps = new Map<number, PendingVfsOp>();
  let nextVfsOpId = 1;
  let activeVfsPath = '';
  let activeVfsWriteBytes: Int8Array | null = null;

  function enqueueVfsOp(
    opCode: number,
    path: string,
    data?: Uint8Array,
  ): Promise<{ text: string; data: Uint8Array | null }> {
    return new Promise((resolve, reject) => {
      const id = nextVfsOpId++;
      const signed = data
        ? new Int8Array(data.buffer, data.byteOffset, data.byteLength)
        : undefined;
      pendingVfsQueue.push({ id, opCode, path, bytes: signed, resolve, reject });
    });
  }

  const vfsBridge: VfsBridge = {
    async list(path: string): Promise<VfsListResult> {
      const res = await enqueueVfsOp(1, path);
      const lines = res.text.split('\n');
      const resolvedPath = (lines[0] || '/files/.minecraft').trim();
      const entries: VfsEntry[] = [];
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const parts = line.split('\t');
        if (parts.length < 4) continue;
        entries.push({
          isDir: parts[0] === 'D',
          name: parts[1],
          size: Number(parts[2]) || 0,
          mtime: Number(parts[3]) || 0,
        });
      }
      return { path: resolvedPath, entries };
    },
    async read(path: string): Promise<{ name: string; data: Uint8Array }> {
      const res = await enqueueVfsOp(2, path);
      return { name: res.text || 'download', data: res.data ?? new Uint8Array(0) };
    },
    async write(path: string, data: Uint8Array): Promise<void> {
      await enqueueVfsOp(3, path, data);
    },
    async delete(path: string): Promise<void> {
      await enqueueVfsOp(4, path);
    },
    async mkdir(path: string): Promise<void> {
      await enqueueVfsOp(5, path);
    },
  };
  host.onVfsBridgeReady?.(vfsBridge);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!pointerLocked && isEditableTarget(e.target)) return;
    if (shouldPreventGameKeyDefault(e, pointerLocked)) {
      e.preventDefault();
    }
    const mod = updateModifiersFromEvent(e);
    void mod;
    processKeyInput({
      down: true,
      code: e.code,
      key: e.key,
      repeat: e.repeat,
      isComposing: e.isComposing,
      modFlags: {
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        capsLock: e.getModifierState('CapsLock'),
        numLock: e.getModifierState('NumLock'),
        scrollLock: e.getModifierState('ScrollLock'),
      },
    });
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (!pointerLocked && isEditableTarget(e.target)) return;
    if (shouldPreventGameKeyDefault(e, pointerLocked)) {
      e.preventDefault();
    }
    processKeyInput({
      down: false,
      code: e.code,
      key: e.key,
      repeat: false,
      isComposing: e.isComposing,
      modFlags: {
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        capsLock: e.getModifierState('CapsLock'),
        numLock: e.getModifierState('NumLock'),
        scrollLock: e.getModifierState('ScrollLock'),
      },
    });
  };

  const onCompositionUpdate = (e: CompositionEvent): void => {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (!win?.textInputActive || typeof e.data !== 'string') return;
    pushEvent({
      type: SDL_EVENT_TEXT_EDITING,
      windowId: win.id,
      start: 0,
      length: e.data.length,
      text: e.data,
    });
  };

  const onCompositionEnd = (e: CompositionEvent): void => {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (!win?.textInputActive || !e.data) return;
    pushEvent({
      type: SDL_EVENT_TEXT_INPUT,
      windowId: win.id,
      text: e.data,
    });
  };

  const onMouseMove = (e: MouseEvent): void => {
    processMouseMove({
      clientX: e.clientX,
      clientY: e.clientY,
      movementX: e.movementX || 0,
      movementY: e.movementY || 0,
      domButtons: e.buttons,
      isTargetCanvas: e.target === host.canvas,
    });
  };

  const onCanvasMouseDown = (e: MouseEvent): void => {
    if (e.button === 2) {
      e.preventDefault();
    }
    if (isDomCanvas(host.canvas) && typeof host.canvas.focus === 'function') {
      host.canvas.focus({ preventScroll: true });
    }
    processMouseButton({
      down: true,
      button: e.button,
      clicks: e.detail > 0 ? e.detail : 1,
      clientX: e.clientX,
      clientY: e.clientY,
      isTargetCanvas: true,
    });
  };

  const onWindowMouseUp = (e: MouseEvent): void => {
    processMouseButton({
      down: false,
      button: e.button,
      clicks: e.detail > 0 ? e.detail : 1,
      clientX: e.clientX,
      clientY: e.clientY,
      isTargetCanvas: e.target === host.canvas,
    });
  };

  const onCanvasWheel = (e: WheelEvent): void => {
    e.preventDefault();
    let scale = 1 / 100;
    if (e.deltaMode === 1) scale = 1 / 3;
    else if (e.deltaMode === 2) scale = 3;

    const wheelX = e.deltaX * scale;
    const wheelY = -e.deltaY * scale; // Positive = scroll up in SDL3
    if (!pointerLocked) {
      const coords = clientToCanvasCoordsFromClient(e.clientX, e.clientY);
      const dx = coords.x - mouseX;
      const dy = coords.y - mouseY;
      mouseX = coords.x;
      mouseY = coords.y;
      pushEvent({
        type: SDL_EVENT_MOUSE_MOTION,
        x: mouseX,
        y: mouseY,
        xrel: dx,
        yrel: dy,
        data1: mouseButtonMask,
      });
    }
    pushEvent({
      type: SDL_EVENT_MOUSE_WHEEL,
      x: mouseX,
      y: mouseY,
      wheelX,
      wheelY,
    });
  };

  const onCanvasContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  const onCanvasMouseEnter = (): void => {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (win) {
      win.flags |= SDL_WINDOW_MOUSE_FOCUS;
      pushEvent({ type: SDL_EVENT_WINDOW_MOUSE_ENTER, windowId: win.id });
    }
  };

  const onCanvasMouseLeave = (): void => {
    const win = visibleWindowId ? windows.get(visibleWindowId) : undefined;
    if (win) {
      win.flags &= ~SDL_WINDOW_MOUSE_FOCUS;
      pushEvent({ type: SDL_EVENT_WINDOW_MOUSE_LEAVE, windowId: win.id });
    }
  };

  const onPointerLockChange = (): void => {
    applyPointerLockState(typeof document !== 'undefined' && document.pointerLockElement === host.canvas);
  };

  const onFullscreenChange = (): void => {
    if (typeof document === 'undefined') return;
    applyFullscreenState(Boolean(document.fullscreenElement));
  };

  const onFocusGained = (): void => {
    applyFocusState(true);
  };

  const onFocusLost = (): void => {
    applyFocusState(false);
  };

  const onPaste = (e: ClipboardEvent): void => {
    const text = e.clipboardData?.getData('text/plain');
    if (typeof text === 'string') {
      clipboardMirror = text;
    }
  };

  let domDragDepth = 0;
  const setDomDragActive = (active: boolean): void => {
    if (isDomCanvas(host.canvas)) {
      host.canvas.parentElement?.classList.toggle('is-drag-over', active);
    }
  };
  const onDomDragEnter = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    domDragDepth++;
    setDomDragActive(true);
  };
  const onDomDragOver = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    setDomDragActive(true);
  };
  const onDomDragLeave = (): void => {
    domDragDepth = Math.max(0, domDragDepth - 1);
    if (domDragDepth === 0) setDomDragActive(false);
  };
  const onDomDrop = (e: DragEvent): void => {
    const fileList = e.dataTransfer?.files;
    if (!fileList || fileList.length === 0) return;
    e.preventDefault();
    domDragDepth = 0;
    setDomDragActive(false);
    void Promise.all(
      Array.from(fileList).map(async (f) => ({
        name: f.name || 'dropped-file',
        data: await f.arrayBuffer(),
      })),
    ).then((payload) => enqueueDroppedFiles(payload));
  };

  function installListeners(): void {
    if (listenersInstalled) return;
    if (host.inputBridge) {
      listenersInstalled = true;
      isPageVisible = host.inputBridge.getMetrics().visible;
      unsubscribeInputBridge = host.inputBridge.subscribe(handleWorkerInputEvent);
      return;
    }
    if (typeof window === 'undefined' || typeof document === 'undefined' || !isDomCanvas(host.canvas)) {
      return;
    }
    listenersInstalled = true;

    const canvas = host.canvas;
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('compositionupdate', onCompositionUpdate);
    window.addEventListener('compositionend', onCompositionEnd);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    window.addEventListener('focus', onFocusGained);
    window.addEventListener('blur', onFocusLost);
    window.addEventListener('paste', onPaste);

    canvas.addEventListener('mousedown', onCanvasMouseDown);
    canvas.addEventListener('wheel', onCanvasWheel, { passive: false });
    canvas.addEventListener('contextmenu', onCanvasContextMenu);
    canvas.addEventListener('mouseenter', onCanvasMouseEnter);
    canvas.addEventListener('mouseleave', onCanvasMouseLeave);
    canvas.addEventListener('focus', onFocusGained);
    canvas.addEventListener('dragenter', onDomDragEnter);
    canvas.addEventListener('dragover', onDomDragOver);
    canvas.addEventListener('dragleave', onDomDragLeave);
    canvas.addEventListener('drop', onDomDrop);

    document.addEventListener('pointerlockchange', onPointerLockChange);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (visibleWindowId !== 0) {
          syncCanvasBufferSize(true);
        }
      });
      resizeObserver.observe(canvas);
    }

    if (!unsubscribeRenderScale) {
      unsubscribeRenderScale = subscribeRenderScale(() => {
        if (visibleWindowId !== 0) {
          syncCanvasBufferSize(true);
        }
      });
    }
    if (!domGamepadHandle) {
      domGamepadHandle = attachGamepadController(
        canvas,
        handleWorkerInputEvent,
        host.onGamepadChange,
        () => desiredRelativeMode,
      );
    }
    host.onInputEmitterReady?.(handleWorkerInputEvent);
  }

  function removeListeners(): void {
    if (!listenersInstalled) return;
    listenersInstalled = false;

    if (unsubscribeInputBridge) {
      unsubscribeInputBridge();
      unsubscribeInputBridge = null;
      return;
    }

    if (typeof window === 'undefined' || typeof document === 'undefined' || !isDomCanvas(host.canvas)) {
      return;
    }

    const canvas = host.canvas;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('compositionupdate', onCompositionUpdate);
    window.removeEventListener('compositionend', onCompositionEnd);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onWindowMouseUp);
    window.removeEventListener('focus', onFocusGained);
    window.removeEventListener('blur', onFocusLost);
    window.removeEventListener('paste', onPaste);

    canvas.removeEventListener('mousedown', onCanvasMouseDown);
    canvas.removeEventListener('wheel', onCanvasWheel);
    canvas.removeEventListener('contextmenu', onCanvasContextMenu);
    canvas.removeEventListener('mouseenter', onCanvasMouseEnter);
    canvas.removeEventListener('mouseleave', onCanvasMouseLeave);
    canvas.removeEventListener('focus', onFocusGained);
    canvas.removeEventListener('dragenter', onDomDragEnter);
    canvas.removeEventListener('dragover', onDomDragOver);
    canvas.removeEventListener('dragleave', onDomDragLeave);
    canvas.removeEventListener('drop', onDomDrop);
    setDomDragActive(false);

    document.removeEventListener('pointerlockchange', onPointerLockChange);
    document.removeEventListener('fullscreenchange', onFullscreenChange);

    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (unsubscribeRenderScale) {
      unsubscribeRenderScale();
      unsubscribeRenderScale = null;
    }
    if (domGamepadHandle) {
      domGamepadHandle.dispose();
      domGamepadHandle = null;
    }
    host.onInputEmitterReady?.(null);
  }

  return {
    Java_org_lwjgl_sdl_SdlBridge_init(_lib: unknown, _flags: number): boolean {
      initialized = true;
      lastError = '';
      installListeners();
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_quit(_lib: unknown): void {
      initialized = false;
      desiredRelativeMode = false;
      host.onRelativeMouseModeChange?.(false);
      host.onTextInputChange?.(false);
      tryExitPointerLock();
      if (host.inputBridge) {
        host.inputBridge.setFullscreen(false);
        host.inputBridge.setCursor?.('default');
      } else if (typeof document !== 'undefined' && document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      removeListeners();
      windows.clear();
      contexts.clear();
      visibleWindowId = 0;
      currentContextId = 0;
      eventQueue.length = 0;
      keyState.fill(0);
      modState = SDL_KMOD_NONE;
      mouseButtonMask = 0;
    },

    Java_org_lwjgl_sdl_SdlBridge_getPlatform(_lib: unknown): string {
      return 'Emscripten';
    },

    Java_org_lwjgl_sdl_SdlBridge_getCurrentVideoDriver(_lib: unknown): string {
      return host.getWebGpu?.() ? 'webgpu' : 'webgl';
    },

    Java_org_lwjgl_sdl_SdlBridge_createWindow(
      _lib: unknown,
      title: string | null,
      w: number,
      h: number,
      flags: Long,
    ): number {
      if (!initialized) {
        initialized = true;
        installListeners();
      }
      const flagBits = asLongNumber(flags);
      const hidden = (flagBits & SDL_WINDOW_HIDDEN) !== 0;
      const id = nextWindowId++;

      if (hidden) {
        windows.set(id, {
          id,
          title: title ?? '',
          width: Math.max(1, w | 0),
          height: Math.max(1, h | 0),
          minWidth: 1,
          minHeight: 1,
          maxWidth: 0,
          maxHeight: 0,
          x: 0,
          y: 0,
          flags: flagBits | SDL_WINDOW_OPENGL,
          hidden: true,
          textInputActive: false,
        });
        return id;
      }

      visibleWindowId = id;
      const canvas = host.canvas;
      if (isDomCanvas(canvas) && canvas.tabIndex < 0) {
        canvas.tabIndex = 0;
      }
      const { width: targetW, height: targetH } = getTargetCanvasSize(w, h);

      canvas.width = targetW;
      canvas.height = targetH;
      host.inputBridge?.setCanvasBufferSize(targetW, targetH);

      const resolvedFlags =
        (flagBits | SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_INPUT_FOCUS) &
        ~SDL_WINDOW_HIDDEN;

      const record: WindowRecord = {
        id,
        title: title ?? 'Minecraft',
        width: targetW,
        height: targetH,
        minWidth: 320,
        minHeight: 240,
        maxWidth: 0,
        maxHeight: 0,
        x: 0,
        y: 0,
        flags: resolvedFlags,
        hidden: false,
        textInputActive: false,
      };
      windows.set(id, record);
      host.onWindowTitle?.(record.title);
      pushEvent({ type: SDL_EVENT_WINDOW_SHOWN, windowId: id });
      pushEvent({ type: SDL_EVENT_WINDOW_EXPOSED, windowId: id });
      pushEvent({ type: SDL_EVENT_WINDOW_RESIZED, windowId: id, data1: targetW, data2: targetH });
      pushEvent({
        type: SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED,
        windowId: id,
        data1: targetW,
        data2: targetH,
      });
      return id;
    },

    Java_org_lwjgl_sdl_SdlBridge_showWindow(_lib: unknown, win: Long): boolean {
      const id = asLongNumber(win);
      const record = windows.get(id);
      if (!record) return false;
      const wasHidden = record.hidden;
      record.hidden = false;
      visibleWindowId = id;
      const canvas = host.canvas;
      if (isDomCanvas(canvas) && canvas.tabIndex < 0) {
        canvas.tabIndex = 0;
      }
      const { width: targetW, height: targetH } = getTargetCanvasSize(record.width, record.height);
      record.width = targetW;
      record.height = targetH;
      canvas.width = targetW;
      canvas.height = targetH;
      host.inputBridge?.setCanvasBufferSize(targetW, targetH);
      record.flags =
        (record.flags | SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_INPUT_FOCUS) &
        ~SDL_WINDOW_HIDDEN;
      host.onWindowTitle?.(record.title || 'Minecraft');
      if (wasHidden) {
        pushEvent({ type: SDL_EVENT_WINDOW_SHOWN, windowId: id });
        pushEvent({ type: SDL_EVENT_WINDOW_EXPOSED, windowId: id });
        pushEvent({ type: SDL_EVENT_WINDOW_FOCUS_GAINED, windowId: id });
        pushEvent({ type: SDL_EVENT_WINDOW_RESIZED, windowId: id, data1: targetW, data2: targetH });
        pushEvent({
          type: SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED,
          windowId: id,
          data1: targetW,
          data2: targetH,
        });
      }
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_destroyWindow(_lib: unknown, win: Long): void {
      const winId = asLongNumber(win);
      const record = windows.get(winId);
      if (!record) return;
      windows.delete(winId);
      // Never destroy or reset the shared WebGL2 context/canvas when GlDevice destroys utility/test windows.
      if (!record.hidden && winId === visibleWindowId) {
        visibleWindowId = 0;
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_glCreateContext(_lib: unknown, win: Long): number {
      const winId = asLongNumber(win);
      try {
        if (!host.getGl() && !host.getWebGpu?.()) {
          lastError = 'No active WebGL2 or WebGPU graphics context';
          return 0;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        return 0;
      }
      const ctxId = nextContextId++;
      contexts.set(ctxId, { id: ctxId, windowId: winId });
      currentContextId = ctxId;
      return ctxId;
    },

    Java_org_lwjgl_sdl_SdlBridge_glDestroyContext(_lib: unknown, ctx: Long): boolean {
      const ctxId = asLongNumber(ctx);
      contexts.delete(ctxId);
      if (currentContextId === ctxId) {
        currentContextId = 0;
      }
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_glMakeCurrent(_lib: unknown, _win: Long, ctx: Long): boolean {
      const ctxId = asLongNumber(ctx);
      currentContextId = ctxId;
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_glLoadLibrary(_lib: unknown, _path: string | null): boolean {
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_glGetProcAddress(_lib: unknown, name: string | null): number {
      if (!name) return 0;
      const existing = glProcAddresses.get(name);
      if (existing !== undefined) return existing;
      const addr = nextProcAddr++;
      glProcAddresses.set(name, addr);
      return addr;
    },

    Java_org_lwjgl_sdl_SdlBridge_glSetAttribute(_lib: unknown, attr: number, val: number): boolean {
      glAttributes.set(attr, val);
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_glGetAttribute(_lib: unknown, attr: number): number {
      return glAttributes.get(attr) ?? 0;
    },

    Java_org_lwjgl_sdl_SdlBridge_glSetSwapInterval(_lib: unknown, interval: number): boolean {
      swapInterval = interval;
      return true;
    },

    async Java_org_lwjgl_sdl_SdlBridge_glSwapWindow(_lib: unknown, _win: Long): Promise<boolean> {
      if (!markedRenderThread) {
        const mark = (globalThis as unknown as { __mwMarkRenderThread?: () => void }).__mwMarkRenderThread;
        if (typeof mark === 'function') {
          mark();
          markedRenderThread = true;
        }
      }
      const setWantRender = (globalThis as unknown as { __mwSetWantRender?: (v: boolean) => void }).__mwSetWantRender;
      setWantRender?.(false);
      host.onFrameSwapped?.();
      swappedFramesInWindow++;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsed = now - fpsWindowStart;
      if (!hasReportedFirstFps) {
        hasReportedFirstFps = true;
        fpsWindowStart = now;
        swappedFramesInWindow = 0;
        host.onStats?.({ fps: 1 });
        if (visibleWindowId !== 0) {
          const { width, height } = syncCanvasBufferSize(false);
          pushEvent({
            type: SDL_EVENT_WINDOW_RESIZED,
            windowId: visibleWindowId,
            data1: width,
            data2: height,
          });
          pushEvent({
            type: SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED,
            windowId: visibleWindowId,
            data1: width,
            data2: height,
          });
        }
      } else if (elapsed >= 300) {
        const fps = (swappedFramesInWindow * 1000) / elapsed;
        fpsWindowStart = now;
        swappedFramesInWindow = 0;
        host.onStats?.({ fps });
      }

      const visible = host.inputBridge
        ? isPageVisible && typeof requestAnimationFrame === 'function'
        : typeof document !== 'undefined' &&
          document.visibilityState === 'visible' &&
          typeof requestAnimationFrame === 'function';

      const totalTris = (globalThis as unknown as { __mwTotalTris?: number }).__mwTotalTris ?? 0;
      const frameTris = Math.max(0, totalTris - lastSwapTris);
      lastSwapTris = totalTris;
      maybeFinishWorldLoading(frameTris, desiredRelativeMode);

      const worldLoading = Boolean(
        (globalThis as unknown as { __mwIsWorldLoading?: boolean }).__mwIsWorldLoading,
      );
      if (worldLoading) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 65);
        });
      } else if (visible && swapInterval !== 0 && now - lastSwapTimeMs < 13) {
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(fallbackTimer);
            resolve();
          };
          const fallbackTimer = setTimeout(finish, 20);
          requestAnimationFrame(() => finish());
        });
      } else {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, !visible && swapInterval !== 0 ? 16 : 0);
        });
      }
      setWantRender?.(true);
      lastSwapTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_getTicksNS(_lib: unknown): number {
      return Math.round(performance.now() * 1e6);
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowTitle(_lib: unknown, win: Long, title: string | null): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      record.title = title ?? '';
      const inWorld = record.title.includes(' - ');
      const mw = globalThis as unknown as {
        __mwSetInWorld?: (v: boolean) => void;
        __mwSetWorldLoading?: (v: boolean) => void;
        __mwIsWorldLoading?: boolean;
        __mwWorldLoadLoggedInAt?: number;
      };
      mw.__mwSetInWorld?.(inWorld);
      if (!inWorld) {
        mw.__mwIsWorldLoading = false;
        mw.__mwWorldLoadLoggedInAt = 0;
        mw.__mwSetWorldLoading?.(false);
      }
      if (!record.hidden) {
        host.onWindowTitle?.(record.title);
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowSize(_lib: unknown, win: Long, w: number, h: number): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      const layoutW = host.inputBridge
        ? host.inputBridge.getMetrics().rectWidth
        : isDomCanvas(host.canvas)
          ? host.canvas.getBoundingClientRect().width
          : 0;
      const layoutH = host.inputBridge
        ? host.inputBridge.getMetrics().rectHeight
        : isDomCanvas(host.canvas)
          ? host.canvas.getBoundingClientRect().height
          : 0;
      if (!record.hidden && record.id === visibleWindowId && layoutW > 0 && layoutH > 0) {
        syncCanvasBufferSize(true);
        return;
      }
      const nextW = Math.max(record.minWidth, w | 0);
      const nextH = Math.max(record.minHeight, h | 0);
      record.width = nextW;
      record.height = nextH;
      if (!record.hidden && record.id === visibleWindowId) {
        host.canvas.width = nextW;
        host.canvas.height = nextH;
        host.inputBridge?.setCanvasBufferSize(nextW, nextH);
        pushEvent({ type: SDL_EVENT_WINDOW_RESIZED, windowId: record.id, data1: nextW, data2: nextH });
        pushEvent({
          type: SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED,
          windowId: record.id,
          data1: nextW,
          data2: nextH,
        });
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowMinimumSize(_lib: unknown, win: Long, w: number, h: number): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      record.minWidth = Math.max(1, w | 0);
      record.minHeight = Math.max(1, h | 0);
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowMaximumSize(_lib: unknown, win: Long, w: number, h: number): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      record.maxWidth = Math.max(0, w | 0);
      record.maxHeight = Math.max(0, h | 0);
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowPosition(_lib: unknown, win: Long, x: number, y: number): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      record.x = x | 0;
      record.y = y | 0;
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowBordered(_lib: unknown, win: Long, bordered: boolean): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      if (bordered) {
        record.flags &= ~SDL_WINDOW_BORDERLESS;
      } else {
        record.flags |= SDL_WINDOW_BORDERLESS;
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowFullscreen(_lib: unknown, win: Long, fs: boolean): void {
      const record = windows.get(asLongNumber(win));
      if (!record || record.hidden) return;
      if (fs) {
        record.flags |= SDL_WINDOW_FULLSCREEN;
      } else {
        record.flags &= ~SDL_WINDOW_FULLSCREEN;
      }
      if (host.inputBridge) {
        host.inputBridge.setFullscreen(fs);
        return;
      }
      if (fs) {
        if (typeof document !== 'undefined' && !document.fullscreenElement && isDomCanvas(host.canvas) && host.canvas.requestFullscreen) {
          host.canvas.requestFullscreen().catch(() => {
            // Browser rejected fullscreen outside user gesture; keep logical flag in sync.
          });
        }
      } else if (typeof document !== 'undefined' && document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowMouseGrab(_lib: unknown, win: Long, grab: boolean): void {
      const record = windows.get(asLongNumber(win));
      if (!record) return;
      if (grab) {
        record.flags |= SDL_WINDOW_MOUSE_GRABBED;
      } else {
        record.flags &= ~SDL_WINDOW_MOUSE_GRABBED;
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_getWindowSizeInPixels(_lib: unknown, win: Long, outWH: Int32Array | null): void {
      if (!outWH || outWH.length < 2) return;
      const record = windows.get(asLongNumber(win));
      if (record?.hidden) {
        outWH[0] = record.width;
        outWH[1] = record.height;
        return;
      }
      const { width, height } = syncCanvasBufferSize(true);
      outWH[0] = width;
      outWH[1] = height;
    },

    Java_org_lwjgl_sdl_SdlBridge_getWindowPosition(_lib: unknown, win: Long, outXY: Int32Array | null): void {
      if (!outXY || outXY.length < 2) return;
      const record = windows.get(asLongNumber(win));
      outXY[0] = record?.x ?? 0;
      outXY[1] = record?.y ?? 0;
    },

    Java_org_lwjgl_sdl_SdlBridge_getWindowPixelDensity(_lib: unknown, _win: Long): number {
      return 1.0;
    },

    Java_org_lwjgl_sdl_SdlBridge_getWindowFlags(_lib: unknown, win: Long): number {
      const record = windows.get(asLongNumber(win));
      if (!record) return 0;
      let flags = record.flags;
      if (!record.hidden && pointerLocked) {
        flags |= SDL_WINDOW_MOUSE_RELATIVE_MODE | SDL_WINDOW_MOUSE_GRABBED;
      }
      const hiddenPage = host.inputBridge
        ? !isPageVisible
        : typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (!record.hidden && hiddenPage) {
        flags |= SDL_WINDOW_OCCLUDED | SDL_WINDOW_MINIMIZED;
      } else {
        flags &= ~(SDL_WINDOW_OCCLUDED | SDL_WINDOW_MINIMIZED);
      }
      return flags;
    },

    Java_org_lwjgl_sdl_SdlBridge_getPrimaryDisplay(_lib: unknown): number {
      return PRIMARY_DISPLAY_ID;
    },

    Java_org_lwjgl_sdl_SdlBridge_getDisplays(_lib: unknown): Int32Array {
      return new Int32Array([PRIMARY_DISPLAY_ID]);
    },

    Java_org_lwjgl_sdl_SdlBridge_getDisplayBounds(_lib: unknown, _displayId: number, outXYWH: Int32Array | null): void {
      if (!outXYWH || outXYWH.length < 4) return;
      const m = host.inputBridge?.getMetrics();
      const dpr = m ? m.dpr : getClampedDpr();
      const sw = m ? m.screenWidth : typeof window !== 'undefined' && window.screen ? window.screen.width : host.canvas.width || 1280;
      const sh = m ? m.screenHeight : typeof window !== 'undefined' && window.screen ? window.screen.height : host.canvas.height || 720;
      outXYWH[0] = 0;
      outXYWH[1] = 0;
      outXYWH[2] = Math.max(host.canvas.width || 854, Math.round(sw * dpr));
      outXYWH[3] = Math.max(host.canvas.height || 480, Math.round(sh * dpr));
    },

    Java_org_lwjgl_sdl_SdlBridge_getDesktopDisplayMode(
      _lib: unknown,
      _displayId: number,
      outWHFmt: Int32Array | null,
      outRefresh: Float32Array | null,
    ): void {
      const m = host.inputBridge?.getMetrics();
      const dpr = m ? m.dpr : getClampedDpr();
      const sw = m ? m.screenWidth : typeof window !== 'undefined' && window.screen ? window.screen.width : host.canvas.width || 1280;
      const sh = m ? m.screenHeight : typeof window !== 'undefined' && window.screen ? window.screen.height : host.canvas.height || 720;
      if (outWHFmt && outWHFmt.length >= 3) {
        outWHFmt[0] = Math.max(host.canvas.width || 854, Math.round(sw * dpr));
        outWHFmt[1] = Math.max(host.canvas.height || 480, Math.round(sh * dpr));
        outWHFmt[2] = SDL_PIXELFORMAT_ABGR8888;
      }
      if (outRefresh && outRefresh.length >= 1) {
        outRefresh[0] = 60.0;
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_getDisplayName(_lib: unknown, _displayId: number): string {
      return 'Web Canvas Display';
    },

    Java_org_lwjgl_sdl_SdlBridge_setWindowRelativeMouseMode(
      _lib: unknown,
      win: Long,
      enabled: boolean,
    ): boolean {
      const winId = asLongNumber(win);
      desiredRelativeMode = enabled;
      const record = windows.get(winId) ?? (visibleWindowId ? windows.get(visibleWindowId) : undefined);
      if (record) {
        if (enabled) {
          record.flags |= SDL_WINDOW_MOUSE_RELATIVE_MODE;
        } else {
          record.flags &= ~SDL_WINDOW_MOUSE_RELATIVE_MODE;
        }
      }
      if (enabled) {
        tryRequestPointerLock();
      } else {
        tryExitPointerLock();
      }
      host.onRelativeMouseModeChange?.(enabled);
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_warpMouseInWindow(_lib: unknown, _win: Long, x: number, y: number): void {
      mouseX = x;
      mouseY = y;
    },

    Java_org_lwjgl_sdl_SdlBridge_getMouseState(_lib: unknown, outXY: Float32Array | null): number {
      if (outXY && outXY.length >= 2) {
        outXY[0] = mouseX;
        outXY[1] = mouseY;
      }
      return mouseButtonMask;
    },

    Java_org_lwjgl_sdl_SdlBridge_pollEvent(
      _lib: unknown,
      outInts: Int32Array | null,
      outFloats: Float32Array | null,
    ): boolean {
      const ev = eventQueue.shift();
      if (!ev) {
        lastEventText = null;
        return false;
      }
      if (outInts && outInts.length >= 13) {
        outInts[0] = ev.type;
        outInts[1] = ev.windowId;
        outInts[2] = ev.scancode;
        outInts[3] = ev.keycode;
        outInts[4] = ev.mod;
        outInts[5] = ev.repeat;
        outInts[6] = ev.button;
        outInts[7] = ev.clicks;
        outInts[8] = ev.data1;
        outInts[9] = ev.data2;
        outInts[10] = ev.start;
        outInts[11] = ev.length;
        outInts[12] = ev.displayId;
      }
      if (outFloats && outFloats.length >= 6) {
        outFloats[0] = ev.x;
        outFloats[1] = ev.y;
        outFloats[2] = ev.xrel;
        outFloats[3] = ev.yrel;
        outFloats[4] = ev.wheelX;
        outFloats[5] = ev.wheelY;
      }
      lastEventText = ev.text;
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_getLastEventText(_lib: unknown): string | null {
      return lastEventText;
    },

    Java_org_lwjgl_sdl_SdlBridge_pumpEvents(_lib: unknown): void {
      // Browser delivers DOM events asynchronously on the event loop; nothing to pump synchronously.
    },

    Java_org_lwjgl_sdl_SdlBridge_flushEvents(_lib: unknown, minType: number, maxType: number): void {
      const lo = minType >>> 0;
      const hi = maxType >>> 0;
      for (let i = eventQueue.length - 1; i >= 0; i--) {
        const t = eventQueue[i].type >>> 0;
        if (t >= lo && t <= hi) {
          eventQueue.splice(i, 1);
        }
      }
      if (lo <= SDL_EVENT_QUIT && hi >= SDL_EVENT_QUIT) {
        lastError = '';
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_getKeyboardState(_lib: unknown): Int8Array {
      return new Int8Array(keyState.buffer, keyState.byteOffset, keyState.byteLength);
    },

    Java_org_lwjgl_sdl_SdlBridge_getModState(_lib: unknown): number {
      return (modState << 16) >> 16;
    },

    Java_org_lwjgl_sdl_SdlBridge_getKeyFromScancode(
      _lib: unknown,
      scancode: number,
      modstate: number,
      keyEvent: boolean,
    ): number {
      const base = SCANCODE_TO_KEYCODE.get(scancode);
      if (base === undefined) {
        return scancode > 0 ? SDLK_SCANCODE_MASK | scancode : 0;
      }
      if (!keyEvent && (modstate & SDL_KMOD_SHIFT) !== 0) {
        if (base >= 97 && base <= 122) {
          return base - 32;
        }
        const shifted = US_SHIFT_KEYCODE.get(base);
        if (shifted !== undefined) return shifted;
      }
      return base;
    },

    Java_org_lwjgl_sdl_SdlBridge_getKeyName(_lib: unknown, key: number): string {
      const known = KEYCODE_TO_NAME.get(key);
      if (known !== undefined) return known;
      if (key >= 32 && key < 127) {
        return String.fromCharCode(key).toUpperCase();
      }
      if (key > 127 && (key & SDLK_SCANCODE_MASK) === 0 && key <= 0x10ffff) {
        try {
          return String.fromCodePoint(key).toUpperCase();
        } catch {
          return '';
        }
      }
      return '';
    },

    Java_org_lwjgl_sdl_SdlBridge_startTextInput(_lib: unknown, win: Long): void {
      const record = windows.get(asLongNumber(win)) ?? (visibleWindowId ? windows.get(visibleWindowId) : undefined);
      if (record) {
        record.textInputActive = true;
      }
      host.onTextInputChange?.(true);
    },

    Java_org_lwjgl_sdl_SdlBridge_stopTextInput(_lib: unknown, win: Long): void {
      const record = windows.get(asLongNumber(win)) ?? (visibleWindowId ? windows.get(visibleWindowId) : undefined);
      if (record) {
        record.textInputActive = false;
      }
      host.onTextInputChange?.(false);
    },

    Java_org_lwjgl_sdl_SdlBridge_clearComposition(_lib: unknown, _win: Long): void {
      // Browser handles IME composition lifecycle automatically.
    },

    Java_org_lwjgl_sdl_SdlBridge_getClipboardText(_lib: unknown): string {
      return clipboardMirror;
    },

    Java_org_lwjgl_sdl_SdlBridge_setClipboardText(_lib: unknown, text: string | null): boolean {
      clipboardMirror = text ?? '';
      if (host.inputBridge) {
        host.inputBridge.setClipboardText(clipboardMirror);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(clipboardMirror).catch(() => {});
      }
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_openURL(_lib: unknown, url: string | null): boolean {
      if (!url) return false;
      if (host.inputBridge?.openUrl) {
        host.inputBridge.openUrl(url);
        return true;
      }
      if (/^file:/i.test(url)) {
        let p = '/files/.minecraft';
        try {
          p = decodeURIComponent(new URL(url).pathname || p);
        } catch {
          p = url.replace(/^file:\/+/i, '/');
        }
        host.onOpenFileManager?.(p);
        return true;
      }
      if (typeof window !== 'undefined' && typeof window.open === 'function' && /^https?:\/\//i.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_setCursor(_lib: unknown, systemCursorId: number): void {
      const idx = systemCursorId | 0;
      currentCursorCss =
        idx >= 0 && idx < SDL_SYSTEM_CURSOR_TO_CSS.length
          ? SDL_SYSTEM_CURSOR_TO_CSS[idx]
          : 'default';
      applyCursorStyle();
    },

    Java_org_lwjgl_sdl_SdlBridge_setCursorVisible(_lib: unknown, visible: boolean | number): void {
      cursorVisible = Boolean(visible);
      applyCursorStyle();
    },

    Java_org_lwjgl_sdl_SdlBridge_pollVfsRequest(
      _lib: unknown,
      outMeta: Int32Array | null,
    ): boolean {
      if (pendingVfsQueue.length === 0) return false;
      const op = pendingVfsQueue.shift()!;
      inflightVfsOps.set(op.id, op);
      activeVfsPath = op.path;
      activeVfsWriteBytes = op.bytes ?? null;
      if (outMeta && outMeta.length >= 2) {
        outMeta[0] = op.id;
        outMeta[1] = op.opCode;
      }
      return true;
    },

    Java_org_lwjgl_sdl_SdlBridge_getVfsRequestPath(_lib: unknown): string {
      return activeVfsPath;
    },

    Java_org_lwjgl_sdl_SdlBridge_takeVfsRequestBytes(_lib: unknown): Int8Array | null {
      const b = activeVfsWriteBytes;
      activeVfsWriteBytes = null;
      return b;
    },

    Java_org_lwjgl_sdl_SdlBridge_completeVfsRequest(
      _lib: unknown,
      id: number,
      ok: boolean | number,
      text: string | null,
      data: Int8Array | null,
    ): void {
      const op = inflightVfsOps.get(id | 0);
      if (!op) return;
      inflightVfsOps.delete(id | 0);
      if (Boolean(ok)) {
        const u8 = data ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : null;
        op.resolve({ text: text ?? '', data: u8 });
      } else {
        op.reject(new Error(text || 'VFS operation failed'));
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_narratorAvailable(_lib: unknown): boolean {
      if (host.inputBridge) {
        return Boolean(host.inputBridge.getMetrics().speechAvailable);
      }
      return (
        typeof window !== 'undefined' &&
        typeof window.speechSynthesis !== 'undefined' &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      );
    },

    Java_org_lwjgl_sdl_SdlBridge_narratorSay(
      _lib: unknown,
      msg: string | null,
      interrupt: boolean | number,
      volume: number,
    ): void {
      if (!msg) return;
      const clampedVol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
      const doInterrupt = Boolean(interrupt);
      if (host.inputBridge) {
        host.inputBridge.narratorSay(msg, doInterrupt, clampedVol);
      } else if (
        typeof window !== 'undefined' &&
        typeof window.speechSynthesis !== 'undefined' &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      ) {
        try {
          if (doInterrupt) {
            window.speechSynthesis.cancel();
          }
          const utter = new SpeechSynthesisUtterance(msg);
          utter.volume = clampedVol;
          window.speechSynthesis.speak(utter);
        } catch {
          // Ignore browser autoplay/speech errors.
        }
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_narratorClear(_lib: unknown): void {
      if (host.inputBridge) {
        host.inputBridge.narratorClear();
      } else if (typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined') {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore speech errors.
        }
      }
    },

    Java_org_lwjgl_sdl_SdlBridge_getError(_lib: unknown): string {
      return lastError;
    },
  };
}
