import './style.css';
import { isExtensionReady } from './extension/bridge';
import { initLocale, L } from './i18n';
import { launchMinecraft263 } from './launcher/launch';
import { installConsoleLogCapture } from './launcher/logCapture';
import { refreshMicrosoftSession } from './mojang/auth';
import { clearCache, ensureStorageReady, getCacheStats } from './mojang/cache';
import { downloadMinecraft263, isAbortError, TARGET_MC_VERSION } from './mojang/downloader';
import { downloadFabricLoader, type FabricDownloadBundle } from './mods/fabric';
import { downloadOptimizationMods } from './mods/modrinth';
import {
  collectSkippedOptimizationSlugs,
  getDisabledOptimizationModSlugs,
  getEnabledModJars,
  mergeFabricMods,
  type MountedModJar,
} from './mods/store';
import { getEulaAcceptance, isEulaAccepted } from './ui/eula';
import { createGameShell } from './ui/gameShell';
import { createLauncherView, type LaunchRequest, type ResolutionPreset } from './ui/launcher';
import { initTheme, setThemeColorOverride } from './ui/theme';

type AppView = 'launcher' | 'game';

function nextAnimationFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function resolveCanvasResolution(
  preset: ResolutionPreset,
  stageEl: HTMLElement | null,
): { width: number; height: number } {
  if (preset === '1280x720') {
    return { width: 1280, height: 720 };
  }
  if (preset === 'auto') {
    const rect = stageEl?.getBoundingClientRect();
    const w = rect && rect.width > 100 ? Math.floor(rect.width) : Math.max(320, window.innerWidth - 24);
    const h = rect && rect.height > 100 ? Math.floor(rect.height) : Math.max(240, window.innerHeight - 80);
    return { width: w, height: h };
  }
  return { width: 854, height: 480 };
}

function bootstrapApp(): void {
  initLocale();
  initTheme();

  const appRoot = document.getElementById('app');
  if (!appRoot) {
    throw new Error('#app element not found');
  }

  appRoot.innerHTML = `
    <div id="launcher-view" class="ml-view"></div>
    <div id="game-view" class="ml-view is-hidden"></div>
  `;

  const launcherViewEl = document.getElementById('launcher-view')!;
  const gameViewEl = document.getElementById('game-view')!;

  let activeDownloadAbort: AbortController | null = null;
  let jvmStarted = false;
  let mainThreadJvmUsed = false;
  let allowUnload = false;
  let detachConsoleCapture: (() => void) | null = null;
  let launcherRef: ReturnType<typeof createLauncherView> | null = null;

  window.addEventListener('beforeunload', (e) => {
    if (jvmStarted && !allowUnload) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  const showView = (view: AppView): void => {
    launcherViewEl.classList.toggle('is-hidden', view !== 'launcher');
    gameViewEl.classList.toggle('is-hidden', view !== 'game');
    setThemeColorOverride(view === 'game' ? '#0a0a0a' : null);
  };

  const gameShell = createGameShell(gameViewEl, {
    isGameRunning: () => jvmStarted,
    onBackToLauncher: () => {
      if (jvmStarted || mainThreadJvmUsed) {
        allowUnload = true;
        window.location.reload();
        return;
      }
      gameShell.resetForRelaunch();
      launcherRef?.resetProgress();
      showView('launcher');
    },
  });

  const refreshCacheStats = async (launcher: ReturnType<typeof createLauncherView>): Promise<void> => {
    await ensureStorageReady().catch(() => {});
    const stats = await getCacheStats();
    launcher.setCacheStats(stats);
  };

  const handleLaunch = async (request: LaunchRequest): Promise<void> => {
    if (!isExtensionReady()) {
      launcher.setError(
        L(
          'MonaLauncher Web Helper 拡張機能が検出されません。拡張機能を導入・有効化してページを再読み込みしてください。',
          'MonaLauncher Web Helper extension was not detected. Please install and enable it, then reload the page.',
        ),
      );
      return;
    }

    if (!isEulaAccepted()) {
      launcher.setError(L('Minecraft EULA への同意が必要です。', 'You must agree to the Minecraft EULA.'));
      return;
    }

    launcher.setError(null);
    launcher.setBusy(true);
    activeDownloadAbort?.abort();
    activeDownloadAbort = new AbortController();

    try {
      let auth = request.auth;
      if (
        auth.mode === 'microsoft' &&
        typeof auth.expiresAt === 'number' &&
        Date.now() >= auth.expiresAt - 60_000
      ) {
        launcher.setProgress({
          stage: 'manifest',
          currentFile: L('Microsoft セッションを更新中...', 'Refreshing Microsoft session...'),
          completedFiles: 0,
          totalFiles: 1,
          downloadedBytes: 0,
          totalBytes: 0,
          sourceOrigin: 'login.microsoftonline.com',
          message: L('Microsoft セッションを更新中...', 'Refreshing Microsoft session...'),
        });
        try {
          auth = await refreshMicrosoftSession(auth, undefined, activeDownloadAbort.signal);
          launcher.setAuthProfile(auth);
        } catch (refreshErr) {
          if (isAbortError(refreshErr)) throw refreshErr;
          launcher.setAuthProfile(null);
          throw refreshErr;
        }
      }

      let fabric: FabricDownloadBundle | null = null;
      let mods: MountedModJar[] = [];
      let userMods: MountedModJar[] = [];
      let skipOptSlugs = new Set<string>();
      if (request.loader === 'fabric') {
        userMods = await getEnabledModJars();
        const disabledOptSlugs = getDisabledOptimizationModSlugs();
        skipOptSlugs = collectSkippedOptimizationSlugs(
          userMods.map((m) => ({
            enabled: true,
            modId: m.modId,
            modrinthSlug: m.modrinthSlug ?? null,
          })),
          disabledOptSlugs,
        );
      }

      const [bundle, loadedFabric, loadedOptMods] = await Promise.all([
        downloadMinecraft263({
          signal: activeDownloadAbort.signal,
          onProgress: (progress) => {
            launcher.setProgress(progress);
          },
        }),
        request.loader === 'fabric'
          ? downloadFabricLoader({
              mcVersion: TARGET_MC_VERSION,
              signal: activeDownloadAbort.signal,
            })
          : Promise.resolve(null),
        request.loader === 'fabric'
          ? downloadOptimizationMods({
              mcVersion: TARGET_MC_VERSION,
              skipSlugs: skipOptSlugs,
              signal: activeDownloadAbort.signal,
            })
          : Promise.resolve([] as MountedModJar[]),
      ]);
      fabric = loadedFabric;
      mods = request.loader === 'fabric' ? mergeFabricMods(loadedOptMods, userMods) : [];

      // Refresh cache stats in background so it doesn't stall JVM launch
      void refreshCacheStats(launcher);

      // Show the game canvas view FIRST and wait for layout so <canvas id="mc-canvas">
      // is visible with non-zero bounding dimensions before CheerpJ starts.
      showView('game');
      gameShell.setErrorBanner(null);
      gameShell.setStatus('booting', L('ブラウザキャンバスを準備中...', 'Preparing browser canvas...'));

      await nextAnimationFrame();
      await nextAnimationFrame();

      const stageEl = gameViewEl.querySelector<HTMLElement>('#mw-canvas-stage');
      const { width, height } = resolveCanvasResolution(request.resolution, stageEl);
      gameShell.setDimensions(width, height, request.resolution === 'auto');

      if (!detachConsoleCapture) {
        detachConsoleCapture = installConsoleLogCapture((entry) => {
          gameShell.appendLog(entry);
        });
      }

      jvmStarted = true;
      let firstFrameSeen = false;

      const { exitCode, executionMode } = await launchMinecraft263({
        bundle,
        loader: request.loader,
        graphicsBackend: request.graphicsBackend,
        executionMode: request.executionMode,
        fabric,
        mods,
        auth,
        network: request.network,
        canvas: gameShell.getCanvas(),
        width,
        height,
        onCanvasTransferred: () => gameShell.markCanvasTransferred(),
        onReplaceCanvas: (w, h) => gameShell.replaceCanvas(w, h),
        callbacks: {
          onStage: (stage, detail) => {
            gameShell.setBootStage(stage, detail);
          },
          onStats: (stats) => {
            gameShell.updateStats(stats);
          },
          onLog: (entry) => {
            gameShell.appendLog(entry);
          },
          onWindowTitle: (title) => {
            gameShell.setWindowTitle(title);
          },
          onPointerLockChange: (locked) => {
            gameShell.setPointerLocked(locked);
          },
          onRelativeMouseModeChange: (enabled) => {
            gameShell.setRelativeMouseMode(enabled);
          },
          onTextInputChange: (active) => {
            gameShell.setTextInputActive(active);
          },
          onInputEmitterReady: (emit) => {
            gameShell.setInputEmitter(emit);
          },
          onFrameSwapped: () => {
            if (!firstFrameSeen) {
              firstFrameSeen = true;
              gameShell.markFirstFrame();
            }
          },
          onOpenFileManager: (path) => {
            gameShell.openFileManager(path);
          },
          onVfsBridgeReady: (bridge) => {
            gameShell.setVfsBridge(bridge);
          },
          onGamepadChange: (connected, name) => {
            gameShell.setGamepadConnected(connected, name);
          },
        },
      });

      jvmStarted = false;
      if (executionMode === 'main') {
        mainThreadJvmUsed = true;
      }

      if (exitCode === 0) {
        if (mainThreadJvmUsed) {
          allowUnload = true;
          window.location.reload();
          return;
        }
        gameShell.resetForRelaunch();
        launcher.resetProgress();
        showView('launcher');
        void refreshCacheStats(launcher);
      } else {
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
        gameShell.setStatus(
          'error',
          L(`異常終了 (終了コード: ${exitCode})`, `Exited abnormally (exit code: ${exitCode})`),
        );
        gameShell.openDrawer(true);
      }
    } catch (err) {
      jvmStarted = false;
      if (isAbortError(err)) {
        launcher.resetProgress();
        launcher.setError(L('ダウンロードが中止されました。', 'Download was canceled.'));
        showView('launcher');
      } else {
        const message = err instanceof Error ? err.message : String(err);
        if (gameViewEl.classList.contains('is-hidden')) {
          launcher.setError(message);
        } else {
          const stack = err instanceof Error ? err.stack || err.message : String(err);
          gameShell.setStatus('error', L('起動エラー', 'Launch error'));
          gameShell.setErrorBanner(L(`起動に失敗しました: ${message}`, `Launch failed: ${message}`));
          gameShell.appendLog({
            timestamp: Date.now(),
            level: 'error',
            source: 'launcher',
            message: stack,
          });
          gameShell.openDrawer(true);
        }
      }
    } finally {
      activeDownloadAbort = null;
      launcher.setBusy(false);
    }
  };

  const launcher = createLauncherView(launcherViewEl, {
    eulaRecord: getEulaAcceptance(),
    onClearCache: async () => {
      await clearCache();
      await refreshCacheStats(launcher);
    },
    onLaunch: (request) => {
      void handleLaunch(request);
    },
    onAbortDownload: () => {
      activeDownloadAbort?.abort();
    },
  });
  launcherRef = launcher;

  showView('launcher');
  void refreshCacheStats(launcher);
}

bootstrapApp();
