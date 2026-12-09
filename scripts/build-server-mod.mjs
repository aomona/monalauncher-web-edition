import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const ROOT_DIR = resolve(import.meta.dirname, '..');
const MOD_DIR = join(ROOT_DIR, 'server-mod', 'fabric-26.4');
const SRC_DIR = join(MOD_DIR, 'src');
const NETTY_STUBS_DIR = join(MOD_DIR, 'compile-stubs');
const MIXIN_STUBS_DIR = join(ROOT_DIR, 'java-shim', 'compile-stubs', 'org', 'spongepowered');
const RESOURCES_DIR = join(MOD_DIR, 'resources');
const OUT_JAR = join(ROOT_DIR, 'public', 'monalauncher-ws-server-fabric-26.4.jar');

function collectJavaFiles(dir) {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJavaFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.java')) {
      files.push(full);
    }
  }
  return files;
}

function main() {
  mkdirSync(join(ROOT_DIR, 'public'), { recursive: true });
  const workRoot = mkdtempSync(join(tmpdir(), 'monalauncher-server-mod-'));
  const stubClasses = join(workRoot, 'stubs');
  const modStage = join(workRoot, 'stage');
  mkdirSync(stubClasses, { recursive: true });
  mkdirSync(modStage, { recursive: true });

  try {
    const stubFiles = [...collectJavaFiles(NETTY_STUBS_DIR), ...collectJavaFiles(MIXIN_STUBS_DIR)];
    const modSources = collectJavaFiles(SRC_DIR);
    if (modSources.length === 0) {
      throw new Error(`No Java sources found in ${SRC_DIR}`);
    }

    execFileSync('javac', ['--release', '21', '-d', stubClasses, ...stubFiles], {
      stdio: 'inherit',
    });
    execFileSync(
      'javac',
      ['--release', '21', '-cp', [stubClasses].join(delimiter), '-d', modStage, ...modSources],
      { stdio: 'inherit' },
    );

    if (existsSync(RESOURCES_DIR)) {
      cpSync(RESOURCES_DIR, modStage, { recursive: true });
    }

    rmSync(OUT_JAR, { force: true });
    execFileSync('jar', ['cf', OUT_JAR, '-C', modStage, '.'], { stdio: 'inherit' });
    console.log(`Built server mod JAR: ${OUT_JAR}`);
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

main();
