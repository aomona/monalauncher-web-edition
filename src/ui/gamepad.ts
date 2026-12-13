import type { WorkerInputEvent } from '../natives/contracts';

export interface GamepadControllerHandle {
  dispose: () => void;
}

const STICK_MOVE_DEADZONE = 0.24;
const STICK_LOOK_DEADZONE = 0.14;
const TRIGGER_THRESHOLD = 0.35;
const LOOK_SPEED_LOCKED = 950;   // px/sec at full right-stick deflection
const LOOK_SPEED_CURSOR = 680;   // px/sec for menu cursor movement

interface KeyButtonBinding {
  buttonIndex: number;
  code: string;
  key: string;
}

const KEY_BUTTON_BINDINGS: readonly KeyButtonBinding[] = [
  { buttonIndex: 0, code: 'Space', key: ' ' },             // A / Cross: Jump
  { buttonIndex: 1, code: 'ShiftLeft', key: 'Shift' },     // B / Circle: Sneak
  { buttonIndex: 2, code: 'KeyQ', key: 'q' },              // X / Square: Drop item
  { buttonIndex: 3, code: 'KeyE', key: 'e' },              // Y / Triangle: Inventory
  { buttonIndex: 8, code: 'F5', key: 'F5' },               // Back / Share: Camera view
  { buttonIndex: 9, code: 'Escape', key: 'Escape' },       // Start / Options: Pause
  { buttonIndex: 10, code: 'ControlLeft', key: 'Control' },// L3: Sprint
  { buttonIndex: 11, code: 'ShiftLeft', key: 'Shift' },    // R3: Sneak
  { buttonIndex: 12, code: 'ArrowUp', key: 'ArrowUp' },
  { buttonIndex: 13, code: 'ArrowDown', key: 'ArrowDown' },
  { buttonIndex: 14, code: 'ArrowLeft', key: 'ArrowLeft' },
  { buttonIndex: 15, code: 'ArrowRight', key: 'ArrowRight' },
];

function applyCurve(raw: number, deadzone: number): number {
  const mag = Math.abs(raw);
  if (mag <= deadzone) return 0;
  const norm = (mag - deadzone) / (1 - deadzone);
  return Math.sign(raw) * norm * norm;
}

/**
 * Poll connected standard Gamepads via the Web Gamepad API and emit synthetic
 * keyboard / mouse / wheel `WorkerInputEvent`s into Minecraft's input pipeline.
 * Runs zero timers/rAF loops when no gamepad is connected.
 */
export function attachGamepadController(
  canvas: HTMLCanvasElement,
  emitInput: (event: WorkerInputEvent) => void,
  onConnectionChange?: (connected: boolean, name?: string) => void,
  isRelativeMode?: () => boolean,
): GamepadControllerHandle {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return { dispose() {} };
  }

  let disposed = false;
  let rafId = 0;
  let lastTs = 0;
  let activePadName: string | null = null;

  // Virtual cursor coordinates (client space) when navigating menus with right stick
  let virtualCursorX = 0;
  let virtualCursorY = 0;
  let cursorInitialized = false;

  const heldKeys = new Set<string>();
  let heldLeftMouse = false;
  let heldRightMouse = false;
  let prevLb = false;
  let prevRb = false;

  const readRect = () => {
    const r = canvas.getBoundingClientRect();
    return {
      rectLeft: r.left,
      rectTop: r.top,
      rectWidth: r.width,
      rectHeight: r.height,
    };
  };

  const ensureCursorInit = (): void => {
    if (cursorInitialized) return;
    const r = canvas.getBoundingClientRect();
    virtualCursorX = r.left + r.width * 0.5;
    virtualCursorY = r.top + r.height * 0.5;
    cursorInitialized = true;
  };

  const setVirtualKey = (code: string, key: string, down: boolean): void => {
    const currentlyDown = heldKeys.has(code);
    if (down === currentlyDown) return;
    if (down) {
      heldKeys.add(code);
    } else {
      heldKeys.delete(code);
    }
    emitInput({
      kind: 'key',
      down,
      code,
      key,
      repeat: false,
      shiftKey: heldKeys.has('ShiftLeft'),
      ctrlKey: heldKeys.has('ControlLeft'),
      altKey: false,
      metaKey: false,
      isComposing: false,
    });
  };

  const isLookMode = (): boolean =>
    (typeof document !== 'undefined' && document.pointerLockElement === canvas) ||
    Boolean(isRelativeMode?.());

  const setVirtualMouseButton = (button: number, down: boolean): void => {
    const isLeft = button === 0;
    const prev = isLeft ? heldLeftMouse : heldRightMouse;
    if (down === prev) return;
    if (isLeft) heldLeftMouse = down;
    else heldRightMouse = down;
    ensureCursorInit();
    emitInput({
      kind: 'mousebutton',
      down,
      button,
      clientX: virtualCursorX,
      clientY: virtualCursorY,
      isTargetCanvas: true,
      relative: isLookMode(),
      ...readRect(),
    });
  };

  const releaseAll = (): void => {
    for (const code of Array.from(heldKeys)) {
      const binding = KEY_BUTTON_BINDINGS.find((b) => b.code === code);
      setVirtualKey(code, binding?.key ?? code, false);
    }
    setVirtualMouseButton(0, false);
    setVirtualMouseButton(2, false);
    prevLb = false;
    prevRb = false;
  };

  const findActiveGamepad = (): Gamepad | null => {
    const pads = navigator.getGamepads();
    if (!pads) return null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) return p;
    }
    return null;
  };

  const stopLoop = (): void => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
    releaseAll();
    if (activePadName !== null) {
      activePadName = null;
      onConnectionChange?.(false);
    }
  };

  const pollFrame = (ts: number): void => {
    if (disposed) return;
    const pad = findActiveGamepad();
    if (!pad) {
      stopLoop();
      return;
    }
    if (activePadName !== pad.id) {
      activePadName = pad.id;
      onConnectionChange?.(true, pad.id);
    }

    const dt = lastTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 1 / 60;
    lastTs = ts;

    // 1. Left stick -> WASD
    const lx = pad.axes[0] ?? 0;
    const ly = pad.axes[1] ?? 0;
    setVirtualKey('KeyW', 'w', ly < -STICK_MOVE_DEADZONE);
    setVirtualKey('KeyS', 's', ly > STICK_MOVE_DEADZONE);
    setVirtualKey('KeyA', 'a', lx < -STICK_MOVE_DEADZONE);
    setVirtualKey('KeyD', 'd', lx > STICK_MOVE_DEADZONE);

    // 2. Right stick -> Look (locked) or virtual menu cursor (unlocked)
    const rx = applyCurve(pad.axes[2] ?? 0, STICK_LOOK_DEADZONE);
    const ry = applyCurve(pad.axes[3] ?? 0, STICK_LOOK_DEADZONE);
    if (rx !== 0 || ry !== 0) {
      const locked = isLookMode();
      const rect = readRect();
      if (locked) {
        emitInput({
          kind: 'mousemove',
          clientX: rect.rectLeft + rect.rectWidth * 0.5,
          clientY: rect.rectTop + rect.rectHeight * 0.5,
          movementX: rx * LOOK_SPEED_LOCKED * dt,
          movementY: ry * LOOK_SPEED_LOCKED * dt,
          relative: true,
          ...rect,
        });
      } else {
        ensureCursorInit();
        const dx = rx * LOOK_SPEED_CURSOR * dt;
        const dy = ry * LOOK_SPEED_CURSOR * dt;
        virtualCursorX = Math.max(rect.rectLeft, Math.min(rect.rectLeft + rect.rectWidth, virtualCursorX + dx));
        virtualCursorY = Math.max(rect.rectTop, Math.min(rect.rectTop + rect.rectHeight, virtualCursorY + dy));
        emitInput({
          kind: 'mousemove',
          clientX: virtualCursorX,
          clientY: virtualCursorY,
          movementX: dx,
          movementY: dy,
          ...rect,
        });
      }
    }

    // 3. Key-mapped buttons (combine buttons that map to the same key, e.g. B + R3 -> ShiftLeft)
    const desiredKeys = new Map<string, { key: string; down: boolean }>();
    for (const b of KEY_BUTTON_BINDINGS) {
      const pressed = Boolean(pad.buttons[b.buttonIndex]?.pressed);
      const prev = desiredKeys.get(b.code);
      desiredKeys.set(b.code, { key: b.key, down: Boolean(prev?.down) || pressed });
    }
    for (const [code, info] of desiredKeys.entries()) {
      setVirtualKey(code, info.key, info.down);
    }

    // 4. Triggers: RT (7) = Left Click, LT (6) = Right Click
    const lt = pad.buttons[6];
    const rt = pad.buttons[7];
    const ltDown = Boolean(lt && (lt.pressed || lt.value > TRIGGER_THRESHOLD));
    const rtDown = Boolean(rt && (rt.pressed || rt.value > TRIGGER_THRESHOLD));
    setVirtualMouseButton(0, rtDown);
    setVirtualMouseButton(2, ltDown);

    // 5. Bumpers: LB (4) / RB (5) -> Hotbar scroll
    const lbDown = Boolean(pad.buttons[4]?.pressed);
    const rbDown = Boolean(pad.buttons[5]?.pressed);
    if (lbDown && !prevLb) {
      emitInput({ kind: 'wheel', deltaX: 0, deltaY: 1, ...readRect() });
    }
    if (rbDown && !prevRb) {
      emitInput({ kind: 'wheel', deltaX: 0, deltaY: -1, ...readRect() });
    }
    prevLb = lbDown;
    prevRb = rbDown;

    rafId = requestAnimationFrame(pollFrame);
  };

  const ensureLoopStarted = (): void => {
    if (disposed || rafId) return;
    const pad = findActiveGamepad();
    if (!pad) return;
    if (activePadName !== pad.id) {
      activePadName = pad.id;
      onConnectionChange?.(true, pad.id);
    }
    rafId = requestAnimationFrame(pollFrame);
  };

  const onConnected = (): void => ensureLoopStarted();
  const onDisconnected = (): void => {
    if (!findActiveGamepad()) {
      stopLoop();
    }
  };

  window.addEventListener('gamepadconnected', onConnected);
  window.addEventListener('gamepaddisconnected', onDisconnected);
  ensureLoopStarted();

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('gamepadconnected', onConnected);
      window.removeEventListener('gamepaddisconnected', onDisconnected);
      stopLoop();
    },
  };
}
