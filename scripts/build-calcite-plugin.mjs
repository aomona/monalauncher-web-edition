import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT_DIR = resolve(import.meta.dirname, '..');
const PLUGIN_DIR = join(ROOT_DIR, 'server-mod', 'calcite');
const SRC_FILE = join(PLUGIN_DIR, 'src', 'monalauncher_ws.c');
const MANIFEST_FILE = join(PLUGIN_DIR, 'plugin.toml');
const OUT_ARCHIVE = join(ROOT_DIR, 'public', 'monalauncher-ws-calcite.calcite');

const ZIG_TARGETS = [
  {
    name: 'linux-x64',
    zigTarget: 'x86_64-linux-gnu.2.34',
    outRel: 'native/linux-x64.so',
    flags: ['-shared', '-fPIC', '-lpthread'],
  },
  {
    name: 'linux-arm64',
    zigTarget: 'aarch64-linux-gnu.2.34',
    outRel: 'native/linux-arm64.so',
    flags: ['-shared', '-fPIC', '-lpthread'],
  },
  {
    name: 'macos-arm64',
    zigTarget: 'aarch64-macos',
    outRel: 'native/macos-arm64.dylib',
    flags: ['-dynamiclib', '-fPIC', '-lpthread'],
  },
  {
    name: 'macos-x64',
    zigTarget: 'x86_64-macos',
    outRel: 'native/macos-x64.dylib',
    flags: ['-dynamiclib', '-fPIC', '-lpthread'],
  },
  {
    name: 'windows-x64',
    zigTarget: 'x86_64-windows-gnu',
    outRel: 'native/windows-x64.dll',
    flags: ['-shared', '-lws2_32'],
  },
  {
    name: 'windows-arm64',
    zigTarget: 'aarch64-windows-gnu',
    outRel: 'native/windows-arm64.dll',
    flags: ['-shared', '-lws2_32'],
  },
];

function commandExists(cmd) {
  try {
    execFileSync(cmd, ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function hostNativeOutRel() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  if (process.platform === 'darwin') return `native/macos-${arch}.dylib`;
  if (process.platform === 'win32') return `native/windows-${arch}.dll`;
  return `native/linux-${arch}.so`;
}

function main() {
  if (!existsSync(SRC_FILE) || !existsSync(MANIFEST_FILE)) {
    throw new Error(`Missing Calcite plugin sources in ${PLUGIN_DIR}`);
  }

  mkdirSync(join(ROOT_DIR, 'public'), { recursive: true });
  const workRoot = mkdtempSync(join(tmpdir(), 'monalauncher-calcite-plugin-'));
  const stageDir = join(workRoot, 'stage');
  mkdirSync(join(stageDir, 'native'), { recursive: true });

  try {
    copyFileSync(MANIFEST_FILE, join(stageDir, 'plugin.toml'));
    const entries = ['plugin.toml'];

    const hasZig = commandExists('zig');
    if (hasZig) {
      for (const target of ZIG_TARGETS) {
        const outPath = join(stageDir, target.outRel);
        const args = [
          'cc',
          '-target',
          target.zigTarget,
          '-std=c11',
          '-O2',
          '-s',
          '-Wall',
          '-Wextra',
          '-Werror',
          '-fvisibility=hidden',
          SRC_FILE,
          '-o',
          outPath,
          ...target.flags,
        ];
        console.log(`[calcite-plugin] Building ${target.outRel} (${target.zigTarget})...`);
        execFileSync('zig', args, { stdio: 'inherit' });
        entries.push(target.outRel);
      }
    } else {
      const outRel = hostNativeOutRel();
      const outPath = join(stageDir, outRel);
      const isMac = process.platform === 'darwin';
      const args = [
        '-std=c11',
        '-O2',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-fvisibility=hidden',
        isMac ? '-dynamiclib' : '-shared',
        '-fPIC',
        SRC_FILE,
        '-o',
        outPath,
        '-lpthread',
      ];
      console.log(`[calcite-plugin] zig not found; building host target only (${outRel})...`);
      execFileSync('cc', args, { stdio: 'inherit' });
      entries.push(outRel);
    }

    rmSync(OUT_ARCHIVE, { force: true });
    execFileSync('zip', ['-X', '-q', OUT_ARCHIVE, ...entries], {
      cwd: stageDir,
      stdio: 'inherit',
    });
    execFileSync('unzip', ['-tq', OUT_ARCHIVE], { stdio: 'inherit' });

    const size = statSync(OUT_ARCHIVE).size;
    console.log(`Built Calcite plugin bundle: ${OUT_ARCHIVE} (${size} bytes, ${entries.length - 1} native targets)`);
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

main();
