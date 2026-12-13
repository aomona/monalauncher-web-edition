import type { MineWebCanvasHost, NativeRegistry } from './contracts';
import { createFreeTypeNatives } from './freetype';
import { createGlNatives } from './gl';
import { createNetNatives } from './net';
import { createOpenALNatives } from './openal';
import { createSdlNatives } from './sdl';
import { createShaderNatives } from './shader';
import { createStbNatives } from './stb';
import { createWebGpuNatives } from './webgpu';

export type {
  CheerpJNativeFn,
  MineWebCanvasHost,
  MineWebRuntimeStats,
  NativeRegistry,
  WebGpuSession,
} from './contracts';
export { createGlNatives } from './gl';
export { createNetNatives } from './net';
export { createShaderNatives } from './shader';
export { createSdlNatives } from './sdl';
export { createStbNatives } from './stb';
export { createFreeTypeNatives } from './freetype';
export { createOpenALNatives } from './openal';
export { createWebGpuNatives, initWebGpuSession } from './webgpu';

const NON_SYNC_DIRECT_NATIVES = new Set<string>([
  'Java_org_lwjgl_sdl_SdlBridge_glSwapWindow',
  'Java_org_lwjgl_webgpu_WebGpuBridge_presentSurface',
  'Java_org_lwjgl_opengl_WebGLBridge_glClientWaitSync',
  'Java_org_lwjgl_system_MineWebNetBridge_selectorWait',
  'Java_org_lwjgl_system_MineWebNetBridge_socketWaitConnect',
  'Java_org_lwjgl_system_MineWebNetBridge_socketReadBlocking',
  'Java_org_lwjgl_stb_StbBridge_loadFromMemory',
  'Java_org_lwjgl_util_freetype_FreeTypeBridge_newMemoryFace',
  'Java_org_lwjgl_util_freetype_FreeTypeBridge_loadGlyph',
]);

/**
 * Create the complete CheerpJ 5.0 native bridge registry for MineWeb.
 */
export function createAllWebNatives(host: MineWebCanvasHost): NativeRegistry {
  const glNatives = createGlNatives(host);
  const webgpuNatives = host.webGpuOverrideNatives ?? createWebGpuNatives(host);
  const shaderNatives = createShaderNatives();
  const sdlNatives = createSdlNatives(host);
  const openalNatives = createOpenALNatives(host.audioBridge);
  const netNatives = createNetNatives();
  const stbNatives = createStbNatives(host.computePool);
  const freetypeNatives = createFreeTypeNatives();

  // Only zero-throw synchronous natives opt into direct CheerpJ sync dispatch;
  // Promise-returning functions and throwing bridges stay on CheerpJ's standard yp() wrapper.
  for (const group of [glNatives, webgpuNatives, shaderNatives, sdlNatives, openalNatives, netNatives, stbNatives, freetypeNatives]) {
    for (const [name, fn] of Object.entries(group)) {
      if (typeof fn === 'function' && !NON_SYNC_DIRECT_NATIVES.has(name)) {
        (fn as unknown as { __mwSyncDirect?: number }).__mwSyncDirect = 1;
      }
    }
  }

  return {
    Java_dev_mineweb_visibility_VisibilityBridge_resolve: (_lib, cells) =>
      host.computePool?.sections?.visibility?.resolve(cells) ?? -1,
    ...glNatives,
    ...webgpuNatives,
    ...shaderNatives,
    ...sdlNatives,
    ...stbNatives,
    ...freetypeNatives,
    ...openalNatives,
    ...netNatives,
  };
}
