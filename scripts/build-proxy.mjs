import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT_DIR = resolve(import.meta.dirname, '..');
const SOURCE_PROXY = join(ROOT_DIR, 'scripts', 'ws-tcp-proxy.mjs');
const TARGETS = [
  { path: join(ROOT_DIR, 'public', 'ws-tcp-proxy.mjs'), executable: false },
  { path: join(ROOT_DIR, 'packages', 'monalauncher-proxy', 'bin', 'monalauncher-proxy.mjs'), executable: true },
];

function main() {
  try {
    chmodSync(SOURCE_PROXY, 0o755);
  } catch {
    // Ignore on filesystems without POSIX chmod
  }

  for (const target of TARGETS) {
    mkdirSync(dirname(target.path), { recursive: true });
    copyFileSync(SOURCE_PROXY, target.path);
    if (target.executable) {
      try {
        chmodSync(target.path, 0o755);
      } catch {
        // Ignore on Windows
      }
    }
    console.log(`Synced standalone proxy: ${target.path}`);
  }
}

main();
