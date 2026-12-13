import { L, onLocaleChange } from '../i18n';
import type { BootStage, LogEntry } from '../launcher/logCapture';
import type { MineWebRuntimeStats, VfsBridge, WorkerInputEvent } from '../natives/contracts';
import { createFileManagerModal } from './fileManager';
import {
  brandMarkSvg,
  icoArrowLeft,
  icoCheck,
  icoFolder,
  icoGamepad,
  icoMaximize,
  icoMinimize,
  icoTerminal,
} from './icons';
import { getStoredRenderScale, parseRenderScale, setRenderScale } from './renderScale';
import { showToast } from './toast';
import { createTouchControls, isLikelyTouchEnvironment } from './touchControls';

export interface GameShellOptions {
  onBackToLauncher: () => void;
  isGameRunning?: () => boolean;
}

export type LogFilter = 'all' | 'info' | 'warn' | 'error';

export interface GameShellController {
  getCanvas: () => HTMLCanvasElement;
  replaceCanvas: (width?: number, height?: number) => HTMLCanvasElement;
  markCanvasTransferred: () => void;
  setDimensions: (width: number, height: number, fillStage?: boolean) => void;
  setStatus: (state: 'booting' | 'running' | 'error' | 'exited', detail: string) => void;
  setBootStage: (stage: BootStage, detail: string) => void;
  setWindowTitle: (title: string) => void;
  updateStats: (stats: Partial<MineWebRuntimeStats>) => void;
  setPointerLocked: (locked: boolean) => void;
  markFirstFrame: () => void;
  appendLog: (entry: LogEntry) => void;
  openDrawer: (open: boolean) => void;
  setErrorBanner: (message: string | null) => void;
  setVfsBridge: (bridge: VfsBridge | null) => void;
  openFileManager: (path?: string) => void;
  setGamepadConnected: (connected: boolean, name?: string) => void;
  setInputEmitter: (emit: ((event: WorkerInputEvent) => void) | null) => void;
  setRelativeMouseMode: (enabled: boolean) => void;
  setTextInputActive: (active: boolean) => void;
  resetForRelaunch: () => void;
}

const MAX_LOG_LINES = 1500;

export function createGameShell(
  root: HTMLElement,
  options: GameShellOptions,
): GameShellController {
  root.innerHTML = `
    <div id="mw-game-shell" class="mw-game-shell">
      <header class="mw-hud-bar">
        <div class="mw-hud-left">
          <span id="mw-game-dot" class="mw-status-dot is-booting" aria-hidden="true"></span>
          <div class="mw-hud-titles">
            <span id="mw-game-title" class="mw-hud-title">MonaLauncher Web Edition · 26.4</span>
            <span id="mw-game-status" class="mw-hud-status mw-mono"></span>
          </div>
        </div>

        <div class="mw-hud-telemetry mw-mono mw-tabular" aria-label="Runtime Telemetry">
          <span class="mw-stat-chip">FPS <strong id="mw-stat-fps">0</strong></span>
          <span id="mw-gamepad-chip" class="mw-stat-chip is-hidden" title="Gamepad connected">Pad <strong>ON</strong></span>
        </div>

        <div class="mw-hud-actions">
          <select id="mw-hud-scale-select" class="mw-hud-select">
            <option value="auto">Scale: Auto</option>
            <option value="1.5">Scale: 1.5x</option>
            <option value="1">Scale: 1.0x</option>
            <option value="0.75">Scale: 0.75x</option>
          </select>
          <button id="mw-touch-toggle-btn" type="button" class="mw-hud-btn">
            ${icoGamepad(14)}
            <span id="mw-touch-label" class="mw-hud-btn-label"></span>
          </button>
          <button id="mw-files-btn" type="button" class="mw-hud-btn">
            ${icoFolder(14)}
            <span id="mw-files-label" class="mw-hud-btn-label"></span>
          </button>
          <button id="mw-fullscreen-btn" type="button" class="mw-hud-btn">
            <span id="mw-fullscreen-ico">${icoMaximize(14)}</span>
            <span id="mw-fullscreen-label" class="mw-hud-btn-label"></span>
          </button>
          <button id="mw-logs-toggle-btn" type="button" class="mw-hud-btn">
            ${icoTerminal(14)}
            <span id="mw-logs-label" class="mw-hud-btn-label"></span>
            <span id="mw-logs-badge" class="mw-log-badge is-hidden">0</span>
          </button>
          <span class="mw-hud-divider" aria-hidden="true"></span>
          <button id="mw-back-launcher-btn" type="button" class="mw-hud-btn mw-hud-btn-subtle">
            ${icoArrowLeft(14)}
            <span id="mw-back-label" class="mw-hud-btn-label"></span>
          </button>
        </div>
      </header>

      <div id="mw-game-error-banner" class="ml-notice ml-notice-error mw-game-error is-hidden"></div>

      <div class="mw-game-workspace">
        <div id="mw-canvas-stage" class="mw-canvas-stage">
          <canvas id="mc-canvas" width="854" height="480" tabindex="0"></canvas>

          <div id="mw-boot-overlay" class="mw-boot-overlay">
            <div class="mw-boot-card">
              <div class="mw-boot-head">
                <div class="mw-boot-brand">
                  <div class="mw-spinner" aria-hidden="true"></div>
                  ${brandMarkSvg(18)}
                  <span id="mw-boot-title" class="mw-boot-title">Minecraft 26.4</span>
                </div>
                <span id="mw-boot-timer" class="mw-boot-timer">00:00</span>
              </div>
              <div class="mw-boot-steps" aria-label="Boot Steps">
                <div class="mw-boot-step is-active" data-boot-step="0">
                  <span class="mw-boot-step-dot">1</span>
                  <span data-boot-step-label="0">Runtime</span>
                </div>
                <div class="mw-boot-step" data-boot-step="1">
                  <span class="mw-boot-step-dot">2</span>
                  <span data-boot-step-label="1">JVM</span>
                </div>
                <div class="mw-boot-step" data-boot-step="2">
                  <span class="mw-boot-step-dot">3</span>
                  <span data-boot-step-label="2">Files</span>
                </div>
                <div class="mw-boot-step" data-boot-step="3">
                  <span class="mw-boot-step-dot">4</span>
                  <span data-boot-step-label="3">Game</span>
                </div>
              </div>
              <div class="mw-boot-progress-track">
                <div id="mw-boot-progress-fill" class="mw-boot-progress-fill"></div>
              </div>
              <div class="mw-boot-foot">
                <div id="mw-boot-overlay-text" class="mw-boot-text"></div>
                <button id="mw-boot-logs-btn" type="button" class="mw-boot-logs-link"></button>
              </div>
            </div>
          </div>

          <div id="mw-drop-overlay" class="mw-drop-overlay" aria-hidden="true">
            <div id="mw-drop-card" class="mw-drop-card"></div>
          </div>

          <div id="mw-pointer-prompt" class="mw-pointer-prompt is-hidden"></div>
          <div id="mw-fs-toast" class="mw-pointer-prompt is-hidden"></div>
        </div>

        <aside id="mw-log-drawer" class="mw-log-drawer is-collapsed" aria-label="JVM and Renderer Debug Logs">
          <div class="mw-log-telemetry mw-mono mw-tabular" aria-label="Debug Telemetry">
            <span class="mw-stat-chip">Draws <strong id="mw-stat-draws">0</strong></span>
            <span class="mw-stat-chip">Tris <strong id="mw-stat-tris">0</strong></span>
            <span class="mw-stat-chip">Shaders <strong id="mw-stat-shaders">0</strong></span>
            <span class="mw-stat-chip">Tex <strong id="mw-stat-tex">0</strong></span>
            <span class="mw-stat-chip">GL Err <strong id="mw-stat-glerr">0</strong></span>
          </div>
          <div class="mw-log-toolbar">
            <div class="mw-log-filters" role="group" aria-label="Log Level Filter">
              <button type="button" class="mw-filter-btn is-active" data-filter="all">All</button>
              <button type="button" class="mw-filter-btn" data-filter="info">Info</button>
              <button type="button" class="mw-filter-btn" data-filter="warn">Warn</button>
              <button type="button" class="mw-filter-btn" data-filter="error">Error</button>
            </div>
            <div class="mw-log-tools">
              <label class="mw-autoscroll-label">
                <input id="mw-log-autoscroll" type="checkbox" checked />
                Auto-scroll
              </label>
              <button id="mw-log-copy-btn" type="button" class="mw-hud-btn mw-hud-btn-subtle">Copy</button>
              <button id="mw-log-clear-btn" type="button" class="mw-hud-btn mw-hud-btn-subtle">Clear</button>
            </div>
          </div>
          <div id="mw-log-list" class="mw-log-list mw-mono"></div>
        </aside>
      </div>

      <div id="mw-confirm-overlay" class="mw-confirm-overlay is-hidden" role="dialog" aria-modal="true" aria-labelledby="mw-confirm-title">
        <div class="mw-confirm-card">
          <h3 id="mw-confirm-title" class="mw-confirm-title"></h3>
          <p id="mw-confirm-desc" class="mw-confirm-desc"></p>
          <div class="mw-confirm-actions">
            <button id="mw-confirm-cancel" type="button" class="mw-hud-btn"></button>
            <button id="mw-confirm-leave" type="button" class="ml-btn ml-btn-danger ml-btn-sm"></button>
          </div>
        </div>
      </div>
    </div>
  `;

  const shellEl = root.querySelector<HTMLElement>('#mw-game-shell')!;
  let canvas = root.querySelector<HTMLCanvasElement>('#mc-canvas')!;
  const stageEl = root.querySelector<HTMLElement>('#mw-canvas-stage')!;
  const statusDot = root.querySelector<HTMLElement>('#mw-game-dot')!;
  const titleEl = root.querySelector<HTMLElement>('#mw-game-title')!;
  const statusEl = root.querySelector<HTMLElement>('#mw-game-status')!;
  const errorBanner = root.querySelector<HTMLElement>('#mw-game-error-banner')!;

  const statFps = root.querySelector<HTMLElement>('#mw-stat-fps')!;
  const statDraws = root.querySelector<HTMLElement>('#mw-stat-draws')!;
  const statTris = root.querySelector<HTMLElement>('#mw-stat-tris')!;
  const statShaders = root.querySelector<HTMLElement>('#mw-stat-shaders')!;
  const statTex = root.querySelector<HTMLElement>('#mw-stat-tex')!;
  const statGlErr = root.querySelector<HTMLElement>('#mw-stat-glerr')!;
  const gamepadChip = root.querySelector<HTMLElement>('#mw-gamepad-chip')!;

  const bootOverlay = root.querySelector<HTMLElement>('#mw-boot-overlay')!;
  const bootOverlayText = root.querySelector<HTMLElement>('#mw-boot-overlay-text')!;
  const bootTimerEl = root.querySelector<HTMLElement>('#mw-boot-timer')!;
  const bootProgressFill = root.querySelector<HTMLElement>('#mw-boot-progress-fill')!;
  const bootLogsBtn = root.querySelector<HTMLButtonElement>('#mw-boot-logs-btn')!;
  const bootStepEls = root.querySelectorAll<HTMLElement>('[data-boot-step]');
  const dropCard = root.querySelector<HTMLElement>('#mw-drop-card')!;
  const pointerPrompt = root.querySelector<HTMLElement>('#mw-pointer-prompt')!;
  const fsToast = root.querySelector<HTMLElement>('#mw-fs-toast')!;

  const hudScaleSelect = root.querySelector<HTMLSelectElement>('#mw-hud-scale-select')!;
  const touchToggleBtn = root.querySelector<HTMLButtonElement>('#mw-touch-toggle-btn')!;
  const touchLabel = root.querySelector<HTMLElement>('#mw-touch-label')!;
  const filesBtn = root.querySelector<HTMLButtonElement>('#mw-files-btn')!;
  const filesLabel = root.querySelector<HTMLElement>('#mw-files-label')!;
  const fullscreenBtn = root.querySelector<HTMLButtonElement>('#mw-fullscreen-btn')!;
  const fullscreenIco = root.querySelector<HTMLElement>('#mw-fullscreen-ico')!;
  const fullscreenLabel = root.querySelector<HTMLElement>('#mw-fullscreen-label')!;
  const fileManager = createFileManagerModal(shellEl);
  filesBtn.addEventListener('click', () => {
    fileManager.open();
  });

  const touchControls = createTouchControls({
    stageEl,
    getCanvas: () => canvas,
    onEnabledChange: (on) => {
      touchToggleBtn.classList.toggle('is-active', on);
    },
    onExitFullscreen: () => {
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    },
  });
  touchToggleBtn.classList.toggle('is-active', touchControls.isEnabled());
  touchToggleBtn.addEventListener('click', () => {
    touchControls.toggle();
    touchToggleBtn.classList.toggle('is-active', touchControls.isEnabled());
  });
  const logsToggleBtn = root.querySelector<HTMLButtonElement>('#mw-logs-toggle-btn')!;
  const logsLabel = root.querySelector<HTMLElement>('#mw-logs-label')!;
  const logsBadge = root.querySelector<HTMLElement>('#mw-logs-badge')!;
  const backBtn = root.querySelector<HTMLButtonElement>('#mw-back-launcher-btn')!;
  const backLabel = root.querySelector<HTMLElement>('#mw-back-label')!;

  const confirmOverlay = root.querySelector<HTMLElement>('#mw-confirm-overlay')!;
  const confirmTitle = root.querySelector<HTMLElement>('#mw-confirm-title')!;
  const confirmDesc = root.querySelector<HTMLElement>('#mw-confirm-desc')!;
  const confirmCancelBtn = root.querySelector<HTMLButtonElement>('#mw-confirm-cancel')!;
  const confirmLeaveBtn = root.querySelector<HTMLButtonElement>('#mw-confirm-leave')!;

  let statusCustom = false;
  let runningFirstFrame = false;
  let fsToastTimer: number | null = null;
  let pointerPromptTimer: number | null = null;
  let bootFadeTimer: number | null = null;
  let bootElapsedTimer: number | null = null;
  let bootStartedAt = 0;
  let everLockedPointer = false;
  let lastPointerLocked = false;
  let confirmOpen = false;

  const formatElapsed = (ms: number): string => {
    const secs = Math.max(0, Math.floor(ms / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  };

  const startBootTimer = (): void => {
    if (bootElapsedTimer !== null) return;
    bootStartedAt = Date.now();
    bootTimerEl.textContent = '00:00';
    bootElapsedTimer = window.setInterval(() => {
      bootTimerEl.textContent = formatElapsed(Date.now() - bootStartedAt);
    }, 500);
  };

  const stopBootTimer = (): void => {
    if (bootElapsedTimer !== null) {
      window.clearInterval(bootElapsedTimer);
      bootElapsedTimer = null;
    }
  };

  const updateBootStepUI = (activeIndex: number, pct: number): void => {
    bootProgressFill.style.width = `${Math.max(6, Math.min(100, pct))}%`;
    for (const el of bootStepEls) {
      const idx = Number(el.dataset.bootStep);
      const dot = el.querySelector<HTMLElement>('.mw-boot-step-dot');
      const done = idx < activeIndex;
      const active = idx === activeIndex;
      el.classList.toggle('is-done', done);
      el.classList.toggle('is-active', active);
      if (dot) {
        dot.innerHTML = done ? icoCheck(10) : String(idx + 1);
      }
    }
  };

  const showTransientPointerPrompt = (): void => {
    pointerPrompt.classList.remove('is-hidden');
    if (pointerPromptTimer !== null) window.clearTimeout(pointerPromptTimer);
    pointerPromptTimer = window.setTimeout(() => {
      pointerPrompt.classList.add('is-hidden');
      pointerPromptTimer = null;
    }, 3200);
  };

  const hidePointerPrompt = (): void => {
    if (pointerPromptTimer !== null) {
      window.clearTimeout(pointerPromptTimer);
      pointerPromptTimer = null;
    }
    pointerPrompt.classList.add('is-hidden');
  };

  const applyLocale = (): void => {
    const scaleLabel = L('描画スケール', 'Render Scale');
    hudScaleSelect.title = scaleLabel;
    hudScaleSelect.setAttribute('aria-label', scaleLabel);
    touchLabel.textContent = L('タッチ', 'Touch');
    touchToggleBtn.title = L('タッチ操作を表示/非表示', 'Toggle Touch Controls');
    filesLabel.textContent = L('ファイル', 'Files');
    filesBtn.title = L('ファイルマネージャー', 'File Manager');
    const fsActive = Boolean(document.fullscreenElement);
    fullscreenIco.innerHTML = fsActive ? icoMinimize(14) : icoMaximize(14);
    fullscreenLabel.textContent = fsActive
      ? L('全画面解除', 'Exit')
      : L('全画面', 'Fullscreen');
    fullscreenBtn.title = fsActive
      ? L('全画面を解除', 'Exit Fullscreen')
      : L('全画面表示', 'Fullscreen');
    logsLabel.textContent = L('ログ', 'Logs');
    logsToggleBtn.title = L('ログを表示/非表示', 'Toggle Logs');
    backLabel.textContent = L('戻る', 'Back');
    backBtn.title = L('ランチャーに戻る', 'Back to Launcher');
    bootLogsBtn.textContent = L('ログを見る', 'View Logs');
    const stepLabels = [
      L('ランタイム', 'Runtime'),
      'JVM',
      L('ファイル', 'Files'),
      L('起動', 'Game'),
    ];
    for (let i = 0; i < stepLabels.length; i++) {
      const lbl = root.querySelector<HTMLElement>(`[data-boot-step-label="${i}"]`);
      if (lbl) lbl.textContent = stepLabels[i];
    }
    confirmTitle.textContent = L('ランチャーに戻りますか？', 'Return to Launcher?');
    confirmDesc.textContent = L(
      'Minecraft を終了せずに戻ると、保存されていないワールド進行が失われる場合があります。安全に終了するにはゲーム内の「ゲームを終了」ボタンを使用してください。',
      'Leaving while Minecraft is running may lose unsaved world progress. For a clean exit, use the in-game "Quit Game" button.',
    );
    confirmCancelBtn.textContent = L('プレイを続ける', 'Keep Playing');
    confirmLeaveBtn.textContent = L('強制終了して戻る', 'Force Return');
    if (runningFirstFrame) {
      statusEl.textContent = '';
    } else if (!statusCustom) {
      statusEl.textContent = L('準備中...', 'Starting...');
      bootOverlayText.textContent = L('Minecraft を起動中...', 'Starting Minecraft...');
    }
    dropCard.textContent = L(
      'ファイルをドロップして Minecraft に追加',
      'Drop files to add to Minecraft',
    );
    pointerPrompt.textContent = L('クリックで視点ロック', 'Click to lock pointer');
    fsToast.innerHTML = L(
      '<kbd style="background:#171717;color:#EDEDED;border-color:#262626;">Esc</kbd> 長押しで全画面解除',
      'Hold <kbd style="background:#171717;color:#EDEDED;border-color:#262626;">Esc</kbd> to exit fullscreen',
    );
  };
  applyLocale();
  onLocaleChange(applyLocale);

  const logDrawer = root.querySelector<HTMLElement>('#mw-log-drawer')!;
  const logList = root.querySelector<HTMLElement>('#mw-log-list')!;
  const logAutoScroll = root.querySelector<HTMLInputElement>('#mw-log-autoscroll')!;
  const logCopyBtn = root.querySelector<HTMLButtonElement>('#mw-log-copy-btn')!;
  const logClearBtn = root.querySelector<HTMLButtonElement>('#mw-log-clear-btn')!;
  const filterBtns = root.querySelectorAll<HTMLButtonElement>('.mw-filter-btn');

  const logEntries: LogEntry[] = [];
  let pendingEntries: LogEntry[] = [];
  let flushScheduled = false;
  let activeFilter: LogFilter = 'all';
  let drawerOpen = false;
  let warnErrorCount = 0;

  const formatTime = (ts: number): string => {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
  };

  const buildLogRow = (entry: LogEntry): HTMLDivElement => {
    const row = document.createElement('div');
    row.className = `mw-log-row is-${entry.level}`;
    row.textContent = `[${formatTime(entry.timestamp)}] [${entry.source.toUpperCase()}/${entry.level.toUpperCase()}] ${entry.message}`;
    return row;
  };

  const renderAllLogs = (): void => {
    logList.textContent = '';
    const frag = document.createDocumentFragment();
    for (const entry of logEntries) {
      if (activeFilter === 'all' || entry.level === activeFilter) {
        frag.appendChild(buildLogRow(entry));
      }
    }
    logList.appendChild(frag);
    if (logAutoScroll.checked) {
      logList.scrollTop = logList.scrollHeight;
    }
  };

  let drawerDirty = false;

  const flushLogs = (): void => {
    flushScheduled = false;
    if (pendingEntries.length === 0) return;

    const batch = pendingEntries;
    pendingEntries = [];

    for (const entry of batch) {
      logEntries.push(entry);
    }
    if (logEntries.length > MAX_LOG_LINES) {
      logEntries.splice(0, logEntries.length - MAX_LOG_LINES);
    }

    if (!drawerOpen) {
      drawerDirty = true;
      return;
    }

    if (drawerDirty) {
      drawerDirty = false;
      renderAllLogs();
      return;
    }

    const frag = document.createDocumentFragment();
    let addedVisible = 0;
    for (const entry of batch) {
      if (activeFilter === 'all' || entry.level === activeFilter) {
        frag.appendChild(buildLogRow(entry));
        addedVisible++;
      }
    }

    if (addedVisible > 0) {
      logList.appendChild(frag);
      while (logList.childElementCount > MAX_LOG_LINES && logList.firstElementChild) {
        logList.removeChild(logList.firstElementChild);
      }
      if (logAutoScroll.checked) {
        logList.scrollTop = logList.scrollHeight;
      }
    }
  };

  const setDrawerOpen = (open: boolean): void => {
    drawerOpen = open;
    logDrawer.classList.toggle('is-collapsed', !open);
    logsToggleBtn.classList.toggle('is-active', open);
    if (open) {
      warnErrorCount = 0;
      logsBadge.classList.add('is-hidden');
      logsBadge.textContent = '0';
      if (drawerDirty) {
        drawerDirty = false;
        renderAllLogs();
      } else if (logAutoScroll.checked) {
        logList.scrollTop = logList.scrollHeight;
      }
    }
  };

  logsToggleBtn.addEventListener('click', () => {
    setDrawerOpen(!drawerOpen);
  });

  bootLogsBtn.addEventListener('click', () => {
    setDrawerOpen(true);
  });

  for (const btn of filterBtns) {
    btn.addEventListener('click', () => {
      const f = btn.dataset.filter as LogFilter | undefined;
      if (!f) return;
      activeFilter = f;
      for (const b of filterBtns) {
        b.classList.toggle('is-active', b === btn);
      }
      renderAllLogs();
    });
  }

  logCopyBtn.addEventListener('click', () => {
    const text = logEntries
      .filter((e) => activeFilter === 'all' || e.level === activeFilter)
      .map((e) => `[${formatTime(e.timestamp)}] [${e.source}/${e.level}] ${e.message}`)
      .join('\n');
    void navigator.clipboard?.writeText(text).then(() => {
      logCopyBtn.textContent = 'Copied!';
      showToast(L('ログをコピーしました', 'Logs copied'));
      window.setTimeout(() => {
        logCopyBtn.textContent = 'Copy';
      }, 1400);
    });
  });

  logClearBtn.addEventListener('click', () => {
    logEntries.length = 0;
    pendingEntries = [];
    logList.textContent = '';
    warnErrorCount = 0;
    logsBadge.classList.add('is-hidden');
  });

  hudScaleSelect.value = getStoredRenderScale();
  hudScaleSelect.addEventListener('change', () => {
    setRenderScale(parseRenderScale(hudScaleSelect.value));
  });

  fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void (stageEl.requestFullscreen?.() ?? shellEl.requestFullscreen?.());
    }
  });

  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    touchControls.setFullscreenActive(active);
    fullscreenIco.innerHTML = active ? icoMinimize(14) : icoMaximize(14);
    fullscreenLabel.textContent = active
      ? L('全画面解除', 'Exit')
      : L('全画面', 'Fullscreen');
    fullscreenBtn.title = active
      ? L('全画面を解除', 'Exit Fullscreen')
      : L('全画面表示', 'Fullscreen');
    const nav = navigator as Navigator & {
      keyboard?: { lock?: (keyCodes?: string[]) => Promise<void>; unlock?: () => void };
    };
    const orientationApi = (
      typeof screen !== 'undefined' ? screen.orientation : undefined
    ) as (ScreenOrientation & { lock?: (o: string) => Promise<void>; unlock?: () => void }) | undefined;
    if (active) {
      void nav.keyboard?.lock?.().catch(() => {});
      if (isLikelyTouchEnvironment()) {
        void orientationApi?.lock?.('landscape').catch(() => {});
      }
      canvas.focus({ preventScroll: true });
      if (!touchControls.isEnabled()) {
        fsToast.classList.remove('is-hidden');
        if (fsToastTimer !== null) window.clearTimeout(fsToastTimer);
        fsToastTimer = window.setTimeout(() => {
          fsToast.classList.add('is-hidden');
          fsToastTimer = null;
        }, 3500);
      }
    } else {
      nav.keyboard?.unlock?.();
      try {
        orientationApi?.unlock?.();
      } catch {
        // Ignore orientation unlock errors
      }
      fsToast.classList.add('is-hidden');
      if (fsToastTimer !== null) {
        window.clearTimeout(fsToastTimer);
        fsToastTimer = null;
      }
    }
  });

  const openBackConfirm = (): void => {
    confirmOpen = true;
    confirmOverlay.classList.remove('is-hidden');
    confirmCancelBtn.focus();
  };

  const closeBackConfirm = (): void => {
    if (!confirmOpen) return;
    confirmOpen = false;
    confirmOverlay.classList.add('is-hidden');
  };

  backBtn.addEventListener('click', () => {
    if (options.isGameRunning?.()) {
      openBackConfirm();
      return;
    }
    options.onBackToLauncher();
  });

  confirmCancelBtn.addEventListener('click', closeBackConfirm);
  confirmLeaveBtn.addEventListener('click', () => {
    closeBackConfirm();
    options.onBackToLauncher();
  });
  confirmOverlay.addEventListener('click', (ev) => {
    if (ev.target === confirmOverlay) {
      closeBackConfirm();
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (confirmOpen && ev.key === 'Escape') {
      ev.preventDefault();
      closeBackConfirm();
    }
  });

  const handlePointerLockState = (locked: boolean): void => {
    if (locked) {
      everLockedPointer = true;
      lastPointerLocked = true;
      hidePointerPrompt();
    } else {
      const wasLocked = lastPointerLocked;
      lastPointerLocked = false;
      if (wasLocked && everLockedPointer && runningFirstFrame) {
        showTransientPointerPrompt();
      } else {
        hidePointerPrompt();
      }
    }
  };

  // Sync browser pointerlockchange as backup in addition to SDL bridge callback
  document.addEventListener('pointerlockchange', () => {
    handlePointerLockState(document.pointerLockElement === canvas);
  });

  let canvasTransferred = false;

  return {
    getCanvas() {
      return canvas;
    },
    replaceCanvas(width, height) {
      const fresh = document.createElement('canvas');
      fresh.id = 'mc-canvas';
      fresh.className = canvas.className;
      fresh.style.cssText = canvas.style.cssText;
      fresh.width = Math.max(1, Math.floor(width ?? (canvas.width || 854)));
      fresh.height = Math.max(1, Math.floor(height ?? (canvas.height || 480)));
      fresh.tabIndex = 0;
      canvas.replaceWith(fresh);
      canvas = fresh;
      canvasTransferred = false;
      return fresh;
    },
    markCanvasTransferred() {
      canvasTransferred = true;
    },
    setDimensions(width, height, fillStage = false) {
      const w = Math.max(1, Math.floor(width));
      const h = Math.max(1, Math.floor(height));
      canvas.classList.toggle('is-auto-viewport', Boolean(fillStage));
      canvas.style.setProperty('--mw-target-w', `${w}px`);
      canvas.style.setProperty('--mw-aspect', `${w} / ${h}`);
      canvas.style.setProperty('--mw-aspect-num', String(w / h));
      if (canvasTransferred) return;
      canvas.width = w;
      canvas.height = h;
    },
    setStatus(state, detail) {
      statusCustom = true;
      runningFirstFrame = false;
      statusDot.className = `mw-status-dot is-${state}`;
      statusEl.textContent = detail;
      if (state === 'booting') {
        if (bootFadeTimer !== null) {
          window.clearTimeout(bootFadeTimer);
          bootFadeTimer = null;
        }
        bootOverlay.classList.remove('is-hidden', 'is-fading');
        bootOverlayText.textContent = detail;
        startBootTimer();
      } else if (state === 'error' || state === 'exited') {
        stopBootTimer();
        bootOverlay.classList.add('is-hidden');
        bootOverlay.classList.remove('is-fading');
      }
    },
    setBootStage(stage, detail) {
      if (stage === 'exited') {
        stopBootTimer();
        bootOverlay.classList.add('is-hidden');
        bootOverlay.classList.remove('is-fading');
        statusCustom = true;
        runningFirstFrame = false;
        statusDot.className = 'mw-status-dot is-exited';
        statusEl.textContent = detail;
        return;
      }
      if (stage === 'running') {
        statusCustom = true;
        statusDot.className = 'mw-status-dot is-running';
        statusEl.textContent = detail;
        updateBootStepUI(4, 100);
        return;
      }
      statusCustom = true;
      runningFirstFrame = false;
      statusDot.className = 'mw-status-dot is-booting';
      statusEl.textContent = detail;
      bootOverlay.classList.remove('is-hidden', 'is-fading');
      bootOverlayText.textContent = detail;
      startBootTimer();
      switch (stage) {
        case 'loading-runtime':
          updateBootStepUI(0, 16);
          break;
        case 'fetching-shim':
          updateBootStepUI(0, 30);
          break;
        case 'init-jvm':
          updateBootStepUI(1, 50);
          break;
        case 'mounting-vfs':
          updateBootStepUI(2, 72);
          break;
        case 'starting-main':
          updateBootStepUI(3, 88);
          break;
        default:
          updateBootStepUI(0, 12);
          break;
      }
    },
    setWindowTitle(title) {
      if (title.trim()) {
        titleEl.textContent = title;
      }
    },
    updateStats(stats) {
      if (stats.fps !== undefined) statFps.textContent = String(Math.round(stats.fps));
      if (stats.drawCalls !== undefined) statDraws.textContent = String(stats.drawCalls);
      if (stats.triangles !== undefined) statTris.textContent = stats.triangles.toLocaleString();
      if (stats.shaderCount !== undefined) statShaders.textContent = String(stats.shaderCount);
      if (stats.textureCount !== undefined) statTex.textContent = String(stats.textureCount);
      if (stats.lastGlError !== undefined) {
        statGlErr.textContent = stats.lastGlError === 0 ? '0' : `0x${stats.lastGlError.toString(16)}`;
        statGlErr.classList.toggle('is-gl-err', stats.lastGlError !== 0);
      }
      if (stats.pointerLocked !== undefined) {
        handlePointerLockState(stats.pointerLocked);
      }
    },
    setPointerLocked(locked) {
      handlePointerLockState(locked);
    },
    markFirstFrame() {
      runningFirstFrame = true;
      stopBootTimer();
      updateBootStepUI(4, 100);
      bootOverlay.classList.add('is-fading');
      if (bootFadeTimer !== null) window.clearTimeout(bootFadeTimer);
      bootFadeTimer = window.setTimeout(() => {
        bootOverlay.classList.add('is-hidden');
        bootOverlay.classList.remove('is-fading');
        bootFadeTimer = null;
      }, 240);
      statusDot.className = 'mw-status-dot is-running';
      statusEl.textContent = '';
    },
    appendLog(entry) {
      if (!drawerOpen && (entry.level === 'warn' || entry.level === 'error')) {
        warnErrorCount++;
        logsBadge.textContent = warnErrorCount > 99 ? '99+' : String(warnErrorCount);
        logsBadge.classList.remove('is-hidden');
      }
      pendingEntries.push(entry);
      if (!flushScheduled) {
        flushScheduled = true;
        window.requestAnimationFrame(flushLogs);
      }
    },
    openDrawer(open) {
      setDrawerOpen(open);
    },
    setErrorBanner(message) {
      if (message) {
        errorBanner.textContent = message;
        errorBanner.classList.remove('is-hidden');
      } else {
        errorBanner.textContent = '';
        errorBanner.classList.add('is-hidden');
      }
    },
    setVfsBridge(bridge) {
      fileManager.setBridge(bridge);
    },
    openFileManager(path) {
      fileManager.open(path);
    },
    setGamepadConnected(connected, name) {
      gamepadChip.classList.toggle('is-hidden', !connected);
      if (connected && name) {
        gamepadChip.title = `Gamepad: ${name}`;
      }
    },
    setInputEmitter(emit) {
      touchControls.setInputEmitter(emit);
    },
    setRelativeMouseMode(enabled) {
      touchControls.setRelativeMouseMode(enabled);
    },
    setTextInputActive(active) {
      touchControls.setTextInputActive(active);
    },
    resetForRelaunch() {
      touchControls.reset();
      fileManager.close();
      fileManager.setBridge(null);

      if (typeof document !== 'undefined') {
        if (document.pointerLockElement) {
          try {
            document.exitPointerLock();
          } catch {
            // Ignore pointer lock exit errors.
          }
        }
        if (document.fullscreenElement && document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {});
        }
      }
      const nav = navigator as Navigator & {
        keyboard?: { unlock?: () => void };
      };
      nav.keyboard?.unlock?.();

      if (canvasTransferred) {
        const fresh = document.createElement('canvas');
        fresh.id = 'mc-canvas';
        fresh.width = 854;
        fresh.height = 480;
        fresh.tabIndex = 0;
        canvas.replaceWith(fresh);
        canvas = fresh;
        canvasTransferred = false;
      } else {
        canvas.classList.remove('is-auto-viewport');
        canvas.style.cursor = 'default';
      }

      statusCustom = false;
      runningFirstFrame = false;
      everLockedPointer = false;
      lastPointerLocked = false;
      closeBackConfirm();
      stopBootTimer();
      if (bootFadeTimer !== null) {
        window.clearTimeout(bootFadeTimer);
        bootFadeTimer = null;
      }
      bootTimerEl.textContent = '00:00';
      updateBootStepUI(0, 8);
      titleEl.textContent = 'MonaLauncher Web Edition · 26.4';
      statusDot.className = 'mw-status-dot is-booting';
      statusEl.textContent = L('準備中...', 'Starting...');
      bootOverlay.classList.remove('is-hidden', 'is-fading');
      bootOverlayText.textContent = L('Minecraft を起動中...', 'Starting Minecraft...');
      hidePointerPrompt();
      fsToast.classList.add('is-hidden');
      if (fsToastTimer !== null) {
        window.clearTimeout(fsToastTimer);
        fsToastTimer = null;
      }
      gamepadChip.classList.add('is-hidden');
      errorBanner.textContent = '';
      errorBanner.classList.add('is-hidden');

      statFps.textContent = '0';
      statDraws.textContent = '0';
      statTris.textContent = '0';
      statShaders.textContent = '0';
      statTex.textContent = '0';
      statGlErr.textContent = '0';
      statGlErr.classList.remove('is-gl-err');

      logEntries.length = 0;
      pendingEntries = [];
      logList.textContent = '';
      warnErrorCount = 0;
      drawerDirty = false;
      logsBadge.textContent = '0';
      logsBadge.classList.add('is-hidden');
      setDrawerOpen(false);
    },
  };
}
