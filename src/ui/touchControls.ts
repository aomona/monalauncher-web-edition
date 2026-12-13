import { L, onLocaleChange } from '../i18n';
import type { WorkerInputEvent } from '../natives/contracts';
import {
  icoChevronLeft,
  icoChevronRight,
  icoCornerDownLeft,
  icoDelete,
  icoKeyboard,
  icoMinimize,
  icoMoreHorizontal,
  icoX,
} from './icons';

export interface TouchControlsOptions {
  stageEl: HTMLElement;
  getCanvas: () => HTMLCanvasElement;
  onEnabledChange?: (enabled: boolean) => void;
  onExitFullscreen?: () => void;
}

export interface TouchControlsController {
  setInputEmitter: (emit: ((event: WorkerInputEvent) => void) | null) => void;
  setRelativeMouseMode: (enabled: boolean) => void;
  setTextInputActive: (active: boolean) => void;
  setFullscreenActive: (active: boolean) => void;
  setEnabled: (enabled: boolean, userInitiated?: boolean) => void;
  isEnabled: () => boolean;
  toggle: () => void;
  reset: () => void;
  dispose: () => void;
}

const SENSITIVITY_KEY = 'monalauncher.touch.sensitivity';
const OPACITY_KEY = 'monalauncher.touch.opacity';
const DEFAULT_SENSITIVITY = 1.6;
const DEFAULT_OPACITY = 0.78;
const STICK_DEADZONE = 0.22;
const STICK_AUTO_SPRINT_Y = -0.82;
const STICK_AUTO_SPRINT_MAX_X = 0.45;
const AIM_DRAG_THRESHOLD_PX = 4;
const SENTINEL = '\u200B';

export function isLikelyTouchEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      return true;
    }
  } catch {
    // Ignore unsupported media query
  }
  return (
    typeof navigator !== 'undefined' &&
    navigator.maxTouchPoints > 0 &&
    window.innerWidth <= 1024
  );
}

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(min, Math.min(max, n));
    }
  } catch {
    // Ignore storage restriction
  }
  return fallback;
}

function writeStoredNumber(key: string, val: number): void {
  try {
    window.localStorage.setItem(key, String(val));
  } catch {
    // Ignore storage restriction
  }
}

export function createTouchControls(options: TouchControlsOptions): TouchControlsController {
  const { stageEl, getCanvas } = options;

  let emitInput: ((event: WorkerInputEvent) => void) | null = null;
  let enabled = isLikelyTouchEnvironment();
  let userExplicitChoice: boolean | null = null;
  let relativeMouseMode = false;
  let textInputActive = false;
  let fullscreenActive = false;
  let disposed = false;

  let lookSensitivity = readStoredNumber(SENSITIVITY_KEY, DEFAULT_SENSITIVITY, 0.5, 3.5);
  let controlsOpacity = readStoredNumber(OPACITY_KEY, DEFAULT_OPACITY, 0.3, 1.0);

  // Virtual state
  const heldKeys = new Set<string>();
  const heldButtons = new Set<number>();
  let sneakToggled = false;
  let sprintToggled = false;
  let stickAutoSprint = false;
  let guiRightClickMode = false;
  let guiShiftMode = false;
  let moreMenuOpen = false;
  let kbBarOpen = false;
  let kbOpenedManually = false;

  // Build overlay DOM inside stageEl so it remains visible in fullscreen
  const root = document.createElement('div');
  root.className = 'mw-touch-root';
  root.setAttribute('aria-label', 'Touch Controls');
  root.innerHTML = `
    <!-- Floating Mobile IME / Keyboard Bar (docked at top, never obscured by soft keyboard) -->
    <div id="mw-touch-kb-bar" class="mw-touch-kb-bar is-hidden" role="region" aria-label="Virtual Keyboard Input">
      <input
        id="mw-touch-kb-input"
        class="mw-touch-kb-input"
        type="text"
        data-mw-virtual-keyboard="1"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="send"
      />
      <button id="mw-touch-kb-tab" type="button" class="mw-touch-kb-btn" title="Tab">Tab</button>
      <button id="mw-touch-kb-bs" type="button" class="mw-touch-kb-btn" aria-label="Backspace">${icoDelete(15)}</button>
      <button id="mw-touch-kb-enter" type="button" class="mw-touch-kb-btn is-primary" aria-label="Enter">${icoCornerDownLeft(15)}</button>
      <button id="mw-touch-kb-close" type="button" class="mw-touch-kb-btn" aria-label="Close">${icoX(15)}</button>
    </div>

    <!-- Top-center compact floating toolbar (adapts between 3D gameplay and GUI mode) -->
    <div id="mw-touch-topbar" class="mw-touch-topbar">
      <button type="button" class="mw-touch-pill" data-hold-key="Escape" data-key-val="Escape">Esc</button>
      <button type="button" class="mw-touch-pill" data-mode="game" data-hold-key="KeyE" data-key-val="e" id="mw-touch-inv-btn"></button>
      <button type="button" class="mw-touch-pill" data-mode="game" id="mw-touch-chat-btn"></button>
      <button type="button" class="mw-touch-pill" data-mode="game" data-hold-key="F5" data-key-val="F5">F5</button>
      <button type="button" class="mw-touch-pill" data-mode="game" data-hold-key="KeyQ" data-key-val="q" id="mw-touch-drop-btn"></button>

      <button type="button" class="mw-touch-pill" data-mode="gui" id="mw-touch-gui-click-btn"></button>
      <button type="button" class="mw-touch-pill" data-mode="gui" id="mw-touch-gui-shift-btn">Shift</button>

      <button type="button" class="mw-touch-pill mw-touch-pill-icon" id="mw-touch-kb-toggle" aria-label="Keyboard">${icoKeyboard(14)}</button>
      <button type="button" class="mw-touch-pill mw-touch-pill-icon" id="mw-touch-more-btn" aria-label="More">${icoMoreHorizontal(14)}</button>
      <button type="button" class="mw-touch-pill mw-touch-pill-icon is-hidden" id="mw-touch-fs-exit-btn" aria-label="Exit Fullscreen">${icoMinimize(14)}</button>
    </div>

    <!-- Compact Extra Drawer (Hotbar 1-9, F, F3, Tab, Sensitivity, Opacity) -->
    <div id="mw-touch-more-panel" class="mw-touch-more-panel is-hidden">
      <div class="mw-touch-more-keys">
        <button type="button" class="mw-touch-pill" data-hold-key="KeyF" data-key-val="f" id="mw-touch-offhand-btn"></button>
        <button type="button" class="mw-touch-pill" data-hold-key="F3" data-key-val="F3">F3</button>
        <button type="button" class="mw-touch-pill" data-hold-key="Tab" data-key-val="Tab">Tab</button>
        <button type="button" class="mw-touch-pill" data-hold-key="KeyE" data-key-val="e">E</button>
      </div>
      <div class="mw-touch-hotbar-grid" id="mw-touch-hotbar-grid">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9]
          .map(
            (n) =>
              `<button type="button" class="mw-touch-slot-btn" data-hold-key="Digit${n}" data-key-val="${n}">${n}</button>`,
          )
          .join('')}
      </div>
      <label class="mw-touch-slider-row">
        <span id="mw-touch-sens-label"></span>
        <input id="mw-touch-sens-slider" type="range" min="0.5" max="3.5" step="0.1" />
        <span id="mw-touch-sens-val" class="ml-mono ml-tabular"></span>
      </label>
      <label class="mw-touch-slider-row">
        <span id="mw-touch-opacity-label"></span>
        <input id="mw-touch-opacity-slider" type="range" min="0.3" max="1" step="0.05" />
        <span id="mw-touch-opacity-val" class="ml-mono ml-tabular"></span>
      </label>
    </div>

    <!-- Bottom-left Virtual Movement Stick (3D Gameplay Mode only) -->
    <div id="mw-touch-left-zone" class="mw-touch-left-zone" data-mode="game">
      <button type="button" id="mw-touch-sprint-btn" class="mw-touch-sub-pill"></button>
      <div id="mw-touch-stick-base" class="mw-touch-stick-base">
        <div class="mw-touch-stick-ring">
          <span class="mw-touch-stick-sprint-mark" aria-hidden="true"></span>
          <div id="mw-touch-stick-knob" class="mw-touch-stick-knob"></div>
        </div>
      </div>
    </div>

    <!-- Bottom-right Action Cluster (3D Gameplay Mode only) -->
    <div id="mw-touch-right-zone" class="mw-touch-right-zone" data-mode="game">
      <div class="mw-touch-hotbar-arrows">
        <button type="button" id="mw-touch-hb-prev" class="mw-touch-mini-circle" aria-label="Previous Hotbar Slot">${icoChevronLeft(15)}</button>
        <button type="button" id="mw-touch-hb-next" class="mw-touch-mini-circle" aria-label="Next Hotbar Slot">${icoChevronRight(15)}</button>
      </div>
      <div class="mw-touch-action-grid">
        <button type="button" id="mw-touch-attack-btn" class="mw-touch-action-btn is-attack"></button>
        <button type="button" id="mw-touch-use-btn" class="mw-touch-action-btn is-use"></button>
        <button type="button" id="mw-touch-sneak-btn" class="mw-touch-action-btn is-sneak"></button>
        <button type="button" id="mw-touch-jump-btn" class="mw-touch-action-btn is-jump"></button>
      </div>
    </div>
  `;
  stageEl.appendChild(root);

  const kbBar = root.querySelector<HTMLElement>('#mw-touch-kb-bar')!;
  const kbInput = root.querySelector<HTMLInputElement>('#mw-touch-kb-input')!;
  const kbTabBtn = root.querySelector<HTMLButtonElement>('#mw-touch-kb-tab')!;
  const kbBsBtn = root.querySelector<HTMLButtonElement>('#mw-touch-kb-bs')!;
  const kbEnterBtn = root.querySelector<HTMLButtonElement>('#mw-touch-kb-enter')!;
  const kbCloseBtn = root.querySelector<HTMLButtonElement>('#mw-touch-kb-close')!;

  const invBtn = root.querySelector<HTMLButtonElement>('#mw-touch-inv-btn')!;
  const chatBtn = root.querySelector<HTMLButtonElement>('#mw-touch-chat-btn')!;
  const dropBtn = root.querySelector<HTMLButtonElement>('#mw-touch-drop-btn')!;
  const offhandBtn = root.querySelector<HTMLButtonElement>('#mw-touch-offhand-btn')!;
  const guiClickBtn = root.querySelector<HTMLButtonElement>('#mw-touch-gui-click-btn')!;
  const guiShiftBtn = root.querySelector<HTMLButtonElement>('#mw-touch-gui-shift-btn')!;
  const kbToggleBtn = root.querySelector<HTMLButtonElement>('#mw-touch-kb-toggle')!;
  const moreBtn = root.querySelector<HTMLButtonElement>('#mw-touch-more-btn')!;
  const fsExitBtn = root.querySelector<HTMLButtonElement>('#mw-touch-fs-exit-btn')!;
  const morePanel = root.querySelector<HTMLElement>('#mw-touch-more-panel')!;

  const sensLabel = root.querySelector<HTMLElement>('#mw-touch-sens-label')!;
  const sensSlider = root.querySelector<HTMLInputElement>('#mw-touch-sens-slider')!;
  const sensVal = root.querySelector<HTMLElement>('#mw-touch-sens-val')!;
  const opacityLabel = root.querySelector<HTMLElement>('#mw-touch-opacity-label')!;
  const opacitySlider = root.querySelector<HTMLInputElement>('#mw-touch-opacity-slider')!;
  const opacityVal = root.querySelector<HTMLElement>('#mw-touch-opacity-val')!;

  const sprintBtn = root.querySelector<HTMLButtonElement>('#mw-touch-sprint-btn')!;
  const stickBase = root.querySelector<HTMLElement>('#mw-touch-stick-base')!;
  const stickKnob = root.querySelector<HTMLElement>('#mw-touch-stick-knob')!;

  const hbPrevBtn = root.querySelector<HTMLButtonElement>('#mw-touch-hb-prev')!;
  const hbNextBtn = root.querySelector<HTMLButtonElement>('#mw-touch-hb-next')!;
  const attackBtn = root.querySelector<HTMLButtonElement>('#mw-touch-attack-btn')!;
  const useBtn = root.querySelector<HTMLButtonElement>('#mw-touch-use-btn')!;
  const sneakBtn = root.querySelector<HTMLButtonElement>('#mw-touch-sneak-btn')!;
  const jumpBtn = root.querySelector<HTMLButtonElement>('#mw-touch-jump-btn')!;

  const readCanvasRect = () => {
    const r = getCanvas().getBoundingClientRect();
    return {
      rectLeft: r.left,
      rectTop: r.top,
      rectWidth: r.width,
      rectHeight: r.height,
    };
  };

  const setKey = (code: string, key: string, down: boolean): void => {
    const currentlyDown = heldKeys.has(code);
    if (down === currentlyDown) return;
    if (down) {
      heldKeys.add(code);
    } else {
      heldKeys.delete(code);
    }
    emitInput?.({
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

  const pulseKey = (code: string, key: string): void => {
    emitInput?.({
      kind: 'key',
      down: true,
      code,
      key,
      repeat: false,
      shiftKey: heldKeys.has('ShiftLeft'),
      ctrlKey: heldKeys.has('ControlLeft'),
      altKey: false,
      metaKey: false,
      isComposing: false,
    });
    emitInput?.({
      kind: 'key',
      down: false,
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

  const setRelativeMouseButton = (button: number, down: boolean): void => {
    const currentlyDown = heldButtons.has(button);
    if (down === currentlyDown) return;
    if (down) {
      heldButtons.add(button);
    } else {
      heldButtons.delete(button);
    }
    const rect = readCanvasRect();
    emitInput?.({
      kind: 'mousebutton',
      down,
      button,
      clientX: rect.rectLeft + rect.rectWidth * 0.5,
      clientY: rect.rectTop + rect.rectHeight * 0.5,
      isTargetCanvas: true,
      relative: true,
      ...rect,
    });
  };

  const emitRelativeLook = (dx: number, dy: number): void => {
    if (!relativeMouseMode || (dx === 0 && dy === 0)) return;
    const rect = readCanvasRect();
    emitInput?.({
      kind: 'mousemove',
      clientX: rect.rectLeft + rect.rectWidth * 0.5,
      clientY: rect.rectTop + rect.rectHeight * 0.5,
      movementX: dx * lookSensitivity,
      movementY: dy * lookSensitivity,
      relative: true,
      ...rect,
    });
  };

  const syncSprintKey = (): void => {
    const wantSprint = relativeMouseMode && (sprintToggled || stickAutoSprint);
    setKey('ControlLeft', 'Control', wantSprint);
    sprintBtn.classList.toggle('is-active', sprintToggled);
    stickBase.classList.toggle('is-sprinting', stickAutoSprint);
  };

  const syncShiftKey = (): void => {
    const wantShift = relativeMouseMode ? sneakToggled : guiShiftMode;
    setKey('ShiftLeft', 'Shift', wantShift);
    sneakBtn.classList.toggle('is-active', sneakToggled);
    guiShiftBtn.classList.toggle('is-active', guiShiftMode);
  };

  const releaseTransientInputs = (): void => {
    for (const code of Array.from(heldKeys)) {
      setKey(code, code, false);
    }
    for (const btn of Array.from(heldButtons)) {
      setRelativeMouseButton(btn, false);
    }
    stickAutoSprint = false;
    stickPointerId = null;
    stickKnob.style.transform = 'translate3d(0px, 0px, 0)';
    stickBase.classList.remove('is-active', 'is-sprinting');
    attackPointerId = null;
    usePointerId = null;
    jumpPointerId = null;
    attackBtn.classList.remove('is-pressed');
    useBtn.classList.remove('is-pressed');
    jumpBtn.classList.remove('is-pressed');
    activeLookTouchId = null;
    if (guiTapTouchId !== null) {
      const rect = readCanvasRect();
      emitInput?.({
        kind: 'mousebutton',
        down: false,
        button: guiTapButton,
        clientX: guiTapLastX,
        clientY: guiTapLastY,
        isTargetCanvas: true,
        ...rect,
      });
      guiTapTouchId = null;
    }
    scrollTouchIds = null;
  };

  const applyOpacity = (): void => {
    root.style.setProperty('--mw-touch-opacity', String(controlsOpacity));
    opacitySlider.value = String(controlsOpacity);
    opacityVal.textContent = `${Math.round(controlsOpacity * 100)}%`;
  };

  const applySensitivity = (): void => {
    sensSlider.value = String(lookSensitivity);
    sensVal.textContent = `${lookSensitivity.toFixed(1)}x`;
  };

  const syncGuiClickLabel = (): void => {
    guiClickBtn.textContent = guiRightClickMode
      ? L('右クリック', 'RMB')
      : L('左クリック', 'LMB');
    guiClickBtn.classList.toggle('is-active', guiRightClickMode);
  };

  const applyLocale = (): void => {
    invBtn.textContent = L('持ち物', 'Inv');
    chatBtn.textContent = L('チャット', 'Chat');
    dropBtn.textContent = L('捨てる', 'Drop');
    offhandBtn.textContent = L('オフハンド (F)', 'Offhand (F)');
    sprintBtn.textContent = L('ダッシュ', 'Sprint');
    attackBtn.textContent = L('攻撃 / 掘る', 'Mine');
    useBtn.textContent = L('使う / 置く', 'Use');
    sneakBtn.textContent = L('スニーク', 'Sneak');
    jumpBtn.textContent = L('ジャンプ', 'Jump');
    sensLabel.textContent = L('視点感度', 'Look Sensitivity');
    opacityLabel.textContent = L('ボタン透過', 'Opacity');
    kbInput.placeholder = L('ここに入力して送信...', 'Type text here...');
    kbToggleBtn.title = L('キーボード表示', 'Toggle Keyboard');
    moreBtn.title = L('その他・設定', 'More & Settings');
    fsExitBtn.title = L('全画面を解除', 'Exit Fullscreen');
    syncGuiClickLabel();
  };

  const syncVisibility = (): void => {
    const active = enabled && emitInput !== null;
    root.classList.toggle('is-visible', active);
    root.classList.toggle('is-game-mode', relativeMouseMode);
    root.classList.toggle('is-gui-mode', !relativeMouseMode);
    stageEl.classList.toggle('is-touch-active', active);
    fsExitBtn.classList.toggle('is-hidden', !fullscreenActive);
    morePanel.classList.toggle('is-hidden', !active || !moreMenuOpen);
    moreBtn.classList.toggle('is-active', moreMenuOpen);
    kbBar.classList.toggle('is-hidden', !active || !kbBarOpen);
    kbToggleBtn.classList.toggle('is-active', kbBarOpen);
  };

  const resetKbInputSentinel = (): void => {
    kbInput.value = SENTINEL;
    try {
      kbInput.setSelectionRange(1, 1);
    } catch {
      // Ignore selection errors when not focused
    }
  };

  const openKeyboardBar = (focusNow: boolean, manual: boolean): void => {
    kbBarOpen = true;
    if (manual) kbOpenedManually = true;
    resetKbInputSentinel();
    syncVisibility();
    if (focusNow) {
      try {
        kbInput.focus({ preventScroll: true });
        kbInput.setSelectionRange(1, 1);
      } catch {
        // Ignore focus errors
      }
    }
  };

  const closeKeyboardBar = (): void => {
    kbBarOpen = false;
    kbOpenedManually = false;
    kbInput.blur();
    kbInput.value = '';
    syncVisibility();
  };

  // --- Virtual Keyboard / IME Input Handling ---
  let kbComposing = false;
  let skipNextEmptyInput = false;

  kbInput.addEventListener('compositionstart', (e) => {
    e.stopPropagation();
    kbComposing = true;
    skipNextEmptyInput = false;
  });

  kbInput.addEventListener('compositionupdate', (e) => {
    e.stopPropagation();
  });

  kbInput.addEventListener('compositionend', (e) => {
    e.stopPropagation();
    kbComposing = false;
    skipNextEmptyInput = false;
    const text = e.data || kbInput.value.replaceAll(SENTINEL, '');
    if (text) {
      emitInput?.({ kind: 'textinput', text });
    }
    resetKbInputSentinel();
  });

  kbInput.addEventListener('beforeinput', (e) => {
    if (kbComposing) return;
    if (e.inputType === 'deleteContentBackward') {
      e.preventDefault();
      skipNextEmptyInput = true;
      pulseKey('Backspace', 'Backspace');
      resetKbInputSentinel();
    } else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
      e.preventDefault();
      skipNextEmptyInput = false;
      pulseKey('Enter', 'Enter');
      closeKeyboardBar();
    }
  });

  kbInput.addEventListener('input', () => {
    if (kbComposing) return;
    const val = kbInput.value;
    if (val.length === 0) {
      if (skipNextEmptyInput) {
        skipNextEmptyInput = false;
        resetKbInputSentinel();
        return;
      }
      // Sentinel was deleted via Android soft keyboard Backspace
      pulseKey('Backspace', 'Backspace');
      resetKbInputSentinel();
      return;
    }
    skipNextEmptyInput = false;
    const clean = val.replaceAll(SENTINEL, '');
    if (clean.length > 0) {
      emitInput?.({ kind: 'textinput', text: clean });
    }
    resetKbInputSentinel();
  });

  kbInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (kbComposing || e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      pulseKey('Enter', 'Enter');
      closeKeyboardBar();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      pulseKey('Backspace', 'Backspace');
      resetKbInputSentinel();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      pulseKey('Escape', 'Escape');
      closeKeyboardBar();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      pulseKey('Tab', 'Tab');
    }
  });

  kbInput.addEventListener('keyup', (e) => {
    e.stopPropagation();
  });

  kbTabBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pulseKey('Tab', 'Tab');
  });
  kbBsBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pulseKey('Backspace', 'Backspace');
  });
  kbEnterBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pulseKey('Enter', 'Enter');
    closeKeyboardBar();
  });
  kbCloseBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    closeKeyboardBar();
  });

  // --- Topbar & Extra Drawer Buttons ---
  for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-hold-key]')) {
    const code = btn.dataset.holdKey!;
    const keyVal = btn.dataset.keyVal || code;
    let activePtr: number | null = null;

    btn.addEventListener('pointerdown', (e) => {
      if (activePtr !== null) return;
      e.preventDefault();
      e.stopPropagation();
      activePtr = e.pointerId;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure
      }
      btn.classList.add('is-pressed');
      setKey(code, keyVal, true);
    });

    const endHold = (e: PointerEvent) => {
      if (activePtr !== e.pointerId) return;
      activePtr = null;
      btn.classList.remove('is-pressed');
      setKey(code, keyVal, false);
    };
    btn.addEventListener('pointerup', endHold);
    btn.addEventListener('pointercancel', endHold);
  }

  chatBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    chatBtn.classList.add('is-pressed');
    pulseKey('KeyT', 't');
    // Focus keyboard inside user gesture so Android/iOS soft keyboard pops up reliably
    openKeyboardBar(true, true);
  });
  chatBtn.addEventListener('pointerup', () => chatBtn.classList.remove('is-pressed'));
  chatBtn.addEventListener('pointercancel', () => chatBtn.classList.remove('is-pressed'));

  guiClickBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    guiRightClickMode = !guiRightClickMode;
    syncGuiClickLabel();
  });

  guiShiftBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    guiShiftMode = !guiShiftMode;
    syncShiftKey();
  });

  kbToggleBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (kbBarOpen) {
      closeKeyboardBar();
    } else {
      openKeyboardBar(true, true);
    }
  });

  moreBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    moreMenuOpen = !moreMenuOpen;
    syncVisibility();
  });

  fsExitBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    options.onExitFullscreen?.();
  });

  sensSlider.addEventListener('input', () => {
    lookSensitivity = Math.max(0.5, Math.min(3.5, Number(sensSlider.value) || DEFAULT_SENSITIVITY));
    writeStoredNumber(SENSITIVITY_KEY, lookSensitivity);
    applySensitivity();
  });

  opacitySlider.addEventListener('input', () => {
    controlsOpacity = Math.max(0.3, Math.min(1.0, Number(opacitySlider.value) || DEFAULT_OPACITY));
    writeStoredNumber(OPACITY_KEY, controlsOpacity);
    applyOpacity();
  });

  // --- Left Virtual Movement Joystick ---
  let stickPointerId: number | null = null;
  let stickCenterX = 0;
  let stickCenterY = 0;
  let stickMaxRadius = 42;

  const updateStickFromPoint = (clientX: number, clientY: number): void => {
    const rawDx = clientX - stickCenterX;
    const rawDy = clientY - stickCenterY;
    const dist = Math.hypot(rawDx, rawDy);
    const clampedDist = Math.min(stickMaxRadius, dist);
    const angle = dist > 0 ? Math.atan2(rawDy, rawDx) : 0;
    const knobX = Math.cos(angle) * clampedDist;
    const knobY = Math.sin(angle) * clampedDist;
    stickKnob.style.transform = `translate3d(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px, 0)`;

    const nx = stickMaxRadius > 0 ? knobX / stickMaxRadius : 0;
    const ny = stickMaxRadius > 0 ? knobY / stickMaxRadius : 0;

    setKey('KeyW', 'w', ny < -STICK_DEADZONE);
    setKey('KeyS', 's', ny > STICK_DEADZONE);
    setKey('KeyA', 'a', nx < -STICK_DEADZONE);
    setKey('KeyD', 'd', nx > STICK_DEADZONE);

    const nextAutoSprint = ny < STICK_AUTO_SPRINT_Y && Math.abs(nx) < STICK_AUTO_SPRINT_MAX_X;
    if (nextAutoSprint !== stickAutoSprint) {
      stickAutoSprint = nextAutoSprint;
      syncSprintKey();
    }
  };

  stickBase.addEventListener('pointerdown', (e) => {
    if (stickPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    stickPointerId = e.pointerId;
    try {
      stickBase.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure
    }
    const r = stickBase.getBoundingClientRect();
    stickCenterX = r.left + r.width * 0.5;
    stickCenterY = r.top + r.height * 0.5;
    stickMaxRadius = Math.max(28, r.width * 0.36);
    stickBase.classList.add('is-active');
    updateStickFromPoint(e.clientX, e.clientY);
  });

  stickBase.addEventListener('pointermove', (e) => {
    if (stickPointerId !== e.pointerId) return;
    e.preventDefault();
    updateStickFromPoint(e.clientX, e.clientY);
  });

  const endStick = (e: PointerEvent): void => {
    if (stickPointerId !== e.pointerId) return;
    stickPointerId = null;
    stickKnob.style.transform = 'translate3d(0px, 0px, 0)';
    stickBase.classList.remove('is-active', 'is-sprinting');
    setKey('KeyW', 'w', false);
    setKey('KeyS', 's', false);
    setKey('KeyA', 'a', false);
    setKey('KeyD', 'd', false);
    stickAutoSprint = false;
    syncSprintKey();
  };
  stickBase.addEventListener('pointerup', endStick);
  stickBase.addEventListener('pointercancel', endStick);

  sprintBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    sprintToggled = !sprintToggled;
    syncSprintKey();
  });

  // --- Right Action Cluster (with Drag-to-Aim on Mine & Use buttons!) ---
  let attackPointerId: number | null = null;
  let attackStartX = 0;
  let attackStartY = 0;
  let attackLastX = 0;
  let attackLastY = 0;
  let attackDraggingAim = false;

  attackBtn.addEventListener('pointerdown', (e) => {
    if (attackPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    attackPointerId = e.pointerId;
    attackStartX = e.clientX;
    attackStartY = e.clientY;
    attackLastX = e.clientX;
    attackLastY = e.clientY;
    attackDraggingAim = false;
    try {
      attackBtn.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure
    }
    attackBtn.classList.add('is-pressed');
    setRelativeMouseButton(0, true);
  });

  attackBtn.addEventListener('pointermove', (e) => {
    if (attackPointerId !== e.pointerId) return;
    e.preventDefault();
    if (!attackDraggingAim) {
      if (Math.hypot(e.clientX - attackStartX, e.clientY - attackStartY) >= AIM_DRAG_THRESHOLD_PX) {
        attackDraggingAim = true;
        attackLastX = e.clientX;
        attackLastY = e.clientY;
      }
      return;
    }
    const dx = e.clientX - attackLastX;
    const dy = e.clientY - attackLastY;
    attackLastX = e.clientX;
    attackLastY = e.clientY;
    emitRelativeLook(dx, dy);
  });

  const endAttack = (e: PointerEvent): void => {
    if (attackPointerId !== e.pointerId) return;
    attackPointerId = null;
    attackDraggingAim = false;
    attackBtn.classList.remove('is-pressed');
    setRelativeMouseButton(0, false);
  };
  attackBtn.addEventListener('pointerup', endAttack);
  attackBtn.addEventListener('pointercancel', endAttack);

  let usePointerId: number | null = null;
  let useStartX = 0;
  let useStartY = 0;
  let useLastX = 0;
  let useLastY = 0;
  let useDraggingAim = false;

  useBtn.addEventListener('pointerdown', (e) => {
    if (usePointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    usePointerId = e.pointerId;
    useStartX = e.clientX;
    useStartY = e.clientY;
    useLastX = e.clientX;
    useLastY = e.clientY;
    useDraggingAim = false;
    try {
      useBtn.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure
    }
    useBtn.classList.add('is-pressed');
    setRelativeMouseButton(2, true);
  });

  useBtn.addEventListener('pointermove', (e) => {
    if (usePointerId !== e.pointerId) return;
    e.preventDefault();
    if (!useDraggingAim) {
      if (Math.hypot(e.clientX - useStartX, e.clientY - useStartY) >= AIM_DRAG_THRESHOLD_PX) {
        useDraggingAim = true;
        useLastX = e.clientX;
        useLastY = e.clientY;
      }
      return;
    }
    const dx = e.clientX - useLastX;
    const dy = e.clientY - useLastY;
    useLastX = e.clientX;
    useLastY = e.clientY;
    emitRelativeLook(dx, dy);
  });

  const endUse = (e: PointerEvent): void => {
    if (usePointerId !== e.pointerId) return;
    usePointerId = null;
    useDraggingAim = false;
    useBtn.classList.remove('is-pressed');
    setRelativeMouseButton(2, false);
  };
  useBtn.addEventListener('pointerup', endUse);
  useBtn.addEventListener('pointercancel', endUse);

  let jumpPointerId: number | null = null;
  jumpBtn.addEventListener('pointerdown', (e) => {
    if (jumpPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    jumpPointerId = e.pointerId;
    try {
      jumpBtn.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure
    }
    jumpBtn.classList.add('is-pressed');
    setKey('Space', ' ', true);
  });
  const endJump = (e: PointerEvent): void => {
    if (jumpPointerId !== e.pointerId) return;
    jumpPointerId = null;
    jumpBtn.classList.remove('is-pressed');
    setKey('Space', ' ', false);
  };
  jumpBtn.addEventListener('pointerup', endJump);
  jumpBtn.addEventListener('pointercancel', endJump);

  sneakBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    sneakToggled = !sneakToggled;
    syncShiftKey();
  });

  hbPrevBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    emitInput?.({ kind: 'wheel', deltaX: 0, deltaY: 1, ...readCanvasRect() });
  });
  hbNextBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    emitInput?.({ kind: 'wheel', deltaX: 0, deltaY: -1, ...readCanvasRect() });
  });

  // --- Direct Canvas Touch Handling (Camera Look in 3D mode, Direct Tap/Drag/2-Finger Scroll in GUI mode) ---
  let activeLookTouchId: number | null = null;
  let lookLastX = 0;
  let lookLastY = 0;

  let guiTapTouchId: number | null = null;
  let guiTapButton = 0;
  let guiTapLastX = 0;
  let guiTapLastY = 0;

  let scrollTouchIds: [number, number] | null = null;
  let scrollLastMidY = 0;

  const findTouchById = (list: TouchList, id: number): Touch | null => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === id) return list[i];
    }
    return null;
  };

  const onStageTouchStart = (e: TouchEvent): void => {
    const canvas = getCanvas();
    if (e.target !== canvas) return;

    // Auto-enable touch controls when a physical touch lands on the canvas unless explicitly turned off
    if (!enabled && userExplicitChoice === null) {
      enabled = true;
      syncVisibility();
      options.onEnabledChange?.(true);
    }
    if (!enabled || !emitInput) return;

    // Close extra drawer if user taps canvas
    if (moreMenuOpen) {
      moreMenuOpen = false;
      syncVisibility();
    }

    e.preventDefault();

    if (relativeMouseMode) {
      if (activeLookTouchId === null && e.changedTouches.length > 0) {
        const t = e.changedTouches[0];
        activeLookTouchId = t.identifier;
        lookLastX = t.clientX;
        lookLastY = t.clientY;
      }
      return;
    }

    // GUI / Menu Mode
    // Count touches currently on the canvas
    const canvasTouches: Touch[] = [];
    for (let i = 0; i < e.touches.length; i++) {
      if (e.touches[i].target === canvas) {
        canvasTouches.push(e.touches[i]);
      }
    }

    if (canvasTouches.length >= 2) {
      // Switch to 2-finger vertical scroll; cancel any single-finger click drag
      if (guiTapTouchId !== null) {
        const rect = readCanvasRect();
        emitInput({
          kind: 'mousebutton',
          down: false,
          button: guiTapButton,
          clientX: guiTapLastX,
          clientY: guiTapLastY,
          isTargetCanvas: true,
          ...rect,
        });
        guiTapTouchId = null;
      }
      scrollTouchIds = [canvasTouches[0].identifier, canvasTouches[1].identifier];
      scrollLastMidY = (canvasTouches[0].clientY + canvasTouches[1].clientY) * 0.5;
      return;
    }

    if (guiTapTouchId === null && e.changedTouches.length > 0) {
      const t = e.changedTouches[0];
      guiTapTouchId = t.identifier;
      guiTapButton = guiRightClickMode ? 2 : 0;
      guiTapLastX = t.clientX;
      guiTapLastY = t.clientY;
      const rect = readCanvasRect();
      emitInput({
        kind: 'mousemove',
        clientX: t.clientX,
        clientY: t.clientY,
        movementX: 0,
        movementY: 0,
        ...rect,
      });
      emitInput({
        kind: 'mousebutton',
        down: true,
        button: guiTapButton,
        clientX: t.clientX,
        clientY: t.clientY,
        isTargetCanvas: true,
        ...rect,
      });
    }
  };

  const onStageTouchMove = (e: TouchEvent): void => {
    if (!enabled || !emitInput) return;

    if (relativeMouseMode) {
      if (activeLookTouchId === null) return;
      const t = findTouchById(e.touches, activeLookTouchId);
      if (!t) return;
      e.preventDefault();
      const dx = t.clientX - lookLastX;
      const dy = t.clientY - lookLastY;
      lookLastX = t.clientX;
      lookLastY = t.clientY;
      emitRelativeLook(dx, dy);
      return;
    }

    if (scrollTouchIds !== null) {
      const t1 = findTouchById(e.touches, scrollTouchIds[0]);
      const t2 = findTouchById(e.touches, scrollTouchIds[1]);
      if (t1 && t2) {
        e.preventDefault();
        const midY = (t1.clientY + t2.clientY) * 0.5;
        const dy = midY - scrollLastMidY;
        scrollLastMidY = midY;
        if (Math.abs(dy) >= 1) {
          emitInput({
            kind: 'wheel',
            deltaX: 0,
            deltaY: dy / 36,
            ...readCanvasRect(),
          });
        }
      }
      return;
    }

    if (guiTapTouchId !== null) {
      const t = findTouchById(e.touches, guiTapTouchId);
      if (!t) return;
      e.preventDefault();
      const dx = t.clientX - guiTapLastX;
      const dy = t.clientY - guiTapLastY;
      guiTapLastX = t.clientX;
      guiTapLastY = t.clientY;
      emitInput({
        kind: 'mousemove',
        clientX: t.clientX,
        clientY: t.clientY,
        movementX: dx,
        movementY: dy,
        ...readCanvasRect(),
      });
    }
  };

  const onStageTouchEnd = (e: TouchEvent): void => {
    if (!enabled || !emitInput) return;

    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (activeLookTouchId === t.identifier) {
        activeLookTouchId = null;
      }
      if (scrollTouchIds && (scrollTouchIds[0] === t.identifier || scrollTouchIds[1] === t.identifier)) {
        scrollTouchIds = null;
      }
      if (guiTapTouchId === t.identifier) {
        e.preventDefault();
        guiTapTouchId = null;
        emitInput({
          kind: 'mousebutton',
          down: false,
          button: guiTapButton,
          clientX: t.clientX,
          clientY: t.clientY,
          isTargetCanvas: true,
          ...readCanvasRect(),
        });
      }
    }
  };

  const onVisibilityOrBlur = (): void => {
    if (document.visibilityState === 'hidden' || !document.hasFocus()) {
      releaseTransientInputs();
    }
  };

  stageEl.addEventListener('touchstart', onStageTouchStart, { passive: false });
  stageEl.addEventListener('touchmove', onStageTouchMove, { passive: false });
  stageEl.addEventListener('touchend', onStageTouchEnd, { passive: false });
  stageEl.addEventListener('touchcancel', onStageTouchEnd, { passive: false });
  document.addEventListener('visibilitychange', onVisibilityOrBlur);
  window.addEventListener('blur', onVisibilityOrBlur);

  const unsubLocale = onLocaleChange(applyLocale);
  applyLocale();
  applySensitivity();
  applyOpacity();
  syncVisibility();

  return {
    setInputEmitter(next) {
      if (emitInput && next !== emitInput) {
        releaseTransientInputs();
      }
      emitInput = next;
      if (!next) {
        relativeMouseMode = false;
        textInputActive = false;
        sneakToggled = false;
        sprintToggled = false;
        guiShiftMode = false;
        guiRightClickMode = false;
        moreMenuOpen = false;
        closeKeyboardBar();
      }
      syncVisibility();
    },

    setRelativeMouseMode(next) {
      if (relativeMouseMode === next) return;
      releaseTransientInputs();
      relativeMouseMode = next;
      if (!next) {
        sprintToggled = false;
      } else {
        guiRightClickMode = false;
        guiShiftMode = false;
        moreMenuOpen = false;
        syncGuiClickLabel();
      }
      syncSprintKey();
      syncShiftKey();
      syncVisibility();
    },

    setTextInputActive(active) {
      textInputActive = active;
      if (!enabled || !emitInput) return;
      if (active) {
        openKeyboardBar(true, false);
      } else if (!kbOpenedManually) {
        closeKeyboardBar();
      }
    },

    setFullscreenActive(active) {
      fullscreenActive = active;
      syncVisibility();
    },

    setEnabled(next, userInitiated = false) {
      if (userInitiated) {
        userExplicitChoice = next;
      }
      if (enabled === next) return;
      if (!next) {
        releaseTransientInputs();
        sneakToggled = false;
        sprintToggled = false;
        guiShiftMode = false;
        moreMenuOpen = false;
        closeKeyboardBar();
      }
      enabled = next;
      syncVisibility();
      options.onEnabledChange?.(enabled);
      if (enabled && textInputActive) {
        openKeyboardBar(false, false);
      }
    },

    isEnabled() {
      return enabled;
    },

    toggle() {
      this.setEnabled(!enabled, true);
    },

    reset() {
      releaseTransientInputs();
      emitInput = null;
      relativeMouseMode = false;
      textInputActive = false;
      sneakToggled = false;
      sprintToggled = false;
      guiShiftMode = false;
      guiRightClickMode = false;
      moreMenuOpen = false;
      closeKeyboardBar();
      syncGuiClickLabel();
      syncVisibility();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      releaseTransientInputs();
      stageEl.removeEventListener('touchstart', onStageTouchStart);
      stageEl.removeEventListener('touchmove', onStageTouchMove);
      stageEl.removeEventListener('touchend', onStageTouchEnd);
      stageEl.removeEventListener('touchcancel', onStageTouchEnd);
      document.removeEventListener('visibilitychange', onVisibilityOrBlur);
      window.removeEventListener('blur', onVisibilityOrBlur);
      unsubLocale();
      root.remove();
    },
  };
}
