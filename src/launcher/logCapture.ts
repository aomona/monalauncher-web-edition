export type BootStage =
  | 'loading-runtime'
  | 'fetching-shim'
  | 'init-jvm'
  | 'mounting-vfs'
  | 'starting-main'
  | 'running'
  | 'exited';

export interface LogEntry {
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  source: 'jvm' | 'launcher' | 'native';
  message: string;
}

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || arg.message;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function installConsoleLogCapture(onLog: (entry: LogEntry) => void): () => void {
  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);
  let insideCapture = false;

  const forward = (level: 'info' | 'warn' | 'error', args: unknown[]): void => {
    if (insideCapture) return;
    insideCapture = true;
    try {
      const msg = args.map(formatConsoleArg).join(' ');
      if (msg.trim().length > 0) {
        const mw = globalThis as unknown as {
          __mwSetWorldLoading?: (v: boolean) => void;
          __mwSetInWorld?: (v: boolean) => void;
          __mwIsWorldLoading?: boolean;
          __mwWorldLoadLoggedInAt?: number;
          __mwLevelLoadingAt?: number;
        };
        if (msg.includes('Starting integrated minecraft server')) {
          mw.__mwIsWorldLoading = true;
          mw.__mwWorldLoadLoggedInAt = 0;
          mw.__mwLevelLoadingAt = 0;
          mw.__mwSetWorldLoading?.(true);
        } else if (msg.includes('logged in with entity')) {
          mw.__mwWorldLoadLoggedInAt = Date.now();
          mw.__mwSetInWorld?.(true);
        } else if (msg.includes('Stopping server')) {
          mw.__mwIsWorldLoading = false;
          mw.__mwWorldLoadLoggedInAt = 0;
          mw.__mwLevelLoadingAt = 0;
          mw.__mwSetWorldLoading?.(false);
          mw.__mwSetInWorld?.(false);
        }
        onLog({
          timestamp: Date.now(),
          level,
          source: 'jvm',
          message: msg,
        });
      }
    } finally {
      insideCapture = false;
    }
  };

  console.log = (...args: unknown[]) => {
    origLog(...args);
    forward('info', args);
  };
  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    forward('warn', args);
  };
  console.error = (...args: unknown[]) => {
    origError(...args);
    forward('error', args);
  };

  return () => {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  };
}
