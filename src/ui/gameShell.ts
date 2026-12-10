import { L, onLocaleChange } from '../i18n';
import type { MineWebRuntimeStats, VfsBridge } from '../natives/contracts';
import type { LogEntry } from '../launcher/logCapture';
import { createFileManagerModal } from './fileManager';
import { getStoredRenderScale, parseRenderScale, setRenderScale } from './renderScale';

export interface GameShellOptions {
  onBackToLauncher: () => void;
}

export type LogFilter = 'all' | 'info' | 'warn' | 'error';

export interface GameShellController {
  getCanvas: () => HTMLCanvasElement;
  markCanvasTransferred: () => void;
  setDimensions: (width: number, height: number, fillStage?: boolean) => void;
  setStatus: (state: 'booting' | 'running' | 'error' | 'exited', detail: string) => void;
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
          <select id="mw-hud-scale-select" class="mw-select mw-hud-select">
            <option value="auto">Scale: Auto</option>
            <option value="1.5">Scale: 1.5x</option>
            <option value="1">Scale: 1.0x</option>
          </select>
          <button id="mw-files-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#737373;"></button>
          <button id="mw-fullscreen-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#737373;"></button>
          <button id="mw-logs-toggle-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#737373;">
            <span id="mw-logs-label"></span> <span id="mw-logs-badge" class="mw-log-badge is-hidden">0</span>
          </button>
          <button id="mw-back-launcher-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#A1A1A1;"></button>
        </div>
      </header>

      <div id="mw-game-error-banner" class="ml-notice ml-notice-error mw-game-error is-hidden"></div>

      <div class="mw-game-workspace">
        <div id="mw-canvas-stage" class="mw-canvas-stage">
          <canvas id="mc-canvas" width="854" height="480" tabindex="0"></canvas>

          <div id="mw-boot-overlay" class="mw-boot-overlay">
            <div class="mw-boot-card">
              <div class="mw-spinner" aria-hidden="true"></div>
              <div id="mw-boot-overlay-text" class="mw-boot-text"></div>
            </div>
          </div>

          <div id="mw-drop-overlay" class="mw-drop-overlay" aria-hidden="true">
            <div id="mw-drop-card" class="mw-drop-card"></div>
          </div>

          <div id="mw-pointer-prompt" class="mw-pointer-prompt"></div>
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
              <button id="mw-log-copy-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#EDEDED;">Copy</button>
              <button id="mw-log-clear-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#EDEDED;">Clear</button>
            </div>
          </div>
          <div id="mw-log-list" class="mw-log-list mw-mono"></div>
        </aside>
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
  const dropCard = root.querySelector<HTMLElement>('#mw-drop-card')!;
  const pointerPrompt = root.querySelector<HTMLElement>('#mw-pointer-prompt')!;
  const fsToast = root.querySelector<HTMLElement>('#mw-fs-toast')!;

  const hudScaleSelect = root.querySelector<HTMLSelectElement>('#mw-hud-scale-select')!;
  const filesBtn = root.querySelector<HTMLButtonElement>('#mw-files-btn')!;
  const fullscreenBtn = root.querySelector<HTMLButtonElement>('#mw-fullscreen-btn')!;
  const fileManager = createFileManagerModal(shellEl);
  filesBtn.addEventListener('click', () => {
    fileManager.open();
  });
  const logsToggleBtn = root.querySelector<HTMLButtonElement>('#mw-logs-toggle-btn')!;
  const logsLabel = root.querySelector<HTMLElement>('#mw-logs-label')!;
  const logsBadge = root.querySelector<HTMLElement>('#mw-logs-badge')!;
  const backBtn = root.querySelector<HTMLButtonElement>('#mw-back-launcher-btn')!;

  let statusCustom = false;
  let runningFirstFrame = false;
  let fsToastTimer: number | null = null;

  const applyLocale = (): void => {
    const scaleLabel = L('描画スケール', 'Render Scale');
    hudScaleSelect.title = scaleLabel;
    hudScaleSelect.setAttribute('aria-label', scaleLabel);
    filesBtn.textContent = L('ファイル', 'Files');
    const fsActive = Boolean(document.fullscreenElement);
    fullscreenBtn.textContent = fsActive
      ? L('全画面解除', 'Exit Fullscreen')
      : L('全画面', 'Fullscreen');
    logsLabel.textContent = L('ログ', 'Logs');
    backBtn.textContent = L('戻る', 'Back');
    backBtn.title = L('ランチャーに戻る', 'Back to Launcher');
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
    fullscreenBtn.textContent = active
      ? L('全画面解除', 'Exit Fullscreen')
      : L('全画面', 'Fullscreen');
    const nav = navigator as Navigator & {
      keyboard?: { lock?: (keyCodes?: string[]) => Promise<void>; unlock?: () => void };
    };
    if (active) {
      void nav.keyboard?.lock?.().catch(() => {});
      canvas.focus({ preventScroll: true });
      fsToast.classList.remove('is-hidden');
      if (fsToastTimer !== null) window.clearTimeout(fsToastTimer);
      fsToastTimer = window.setTimeout(() => {
        fsToast.classList.add('is-hidden');
        fsToastTimer = null;
      }, 3500);
    } else {
      nav.keyboard?.unlock?.();
      fsToast.classList.add('is-hidden');
      if (fsToastTimer !== null) {
        window.clearTimeout(fsToastTimer);
        fsToastTimer = null;
      }
    }
  });

  backBtn.addEventListener('click', () => {
    options.onBackToLauncher();
  });

  // Sync browser pointerlockchange as backup in addition to SDL bridge callback
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    pointerPrompt.classList.toggle('is-hidden', locked);
  });

  let canvasTransferred = false;

  return {
    getCanvas() {
      return canvas;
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
        bootOverlay.classList.remove('is-hidden');
        bootOverlayText.textContent = detail;
      } else if (state === 'error' || state === 'exited') {
        bootOverlay.classList.add('is-hidden');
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
        pointerPrompt.classList.toggle('is-hidden', stats.pointerLocked);
      }
    },
    setPointerLocked(locked) {
      pointerPrompt.classList.toggle('is-hidden', locked);
    },
    markFirstFrame() {
      runningFirstFrame = true;
      bootOverlay.classList.add('is-hidden');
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
    resetForRelaunch() {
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
      titleEl.textContent = 'MonaLauncher Web Edition · 26.4';
      statusDot.className = 'mw-status-dot is-booting';
      statusEl.textContent = L('準備中...', 'Starting...');
      bootOverlay.classList.remove('is-hidden');
      bootOverlayText.textContent = L('Minecraft を起動中...', 'Starting Minecraft...');
      pointerPrompt.classList.remove('is-hidden');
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
