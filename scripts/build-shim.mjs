import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const srcDir = join(root, 'java-shim', 'src');
const stubsDir = join(root, 'java-shim', 'compile-stubs');
const webgpuSrcDir = join(root, 'java-shim', 'webgpu-src');
const webgpuVanillaDir = join(root, 'java-shim', 'webgpu-vanilla');
const webgpuFabricDir = join(root, 'java-shim', 'webgpu-fabric');
const webgpuFabricResources = join(webgpuFabricDir, 'resources');

const buildDir = join(root, 'java-shim', 'build');
const outJar = join(root, 'public', 'lwjgl-web-shim.jar');
const gameShimOutJar = join(root, 'public', 'mineweb-game-shim.jar');
const webgpuVanillaOutJar = join(root, 'public', 'mineweb-webgpu-shim.jar');
const webgpuFabricOutJar = join(root, 'public', 'mineweb-webgpu-fabric.jar');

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

const javaFiles = collectJavaFiles(srcDir);
if (javaFiles.length === 0) {
  console.log('No java-shim sources yet, skipping build.');
  process.exit(0);
}

rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });
mkdirSync(join(root, 'public'), { recursive: true });

const workRoot = mkdtempSync(join(tmpdir(), 'mineweb-shim-build-'));
const stubClasses = join(workRoot, 'stubs');
const webgpuClasses = join(workRoot, 'webgpu-src');
const vanillaClasses = join(workRoot, 'webgpu-vanilla');
const fabricClasses = join(workRoot, 'webgpu-fabric');
const vanillaStage = join(workRoot, 'stage-vanilla');
const fabricStage = join(workRoot, 'stage-fabric');

for (const d of [stubClasses, webgpuClasses, vanillaClasses, fabricClasses, vanillaStage, fabricStage]) {
  mkdirSync(d, { recursive: true });
}

try {
  const allStubs = collectJavaFiles(stubsDir);
  const vkStubPrefix = join(stubsDir, 'org', 'lwjgl', 'vulkan');
  const vkStubs = allStubs.filter((f) => f.startsWith(vkStubPrefix));
  const otherStubs = allStubs.filter((f) => !f.startsWith(vkStubPrefix));

  if (vkStubs.length > 0) {
    execFileSync('javac', ['--release', '21', '-d', stubClasses, ...vkStubs], {
      stdio: 'inherit',
    });
  }
  execFileSync('javac', ['--release', '21', '-cp', stubClasses, '-d', buildDir, ...javaFiles], {
    stdio: 'inherit',
  });
  execFileSync('jar', ['cf', outJar, '-C', buildDir, '.'], { stdio: 'inherit' });
  execFileSync('jar', ['cf', gameShimOutJar, '-C', buildDir, 'oshi'], { stdio: 'inherit' });

  if (otherStubs.length > 0) {
    execFileSync(
      'javac',
      ['--release', '21', '-cp', [buildDir, stubClasses].join(delimiter), '-d', stubClasses, ...otherStubs],
      { stdio: 'inherit' },
    );
  }

  const webgpuFiles = collectJavaFiles(webgpuSrcDir);
  if (webgpuFiles.length > 0) {
    execFileSync(
      'javac',
      ['--release', '21', '-cp', [buildDir, stubClasses].join(delimiter), '-d', webgpuClasses, ...webgpuFiles],
      { stdio: 'inherit' },
    );

    const vanillaFiles = collectJavaFiles(webgpuVanillaDir);
    if (vanillaFiles.length > 0) {
      execFileSync(
        'javac',
        ['--release', '21', '-cp', [webgpuClasses, buildDir, stubClasses].join(delimiter), '-d', vanillaClasses, ...vanillaFiles],
        { stdio: 'inherit' },
      );
      cpSync(webgpuClasses, vanillaStage, { recursive: true });
      cpSync(vanillaClasses, vanillaStage, { recursive: true });
      execFileSync('jar', ['cf', webgpuVanillaOutJar, '-C', vanillaStage, '.'], { stdio: 'inherit' });
    }

    const fabricFiles = collectJavaFiles(webgpuFabricDir).filter((f) => !f.startsWith(webgpuFabricResources));
    if (fabricFiles.length > 0) {
      execFileSync(
        'javac',
        [
          '--release',
          '21',
          '-cp',
          [webgpuClasses, vanillaClasses, buildDir, stubClasses].join(delimiter),
          '-d',
          fabricClasses,
          ...fabricFiles,
        ],
        { stdio: 'inherit' },
      );
      cpSync(webgpuClasses, fabricStage, { recursive: true });
      cpSync(fabricClasses, fabricStage, { recursive: true });
      if (existsSync(webgpuFabricResources)) {
        cpSync(webgpuFabricResources, fabricStage, { recursive: true });
      }
      execFileSync('jar', ['cf', webgpuFabricOutJar, '-C', fabricStage, '.'], { stdio: 'inherit' });
    }
  }
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}

console.log(
  `Built ${outJar}, ${gameShimOutJar}, ${webgpuVanillaOutJar}, and ${webgpuFabricOutJar} from ${javaFiles.length} base Java sources.`,
);
