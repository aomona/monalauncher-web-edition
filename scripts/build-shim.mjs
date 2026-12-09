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
const compatFabricDir = join(root, 'java-shim', 'compat-fabric');
const compatFabricResources = join(compatFabricDir, 'resources');
const compatVanillaDir = join(root, 'java-shim', 'compat-vanilla');

const buildDir = join(root, 'java-shim', 'build');
const outJar = join(root, 'public', 'lwjgl-web-shim.jar');
const gameShimOutJar = join(root, 'public', 'mineweb-game-shim.jar');
const webgpuVanillaOutJar = join(root, 'public', 'mineweb-webgpu-shim.jar');
const webgpuFabricOutJar = join(root, 'public', 'mineweb-webgpu-fabric.jar');
const compatFabricOutJar = join(root, 'public', 'mineweb-compat-fabric.jar');
const compatVanillaOutJar = join(root, 'public', 'mineweb-compat-vanilla.jar');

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
const compatClasses = join(workRoot, 'compat-fabric');
const compatStage = join(workRoot, 'stage-compat');
const compatVanillaClasses = join(workRoot, 'compat-vanilla');

for (const d of [stubClasses, webgpuClasses, vanillaClasses, fabricClasses, vanillaStage, fabricStage, compatClasses, compatStage, compatVanillaClasses]) {
  mkdirSync(d, { recursive: true });
}

try {
  const allStubs = collectJavaFiles(stubsDir);
  const vkStubPrefix = join(stubsDir, 'org', 'lwjgl', 'vulkan');
  const jnaStubPrefix = join(stubsDir, 'com', 'sun', 'jna');
  const authlibStubPrefix = join(stubsDir, 'com', 'mojang', 'authlib');
  const t2sStubPrefix = join(stubsDir, 'com', 'mojang', 'text2speech');
  const isPreSrcStub = (f) =>
    f.startsWith(vkStubPrefix) ||
    f.startsWith(jnaStubPrefix) ||
    f.startsWith(authlibStubPrefix) ||
    f.startsWith(t2sStubPrefix);
  const preSrcStubs = allStubs.filter(isPreSrcStub);
  const otherStubs = allStubs.filter((f) => !isPreSrcStub(f));

  if (preSrcStubs.length > 0) {
    execFileSync('javac', ['--release', '21', '-d', stubClasses, ...preSrcStubs], {
      stdio: 'inherit',
    });
  }
  execFileSync('javac', ['--release', '21', '-cp', stubClasses, '-d', buildDir, ...javaFiles], {
    stdio: 'inherit',
  });
  execFileSync('jar', ['cf', outJar, '-C', buildDir, '.'], { stdio: 'inherit' });
  execFileSync('jar', ['cf', gameShimOutJar, '-C', buildDir, 'oshi', '-C', buildDir, 'com'], { stdio: 'inherit' });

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

  const compatFiles = collectJavaFiles(compatFabricDir).filter((f) => !f.startsWith(compatFabricResources));
  if (compatFiles.length > 0) {
    execFileSync(
      'javac',
      [
        '--release',
        '21',
        '-cp',
        [buildDir, stubClasses].join(delimiter),
        '-d',
        compatClasses,
        ...compatFiles,
      ],
      { stdio: 'inherit' },
    );
    cpSync(compatClasses, compatStage, { recursive: true });
    if (existsSync(compatFabricResources)) {
      cpSync(compatFabricResources, compatStage, { recursive: true });
    }
    execFileSync('jar', ['cf', compatFabricOutJar, '-C', compatStage, '.'], { stdio: 'inherit' });
  }

  const compatVanillaFiles = collectJavaFiles(compatVanillaDir);
  if (compatVanillaFiles.length > 0) {
    execFileSync(
      'javac',
      [
        '--release',
        '21',
        '-cp',
        [buildDir, stubClasses].join(delimiter),
        '-d',
        compatVanillaClasses,
        ...compatVanillaFiles,
      ],
      { stdio: 'inherit' },
    );
    execFileSync('jar', ['cf', compatVanillaOutJar, '-C', compatVanillaClasses, '.'], { stdio: 'inherit' });
  }
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}

console.log(
  `Built ${outJar}, ${gameShimOutJar}, ${webgpuVanillaOutJar}, ${webgpuFabricOutJar}, ${compatFabricOutJar}, and ${compatVanillaOutJar} from ${javaFiles.length} base Java sources.`,
);
