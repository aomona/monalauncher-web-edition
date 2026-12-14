/// <reference types="vite/client" />
import { extensionFetch } from '../extension/bridge';
import { L } from '../i18n';
import { createAllWebNatives } from '../natives/index';
import { initWebGpuSession } from '../natives/webgpu';
import { initWebGpuRenderWorker, type WebGpuWorkerHandle } from '../natives/webgpuProxy';
import { configureMineWebNet, fetchJavaHttp, patchCheerpOSSource, resolveQuickPlayTarget } from '../natives/net';
import { createAes128Cfb8 } from '../natives/aesCfb8';
import { preloadShaderCache } from '../natives/shader';
import { upgradeFilesMountToOpfs } from '../storage/opfsVfs';
import {
  attachComputePoolToKernels,
  installGlobalComputeKernels,
  type MwComputeKernels,
} from '../wasm/kernels';
import { getActiveCacheBackend, getCachedFile } from '../mojang/cache';
import { fetchAndCacheResourceObject } from '../mojang/downloader';
import type {
  MineWebCanvasHost,
  NativeRegistry,
  WebGpuSession,
  WorkerAudioBridge,
  WorkerInputBridge,
} from '../natives/contracts';
import type { MinecraftDownloadBundle } from '../mojang/downloader';
import type { AuthProfile, NetworkSettings } from '../mojang/auth';
import type { FabricDownloadBundle } from '../mods/fabric';
import type { ModLoaderType, MountedModJar } from '../mods/store';
import {
  getStoredGraphicsBackend,
  type GraphicsBackendPreference,
  type ResolvedGraphicsBackend,
} from '../ui/graphicsBackend';
import type { ComputePool } from '../workers/computePool';
import type { BootCallbacks } from './launch';
import type { BootStage, LogEntry } from './logCapture';
export { installConsoleLogCapture, type BootStage, type LogEntry } from './logCapture';
export type { BootCallbacks, LaunchOptions } from './launch';

export const CHEERPJ_BASE_URL = 'https://cjrtnc.leaningtech.com/5.0';
export const CHEERPJ_LOADER_URL = `${CHEERPJ_BASE_URL}/loader.js`;
export const LWJGL_SHIM_JAR_URL = '/lwjgl-web-shim.jar';
const GAME_SHIM_JAR_URL = '/mineweb-game-shim.jar';
const COMPAT_FABRIC_JAR_URL = '/mineweb-compat-fabric.jar';
const COMPAT_VANILLA_JAR_URL = '/mineweb-compat-vanilla.jar';
const WEBGPU_SHIM_JAR_URL = '/mineweb-webgpu-shim.jar';
const WEBGPU_FABRIC_JAR_URL = '/mineweb-webgpu-fabric.jar';

const MINEWEB_LOG4J2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Configuration status="WARN" shutdownHook="disable">
    <Appenders>
        <Console name="SysOut" target="SYSTEM_OUT">
            <PatternLayout pattern="[%d{HH:mm:ss}] [%t/%level]: %msg{nolookups}%n%ex" />
        </Console>
    </Appenders>
    <Loggers>
        <Root level="info" includeLocation="false">
            <filters>
                <MarkerFilter marker="NETWORK_PACKETS" onMatch="DENY" onMismatch="NEUTRAL" />
            </filters>
            <AppenderRef ref="SysOut"/>
        </Root>
    </Loggers>
</Configuration>
`;

export interface RuntimeLaunchOptions {
  bundle: MinecraftDownloadBundle;
  loader?: ModLoaderType;
  graphicsBackend?: GraphicsBackendPreference;
  fabric?: FabricDownloadBundle | null;
  mods?: MountedModJar[];
  auth: AuthProfile;
  network?: NetworkSettings;
  canvas: HTMLCanvasElement | OffscreenCanvas;
  launchWidth: number;
  launchHeight: number;
  requestFreshCanvas?: (width: number, height: number) => Promise<OffscreenCanvas | null>;
  inputBridge?: WorkerInputBridge;
  audioBridge?: WorkerAudioBridge;
  computePool?: ComputePool;
  callbacks?: BootCallbacks;
}

interface CheerpJFileRef {
  parent?: unknown;
  fileLength?: number;
  permType?: number;
  inodeId?: number;
  push?: (name: string) => void;
}

interface CheerpJFileDataInstance {
  mount: unknown;
  data: Uint8Array | null;
  length: number;
  inodeId: number;
}

interface CheerpJFileDataConstructor {
  new (
    parent: unknown,
    path: string,
    len: number,
    inodeId: number,
    permType: number,
    lastModified: number,
    uid: number,
    gid: number,
  ): CheerpJFileDataInstance;
  S_IFDIR: number;
  S_IFREG: number;
}

interface LazyStrFileMeta {
  sha1: string;
  size: number;
  key: string;
}

interface StrMountHandle {
  mountFile: (fullPath: string, data: Uint8Array) => void;
  mountLazyFile: (fullPath: string, lazy: LazyStrFileMeta) => void;
  ensureDir: (fullPath: string) => void;
}

interface CheerpJStrMount {
  mountPoint: string;
  files: Record<string, { inodeId: number; data?: Uint8Array; lazy?: LazyStrFileMeta }>;
  lastInode: number;
  mountOps: {
    statAsync: (mp: CheerpJStrMount, path: string, fileRef: CheerpJFileRef, cb: () => void) => void;
    listAsync: (mp: CheerpJStrMount, path: string, fileRef: string[], cb: () => void) => void;
    makeFileData: (
      mp: CheerpJStrMount,
      path: string,
      mode: number,
      uid: number,
      gid: number,
      cb: (fileData: CheerpJFileDataInstance | null) => void,
    ) => void;
    createDirAsync: null;
    renameAsync: null;
    linkAsync: null;
    unlinkAsync: null;
  };
  inodeOps: {
    readAsync: (
      fileData: CheerpJFileDataInstance,
      fileOffset: number,
      buf: Uint8Array | Record<number, number>,
      off: number,
      len: number,
      flags: number,
      cb: (bytesRead: number) => void,
    ) => void;
    writeAsync: null;
    close: null;
  };
  clearCached: (fileName: string) => void;
  __minewebDirTree?: Map<string, { inodeId: number; children: Set<string> }>;
}

export interface CheerpJInitOptions {
  version?: number;
  javaProperties?: string[];
  natives?: NativeRegistry;
}

interface CheerpJRuntimeModule {
  cj3Init: (
    options: CheerpJInitOptions,
    baseUrl: string,
    module: CheerpJRuntimeModule,
  ) => Promise<void>;
  cheerpjRunMain?: (
    className: string,
    classPath: string,
    ...args: string[]
  ) => Promise<number>;
  cheerpjRunJar?: (...args: unknown[]) => Promise<number>;
  cheerpjRunLibrary?: (...args: unknown[]) => Promise<unknown>;
  cheerpjCreateDisplay?: (...args: unknown[]) => unknown;
  cjFileBlob?: (...args: unknown[]) => unknown;
  cjGetRuntimeResources?: (...args: unknown[]) => unknown;
  cjGetProguardConfiguration?: (...args: unknown[]) => unknown;
  dumpMethod?: (...args: unknown[]) => unknown;
  dumpClass?: (...args: unknown[]) => unknown;
  dumpVT?: (...args: unknown[]) => unknown;
  dumpWasmGCObj?: (...args: unknown[]) => unknown;
  dumpAllThreads?: (...args: unknown[]) => unknown;
}

interface CheerpJCj3Namespace {
  default: (opts: { absPath?: string; buffer?: ArrayBuffer }) => Promise<CheerpJRuntimeModule>;
}

export interface CheerpJProfileMethodEntry {
  methodPtr: number;
  className: string;
  methodName: string;
  descriptor: string;
  codeLen: number;
  calls: number;
  totalMs: number;
  selfMs: number;
  avgMs: number;
  osrBlocks: number;
  jitSkippedReason?: string;
}

export interface CheerpJProfileReport {
  active: boolean;
  durationMs: number;
  totalInterpretedCalls: number;
  totalInterpretedMs: number;
  topInterpreted: CheerpJProfileMethodEntry[];
  jitCompiledCount: number;
  jitCompiledOsrCount: number;
  rejitCount: number;
  preemptYields: number;
  serverPreemptYields: number;
  fastIntrinsicsInstalled: number;
  jitSkipped: {
    total: number;
    t255Overflow: Array<{ name: string; codeLen: number }>;
    codeLenGuard: Array<{
      methodPtr: number;
      className: string;
      methodName: string;
      codeLen: number;
      wholeOnly: boolean;
    }>;
    cppErrors: Array<{
      methodPtr: number;
      className: string;
      methodName: string;
      error: string;
    }>;
    evalErrors: Array<{
      methodPtr: number;
      className: string;
      methodName: string;
    }>;
    syntaxRepaired: number;
  };
}

declare global {
  var cheerpjInit: ((options: CheerpJInitOptions) => Promise<void>) | undefined;
  var cheerpjRunMain:
    | ((className: string, classPath: string, ...args: string[]) => Promise<number>)
    | undefined;
  var cheerpjRunJar: ((...args: unknown[]) => Promise<number>) | undefined;
  var cheerpjRunLibrary: ((...args: unknown[]) => Promise<unknown>) | undefined;
  var cheerpjCreateDisplay: ((...args: unknown[]) => unknown) | undefined;
  var cjFileBlob: ((...args: unknown[]) => unknown) | undefined;
  var cjGetRuntimeResources: ((...args: unknown[]) => unknown) | undefined;
  var cjGetProguardConfiguration: ((...args: unknown[]) => unknown) | undefined;
  var dumpMethod: ((...args: unknown[]) => unknown) | undefined;
  var dumpClass: ((...args: unknown[]) => unknown) | undefined;
  var dumpVT: ((...args: unknown[]) => unknown) | undefined;
  var dumpWasmGCObj: ((...args: unknown[]) => unknown) | undefined;
  var dumpAllThreads: ((...args: unknown[]) => unknown) | undefined;
  var cheerpOSAddStringFile: ((name: string, data: Uint8Array | string) => void) | undefined;
  var cheerpjFSMounts: CheerpJStrMount[] | undefined;
  var CheerpJFileData: CheerpJFileDataConstructor | undefined;
  var __mwProfileStart: (() => { active: boolean; startedAt: number }) | undefined;
  var __mwProfileStop: (() => CheerpJProfileReport) | undefined;
  var __mwProfileReport: ((topN?: number) => CheerpJProfileReport) | undefined;
  var __mwProfT255Skips: Array<{ name: string; codeLen: number }> | undefined;
  var __mwJitSyntaxRepaired: number | undefined;
  var __mwKernels: MwComputeKernels | undefined;
  var __mwOpfsVfsEnabled: boolean | undefined;
}

let cheerpjScriptPromise: Promise<void> | null = null;
let cheerpjInitialized = false;

let jitOverflowGuardInstalled = false;
let jitOverflowFallbackCb: ((name: string, len: number) => void) | undefined;
let jitSyntaxRepairedCb: ((count: number) => void) | undefined;
let jitSyntaxRepairedCount = 0;

function hasDuplicateCheerpJFrame(code: string): boolean {
  const seen = new Set<string>();
  const re = /\bvar (t\d+)p=/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    if (seen.has(match[1])) {
      return true;
    }
    seen.add(match[1]);
  }
  return false;
}

/**
 * Fix CheerpJ 5.0 JS JIT codegen bug when an inlined method contains a try/catch block
 * followed by a bailout/stub guard, emitting invalid JS like:
 *   `if((tN!==0)){}catch(e){$j3b(...)} <callerBody> }<throwTail> }catch(e){...}`
 * Repacking into balanced try/catch blocks allows V8 TurboFan to JIT-compile hot packet handlers.
 */
function fixCheerpJInlinedTryCatchSyntax(code: string): string | null {
  let cur = code;
  let modified = false;

  for (let pass = 0; pass < 8; pass++) {
    const m = /if\(\((t\d+)(!==|===)0\)\)\{\}catch\(e\)\{/.exec(cur);
    if (!m) break;

    const condVar = m[1];
    const invertedOp = m[2] === '!==' ? '===' : '!==';
    const ifStart = m.index;
    let pos = ifStart + `if((${condVar}${m[2]}0)){}`.length;

    const catches: string[] = [];
    while (cur.startsWith('catch(e){', pos)) {
      let depth = 0;
      let endBrace = -1;
      for (let i = pos + 'catch(e)'.length; i < cur.length; i++) {
        const ch = cur[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endBrace = i;
            break;
          }
        }
      }
      if (endBrace === -1) return null;
      catches.push(cur.slice(pos, endBrace + 1));
      pos = endBrace + 1;
      if (cur[pos] === '\n') pos++;
      if (cur[pos] === '}' && cur.startsWith('catch(e){', pos + 1)) {
        pos++;
      }
    }
    if (catches.length === 0) return null;

    const callerBodyStart = pos;
    let depth = 0;
    let callerBodyEnd = -1;
    for (let i = callerBodyStart; i < cur.length; i++) {
      const ch = cur[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        if (depth === 0) {
          callerBodyEnd = i;
          break;
        }
        depth--;
      }
    }
    if (callerBodyEnd === -1) return null;
    const callerBody = cur.slice(callerBodyStart, callerBodyEnd);

    const tailStart = callerBodyEnd + 1;
    depth = 0;
    let tailEnd = -1;
    for (let i = tailStart; i < cur.length; i++) {
      const ch = cur[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        if (depth === 0) {
          tailEnd = i;
          break;
        }
        depth--;
      }
    }
    if (tailEnd === -1) return null;
    const throwTail = cur.slice(tailStart, tailEnd);

    const closedCatches = catches.map((c) => '}' + c).join('\n');
    cur =
      cur.slice(0, ifStart) +
      `if((${condVar}${invertedOp}0)){\n${throwTail}\n}` +
      closedCatches +
      '\n' +
      callerBody +
      '\n' +
      cur.slice(tailEnd);
    modified = true;
  }

  return modified ? cur : null;
}

/**
 * Work around CheerpJ 5.0's 8-bit JS JIT register allocator bug where very large
 * inlined methods (e.g. SnbtGrammar.createParser) hit t255 and wrap back onto t5,
 * and auto-repair inlined try/catch SyntaxErrors in packet handlers before eval.
 */
function installCheerpJJitOverflowGuard(
  onFallback?: (name: string, len: number) => void,
  onSyntaxRepaired?: (count: number) => void,
): void {
  jitOverflowFallbackCb = onFallback;
  jitSyntaxRepairedCb = onSyntaxRepaired;
  if (jitOverflowGuardInstalled || typeof globalThis.eval !== 'function') {
    return;
  }
  jitOverflowGuardInstalled = true;
  const originalEval = globalThis.eval;
  globalThis.eval = function guardedCheerpJEval(code: string): unknown {
    if (
      typeof code === 'string' &&
      (code.startsWith('(function J_') ||
        code.startsWith('(function B_') ||
        code.startsWith("(function(a){'use strict';"))
    ) {
      if (
        code.length > 8192 &&
        (code.includes(',t255=') ||
          code.includes(';t255=') ||
          code.includes('var t255=') ||
          hasDuplicateCheerpJFrame(code))
      ) {
        const paren = code.indexOf('(', 10);
        const fnName = code.startsWith('(function ')
          ? code.slice(10, paren > 10 ? paren : 32)
          : 'OSR_block';
        const skips = (globalThis.__mwProfT255Skips ??= []);
        if (skips.length < 200) {
          skips.push({ name: fnName, codeLen: code.length });
        }
        jitOverflowFallbackCb?.(fnName, code.length);
        throw new Error('MineWeb: skipped CheerpJ JIT method with uint8 register overflow');
      }
      try {
        return originalEval.call(globalThis, code);
      } catch (err) {
        if (err instanceof SyntaxError && code.includes('){}catch(e){')) {
          const fixed = fixCheerpJInlinedTryCatchSyntax(code);
          if (fixed) {
            const compiled = originalEval.call(globalThis, fixed);
            jitSyntaxRepairedCount++;
            globalThis.__mwJitSyntaxRepaired = jitSyntaxRepairedCount;
            jitSyntaxRepairedCb?.(jitSyntaxRepairedCount);
            return compiled;
          }
        }
        throw err;
      }
    }
    return originalEval.call(globalThis, code);
  } as typeof eval;
}

const CHEERPJ_IFACE_DISPATCH_TARGET = 'if((y|0)!=(0|0)){if((HEAP32[20+y>>2]|0)!==0){';
const CHEERPJ_IFACE_DISPATCH_PATCHED =
  'if((y|0)!=(0|0)){if((HEAP32[20+y>>2]|0)!==0&&(HEAP32[40+y>>2]|0)!==0){';

const CHEERPJ_UNPARK_TARGET =
  'f=uN(h);a=f.i27|0;c=(a&65535)>>>8;if((c&8)!==0)f.i27=a&62208;else if((c&16)===0)f.i27=a|4096;';
const CHEERPJ_UNPARK_PATCHED =
  'f=uN(h);if(f===null)return;a=f.i27|0;c=(a&65535)>>>8;if((c&8)!==0)f.i27=a&62208;else if((c&16)===0)f.i27=a|4096;';

const CHEERPJ_ZK_KEY_TARGET = 'c=new Function(aA,av,B);a=aT(h|0);M[a]=c;c=j;f=K;';
const CHEERPJ_ZK_KEY_PATCHED = 'c=new Function(aA,av,B);a=aT(h|0);M[a]=c;M["__k_"+a]=j+f;c=j;f=K;';

const CHEERPJ_IR_HEAD_TARGET =
  'function ir(r,p){var R=null,y=null,v=null,z=0,j=0,E=0,K=0,a=0,n=null,B=null,t=null,l=null,f=0,H=null,M=null,c=0,h=0;R=ay();y=-64+R|0;P(y);a=r.a29|0;v=r.a28;n=v[14];if(n!==null)n=n;else n=aK(r,5);';
const CHEERPJ_IR_HEAD_PATCHED =
  'function ir(r,p){var R=null,y=null,v=null,z=0,j=0,E=0,K=0,a=0,n=null,B=null,t=null,l=null,f=0,H=null,M=null,c=0,h=0;v=r.a28;n=v[14];if(n===null)n=aK(r,5);var _nm,_tp,_cl;if(p!==null&&typeof p==="object"){var _kc=n.__k_clazz,_kn=n.__k_name,_kt=n.__k_type;if(_kc!==undefined&&_kn!==undefined&&_kt!==undefined){_cl=p[_kc];_nm=p[_kn];_tp=p[_kt];}else{_cl=n.clazz(p);_nm=n.name(p);_tp=n.type(p);}if(p.__mwm&&p.__mwc===_cl&&p.__mwn===_nm&&p.__mwt===_tp)return p.__mwm|0;}R=ay();y=-64+R|0;P(y);a=r.a29|0;';

const CHEERPJ_IR_TAIL_TARGET = 'aY(j);aY(z);P(R);return a|0;}function i6(';
const CHEERPJ_IR_TAIL_PATCHED =
  'aY(j);aY(z);P(R);if((a|0)!==0&&p!==null&&typeof p==="object"){p.__mwc=_cl;p.__mwn=_nm;p.__mwt=_tp;p.__mwm=a|0;}return a|0;}function i6(';

const CHEERPJ_LD_TARGET =
  'function lD(f,c){var l=0,h=null,j=null,a=null;h=c[0];j=f.a28;a=j[25];if(a!==null)a=a;else a=aK(f,16);h=a.form(h);a=j[26];if(a!==null)a=a;else a=aK(f,17);h=a.vmentry(h);j=[0];j[0]=((ir(f,h)|0)|0);l=HEAP32[20+(j[0]|0)>>2]|0;h=f.a3;h=h[0+l|0].apply(null, c);return h;}';
const CHEERPJ_LD_PATCHED =
  'var __mwAmpSlotFn=null,__mwAmpKeyRe=/^[A-Za-z_$][A-Za-z0-9_$]*$/;' +
  'function __mwTryBuildAmpSlot(j){var af=j[25],av=j[26],am=j[14];if(af!==null&&af!==undefined&&av!==null&&av!==undefined&&am!==null&&am!==undefined){var kf=af.__k_form,kv=av.__k_vmentry,kc=am.__k_clazz,kn=am.__k_name,kt=am.__k_type;if(kf!==undefined&&kv!==undefined&&kc!==undefined&&kn!==undefined&&kt!==undefined&&__mwAmpKeyRe.test(kf)&&__mwAmpKeyRe.test(kv)&&__mwAmpKeyRe.test(kc)&&__mwAmpKeyRe.test(kn)&&__mwAmpKeyRe.test(kt)){__mwAmpSlotFn=new Function("f","mh","ir","HEAP32","var lf=mh."+kf+";if(lf===null||lf===undefined)return -1;var mn=lf."+kv+";if(mn===null||mn===undefined)return -1;if(mh.__mwLf===lf&&mh.__mwMn===mn&&mn.__mwm&&mh.__mwM===mn.__mwm)return mh.__mwSlot;var cl=mn."+kc+",nm=mn."+kn+",tp=mn."+kt+";var m=(mn.__mwm&&mn.__mwc===cl&&mn.__mwn===nm&&mn.__mwt===tp)?(mn.__mwm|0):(ir(f,mn)|0);var s=m!==0?(HEAP32[20+m>>2]|0):-1;if(s>0){mh.__mwLf=lf;mh.__mwMn=mn;mh.__mwM=m;mh.__mwSlot=s;return s;}return -1;");return true;}}return false;}' +
  'function lD(f,c){var h=c[0],_s=-1;if(h!==null&&h!==undefined){if(__mwAmpSlotFn!==null){_s=__mwAmpSlotFn(f,h,ir,HEAP32);}else if(__mwTryBuildAmpSlot(f.a28)){_s=__mwAmpSlotFn(f,h,ir,HEAP32);}}var fn;if(_s>=0){fn=f.a3[_s];}else{var l=0,j=f.a28,a=j[25];if(a===null)a=aK(f,16);h=a.__k_form!==undefined?h[a.__k_form]:a.form(h);a=j[26];if(a===null)a=aK(f,17);h=a.__k_vmentry!==undefined?h[a.__k_vmentry]:a.vmentry(h);var _m=0,_am=j[14];if(_am!==null&&_am!==undefined&&h!==null&&typeof h==="object"&&h.__mwm&&_am.__k_clazz!==undefined&&_am.__k_name!==undefined&&_am.__k_type!==undefined&&h.__mwc===h[_am.__k_clazz]&&h.__mwn===h[_am.__k_name]&&h.__mwt===h[_am.__k_type]){_m=h.__mwm|0;}else{_m=ir(f,h)|0;}l=HEAP32[20+_m>>2]|0;fn=f.a3[0+l|0];}switch(c.length){case 1:return fn(c[0]);case 2:return fn(c[0],c[1]);case 3:return fn(c[0],c[1],c[2]);case 4:return fn(c[0],c[1],c[2],c[3]);case 5:return fn(c[0],c[1],c[2],c[3],c[4]);case 6:return fn(c[0],c[1],c[2],c[3],c[4],c[5]);case 7:return fn(c[0],c[1],c[2],c[3],c[4],c[5],c[6]);case 8:return fn(c[0],c[1],c[2],c[3],c[4],c[5],c[6],c[7]);default:return fn.apply(null,c);}}';

const CHEERPJ_AMP_TARGET = 'function aMP(){var a=null;a=Q.a2;return lD(a,arguments);}';
const CHEERPJ_AMP_PATCHED =
  'function aMP(a0,a1,a2,a3,a4,a5,a6,a7){var n=arguments.length,f=Q.a2,_s=-1;if(a0!==null&&a0!==undefined){if(__mwAmpSlotFn!==null){_s=__mwAmpSlotFn(f,a0,ir,HEAP32);}else if(__mwTryBuildAmpSlot(f.a28)){_s=__mwAmpSlotFn(f,a0,ir,HEAP32);}}var fn;if(_s>=0){fn=f.a3[_s];}else{var h=a0,j=f.a28,af=j[25],av=j[26],am=j[14],_m=0;if(af===null)af=aK(f,16);h=af.__k_form!==undefined?h[af.__k_form]:af.form(h);if(av===null)av=aK(f,17);h=av.__k_vmentry!==undefined?h[av.__k_vmentry]:av.vmentry(h);if(am!==null&&am!==undefined&&h!==null&&typeof h==="object"&&h.__mwm&&am.__k_clazz!==undefined&&am.__k_name!==undefined&&am.__k_type!==undefined&&h.__mwc===h[am.__k_clazz]&&h.__mwn===h[am.__k_name]&&h.__mwt===h[am.__k_type]){_m=h.__mwm|0;}else{_m=ir(f,h)|0;}fn=f.a3[HEAP32[20+_m>>2]|0];}switch(n){case 1:return fn(a0);case 2:return fn(a0,a1);case 3:return fn(a0,a1,a2);case 4:return fn(a0,a1,a2,a3);case 5:return fn(a0,a1,a2,a3,a4);case 6:return fn(a0,a1,a2,a3,a4,a5);case 7:return fn(a0,a1,a2,a3,a4,a5,a6);case 8:return fn(a0,a1,a2,a3,a4,a5,a6,a7);default:{var a=new Array(n),i=0;for(;i<n;i++)a[i]=arguments[i];return fn.apply(null,a);}}}';

const CHEERPJ_ID_TARGET =
  'function iD(j,h,f,c){var p=0,a=0,r=null,n=0,l=null;if((T.i0&134217728|0)!==0)debugger;n=j.E|0;p=(((c|0)>=0)?c:0-(c|0)|0);a=~~ +Number(f);if((n|0)!==0){if(n>>>0<128){l=j;if((p|0)!==(~~ +l.BYTES_PER_ELEMENT|0)){l=l.buffer;r=new Uint8Array(l);if((p-2& -3|0)!==0){if((p|0)===8)return BigInt(((r[0+(a+1|0)|0]&255)<<8|r[0+a|0]&255|(r[0+(a+2|0)|0]&255)<<16|(r[0+(a+3|0)|0]&255)<<24)>>>0)|(BigInt(((r[0+(a+5|0)|0]&255)<<8|r[0+(a+4|0)|0]&255|(r[0+(a+6|0)|0]&255)<<16|(r[0+(a+7|0)|0]&255)<<24))<<32n);debugger;return null;}n=(r[0+(a+1|0)|0]&255)<<8|r[0+a|0]&255;if((p|0)===2){if((c|0)<0){n=n<<16>>16;}return n;}return ((r[0+(a+2|0)|0]&255)<<16|(r[0+(a+3|0)|0]&255)<<24|n);}}l=((a>>>0)/(p>>>0)|0);}else l=h+a;return j[l];}';
const CHEERPJ_ID_PATCHED =
  'var __mwFK=new Array(256),__mwNK=new Array(256),__mwDK=new Array(256);for(var __mwKi=0;__mwKi<256;__mwKi++){__mwFK[__mwKi]="f"+__mwKi;__mwNK[__mwKi]="n"+__mwKi;__mwDK[__mwKi]="d"+__mwKi;}' +
  'function iD(j,h,f,c){var p=0,a=0,r=null,n=0,l=null,dv=null;if((T.i0&134217728|0)!==0)debugger;n=j.E|0;p=(((c|0)>=0)?c:0-(c|0)|0);a=~~ +Number(f);if((n|0)!==0){if(n>>>0<128){l=j;if((p|0)!==(l.BYTES_PER_ELEMENT|0)){r=l.buffer;dv=r.__mwDv||(r.__mwDv=new DataView(r));if((p|0)===4)return dv.getInt32(a,true);if((p|0)===8)return dv.getBigInt64(a,true);if((p|0)===2)return (c|0)<0?dv.getInt16(a,true):dv.getUint16(a,true);debugger;return null;}}l=p===1?a:p===2?(a>>>1):p===4?(a>>>2):p===8?(a>>>3):((a>>>0)/(p>>>0)|0);}else l=(a>=0&&a<256)?(h==="f"?__mwFK[a]:(h==="n"?__mwNK[a]:(h==="d"?__mwDK[a]:h+a))):h+a;return j[l];}';

const CHEERPJ_JG_TARGET =
  'function jg(f,c,a){var h=null,j=null;if((f.i0&134217728|0)!==0)return hk(c,a,4);h="f";j=iD(c,h,a,4);return j;}';
const CHEERPJ_JG_PATCHED =
  'function jg(f,c,a){if((f.i0&134217728|0)!==0)return hk(c,a,4);if(c!==null&&(c.E|0)===0){var k=~~(+Number(a));return c[(k>=0&&k<256)?__mwFK[k]:("f"+k)];}return iD(c,"f",a,4);}';

const CHEERPJ_JI_TARGET =
  'function jI(v,t,r,p,n){var a=0,z=null,j=0,h=0,y=null,c=0,f=0,l=0;if((T.i0&134217728|0)!==0)debugger;j=v.E|0;h=(((n|0)>=0)?n:0-(n|0)|0);a=~~ +Number(r);a:{if((j|0)!==0){if(j>>>0<128){y=v;if((h|0)!==(~~ +y.BYTES_PER_ELEMENT|0)){y=y.buffer;z=new Uint8Array(y);if((h|0)===8){c=Number(p & 0xffffffffn)|0;z[0+a|0]=c;z[0+(a+1|0)|0]=c>>>8;z[0+(a+2|0)|0]=c>>>16;z[0+(a+3|0)|0]=c>>>24;c=Number(p >> 32n)|0;z[0+(a+4|0)|0]=c;z[0+(a+5|0)|0]=c>>>8;z[0+(a+6|0)|0]=c>>>16;z[0+(a+7|0)|0]=c>>>24;break a;}if((h-2& -3|0)!==0){debugger;break a;}c=p|0|0;if(h-1>>>0<3){j=0;}else{j=h&2147483644;l=0;while(1){z[0+(l+a|0)|0]=c;f=l+1|0;z[0+(f+a|0)|0]=c>>>(f<<3);f=l+2|0;z[0+(f+a|0)|0]=c>>>(f<<3);f=l+3|0;z[0+(f+a|0)|0]=c>>>(f<<3);l=l+4|0;if((l|0)!==(j|0))continue;break;}}h&=3;if((h|0)===0)break a;f=0;while(1){z[0+(j+a|0)|0]=c>>>(j<<3);f=f+1|0;if((f|0)===(h|0))break a;j=j+1|0;continue;}}}y=((a>>>0)/(h>>>0)|0);}else y=t+a;v[y]=p;}}';
const CHEERPJ_JI_PATCHED =
  'function jI(v,t,r,p,n){var a=0,z=null,j=0,h=0,y=null,dv=null;if((T.i0&134217728|0)!==0)debugger;j=v.E|0;h=(((n|0)>=0)?n:0-(n|0)|0);a=~~ +Number(r);a:{if((j|0)!==0){if(j>>>0<128){y=v;if((h|0)!==(y.BYTES_PER_ELEMENT|0)){z=y.buffer;dv=z.__mwDv||(z.__mwDv=new DataView(z));if((h|0)===8){dv.setBigInt64(a,p,true);break a;}if((h|0)===4){dv.setInt32(a,p|0,true);break a;}if((h|0)===2){dv.setInt16(a,p|0,true);break a;}debugger;break a;}}y=h===1?a:h===2?(a>>>1):h===4?(a>>>2):h===8?(a>>>3):((a>>>0)/(h>>>0)|0);}else y=(a>=0&&a<256)?(t==="f"?__mwFK[a]:(t==="n"?__mwNK[a]:(t==="d"?__mwDK[a]:t+a))):t+a;v[y]=p;}}';

const CHEERPJ_AMR_TARGET =
  'function aMR(){var a=null,c=0,f=null;a=[].splice.call(arguments,0);c=a.length;f=a[0+(c-2|0)|0];a.splice((+((a.length)-2|0)),1);c=ir(Q.a2,f)|0;c=HEAP32[20+c>>2]|0;f=Q.a2.a3;return f[0+c|0].apply(null, a);}';
const CHEERPJ_AMS_TARGET =
  'function aMS(){var a=null,c=0,f=null;a=[].splice.call(arguments,0);c=a.length;f=a[0+(c-2|0)|0];a.splice((+((a.length)-2|0)),1);c=ir(Q.a2,f)|0;c=HEAP32[20+c>>2]|0;f=Q.a2.a3;return f[0+c|0].apply(null, a);}';

function makeFastMhLinkBody(fnName: string): string {
  return `function ${fnName}(){var n=arguments.length,m=ir(Q.a2,arguments[n-2])|0,fn=Q.a2.a3[HEAP32[20+m>>2]|0];switch(n){case 2:return fn(arguments[1]);case 3:return fn(arguments[0],arguments[2]);case 4:return fn(arguments[0],arguments[1],arguments[3]);case 5:return fn(arguments[0],arguments[1],arguments[2],arguments[4]);case 6:return fn(arguments[0],arguments[1],arguments[2],arguments[3],arguments[5]);case 7:return fn(arguments[0],arguments[1],arguments[2],arguments[3],arguments[4],arguments[6]);case 8:return fn(arguments[0],arguments[1],arguments[2],arguments[3],arguments[4],arguments[5],arguments[7]);default:{var a=new Array(n-1),i=0,k=n-2;for(;i<k;i++)a[i]=arguments[i];a[k]=arguments[n-1];return fn.apply(null,a);}}}`;
}

const CHEERPJ_AMT_Y_TARGET =
  "function aMT(){return y$([].splice.call(arguments,0));}function y$(c){var h=null,a=0,f=null;a=c.length;f=c[0+(a-2|0)|0];c.splice((+((c.length)-2|0)),1);h=Q.a2;a=ir(h,f)|0;if((HEAP8[28+a>>0]&8)!==0)return c[0].vt[(((HEAP16[140+(HEAP32[16+a>>2]|0)>>1]&512)!==0?1:0)?'i':'v')+(HEAP16[36+a>>1]|0)].apply(null, c);a=HEAP32[20+a>>2]|0;f=h.a3;return f[0+a|0].apply(null, c);}function aMU(){return y$([].splice.call(arguments,0));}";
const CHEERPJ_AMT_Y_PATCHED =
  "function aMT(){return y$(arguments);}function y$(c){var n=c.length,h=Q.a2,m=ir(h,c[n-2])|0,fn=(HEAP8[28+m>>0]&8)!==0?c[0].vt[((HEAP16[140+(HEAP32[16+m>>2]|0)>>1]&512)!==0?'i':'v')+(HEAP16[36+m>>1]|0)]:h.a3[HEAP32[20+m>>2]|0];switch(n){case 2:return fn(c[1]);case 3:return fn(c[0],c[2]);case 4:return fn(c[0],c[1],c[3]);case 5:return fn(c[0],c[1],c[2],c[4]);case 6:return fn(c[0],c[1],c[2],c[3],c[5]);case 7:return fn(c[0],c[1],c[2],c[3],c[4],c[6]);case 8:return fn(c[0],c[1],c[2],c[3],c[4],c[5],c[7]);default:{var a=new Array(n-1),i=0,k=n-2;for(;i<k;i++)a[i]=c[i];a[k]=c[n-1];return fn.apply(null,a);}}}function aMU(){return y$(arguments);}";

const CHEERPJ_VARHANDLE_RE =
  /function (aM[A-Za-z0-9_$]+)\(\)\{var f=null,n=0,l=0,j=null,c=null,a=0,h=null;f=\[\]\.splice\.call\(arguments,0\);c=Q\.a2;a=c\.a29\|0;n=bi\(\(aB\(a,1058680\|0\)\|0\)\|0,1058664\|0,1058588\|0\)\|0;a=aB\(a,1058548\|0\)\|0;l=e\$\(a,(\d+)\|0\)\|0;a=HEAP32\[180\+a>>2\]\|0;c=c\.a3;c=c\[0\+a\|0\]\['f'\+l\];j=f\[0\];f\[0\]=null;h=f\.pop\(\);\+f\.push\(null\);h=\{p:h,f:29,pc:0,a:f,o:0\};return (\()?aV\(h,j\.vt\['v'\+\(HEAP16\[36\+n>>1\]\|0\)\]\(j,c,h\)\)(!==null\?1:0\)\|0)?;\}/g;

const CHEERPJ_G9_TARGET =
  'function g9(l,j,h,f){var r=null,c=0,B=null,z=0,p=null,y=null,a=0,n=0,v=0,t=0;r=ay();p=-24+r|0;P(p);y=l.a2;c=p|0;bJ(c,f|0);B=HEAP8;a=HEAP32[c>>2]|0;if((B[a]&255)===91){a=B[a+1|0]<<24>>24;if(((a-84|0)^7)+1>>>0<2){a=HEAP32[132+f>>2]& -2;}n=j.E|0;if(n>>>0<256){P(r);return ((n|0)===(a|0)?1:0)|0;}if(a>>>0<256){P(r);return 0|0;}a=fM(a|0,n|0)|0;P(r);return a|0;}if((HEAP16[140+f>>1]&512)!==0){a=16+p|0;n=8+p|0;v=h.C|0;a:if((v|0)!==0){v=v|0;while(1){t=152+v|0;fU(a|0,t);fO(n|0,t);p=HEAP32;t=HEAP32[a>>2]>>2|0;y=HEAP32;z=HEAP32[n>>2]>>2|0;if(p!==y||t!==z)while(1){if(((p[t]|0)|0)==(f|0)){v=1;break a;}iZ(a)|0;p=HEAP32;t=HEAP32[a>>2]>>2|0;if(p!==y||t!==z)continue;break;}v=HEAP32[132+v>>2]|0;if((v|0)!==0){v=v|0;continue;}break;}v=0;}else{v=0;}P(r);return v|0;}if(((HEAP32[156+(y.a29|0)>>2]|0)|0)==(f|0)){P(r);return 1|0;}if((HEAP16[142+f>>1]&65535)>2){a=HEAP32[180+f>>2]|0;if((a|0)!==0){p=y.a3;a=(h instanceof p[0+a|0])?1:0|0;P(r);return ((a&1)!==0?1:0)|0;}P(r);return 0|0;}P(r);return 0|0;}';
const CHEERPJ_G9_PATCHED =
  'var __mwG9Cache=new Map(),__mwG9K1=new Int32Array(2048),__mwG9K2=new Int32Array(2048),__mwG9Val=new Uint8Array(2048),__mwG9C=0,__mwG9F=0,__mwG9R=0;function __mwG9Put(c,f,v){var m=__mwG9Cache.get(c);if(m===undefined){m=new Map();__mwG9Cache.set(c,m);}m.set(f,v);var idx=((Math.imul(c,-1640531527)^Math.imul(f,-2048144789))>>>21)&2047;__mwG9K1[idx]=c;__mwG9K2[idx]=f;__mwG9Val[idx]=v;__mwG9C=c;__mwG9F=f;__mwG9R=v;}function g9(l,j,h,f){var r=null,c=0,B=null,z=0,p=null,y=null,a=0,n=0,v=0,t=0;var _je=j.E|0,_hc=0,_res=0;if(_je===0){_hc=h.C|0;if(_hc!==0){if((_hc|0)===(f|0))return 1|0;if(_hc===__mwG9C&&f===__mwG9F)return __mwG9R|0;var _gi=((Math.imul(_hc,-1640531527)^Math.imul(f,-2048144789))>>>21)&2047;if(__mwG9K1[_gi]===_hc&&__mwG9K2[_gi]===f){var _gv=__mwG9Val[_gi]|0;__mwG9C=_hc;__mwG9F=f;__mwG9R=_gv;return _gv;}var _gm=__mwG9Cache.get(_hc);if(_gm!==undefined){var _gh=_gm.get(f);if(_gh!==undefined){_gh=_gh|0;__mwG9K1[_gi]=_hc;__mwG9K2[_gi]=f;__mwG9Val[_gi]=_gh;__mwG9C=_hc;__mwG9F=f;__mwG9R=_gh;return _gh;}}}}r=ay();p=-24+r|0;P(p);y=l.a2;c=p|0;bJ(c,f|0);B=HEAP8;a=HEAP32[c>>2]|0;if((B[a]&255)===91){a=B[a+1|0]<<24>>24;if(((a-84|0)^7)+1>>>0<2){a=HEAP32[132+f>>2]& -2;}n=j.E|0;if(n>>>0<256){_res=((n|0)===(a|0)?1:0)|0;P(r);return _res;}if(a>>>0<256){P(r);return 0|0;}a=fM(a|0,n|0)|0;P(r);return a|0;}if((HEAP16[140+f>>1]&512)!==0){a=16+p|0;n=8+p|0;v=h.C|0;a:if((v|0)!==0){v=v|0;while(1){t=152+v|0;fU(a|0,t);fO(n|0,t);p=HEAP32;t=HEAP32[a>>2]>>2|0;y=HEAP32;z=HEAP32[n>>2]>>2|0;if(p!==y||t!==z)while(1){if(((p[t]|0)|0)==(f|0)){v=1;break a;}iZ(a)|0;p=HEAP32;t=HEAP32[a>>2]>>2|0;if(p!==y||t!==z)continue;break;}v=HEAP32[132+v>>2]|0;if((v|0)!==0){v=v|0;continue;}break;}v=0;}else{v=0;}if(_je===0&&_hc!==0)__mwG9Put(_hc,f,v|0);P(r);return v|0;}if(((HEAP32[156+(y.a29|0)>>2]|0)|0)==(f|0)){if(_je===0&&_hc!==0&&((HEAP16[142+f>>1]&65535)>2))__mwG9Put(_hc,f,1);P(r);return 1|0;}if((HEAP16[142+f>>1]&65535)>2){a=HEAP32[180+f>>2]|0;if((a|0)!==0){p=y.a3;a=(h instanceof p[0+a|0])?1:0|0;_res=((a&1)!==0?1:0)|0;}else{_res=0|0;}if(_je===0&&_hc!==0)__mwG9Put(_hc,f,_res);P(r);return _res;}P(r);return 0|0;}';

const CHEERPJ_N8_JIT_TARGET =
  'if((h&255)===68){if((r&2)===0){HEAP16[(HEAP32[44+l>>2]|0)>>1]=70;j=Be(f,a,l);HEAP8[28+l>>0]=HEAP8[28+l>>0]|2;if(j!==null){f=v.a;+f.push(v.p);return j.apply(null, f);}}}else HEAP8[31+l>>0]=h+1|0;';
const CHEERPJ_N8_JIT_PATCHED =
  'if((r&2)===0&&(v.pc|0)===0&&typeof __mwTryDirectRecord==="function"){j=__mwTryDirectRecord(f,a|0,l|0);if(j!==null){f=v.a;+f.push(v.p);return j.apply(null, f);}}if((h&255)===68){if((r&2)===0){HEAP16[(HEAP32[44+l>>2]|0)>>1]=70;j=Be(f,a,l);HEAP8[28+l>>0]=HEAP8[28+l>>0]|2;if(j!==null){f=v.a;+f.push(v.p);return j.apply(null, f);}}else if((v.pc|0)===0&&v.__mwFresh===1){v.__mwFresh=0;var _jf=f.a3[HEAP32[20+l>>2]|0];if(_jf!==undefined&&_jf!==null&&_jf.__mwJit===1){f=v.a;+f.push(v.p);return _jf.apply(null, f);}}}else{var _nh=(h&255)+12;HEAP8[31+l>>0]=(_nh>68?68:_nh)|0;v.__mwFresh=0;}';

const CHEERPJ_APC_TARGET =
  'function apc(t,r,p,n,l){var f=null,z=null,y=null,v=null,j=0,h=null,a=0,c=0;f={p:r,f:p,pc:n,a:l,o:0};h="CheerpJContinue";z="CheerpJStub";y="CheerpJRestart";v="CheerpJCast";if(h===t){h=t;}else{a=p;if(z===t){c=HEAP8[28+a>>0]|0;if((c&32)===0){j=mq(a,n>>1)|0;if((HEAP16[j>>1]&65535)>49){Be(Q.a2,HEAP32[16+a>>2]|0,a);c=HEAP8[28+a>>0]|0;}a=HEAP32[40+a>>2]|0;a=HEAP8[2+a>>0]<<8|HEAP8[3+a>>0];if((c&64)!==0){a=(a|0)!==0?a+1|0:2|0;}f.o=a+(HEAP16[14+j>>1]<<16>>16)|0;return n8(f,null);}h="CheerpJContinue";h=h;}';
const CHEERPJ_APC_PATCHED =
  'var __mwRejit=new Set(),__mwRDT={__mwRdtSentinel:1};self.__mwRDT=__mwRDT;self.__mwRDTDepth=0;self.__mwRDTThread=null;function apc(t,r,p,n,l){if(t===__mwRDT)throw __mwRDT;var f=null,z=null,y=null,v=null,j=0,h=null,a=0,c=0;f={p:r,f:p,pc:n,a:l,o:0};h="CheerpJContinue";z="CheerpJStub";y="CheerpJRestart";v="CheerpJCast";if(h===t){h=t;}else{a=p;if(z===t){c=HEAP8[28+a>>0]|0;if((c&32)===0){j=mq(a,(n>>1)^(n>>31))|0;if(j!==0){var _hc=HEAP16[j>>1]&65535;if(_hc<70){_hc++;HEAP16[j>>1]=_hc;}if(_hc>=4&&(typeof __mwSkipJitMethods==="undefined"||!__mwSkipJitMethods.has(a|0))&&(typeof __mwSkipWholeJitMethods==="undefined"||!__mwSkipWholeJitMethods.has(a|0))){var _rk=a*4294967296+j;if(!__mwRejit.has(_rk)){__mwRejit.add(_rk);var _rc=typeof __mwRejitCnt!=="undefined"?(__mwRejitCnt.get(a|0)||0):0;if(_rc<10){if(typeof __mwRejitCnt!=="undefined")__mwRejitCnt.set(a|0,_rc+1);HEAP16[j>>1]=70;Be(Q.a2,HEAP32[16+a>>2]|0,a);self.__mwRejitCount=(self.__mwRejitCount||0)+1;c=HEAP8[28+a>>0]|0;}}}}a=HEAP32[40+a>>2]|0;a=HEAP8[2+a>>0]<<8|HEAP8[3+a>>0];if((c&64)!==0){a=(a|0)!==0?a+1|0:2|0;}f.o=a+(j!==0?(HEAP16[14+j>>1]<<16>>16):0)|0;return n8(f,null);}else{if((HEAP16[32+a>>1]<<16>>16)>0){j=mq(a,(n>>1)^(n>>31))|0;if(j!==0){var _hc2=HEAP16[j>>1]&65535;if(_hc2<70){_hc2++;HEAP16[j>>1]=_hc2;}if(_hc2>=4&&(typeof __mwSkipJitMethods==="undefined"||!__mwSkipJitMethods.has(a|0))&&(typeof __mwSkipWholeJitMethods==="undefined"||!__mwSkipWholeJitMethods.has(a|0))){var _rk2=a*4294967296+j;if(!__mwRejit.has(_rk2)){__mwRejit.add(_rk2);var _rc2=typeof __mwRejitCnt!=="undefined"?(__mwRejitCnt.get(a|0)||0):0;if(_rc2<10){if(typeof __mwRejitCnt!=="undefined")__mwRejitCnt.set(a|0,_rc2+1);HEAP16[j>>1]=70;Be(Q.a2,HEAP32[16+a>>2]|0,a);self.__mwRejitCount=(self.__mwRejitCount||0)+1;}}}}}}h="CheerpJContinue";h=h;}';

const CHEERPJ_APA_TARGET = 'function apa(c,a){if((T.i19&255)===0)aZ(a);throw c;}';
const CHEERPJ_APA_PATCHED =
  'function apa(c,a){if(c===__mwRDT)throw c;if((T.i19&255)===0)aZ(a);throw c;}';

const CHEERPJ_APN_TARGET =
  "function apN(f,c){var a=null;a=rt(f,c);if(a===undefined)throw 'CheerpJContinue';return a;}";
const CHEERPJ_APN_PATCHED =
  "var __mwRdtClass=0;function apN(f,c){if(self.__mwRDTDepth>0&&self.__mwRDTThread===Q&&(T.i19&255)===0&&T.a17===null&&f!==null){var _rc=f.vt?(f.vt.C|0):0;if(__mwRdtClass!==0&&_rc===__mwRdtClass){self.__mwRdtFast=(self.__mwRdtFast||0)+1;throw self.__mwRDT;}if(__mwRdtClass===0&&_rc!==0&&(HEAP32[4+_rc>>2]|0)===54){var _kp=HEAP32[8+_rc>>2]|0;if((HEAP8[_kp]&255)===110&&(HEAP8[_kp+21]&255)===82){var _cn='';for(var _i=0;_i<54;_i++)_cn+=String.fromCharCode(HEAP8[_kp+_i]|0);if(_cn==='net/minecraft/server/RunningOnDifferentThreadException'){__mwRdtClass=_rc;self.__mwRdtFast=(self.__mwRdtFast||0)+1;throw self.__mwRDT;}}}}var a=null;a=rt(f,c);if(a===undefined)throw 'CheerpJContinue';return a;}";

const CHEERPJ_AP7_HEAD_TARGET = 'function ap7(';
const CHEERPJ_AP7_HEAD_PATCHED =
  'var __mwISlots=new Map();function __mwRegISlot(m,o,k){var a=__mwISlots.get(m);if(a===undefined){a=[];__mwISlots.set(m,a);}a.push(o,k);}function ap7(';
const CHEERPJ_AP7_MULTI_I_TARGET = "HEAP16[38+n>>1]=p;l.prototype['i'+h]=B;";
const CHEERPJ_AP7_MULTI_I_PATCHED =
  "HEAP16[38+n>>1]=p;var _ik='i'+h;l.prototype[_ik]=B;__mwRegISlot(n|0,l.prototype,_ik);";
const CHEERPJ_AP7_DEF_I_TARGET =
  "if((y|0)!=(0|0)){a=HEAP32[20+y>>2]|0;j=a5.a3;j=j[0+a|0];an['i'+(ut(by|0,p)|0)]=j;}";
const CHEERPJ_AP7_DEF_I_PATCHED =
  "if((y|0)!=(0|0)){a=HEAP32[20+y>>2]|0;j=a5.a3;j=j[0+a|0];var _ik2='i'+(ut(by|0,p)|0);an[_ik2]=j;__mwRegISlot(y|0,an,_ik2);}";
const CHEERPJ_AZO_TARGET = 'a="],o:0};";';
const CHEERPJ_AZO_PATCHED = 'a="],o:0,__mwFresh:1};";';
const CHEERPJ_LH_TARGET =
  "function lH(h,f,c){var a=0,j=null;a=HEAP32[24+h>>2]|0;if((a|0)!==0){j=aw;self[j[0+(a-1|0)|0]] = c;}a=HEAP32[20+h>>2]|0;j=f.a3;j[0+a|0]=c;if((HEAP8[28+h>>0]&8)!==0){a=HEAP32[180+(HEAP32[16+h>>2]|0)>>2]|0;j=f.a3;j=j[0+a|0];j.prototype['v'+(HEAP16[36+h>>1]|0)]=c;a=HEAP16[38+h>>1]|0;if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=c;}}";
const CHEERPJ_LH_PATCHED =
  "function lH(h,f,c){var a=0,j=null;a=HEAP32[24+h>>2]|0;if((a|0)!==0){j=aw;self[j[0+(a-1|0)|0]] = c;}a=HEAP32[20+h>>2]|0;j=f.a3;j[0+a|0]=c;if((HEAP8[28+h>>0]&8)!==0){a=HEAP32[180+(HEAP32[16+h>>2]|0)>>2]|0;j=f.a3;j=j[0+a|0];j.prototype['v'+(HEAP16[36+h>>1]|0)]=c;a=HEAP16[38+h>>1]|0;if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=c;}var _sl=__mwISlots.get(h|0);if(_sl!==undefined){for(var _si=0;_si<_sl.length;_si+=2)_sl[_si][_sl[_si+1]]=c;}}";
const CHEERPJ_YI_TARGET =
  "if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=l;}HEAP8[31+c>>0]=68;";
const CHEERPJ_YI_PATCHED =
  "if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=l;}var _sl2=__mwISlots.get(c|0);if(_sl2!==undefined){for(var _si2=0;_si2<_sl2.length;_si2+=2)_sl2[_si2][_sl2[_si2+1]]=l;}HEAP8[31+c>>0]=68;";

const CHEERPJ_ASN_TARGET =
  "function asN(n,l,j,h){var f=0,p=-0.,c=0,a=-0.;f=n.i27|0;if((f&4096)!==0)n.i27=f&61439;else{c=f|3072;n.i27=c;a=+Number(j);if(a===0){c=f&62208|3075;}else{if(!(l)){p=+Date.now();c=n.i27|0;a=a/1.0E+6+p;}n.d18=a;c=c&65280|4;}n.i27=c;aZ({p:h,f:7,pc:86,a:null,o:0});throw 'CheerpJContinue';}}";
const CHEERPJ_ASN_PATCHED =
  // Keep __mwWantRender intact across mid-frame parks; all scheduler checks already gate on (rt.i27&255)===0.
  "function asN(n,l,j,h){var f=0,p=-0.,c=0,a=-0.;f=n.i27|0;if((f&4096)!==0)n.i27=f&61439;else{c=f|3072;n.i27=c;a=+Number(j);if(a===0){c=f&62208|3075;}else{if(!(l)){if(a>0){if(n===T.__mwRenderThread&&a<1000000)a=1000000;else if(n===T.__mwServerThread&&a<2000000)a=2000000;}p=+Date.now();c=n.i27|0;a=a/1.0E+6+p;}n.d18=a;c=c&65280|4;}n.i27=c;aZ({p:h,f:7,pc:86,a:null,o:0});throw 'CheerpJContinue';}}";

const CHEERPJ_GT_TARGET =
  'if(((c instanceof RangeError|0)&1)!==0){a=Q;uu(a,n,(aB(a.a2.a29|0,1063408|0)|0)|0);break a;}}debugger;}}';
const CHEERPJ_GT_PATCHED =
  'if(((c instanceof RangeError|0)&1)!==0){a=Q;uu(a,n,(aB(a.a2.a29|0,1063408|0)|0)|0);break a;}}if((self.__mwGtErrCount=(self.__mwGtErrCount||0)+1)<=20)console.error("CheerpJ uncaught JS error:",c);debugger;}}';

const CHEERPJ_MEM_DECL_TARGET = 'var memory=new WebAssembly.Memory({initial:18,maximum:4096});';
const CHEERPJ_MEM_DECL_PATCHED =
  'var memory=(function(){try{return new WebAssembly.Memory({initial:18,maximum:16383});}catch(e1){try{return new WebAssembly.Memory({initial:18,maximum:8192});}catch(e2){return new WebAssembly.Memory({initial:18,maximum:4096});}}})();';

const CHEERPJ_PROFILER_RUNTIME =
  'var __mwProfOn=0,__mwProfStartAt=0,__mwProfStopAt=0,__mwProfCur=0,__mwProfSub=0,' +
  '__mwProfInterp=new Map(),__mwProfBlocks=new Map(),__mwProfCodeLenSkips=[],__mwProfCppErrs=[],__mwProfEvalFails=[];' +
  'function __mwProfMethodMeta(m){' +
  'var cls=HEAP32[16+m>>2]|0,cn=typeof __mwClassName==="function"?__mwClassName(cls):"";' +
  'var mn=aT(m|0),md=aT(8+m|0),zc=HEAP32[40+m>>2]|0;' +
  'var cl=zc!==0?(((HEAP8[4+zc]<<24)|(HEAP8[5+zc]<<16)|(HEAP8[6+zc]<<8)|HEAP8[7+zc])>>>0):0;' +
  'return {methodPtr:m|0,className:cn,methodName:mn,descriptor:md,codeLen:cl};}' +
  'function __mwProfRecInterp(m,dt,selfDt){' +
  'var e=__mwProfInterp.get(m);if(e===undefined){e={calls:0,totalMs:0,selfMs:0};__mwProfInterp.set(m,e);}' +
  'e.calls++;e.totalMs+=dt;e.selfMs+=selfDt;}' +
  'function __mwProfRecBlock(m){__mwProfBlocks.set(m,(__mwProfBlocks.get(m)||0)+1);}' +
  'function __mwProfRecSkip(kind,m,extra){' +
  'var meta=__mwProfMethodMeta(m);' +
  'if(kind===1){if(__mwProfCodeLenSkips.length<200)__mwProfCodeLenSkips.push({methodPtr:meta.methodPtr,className:meta.className,methodName:meta.methodName,codeLen:meta.codeLen,wholeOnly:!!extra});}' +
  'else if(kind===2){if(__mwProfCppErrs.length<100)__mwProfCppErrs.push({methodPtr:meta.methodPtr,className:meta.className,methodName:meta.methodName,error:String(extra)});}' +
  'else if(kind===3){if(__mwProfEvalFails.length<100)__mwProfEvalFails.push({methodPtr:meta.methodPtr,className:meta.className,methodName:meta.methodName});}}' +
  'self.__mwProfileStart=function(){' +
  '__mwProfInterp.clear();__mwProfBlocks.clear();__mwProfCur=0;__mwProfSub=0;' +
  '__mwProfStartAt=performance.now();__mwProfStopAt=0;__mwProfOn=1;' +
  'return {active:true,startedAt:__mwProfStartAt};};' +
  'self.__mwProfileReport=function(topN){' +
  'var lim=(topN|0)>0?(topN|0):30;' +
  'var now=__mwProfOn===1?performance.now():(__mwProfStopAt||performance.now());' +
  'var dur=__mwProfStartAt>0?Math.max(0,now-__mwProfStartAt):0;' +
  'var totalCalls=0,totalMs=0,rows=[];' +
  '__mwProfInterp.forEach(function(e,m){' +
  'totalCalls+=e.calls;totalMs+=e.selfMs;var meta=__mwProfMethodMeta(m);' +
  'var skipReason=__mwSkipJitMethods.has(m)?"all-jit-skipped":(__mwSkipWholeJitMethods.has(m)?"whole-jit-skipped":undefined);' +
  'rows.push({methodPtr:meta.methodPtr,className:meta.className,methodName:meta.methodName,descriptor:meta.descriptor,codeLen:meta.codeLen,calls:e.calls,totalMs:+e.totalMs.toFixed(3),selfMs:+e.selfMs.toFixed(3),avgMs:+(e.calls?e.totalMs/e.calls:0).toFixed(4),osrBlocks:__mwProfBlocks.get(m)||0,jitSkippedReason:skipReason});});' +
  'rows.sort(function(a,b){return b.selfMs-a.selfMs||b.calls-a.calls;});' +
  'var t255=Array.isArray(self.__mwProfT255Skips)?self.__mwProfT255Skips.slice():[];' +
  'return {active:__mwProfOn===1,durationMs:+dur.toFixed(2),totalInterpretedCalls:totalCalls,totalInterpretedMs:+totalMs.toFixed(3),topInterpreted:rows.slice(0,lim),' +
  'jitCompiledCount:self.__mwJitCompiledCount||0,jitCompiledOsrCount:self.__mwOsrCompiledCount||0,rejitCount:self.__mwRejitCount||0,' +
  'preemptYields:self.__mwPreemptYields||0,serverPreemptYields:self.__mwServerPreemptYields||0,fastIntrinsicsInstalled:self.__mwFastIntrinsics||0,' +
  'jitSkipped:{total:t255.length+__mwProfCodeLenSkips.length+__mwProfCppErrs.length+__mwProfEvalFails.length,t255Overflow:t255,codeLenGuard:__mwProfCodeLenSkips.slice(),cppErrors:__mwProfCppErrs.slice(),evalErrors:__mwProfEvalFails.slice(),syntaxRepaired:self.__mwJitSyntaxRepaired||0}};};' +
  'self.__mwProfileStop=function(){if(__mwProfOn===1){__mwProfOn=0;__mwProfStopAt=performance.now();}return self.__mwProfileReport();};';

const CHEERPJ_N8_PROF_TARGET = 'v.o=c;v.f=y;}a=D5(v,t)|0;';
const CHEERPJ_N8_PROF_PATCHED =
  'v.o=c;v.f=y;}if(__mwProfOn===0){a=D5(v,t)|0;}else{var _pt0=performance.now(),_ppC=__mwProfCur,_ppS=__mwProfSub;__mwProfCur=l|0;__mwProfSub=0;try{a=D5(v,t)|0;}finally{var _pdt=performance.now()-_pt0,_ps=_pdt-__mwProfSub;if(_ps<0)_ps=0;__mwProfRecInterp(l|0,_pdt,_ps);__mwProfCur=_ppC;__mwProfSub=_ppS+_pdt;}}';

const CHEERPJ_AAA_PROF_TARGET =
  'if((HEAP16[ak>>1]&65535)===70)if((HEAP32[4+ak>>2]|0)>0)return ((ak|0)|0)|0;';
const CHEERPJ_AAA_PROF_PATCHED =
  'if(__mwProfOn===1)__mwProfRecBlock(ad|0);if((HEAP16[ak>>1]&65535)===70)if((HEAP32[4+ak>>2]|0)>0)return ((ak|0)|0)|0;';

const CHEERPJ_AZY_PROF_TARGET = 'c[0+l|0]=a;HEAP32[4+R>>2]=l;';
const CHEERPJ_AZY_PROF_PATCHED =
  'c[0+l|0]=a;HEAP32[4+R>>2]=l;self.__mwOsrCompiledCount=(self.__mwOsrCompiledCount||0)+1;';

const CHEERPJ_YT_HEAD_TARGET =
  'function yT(M,R,U,X,aa,ah,ak){var an=null,B=null,n=0,v=0,E=0,K=null,H=0,ad=0,p=0,a=null,c=null,f=null,j=null,l=null,r=null,t=null,y=null,z=null,h=0;an=ay();B=-4280+an|0;P(B);n=32+B|0;yR(n);v=24+B|0;yP(v);E=16+B|0;yU(E,n,v,M|0,R|0,U|0,X|0,aa|0,ah,ak,0);';
const CHEERPJ_YT_HEAD_PATCHED =
  'var __mwSkipJitMethods=new Set(),__mwSkipWholeJitMethods=new Set(),__mwRejitCnt=new Map();' +
  CHEERPJ_PROFILER_RUNTIME +
  'function yT(M,R,U,X,aa,ah,ak){var an=null,B=null,n=0,v=0,E=0,K=null,H=0,ad=0,p=0,a=null,c=null,f=null,j=null,l=null,r=null,t=null,y=null,z=null,h=0;var _xm=X|0;if(_xm===0||__mwSkipJitMethods.has(_xm)||((ah|0)!==0&&__mwSkipWholeJitMethods.has(_xm)))return null;var _zc=HEAP32[40+_xm>>2]|0;if(_zc!==0){var _cl=((HEAP8[4+_zc]<<24)|(HEAP8[5+_zc]<<16)|(HEAP8[6+_zc]<<8)|HEAP8[7+_zc])>>>0;if(_cl>=3200){var _mn=aT(_xm);if(HEAP32[4+U>>2]===29&&_mn==="createParser"){__mwSkipJitMethods.add(_xm);self.__mwYtSkipped=(self.__mwYtSkipped||0)+1;__mwProfRecSkip(1,_xm,false);return null;}if((ah|0)!==0&&(_cl>=8192||_mn==="<clinit>")){__mwSkipWholeJitMethods.add(_xm);self.__mwYtSkipped=(self.__mwYtSkipped||0)+1;__mwProfRecSkip(1,_xm,true);return null;}}}an=ay();B=-4280+an|0;P(B);n=32+B|0;yR(n);v=24+B|0;yP(v);E=16+B|0;try{yU(E,n,v,M|0,R|0,U|0,X|0,aa|0,ah,ak,0);}catch(_ye){__mwSkipJitMethods.add(_xm);self.__mwYtCaught=(self.__mwYtCaught||0)+1;__mwProfRecSkip(2,_xm,_ye);if(self.__mwYtCaught<=10)console.warn("MineWeb: CheerpJ JIT fallback after C++ error:",aT(_xm),_ye);try{yw(v);yF(n);}catch(_ce){}P(an);return null;}';

const CHEERPJ_FASTUTIL_WRITE_HELPERS =
  'function __mwLinkInsert(a0,pos,sz,fFirst,fLast,li32){' +
  'if(sz===0){a0[fFirst]=pos;a0[fLast]=pos;li32[pos<<1]=-1;li32[(pos<<1)+1]=-1;}' +
  'else{var lst=a0[fLast]|0;li32[lst<<1]=pos;li32[pos<<1]=-1;li32[(pos<<1)+1]=lst;a0[fLast]=pos;}}' +
  'function __mwLinkFix1(a0,i,newSz,fFirst,fLast,li32){' +
  'if(newSz===0){a0[fFirst]=-1;a0[fLast]=-1;return;}' +
  'if((a0[fFirst]|0)===i){var nf=li32[i<<1]|0;a0[fFirst]=nf;if(nf>=0)li32[(nf<<1)+1]=-1;return;}' +
  'if((a0[fLast]|0)===i){var nl=li32[(i<<1)+1]|0;a0[fLast]=nl;if(nl>=0)li32[nl<<1]=-1;return;}' +
  'var nxt=li32[i<<1]|0,prv=li32[(i<<1)+1]|0;li32[prv<<1]=nxt;li32[(nxt<<1)+1]=prv;}' +
  'function __mwLinkFix2(a0,s,d,sz,fFirst,fLast,li32){' +
  'if(sz===1){a0[fFirst]=d;a0[fLast]=d;li32[d<<1]=-1;li32[(d<<1)+1]=-1;return;}' +
  'if((a0[fFirst]|0)===s){a0[fFirst]=d;var nxt=li32[s<<1]|0;li32[(nxt<<1)+1]=d;li32[d<<1]=nxt;li32[(d<<1)+1]=-1;return;}' +
  'if((a0[fLast]|0)===s){a0[fLast]=d;var prv=li32[(s<<1)+1]|0;li32[prv<<1]=d;li32[d<<1]=-1;li32[(d<<1)+1]=prv;return;}' +
  'var nxt2=li32[s<<1]|0,prv2=li32[(s<<1)+1]|0;li32[prv2<<1]=d;li32[(nxt2<<1)+1]=d;li32[d<<1]=nxt2;li32[(d<<1)+1]=prv2;}' +
  'function __mwFastUtilShiftMap(a0,pos,mask,u32,va,isObj,linked,sz,fFirst,fLast,li32){' +
  'var last,slot;' +
  'for(;;){last=pos;pos=(pos+1)&mask;' +
  'for(;;){var q2=pos<<1,qlo=u32[q2],qhi=u32[q2+1];' +
  'if((qlo|qhi)===0){var l2=last<<1;u32[l2]=0;u32[l2+1]=0;if(isObj)va[last]=null;return;}' +
  'slot=__mwFastUtilMix32(qlo,qhi)&mask;' +
  'if(last<=pos?(last>=slot||slot>pos):(last>=slot&&slot>pos))break;pos=(pos+1)&mask;}' +
  'var l2b=last<<1,q2b=pos<<1;u32[l2b]=u32[q2b];u32[l2b+1]=u32[q2b+1];va[last]=va[pos];' +
  'if(linked)__mwLinkFix2(a0,pos,last,sz,fFirst,fLast,li32);}}' +
  'function __mwFastUtilShiftSet(a0,pos,mask,u32,linked,sz,fFirst,fLast,li32){' +
  'var last,slot;' +
  'for(;;){last=pos;pos=(pos+1)&mask;' +
  'for(;;){var q2=pos<<1,qlo=u32[q2],qhi=u32[q2+1];' +
  'if((qlo|qhi)===0){var l2=last<<1;u32[l2]=0;u32[l2+1]=0;return;}' +
  'slot=__mwFastUtilMix32(qlo,qhi)&mask;' +
  'if(last<=pos?(last>=slot||slot>pos):(last>=slot&&slot>pos))break;pos=(pos+1)&mask;}' +
  'var l2b=last<<1,q2b=pos<<1;u32[l2b]=u32[q2b];u32[l2b+1]=u32[q2b+1];' +
  'if(linked)__mwLinkFix2(a0,pos,last,sz,fFirst,fLast,li32);}}' +
  'function __mwMakeLongMapPutWrapper(kind,linked,fn,fKey,fVal,fMask,fN,fNull,fDef,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var doPut=function(a0,key,val){' +
  'var ka=a0[fKey],va=a0[fVal];if(!(ka instanceof BigInt64Array)||va===null||va===undefined)return undefined;' +
  'var li32=null;if(linked){var la=a0[fLink];if(!(la instanceof BigInt64Array))return undefined;li32=la.__mwI32||(la.__mwI32=new Int32Array(la.buffer,la.byteOffset,la.length<<1));}' +
  'var lo=Number(BigInt.asUintN(32,key))>>>0,hi=Number(BigInt.asUintN(32,key>>32n))>>>0;' +
  'var sz=a0[fSize]|0,mf=a0[fMaxFill]|0;' +
  'if((lo|hi)===0){var n=a0[fN]|0;if(a0[fNull]){var old0=va[n];va[n]=val;return kind===2?((old0<<24)>>24):(kind===4?+old0:old0);}if(sz>=mf)return undefined;a0[fNull]=1;var u32n=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));u32n[n<<1]=0;u32n[(n<<1)+1]=0;va[n]=val;if(linked)__mwLinkInsert(a0,n,sz,fFirst,fLast,li32);a0[fSize]=(sz+1)|0;var d0=a0[fDef];return kind===2?((d0<<24)>>24):(kind===4?+d0:d0);}' +
  'var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));' +
  'var mask=a0[fMask]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;' +
  'while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];' +
  'if((clo|chi)===0){if(sz>=mf)return undefined;u32[p2]=lo;u32[p2+1]=hi;va[pos]=val;if(linked)__mwLinkInsert(a0,pos,sz,fFirst,fLast,li32);a0[fSize]=(sz+1)|0;var d1=a0[fDef];return kind===2?((d1<<24)>>24):(kind===4?+d1:d1);}' +
  'if(clo===lo&&chi===hi){var old=va[pos];va[pos]=val;return kind===2?((old<<24)>>24):(kind===4?+old:old);}' +
  'pos=(pos+1)&mask;if(pos===start)return undefined;}};' +
  'var w=kind===3?function(a0,a1,a2,a3,a4,p){if(typeof a4==="bigint"){var r=doPut(a0,a2,a4);if(r!==undefined)return r;}return fn(a0,a1,a2,a3,a4,p);}' +
  ':function(a0,a1,a2,a3,p){var v=kind===1?(a3|0):(kind===2?((a3<<24)>>24):(kind===4?Math.fround(a3):a3));var r=doPut(a0,a2,v);if(r!==undefined)return r;return fn(a0,a1,a2,a3,p);};' +
  'w.__mwJit=1;return w;}' +
  'function __mwMakeLongMapRemoveWrapper(kind,linked,fn,fKey,fVal,fMask,fN,fMinN,fNull,fDef,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var isObj=kind===0;' +
  'var w=function(a0,a1,a2,p){' +
  'var ka=a0[fKey],va=a0[fVal];if(!(ka instanceof BigInt64Array)||va===null||va===undefined)return fn(a0,a1,a2,p);' +
  'var li32=null;if(linked){var la=a0[fLink];if(!(la instanceof BigInt64Array))return fn(a0,a1,a2,p);li32=la.__mwI32||(la.__mwI32=new Int32Array(la.buffer,la.byteOffset,la.length<<1));}' +
  'var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;' +
  'var n=a0[fN]|0,minN=a0[fMinN]|0,sz=a0[fSize]|0,mf=a0[fMaxFill]|0;' +
  'if((lo|hi)===0){if(!a0[fNull]){var d0=a0[fDef];return kind===2?((d0<<24)>>24):(kind===4?+d0:d0);}if(n>minN&&(sz-1)<(mf>>2)&&n>16)return fn(a0,a1,a2,p);a0[fNull]=0;var old0=va[n];if(isObj)va[n]=null;var nsz0=(sz-1)|0;a0[fSize]=nsz0;if(linked)__mwLinkFix1(a0,n,nsz0,fFirst,fLast,li32);return kind===2?((old0<<24)>>24):(kind===4?+old0:old0);}' +
  'var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));' +
  'var mask=a0[fMask]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;' +
  'while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];' +
  'if((clo|chi)===0){var d1=a0[fDef];return kind===2?((d1<<24)>>24):(kind===4?+d1:d1);}' +
  'if(clo===lo&&chi===hi){if(n>minN&&(sz-1)<(mf>>2)&&n>16)return fn(a0,a1,a2,p);var old=va[pos];if(isObj)va[pos]=null;var nsz=(sz-1)|0;a0[fSize]=nsz;if(linked)__mwLinkFix1(a0,pos,nsz,fFirst,fLast,li32);__mwFastUtilShiftMap(a0,pos,mask,u32,va,isObj,linked,nsz,fFirst,fLast,li32);return kind===2?((old<<24)>>24):(kind===4?+old:old);}' +
  'pos=(pos+1)&mask;if(pos===start){var d2=a0[fDef];return kind===2?((d2<<24)>>24):(kind===4?+d2:d2);}}};' +
  'w.__mwJit=1;return w;}' +
  'function __mwLongSetAddCore(a0,key,linked,fKey,fMask,fN,fNull,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'var ka=a0[fKey];if(!(ka instanceof BigInt64Array))return -1;' +
  'var li32=null;if(linked){var la=a0[fLink];if(!(la instanceof BigInt64Array))return -1;li32=la.__mwI32||(la.__mwI32=new Int32Array(la.buffer,la.byteOffset,la.length<<1));}' +
  'var lo=Number(BigInt.asUintN(32,key))>>>0,hi=Number(BigInt.asUintN(32,key>>32n))>>>0;' +
  'var sz=a0[fSize]|0,mf=a0[fMaxFill]|0;' +
  'if((lo|hi)===0){if(a0[fNull])return 0;if(sz>=mf)return -1;var n=a0[fN]|0;a0[fNull]=1;var u32n=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));u32n[n<<1]=0;u32n[(n<<1)+1]=0;if(linked)__mwLinkInsert(a0,n,sz,fFirst,fLast,li32);a0[fSize]=(sz+1)|0;return 1;}' +
  'var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));' +
  'var mask=a0[fMask]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;' +
  'while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];' +
  'if((clo|chi)===0){if(sz>=mf)return -1;u32[p2]=lo;u32[p2+1]=hi;if(linked)__mwLinkInsert(a0,pos,sz,fFirst,fLast,li32);a0[fSize]=(sz+1)|0;return 1;}' +
  'if(clo===lo&&chi===hi)return 0;' +
  'pos=(pos+1)&mask;if(pos===start)return -1;}}' +
  'function __mwLongSetRemCore(a0,key,linked,fKey,fMask,fN,fMinN,fNull,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'var ka=a0[fKey];if(!(ka instanceof BigInt64Array))return -1;' +
  'var li32=null;if(linked){var la=a0[fLink];if(!(la instanceof BigInt64Array))return -1;li32=la.__mwI32||(la.__mwI32=new Int32Array(la.buffer,la.byteOffset,la.length<<1));}' +
  'var lo=Number(BigInt.asUintN(32,key))>>>0,hi=Number(BigInt.asUintN(32,key>>32n))>>>0;' +
  'var n=a0[fN]|0,minN=a0[fMinN]|0,sz=a0[fSize]|0,mf=a0[fMaxFill]|0;' +
  'if((lo|hi)===0){if(!a0[fNull])return 0;if(n>minN&&(sz-1)<(mf>>2)&&n>16)return -1;a0[fNull]=0;var nsz0=(sz-1)|0;a0[fSize]=nsz0;if(linked)__mwLinkFix1(a0,n,nsz0,fFirst,fLast,li32);return 1;}' +
  'var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));' +
  'var mask=a0[fMask]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;' +
  'while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];' +
  'if((clo|chi)===0)return 0;' +
  'if(clo===lo&&chi===hi){if(n>minN&&(sz-1)<(mf>>2)&&n>16)return -1;var nsz=(sz-1)|0;a0[fSize]=nsz;if(linked)__mwLinkFix1(a0,pos,nsz,fFirst,fLast,li32);__mwFastUtilShiftSet(a0,pos,mask,u32,linked,nsz,fFirst,fLast,li32);return 1;}' +
  'pos=(pos+1)&mask;if(pos===start)return 0;}}' +
  'function __mwLongLinkedSetRemFirstCore(a0,fKey,fMask,fN,fMinN,fNull,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'var sz=a0[fSize]|0;if(sz===0)return undefined;' +
  'var n=a0[fN]|0,minN=a0[fMinN]|0,mf=a0[fMaxFill]|0;if(n>minN&&(sz-1)<(mf>>2)&&n>16)return undefined;' +
  'var ka=a0[fKey],la=a0[fLink];if(!(ka instanceof BigInt64Array)||!(la instanceof BigInt64Array))return undefined;' +
  'var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));' +
  'var li32=la.__mwI32||(la.__mwI32=new Int32Array(la.buffer,la.byteOffset,la.length<<1));' +
  'var pos=a0[fFirst]|0;if(pos<0)return undefined;' +
  'var p2=pos<<1,klo=u32[p2],khi=u32[p2+1];' +
  'var nsz=(sz-1)|0;a0[fSize]=nsz;' +
  'if(nsz===0){a0[fFirst]=-1;a0[fLast]=-1;}else{var nf=li32[p2]|0;a0[fFirst]=nf;if(nf>=0)li32[(nf<<1)+1]=-1;}' +
  'if(pos===n){a0[fNull]=0;return 0n;}' +
  '__mwFastUtilShiftSet(a0,pos,a0[fMask]|0,u32,true,nsz,fFirst,fLast,li32);' +
  'return (BigInt(khi|0)<<32n)|BigInt(klo>>>0);}' +
  'function __mwMakeLongSetWriteWrapper(isAdd,linked,fn,fKey,fMask,fN,fMinN,fNull,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var w=isAdd?function(a0,a1,a2,p){var r=__mwLongSetAddCore(a0,a2,linked,fKey,fMask,fN,fNull,fSize,fMaxFill,fFirst,fLast,fLink);return r>=0?r:fn(a0,a1,a2,p);}' +
  ':function(a0,a1,a2,p){var r=__mwLongSetRemCore(a0,a2,linked,fKey,fMask,fN,fMinN,fNull,fSize,fMaxFill,fFirst,fLast,fLink);return r>=0?r:fn(a0,a1,a2,p);};' +
  'w.__mwJit=1;return w;}' +
  'function __mwMakeLongLinkedSetRemoveFirstWrapper(fn,fKey,fMask,fN,fMinN,fNull,fSize,fMaxFill,fFirst,fLast,fLink){' +
  'self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var w=function(a0,p){var r=__mwLongLinkedSetRemFirstCore(a0,fKey,fMask,fN,fMinN,fNull,fSize,fMaxFill,fFirst,fLast,fLink);return r!==undefined?r:fn(a0,p);};' +
  'w.__mwJit=1;return w;}';

const CHEERPJ_PALETTED_WRITE_HELPERS =
  'var __mwTdF=null,__mwSemSyncF="",__mwAqsStateF="";' +
  'function __mwCanBypassTd(td){' +
  'if(td===null||td===undefined)return true;' +
  'if(__mwTdF===null){var tc=td.vt?(td.vt.C|0):0;if(tc===0)return false;var tf=__mwGetFieldMap(tc);if(!tf.lock||!tf.threadThatFailedToAcquire||!tf.fullException)return false;__mwTdF={l:tf.lock,t:tf.threadThatFailedToAcquire,e:tf.fullException};}' +
  'if(td[__mwTdF.t]!==null||td[__mwTdF.e]!==null)return false;' +
  'var lk=td[__mwTdF.l];if(lk===null||lk===undefined)return false;' +
  'if(__mwSemSyncF===""){var lc=lk.vt?(lk.vt.C|0):0;if(lc===0)return false;__mwSemSyncF=__mwGetFieldMap(lc).sync||"";if(__mwSemSyncF==="")return false;}' +
  'var sy=lk[__mwSemSyncF];if(sy===null||sy===undefined)return false;' +
  'if(__mwAqsStateF===""){var sc=sy.vt?(sy.vt.C|0):0;if(sc===0)return false;__mwAqsStateF=__mwGetFieldMap(sc).state||"";if(__mwAqsStateF==="")return false;}' +
  'return (sy[__mwAqsStateF]|0)===1;}' +
  'function __mwEnsurePCFast(dat){' +
  'if(dat===null||dat===undefined)return null;var dfc=dat.__mwFast;if(dfc!==undefined)return dfc;' +
  'if(__mwPCDataF===null){var dc=dat.vt?(dat.vt.C|0):0;if(dc===0)return null;var df=__mwGetFieldMap(dc);if(!df.storage||!df.palette)return null;__mwPCDataF={s:df.storage,p:df.palette};}' +
  'var st=dat[__mwPCDataF.s],pal=dat[__mwPCDataF.p];if(!st||!pal)return null;' +
  'var sm=__mwGetStoreMeta(st),pm=__mwGetPalMeta(pal);if(sm===null||pm===null)return null;' +
  'if(pm.k===3&&pm.b===null){var bm0=pal[pm.m];if(!bm0)return null;var bc0=bm0.vt?(bm0.vt.C|0):0;if(bc0===0)return null;var bmf0=__mwGetFieldMap(bc0);if(!bmf0.byId)return null;pm.b=bmf0.byId;pm.nx=bmf0.nextId||"";}' +
  'var fast=null;' +
  'if(sm.k===1){var sz1=st[sm.s]|0,b1=st[sm.b]|0,vpl1=st[sm.v]|0,da1=st[sm.d];if(b1>0&&b1<=32&&vpl1>0&&(da1 instanceof BigInt64Array)){var m321=st.__mwMask32;if(m321===undefined){m321=Number(BigInt.asUintN(32,st[sm.m]))|0;st.__mwMask32=m321;}var u321=da1.__mwU32||(da1.__mwU32=new Uint32Array(da1.buffer,da1.byteOffset,da1.length<<1));fast={k:1,sz:sz1,b:b1,vpl:vpl1,m32:m321,u32:u321,pk:pm.k,pal:pal,pv:pm.v,pa:pm.a,ps:pm.s,bm:pm.k===3?pal[pm.m]:null,fb:pm.b,fnx:pm.nx||""};}}' +
  'else{fast={k:2,sz:st[sm.s]|0,b:0,vpl:0,m32:0,u32:null,pk:pm.k,pal:pal,pv:pm.v,pa:pm.a,ps:pm.s,bm:pm.k===3?pal[pm.m]:null,fb:pm.b,fnx:pm.nx||""};}' +
  'if(fast!==null&&(fast.pk!==3||fast.bm)){dat.__mwFast=fast;return fast;}return null;}' +
  'function __mwPalIdFor(dfc,val){' +
  'if(val===null||val===undefined)return -1;' +
  'if(dfc.pk===4)return -1;' +
  'if(dfc.pk===1)return dfc.pal[dfc.pv]===val?0:-1;' +
  'if(dfc.pk===2){var arr=dfc.pal[dfc.pa],psz=dfc.pal[dfc.ps]|0;for(var i=0;i<psz;i++)if(arr[i]===val)return i;return -1;}' +
  'var bm=dfc.bm,arr2=bm[dfc.fb];if(!arr2||!dfc.fnx)return -1;' +
  'var rev=bm.__mwRevMap;if(rev===undefined){rev=bm.__mwRevMap=new Map();bm.__mwRevLen=0;bm.__mwRevArr=arr2;}' +
  'var hi=bm[dfc.fnx]|0;if(hi>arr2.length)hi=arr2.length;' +
  'if(bm.__mwRevArr!==arr2||hi<(bm.__mwRevLen|0)){rev.clear();bm.__mwRevLen=0;bm.__mwRevArr=arr2;}' +
  'var id=rev.get(val);if(id!==undefined&&id<arr2.length&&arr2[id]===val)return id;' +
  'var st=bm.__mwRevLen|0;if(st<hi){for(var j=st;j<hi;j++){var v=arr2[j];if(v!==null&&v!==undefined)rev.set(v,j);}bm.__mwRevLen=hi;' +
  'id=rev.get(val);if(id!==undefined&&id<arr2.length&&arr2[id]===val)return id;}return -1;}' +
  'function __mwWritePCData(dat,idx,val,returnOld){' +
  'var dfc=__mwEnsurePCFast(dat);if(dfc===null)return undefined;' +
  'var idx0=idx|0;if(idx0<0||idx0>=dfc.sz)return undefined;' +
  'var id=__mwPalIdFor(dfc,val);if(id<0)return undefined;' +
  'if(dfc.k===2){if(id!==0)return undefined;if(returnOld){var sv=dfc.pal[dfc.pv];return (sv!==null&&sv!==undefined)?sv:undefined;}return true;}' +
  'var m32=dfc.m32;if((id>>>0)>(m32>>>0))return undefined;' +
  'var b=dfc.b,vpl=dfc.vpl,u32=dfc.u32,ci=(idx0/vpl)|0,bi=(idx0-ci*vpl)*b,wIdx=ci<<1,nv=id&m32,oldVal=true;' +
  'if(returnOld){var oldId;if(bi+b<=32)oldId=((u32[wIdx]>>>bi)&m32)|0;else if(bi>=32)oldId=((u32[wIdx+1]>>>(bi-32))&m32)|0;else oldId=(((u32[wIdx]>>>bi)|(u32[wIdx+1]<<(32-bi)))&m32)|0;' +
  'if(dfc.pk===1){if(oldId!==0)return undefined;oldVal=dfc.pal[dfc.pv];}' +
  'else if(dfc.pk===2){if(oldId>=(dfc.pal[dfc.ps]|0))return undefined;oldVal=dfc.pal[dfc.pa][oldId];}' +
  'else{var arr0=dfc.bm[dfc.fb];if(!arr0||oldId>=arr0.length)return undefined;oldVal=arr0[oldId];}' +
  'if(oldVal===null||oldVal===undefined)return undefined;}' +
  'if(bi+b<=32){u32[wIdx]=(u32[wIdx]&~(m32<<bi))|(nv<<bi);}' +
  'else if(bi>=32){var sh=bi-32;u32[wIdx+1]=(u32[wIdx+1]&~(m32<<sh))|(nv<<sh);}' +
  'else{var loBits=32-bi;u32[wIdx]=(u32[wIdx]&~(m32<<bi))|(nv<<bi);u32[wIdx+1]=(u32[wIdx+1]&~(m32>>>loBits))|(nv>>>loBits);}' +
  'return oldVal;}';

const CHEERPJ_LIGHTING_HELPERS =
  'var __mwDsmF=null,__mwL2oF=null,__mwDlF=null,__mwLlsF=null,__mwLpqSetF=null,__mwFifoF=null,__mwDgMapF=null;' +
  'function __mwInitL2oF(m){if(__mwL2oF!==null)return __mwL2oF;var c=m.vt?(m.vt.C|0):0;if(c===0)return null;var f=__mwGetFieldMap(c);if(f.key&&f.value&&f.mask&&f.n&&f.containsNullKey)__mwL2oF={k:f.key,v:f.value,m:f.mask,n:f.n,nl:f.containsNullKey,d:f.defRetValue||""};return __mwL2oF;}' +
  'function __mwInitDsmF(dsm){if(__mwDsmF!==null)return __mwDsmF;var c=dsm.vt?(dsm.vt.C|0):0;if(c===0)return null;var f=__mwGetFieldMap(c);if(f.map&&f.lastSectionKeys&&f.lastSections&&f.cacheEnabled)__mwDsmF={m:f.map,lk:f.lastSectionKeys,ls:f.lastSections,ce:f.cacheEnabled};return __mwDsmF;}' +
  'function __mwDsmLookup(dsm,lo,hi){' +
  'if(dsm===null||dsm===undefined)return undefined;var df=__mwInitDsmF(dsm);if(df===null)return undefined;' +
  'var ce=(dsm[df.ce]|0)!==0,lsk=dsm[df.lk],lss=dsm[df.ls],lku=null;' +
  'if(ce&&(lsk instanceof BigInt64Array)&&lss!==null&&lss!==undefined){' +
  'lku=lsk.__mwU32||(lsk.__mwU32=new Uint32Array(lsk.buffer,lsk.byteOffset,lsk.length<<1));' +
  'if(lku[0]===lo&&lku[1]===hi)return lss[0];' +
  'if(lku[2]===lo&&lku[3]===hi)return lss[1];}' +
  'var mp=dsm[df.m];if(mp===null||mp===undefined)return undefined;var mf=__mwInitL2oF(mp);if(mf===null)return undefined;' +
  'var ka=mp[mf.k];if(!(ka instanceof BigInt64Array))return undefined;var res=null;' +
  'if((lo|hi)===0){res=mp[mf.nl]?mp[mf.v][mp[mf.n]|0]:null;}' +
  'else{var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));var mask=mp[mf.m]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;' +
  'while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];if((clo|chi)===0)break;if(clo===lo&&chi===hi){res=mp[mf.v][pos];break;}pos=(pos+1)&mask;if(pos===start)break;}}' +
  'if(res!==null&&res!==undefined&&ce&&lku!==null){lku[2]=lku[0];lku[3]=lku[1];lss[1]=lss[0];lku[0]=lo;lku[1]=hi;lss[0]=res;}' +
  'return res;}' +
  'function __mwDsmHas(dsm,lo,hi){' +
  'if(dsm===null||dsm===undefined)return -1;var df=__mwInitDsmF(dsm);if(df===null)return -1;' +
  'var mp=dsm[df.m];if(mp===null||mp===undefined)return -1;var mf=__mwInitL2oF(mp);if(mf===null)return -1;' +
  'var ka=mp[mf.k];if(!(ka instanceof BigInt64Array))return -1;' +
  'if((lo|hi)===0)return mp[mf.nl]?1:0;' +
  'var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));var mask=mp[mf.m]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;' +
  'while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];if((clo|chi)===0)return 0;if(clo===lo&&chi===hi)return 1;pos=(pos+1)&mask;if(pos===start)return 0;}}' +
  'function __mwDlReadNibble(dl,rx,ry,rz){' +
  'if(__mwDlF===null){var c=dl.vt?(dl.vt.C|0):0;if(c===0)return -1;var f=__mwGetFieldMap(c);if(!f.data||!f.defaultValue)return -1;__mwDlF={d:f.data,def:f.defaultValue};}' +
  'var d=dl[__mwDlF.d];if(d===null||d===undefined)return dl[__mwDlF.def]|0;' +
  'var idx=((ry<<8)|(rz<<4)|rx)|0,bi=idx>>1;if(bi>=0&&bi<d.length)return (((idx&1)===0?d[bi]:(d[bi]>>4))&15)|0;return -1;}' +
  'function __mwInitLpqSetF(q){if(__mwLpqSetF!==null)return __mwLpqSetF;var c=q.vt?(q.vt.C|0):0;if(c===0)return null;var f=__mwGetFieldMap(c);if(f.key&&f.mask&&f.n&&f.minN&&f.containsNull&&f.size&&f.maxFill&&f.first&&f.last&&f.link)__mwLpqSetF=f;return __mwLpqSetF;}' +
  'function __mwInitFifoF(q){if(__mwFifoF!==null)return __mwFifoF;var c=q.vt?(q.vt.C|0):0;if(c===0)return null;var f=__mwGetFieldMap(c);if(f.array&&f.length&&f.start&&f.end)__mwFifoF=f;return __mwFifoF;}';

const CHEERPJ_MATH3D_HELPERS =
  'var __mwMat4Cls=0,__mwMat4F=null,__mwFrustIF=null,__mwAabbF=null,__mwBBoxF=null,__mwAxisOrdF="",__mwVsShapeF="",__mwDvsF=null,__mwBitDvsF=null,__mwAvsF=null,__mwOdlF=null,__mwCprF="",__mwDalF=null;' +
  'function __mwEnsureVec3(v){if(__mwVec3Cls!==0)return v!==null&&v!==undefined&&v.vt&&(v.vt.C|0)===__mwVec3Cls;if(v===null||v===undefined||!v.vt)return false;var c=v.vt.C|0;if(c===0)return false;if(__mwClassName(c)==="org/joml/Vector3f"){var f=__mwGetFieldMap(c);if(f.x&&f.y&&f.z){__mwVec3Cls=c;__mwVec3F=f;return true;}}return false;}' +
  'function __mwMat4Copy(src,dst,f){dst[f.m00]=src[f.m00];dst[f.m01]=src[f.m01];dst[f.m02]=src[f.m02];dst[f.m03]=src[f.m03];dst[f.m10]=src[f.m10];dst[f.m11]=src[f.m11];dst[f.m12]=src[f.m12];dst[f.m13]=src[f.m13];dst[f.m20]=src[f.m20];dst[f.m21]=src[f.m21];dst[f.m22]=src[f.m22];dst[f.m23]=src[f.m23];dst[f.m30]=src[f.m30];dst[f.m31]=src[f.m31];dst[f.m32]=src[f.m32];dst[f.m33]=src[f.m33];dst[f.p]=src[f.p]|0;return dst;}' +
  'function __mwMat4Mul(a,b,dst,f){' +
  'var p0=a[f.p]|0,p1=b[f.p]|0,fr=Math.fround;' +
  'if((p0&4)!==0){return dst===b?dst:__mwMat4Copy(b,dst,f);}' +
  'if((p1&4)!==0){return dst===a?dst:__mwMat4Copy(a,dst,f);}' +
  'if((p0&8)!==0&&(p1&2)!==0){' +
  'var t30=fr(b[f.m30]+a[f.m30]),t31=fr(b[f.m31]+a[f.m31]),t32=fr(b[f.m32]+a[f.m32]);' +
  'dst[f.m00]=b[f.m00];dst[f.m01]=b[f.m01];dst[f.m02]=b[f.m02];dst[f.m03]=0;' +
  'dst[f.m10]=b[f.m10];dst[f.m11]=b[f.m11];dst[f.m12]=b[f.m12];dst[f.m13]=0;' +
  'dst[f.m20]=b[f.m20];dst[f.m21]=b[f.m21];dst[f.m22]=b[f.m22];dst[f.m23]=0;' +
  'dst[f.m30]=t30;dst[f.m31]=t31;dst[f.m32]=t32;dst[f.m33]=a[f.m33];' +
  'dst[f.p]=2|(p1&16);return dst;}' +
  'if((p0&2)!==0&&(p1&2)!==0){' +
  'var a00=a[f.m00],a01=a[f.m01],a02=a[f.m02],a10=a[f.m10],a11=a[f.m11],a12=a[f.m12],a20=a[f.m20],a21=a[f.m21],a22=a[f.m22],a30=a[f.m30],a31=a[f.m31],a32=a[f.m32];' +
  'var b00=b[f.m00],b01=b[f.m01],b02=b[f.m02],b10=b[f.m10],b11=b[f.m11],b12=b[f.m12],b20=b[f.m20],b21=b[f.m21],b22=b[f.m22],b30=b[f.m30],b31=b[f.m31],b32=b[f.m32];' +
  'dst[f.m00]=fr(a00*b00+fr(a10*b01+fr(a20*b02)));dst[f.m01]=fr(a01*b00+fr(a11*b01+fr(a21*b02)));dst[f.m02]=fr(a02*b00+fr(a12*b01+fr(a22*b02)));dst[f.m03]=0;' +
  'dst[f.m10]=fr(a00*b10+fr(a10*b11+fr(a20*b12)));dst[f.m11]=fr(a01*b10+fr(a11*b11+fr(a21*b12)));dst[f.m12]=fr(a02*b10+fr(a12*b11+fr(a22*b12)));dst[f.m13]=0;' +
  'dst[f.m20]=fr(a00*b20+fr(a10*b21+fr(a20*b22)));dst[f.m21]=fr(a01*b20+fr(a11*b21+fr(a21*b22)));dst[f.m22]=fr(a02*b20+fr(a12*b21+fr(a22*b22)));dst[f.m23]=0;' +
  'dst[f.m30]=fr(a00*b30+fr(a10*b31+fr(a20*b32+a30)));dst[f.m31]=fr(a01*b30+fr(a11*b31+fr(a21*b32+a31)));dst[f.m32]=fr(a02*b30+fr(a12*b31+fr(a22*b32+a32)));dst[f.m33]=a[f.m33];' +
  'dst[f.p]=2|(p0&p1&16);return dst;}' +
  'var a00=a[f.m00],a01=a[f.m01],a02=a[f.m02],a03=a[f.m03],a10=a[f.m10],a11=a[f.m11],a12=a[f.m12],a13=a[f.m13],a20=a[f.m20],a21=a[f.m21],a22=a[f.m22],a23=a[f.m23],a30=a[f.m30],a31=a[f.m31],a32=a[f.m32],a33=a[f.m33];' +
  'var b00=b[f.m00],b01=b[f.m01],b02=b[f.m02],b03=b[f.m03],b10=b[f.m10],b11=b[f.m11],b12=b[f.m12],b13=b[f.m13],b20=b[f.m20],b21=b[f.m21],b22=b[f.m22],b23=b[f.m23],b30=b[f.m30],b31=b[f.m31],b32=b[f.m32],b33=b[f.m33];' +
  'if((p0&1)!==0&&(p1&2)!==0){' +
  'dst[f.m00]=fr(a00*b00);dst[f.m01]=fr(a11*b01);dst[f.m02]=fr(a22*b02);dst[f.m03]=fr(a23*b02);' +
  'dst[f.m10]=fr(a00*b10);dst[f.m11]=fr(a11*b11);dst[f.m12]=fr(a22*b12);dst[f.m13]=fr(a23*b12);' +
  'dst[f.m20]=fr(a00*b20);dst[f.m21]=fr(a11*b21);dst[f.m22]=fr(a22*b22);dst[f.m23]=fr(a23*b22);' +
  'dst[f.m30]=fr(a00*b30);dst[f.m31]=fr(a11*b31);dst[f.m32]=fr(fr(a22*b32)+a32);dst[f.m33]=fr(a23*b32);' +
  'dst[f.p]=0;return dst;}' +
  'dst[f.m00]=fr(a00*b00+fr(a10*b01+fr(a20*b02+fr(a30*b03))));dst[f.m01]=fr(a01*b00+fr(a11*b01+fr(a21*b02+fr(a31*b03))));dst[f.m02]=fr(a02*b00+fr(a12*b01+fr(a22*b02+fr(a32*b03))));dst[f.m03]=fr(a03*b00+fr(a13*b01+fr(a23*b02+fr(a33*b03))));' +
  'dst[f.m10]=fr(a00*b10+fr(a10*b11+fr(a20*b12+fr(a30*b13))));dst[f.m11]=fr(a01*b10+fr(a11*b11+fr(a21*b12+fr(a31*b13))));dst[f.m12]=fr(a02*b10+fr(a12*b11+fr(a22*b12+fr(a32*b13))));dst[f.m13]=fr(a03*b10+fr(a13*b11+fr(a23*b12+fr(a33*b13))));' +
  'dst[f.m20]=fr(a00*b20+fr(a10*b21+fr(a20*b22+fr(a30*b23))));dst[f.m21]=fr(a01*b20+fr(a11*b21+fr(a21*b22+fr(a31*b23))));dst[f.m22]=fr(a02*b20+fr(a12*b21+fr(a22*b22+fr(a32*b23))));dst[f.m23]=fr(a03*b20+fr(a13*b21+fr(a23*b22+fr(a33*b23))));' +
  'dst[f.m30]=fr(a00*b30+fr(a10*b31+fr(a20*b32+fr(a30*b33))));dst[f.m31]=fr(a01*b30+fr(a11*b31+fr(a21*b32+fr(a31*b33))));dst[f.m32]=fr(a02*b30+fr(a12*b31+fr(a22*b32+fr(a32*b33))));dst[f.m33]=fr(a03*b30+fr(a13*b31+fr(a23*b32+fr(a33*b33))));' +
  'dst[f.p]=((p1&2)!==0)?(p0&-30):0;return dst;}' +
  'function __mwMat4Translate(a,x,y,z,dst,f){' +
  'var p0=a[f.p]|0,fr=Math.fround;' +
  'if((p0&4)!==0){dst[f.m00]=1;dst[f.m01]=0;dst[f.m02]=0;dst[f.m03]=0;dst[f.m10]=0;dst[f.m11]=1;dst[f.m12]=0;dst[f.m13]=0;dst[f.m20]=0;dst[f.m21]=0;dst[f.m22]=1;dst[f.m23]=0;dst[f.m30]=fr(x);dst[f.m31]=fr(y);dst[f.m32]=fr(z);dst[f.m33]=1;dst[f.p]=26;return dst;}' +
  'var r30=fr(a[f.m00]*x+fr(a[f.m10]*y+fr(a[f.m20]*z+a[f.m30]))),r31=fr(a[f.m01]*x+fr(a[f.m11]*y+fr(a[f.m21]*z+a[f.m31]))),r32=fr(a[f.m02]*x+fr(a[f.m12]*y+fr(a[f.m22]*z+a[f.m32]))),r33=fr(a[f.m03]*x+fr(a[f.m13]*y+fr(a[f.m23]*z+a[f.m33])));' +
  'if(dst!==a){dst[f.m00]=a[f.m00];dst[f.m01]=a[f.m01];dst[f.m02]=a[f.m02];dst[f.m03]=a[f.m03];dst[f.m10]=a[f.m10];dst[f.m11]=a[f.m11];dst[f.m12]=a[f.m12];dst[f.m13]=a[f.m13];dst[f.m20]=a[f.m20];dst[f.m21]=a[f.m21];dst[f.m22]=a[f.m22];dst[f.m23]=a[f.m23];}' +
  'dst[f.m30]=r30;dst[f.m31]=r31;dst[f.m32]=r32;dst[f.m33]=r33;dst[f.p]=p0&-6;return dst;}' +
  'function __mwMat4Scale(a,x,y,z,dst,f){' +
  'var p0=a[f.p]|0,fr=Math.fround,iso=(Math.abs(x)===1&&Math.abs(y)===1&&Math.abs(z)===1);' +
  'if((p0&4)!==0){dst[f.m00]=fr(x);dst[f.m01]=0;dst[f.m02]=0;dst[f.m03]=0;dst[f.m10]=0;dst[f.m11]=fr(y);dst[f.m12]=0;dst[f.m13]=0;dst[f.m20]=0;dst[f.m21]=0;dst[f.m22]=fr(z);dst[f.m23]=0;dst[f.m30]=0;dst[f.m31]=0;dst[f.m32]=0;dst[f.m33]=1;dst[f.p]=2|(iso?16:0);return dst;}' +
  'if(dst!==a){dst[f.m30]=a[f.m30];dst[f.m31]=a[f.m31];dst[f.m32]=a[f.m32];dst[f.m33]=a[f.m33];}' +
  'dst[f.m00]=fr(a[f.m00]*x);dst[f.m01]=fr(a[f.m01]*x);dst[f.m02]=fr(a[f.m02]*x);dst[f.m03]=fr(a[f.m03]*x);' +
  'dst[f.m10]=fr(a[f.m10]*y);dst[f.m11]=fr(a[f.m11]*y);dst[f.m12]=fr(a[f.m12]*y);dst[f.m13]=fr(a[f.m13]*y);' +
  'dst[f.m20]=fr(a[f.m20]*z);dst[f.m21]=fr(a[f.m21]*z);dst[f.m22]=fr(a[f.m22]*z);dst[f.m23]=fr(a[f.m23]*z);' +
  'dst[f.p]=p0&~(13|(iso?0:16));return dst;}' +
  'function __mwMat4TransformPos(m,x,y,z,dst,mf,vf){' +
  'var p0=m[mf.p]|0,fr=Math.fround;' +
  'if((p0&4)!==0){dst[vf.x]=fr(x);dst[vf.y]=fr(y);dst[vf.z]=fr(z);return dst;}' +
  'if((p0&8)!==0){dst[vf.x]=fr(x+m[mf.m30]);dst[vf.y]=fr(y+m[mf.m31]);dst[vf.z]=fr(z+m[mf.m32]);return dst;}' +
  'var rx=fr(m[mf.m00]*x+fr(m[mf.m10]*y+fr(m[mf.m20]*z+m[mf.m30])));' +
  'var ry=fr(m[mf.m01]*x+fr(m[mf.m11]*y+fr(m[mf.m21]*z+m[mf.m31])));' +
  'var rz=fr(m[mf.m02]*x+fr(m[mf.m12]*y+fr(m[mf.m22]*z+m[mf.m32])));' +
  'dst[vf.x]=rx;dst[vf.y]=ry;dst[vf.z]=rz;return dst;}' +
  'function __mwInitFrustIF(fi){if(__mwFrustIF!==null)return __mwFrustIF;var c=fi.vt?(fi.vt.C|0):0;if(c===0)return null;var f=__mwGetFieldMap(c);if(f.nxX&&f.pzW)__mwFrustIF=f;return __mwFrustIF;}' +
  'function __mwFrustTestAab(fi,x0,y0,z0,x1,y1,z1,onlyVis){' +
  'var ff=__mwInitFrustIF(fi);if(ff===null)return -99;' +
  'var fr=Math.fround,ins=1,a,b,c,d;' +
  'a=fi[ff.nxX];b=fi[ff.nxY];c=fi[ff.nxZ];d=fi[ff.nxW];if(!(fr(fr(fr(a*(a<0?x0:x1))+fr(b*(b<0?y0:y1)))+fr(c*(c<0?z0:z1)))>=-d))return onlyVis?0:0;if(!onlyVis&&!(fr(fr(fr(a*(a<0?x1:x0))+fr(b*(b<0?y1:y0)))+fr(c*(c<0?z1:z0)))>=-d))ins=0;' +
  'a=fi[ff.pxX];b=fi[ff.pxY];c=fi[ff.pxZ];d=fi[ff.pxW];if(!(fr(fr(fr(a*(a<0?x0:x1))+fr(b*(b<0?y0:y1)))+fr(c*(c<0?z0:z1)))>=-d))return onlyVis?0:1;if(!onlyVis&&ins&&!(fr(fr(fr(a*(a<0?x1:x0))+fr(b*(b<0?y1:y0)))+fr(c*(c<0?z1:z0)))>=-d))ins=0;' +
  'a=fi[ff.nyX];b=fi[ff.nyY];c=fi[ff.nyZ];d=fi[ff.nyW];if(!(fr(fr(fr(a*(a<0?x0:x1))+fr(b*(b<0?y0:y1)))+fr(c*(c<0?z0:z1)))>=-d))return onlyVis?0:2;if(!onlyVis&&ins&&!(fr(fr(fr(a*(a<0?x1:x0))+fr(b*(b<0?y1:y0)))+fr(c*(c<0?z1:z0)))>=-d))ins=0;' +
  'a=fi[ff.pyX];b=fi[ff.pyY];c=fi[ff.pyZ];d=fi[ff.pyW];if(!(fr(fr(fr(a*(a<0?x0:x1))+fr(b*(b<0?y0:y1)))+fr(c*(c<0?z0:z1)))>=-d))return onlyVis?0:3;if(!onlyVis&&ins&&!(fr(fr(fr(a*(a<0?x1:x0))+fr(b*(b<0?y1:y0)))+fr(c*(c<0?z1:z0)))>=-d))ins=0;' +
  'a=fi[ff.nzX];b=fi[ff.nzY];c=fi[ff.nzZ];d=fi[ff.nzW];if(!(fr(fr(fr(a*(a<0?x0:x1))+fr(b*(b<0?y0:y1)))+fr(c*(c<0?z0:z1)))>=-d))return onlyVis?0:4;if(!onlyVis&&ins&&!(fr(fr(fr(a*(a<0?x1:x0))+fr(b*(b<0?y1:y0)))+fr(c*(c<0?z1:z0)))>=-d))ins=0;' +
  'a=fi[ff.pzX];b=fi[ff.pzY];c=fi[ff.pzZ];d=fi[ff.pzW];if(!(fr(fr(fr(a*(a<0?x0:x1))+fr(b*(b<0?y0:y1)))+fr(c*(c<0?z0:z1)))>=-d))return onlyVis?0:5;if(onlyVis)return 1;if(ins&&!(fr(fr(fr(a*(a<0?x1:x0))+fr(b*(b<0?y1:y0)))+fr(c*(c<0?z1:z0)))>=-d))ins=0;' +
  'return ins?-2:-1;}' +
  'function __mwReadDoubleList2(dl,out,off){' +
  'if(dl===null||dl===undefined||!dl.vt)return false;var c=dl.vt.C|0;if(c===0)return false;var cn=__mwClassName(c);' +
  'if(cn==="net/minecraft/world/phys/shapes/CubePointRange"){if(__mwCprF==="")__mwCprF=__mwGetFieldMap(c).parts||"";if(__mwCprF===""||(dl[__mwCprF]|0)!==1)return false;out[off]=0.0;out[off+3]=1.0;return true;}' +
  'if(cn==="it/unimi/dsi/fastutil/doubles/DoubleArrayList"){if(__mwDalF===null){var f=__mwGetFieldMap(c);if(f.a&&f.size)__mwDalF={a:f.a,s:f.size};}if(__mwDalF===null||(dl[__mwDalF.s]|0)!==2)return false;var arr=dl[__mwDalF.a];if(!arr||arr.length<2)return false;out[off]=+arr[0];out[off+3]=+arr[1];return true;}' +
  'if(cn==="net/minecraft/world/phys/shapes/OffsetDoubleList"){if(__mwOdlF===null){var f2=__mwGetFieldMap(c);if(f2.delegate&&f2.offset)__mwOdlF={d:f2.delegate,o:f2.offset};}if(__mwOdlF===null)return false;if(!__mwReadDoubleList2(dl[__mwOdlF.d],out,off))return false;var ofs=+dl[__mwOdlF.o];out[off]+=ofs;out[off+3]+=ofs;return true;}' +
  'return false;}' +
  'function __mwResolveVoxelBox(vs){' +
  'var b=vs.__mwBox;if(b!==undefined)return b;' +
  'if(!vs.vt)return (vs.__mwBox=false);var vc=vs.vt.C|0;if(vc===0)return (vs.__mwBox=false);' +
  'if(__mwVsShapeF===""){__mwVsShapeF=__mwGetFieldMap(vc).shape||"";if(__mwVsShapeF==="")return (vs.__mwBox=false);}' +
  'var sh=vs[__mwVsShapeF];if(!sh||!sh.vt)return (vs.__mwBox=false);var sc=sh.vt.C|0;if(sc===0)return (vs.__mwBox=false);' +
  'if(__mwDvsF===null){var df=__mwGetFieldMap(sc);if(df.xSize&&df.ySize&&df.zSize)__mwDvsF={x:df.xSize,y:df.ySize,z:df.zSize};}' +
  'if(__mwDvsF===null)return (vs.__mwBox=false);' +
  'var xs=sh[__mwDvsF.x]|0,ys=sh[__mwDvsF.y]|0,zs=sh[__mwDvsF.z]|0;' +
  'if(xs===0||ys===0||zs===0)return (vs.__mwBox=0);' +
  'if(__mwClassName(sc)==="net/minecraft/world/phys/shapes/BitSetDiscreteVoxelShape"){' +
  'if(__mwBitDvsF===null){var bf=__mwGetFieldMap(sc);if(bf.xMin&&bf.yMin&&bf.zMin&&bf.xMax&&bf.yMax&&bf.zMax)__mwBitDvsF={x0:bf.xMin,y0:bf.yMin,z0:bf.zMin,x1:bf.xMax,y1:bf.yMax,z1:bf.zMax};}' +
  'if(__mwBitDvsF!==null){var bdf=__mwBitDvsF;if((sh[bdf.x0]|0)>=(sh[bdf.x1]|0)||(sh[bdf.y0]|0)>=(sh[bdf.y1]|0)||(sh[bdf.z0]|0)>=(sh[bdf.z1]|0))return (vs.__mwBox=0);' +
  'if(xs===1&&ys===1&&zs===1&&(sh[bdf.x0]|0)===0&&(sh[bdf.x1]|0)===1&&(sh[bdf.y0]|0)===0&&(sh[bdf.y1]|0)===1&&(sh[bdf.z0]|0)===0&&(sh[bdf.z1]|0)===1){' +
  'var vcn=__mwClassName(vc);' +
  'if(vcn==="net/minecraft/world/phys/shapes/CubeVoxelShape"){return (vs.__mwBox=[0.0,0.0,0.0,1.0,1.0,1.0]);}' +
  'if(vcn==="net/minecraft/world/phys/shapes/ArrayVoxelShape"){if(__mwAvsF===null){var af=__mwGetFieldMap(vc);if(af.xs&&af.ys&&af.zs)__mwAvsF={x:af.xs,y:af.ys,z:af.zs};}' +
  'if(__mwAvsF!==null){var box=[0,0,0,0,0,0];if(__mwReadDoubleList2(vs[__mwAvsF.x],box,0)&&__mwReadDoubleList2(vs[__mwAvsF.y],box,1)&&__mwReadDoubleList2(vs[__mwAvsF.z],box,2))return (vs.__mwBox=box);}}}}}' +
  'return (vs.__mwBox=false);}' +
  'function __mwVoxelCollideBox(box,ord,aabb,af,d){' +
  'if(Math.abs(d)<1e-7)return 0.0;' +
  'var e0Min,e0Max,b0Min,b0Max,e1Min,e1Max,b1Min,b1Max,e2Min,e2Max,b2Min,b2Max;' +
  'if(ord===0){e0Min=aabb[af.x0];e0Max=aabb[af.x1];b0Min=box[0];b0Max=box[3];e1Min=aabb[af.y0];e1Max=aabb[af.y1];b1Min=box[1];b1Max=box[4];e2Min=aabb[af.z0];e2Max=aabb[af.z1];b2Min=box[2];b2Max=box[5];}' +
  'else if(ord===1){e0Min=aabb[af.y0];e0Max=aabb[af.y1];b0Min=box[1];b0Max=box[4];e1Min=aabb[af.z0];e1Max=aabb[af.z1];b1Min=box[2];b1Max=box[5];e2Min=aabb[af.x0];e2Max=aabb[af.x1];b2Min=box[0];b2Max=box[3];}' +
  'else{e0Min=aabb[af.z0];e0Max=aabb[af.z1];b0Min=box[2];b0Max=box[5];e1Min=aabb[af.x0];e1Max=aabb[af.x1];b1Min=box[0];b1Max=box[3];e2Min=aabb[af.y0];e2Max=aabb[af.y1];b2Min=box[1];b2Max=box[4];}' +
  'if(!(e1Min+1e-7<b1Max&&e1Max-1e-7>=b1Min&&e2Min+1e-7<b2Max&&e2Max-1e-7>=b2Min))return d;' +
  'if(d>0){if(e0Max-1e-7<b0Min){var dist=b0Min-e0Max;if(dist>=-1e-7&&dist<d)return dist;}}else if(d<0){if(e0Min+1e-7>=b0Max){var dist2=b0Max-e0Min;if(dist2<=1e-7&&dist2>d)return dist2;}}' +
  'return d;}';

const CHEERPJ_WASM_BRIDGE_HELPERS =
  'var __mwArrListF=null,__mwRigidF=null,__mwJuncF=null;' +
  'function __mwRegisterWasmRTree(kernels,rootM,tree){' +
  'if(typeof kernels.registerRTree!=="function")return (tree.__mwRtWasmId=-1);' +
  'var q=[rootM],mStart=[],mCnt=[],leafVals=[];' +
  'for(var qi=0;qi<q.length;qi++){' +
  'var nd=q[qi];' +
  'if(nd.ch===null){mStart.push(leafVals.length);mCnt.push(0);leafVals.push(nd.val);}' +
  'else{var cs=q.length,ch=nd.ch;mStart.push(cs);mCnt.push(ch.length);for(var ci=0;ci<ch.length;ci++)q.push(ch[ci]);}}' +
  'var flat=new Int32Array(q.length*16);' +
  'for(var i=0;i<q.length;i++){' +
  'var cp=q[i].cp,b=i<<4;' +
  'flat[b]=cp[0];flat[b+1]=cp[2];flat[b+2]=cp[4];flat[b+3]=cp[6];' +
  'flat[b+4]=cp[1];flat[b+5]=cp[3];flat[b+6]=cp[5];flat[b+7]=cp[7];' +
  'flat[b+8]=cp[8];flat[b+9]=cp[10];flat[b+10]=cp[12];flat[b+11]=mStart[i];' +
  'flat[b+12]=cp[9];flat[b+13]=cp[11];flat[b+14]=cp[13];flat[b+15]=mCnt[i];}' +
  'var tid=kernels.registerRTree(flat,q.length);' +
  'tree.__mwRtWasmId=tid;tree.__mwRtFlat=flat;tree.__mwRtLeafVals=leafVals;' +
  'return tid;}' +
  'function __mwCompileBeardifier(obj,fP,fJ){' +
  'var cached=obj.__mwBeardComp;if(cached!==undefined)return cached;' +
  'var pList=obj[fP],jList=obj[fJ];if(!pList||!jList)return (obj.__mwBeardComp=null);' +
  'var readList=function(lst){if(!lst.vt)return null;var c=lst.vt.C|0;if(c===0)return null;var cn=__mwClassName(c);' +
  'if(cn==="java/util/Collections$EmptyList"||cn==="java/util/ImmutableCollections$ListN"||cn==="java/util/ImmutableCollections$List12"){' +
  'var f=__mwGetFieldMap(c);if(cn==="java/util/Collections$EmptyList")return {arr:[],len:0};' +
  'if(f.elements){var ea=lst[f.elements];return ea?{arr:ea,len:ea.length}:null;}return null;}' +
  'if(cn==="java/util/ArrayList"){if(__mwArrListF===null){var af=__mwGetFieldMap(c);if(af.elementData&&af.size)__mwArrListF={a:af.elementData,s:af.size};}if(__mwArrListF===null)return null;var a=lst[__mwArrListF.a];return a?{arr:a,len:lst[__mwArrListF.s]|0}:null;}return null;};' +
  'var pr=readList(pList),jr=readList(jList);if(pr===null||jr===null)return (obj.__mwBeardComp=null);' +
  'var boxes=new Int32Array(pr.len*8);' +
  'for(var i=0;i<pr.len;i++){var rg=pr.arr[i];if(!rg||!rg.vt)return (obj.__mwBeardComp=null);' +
  'if(__mwRigidF===null){var rf=__mwGetFieldMap(rg.vt.C|0);if(rf.box&&rf.terrainAdjustment&&rf.groundLevelDelta)__mwRigidF={b:rf.box,t:rf.terrainAdjustment,g:rf.groundLevelDelta};}' +
  'if(__mwRigidF===null)return (obj.__mwBeardComp=null);' +
  'var bx=rg[__mwRigidF.b],ta=rg[__mwRigidF.t];if(!bx||!ta||!bx.vt||!ta.vt)return (obj.__mwBeardComp=null);' +
  'if(__mwBBoxF===null){var bf=__mwGetFieldMap(bx.vt.C|0);if(bf.minX&&bf.minY&&bf.minZ&&bf.maxX&&bf.maxY&&bf.maxZ)__mwBBoxF={x0:bf.minX,y0:bf.minY,z0:bf.minZ,x1:bf.maxX,y1:bf.maxY,z1:bf.maxZ};}' +
  'if(__mwAxisOrdF===""){var of2=__mwGetFieldMap(ta.vt.C|0);if(of2.ordinal)__mwAxisOrdF=of2.ordinal;}' +
  'if(__mwBBoxF===null||__mwAxisOrdF==="")return (obj.__mwBeardComp=null);' +
  'var bi=i<<3;boxes[bi]=bx[__mwBBoxF.x0]|0;boxes[bi+1]=bx[__mwBBoxF.y0]|0;boxes[bi+2]=bx[__mwBBoxF.z0]|0;boxes[bi+3]=bx[__mwBBoxF.x1]|0;boxes[bi+4]=bx[__mwBBoxF.y1]|0;boxes[bi+5]=bx[__mwBBoxF.z1]|0;boxes[bi+6]=rg[__mwRigidF.g]|0;boxes[bi+7]=ta[__mwAxisOrdF]|0;}' +
  'var juncs=jr.len>0?new Int32Array(jr.len*3):null;' +
  'for(var j=0;j<jr.len;j++){var jn=jr.arr[j];if(!jn||!jn.vt)return (obj.__mwBeardComp=null);' +
  'if(__mwJuncF===null){var jf=__mwGetFieldMap(jn.vt.C|0);if(jf.sourceX&&jf.sourceGroundY&&jf.sourceZ)__mwJuncF={x:jf.sourceX,y:jf.sourceGroundY,z:jf.sourceZ};}' +
  'if(__mwJuncF===null)return (obj.__mwBeardComp=null);' +
  'var ji=j*3;juncs[ji]=jn[__mwJuncF.x]|0;juncs[ji+1]=jn[__mwJuncF.y]|0;juncs[ji+2]=jn[__mwJuncF.z]|0;}' +
  'var res={b:boxes,bn:pr.len,j:juncs,jn:jr.len};obj.__mwBeardComp=res;return res;}';

const CHEERPJ_EXTRA_INTRINSICS_DISPATCH =
  'function __mwLookupExtraIntrinsic(K,M,cn,c0,mn,fn){' +
  // Section builds can emit thousands of quads without reaching the outer
  // tesselateBlock hook. Poll the existing background budget every 128 quads.
  // Resume at method entry, before the quad is appended to the vertex buffer.
  'if(mn==="putQuadWithTint"&&cn==="net/minecraft/client/renderer/block/ModelBlockRenderer"){' +
  'return __mwMakePreemptWrapper(M|0,fn,127,false);}' +
  'var md=aT(8+M|0);' +
  'if(__mwHostLE&&c0===105&&cn.startsWith("it/unimi/dsi/fastutil/longs/")){' +
  'if(cn==="it/unimi/dsi/fastutil/longs/LongArrayFIFOQueue"){' +
  'var qf=__mwGetFieldMap(K);' +
  'if(qf.array&&qf.length&&qf.start&&qf.end){' +
  'var fQa=qf.array,fQl=qf.length,fQs=qf.start,fQe=qf.end;' +
  'if(mn==="enqueue"&&md==="(J)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wqe=function(a0,a1,a2,p){var arr=a0[fQa],len=a0[fQl]|0,en=a0[fQe]|0,st=a0[fQs]|0,ne=en+1;if(ne===len)ne=0;if(ne!==st&&(arr instanceof BigInt64Array)&&en>=0&&en<arr.length){arr[en]=a2;a0[fQe]=ne;return null;}return fn(a0,a1,a2,p);};wqe.__mwJit=1;return wqe;}' +
  'if(mn==="dequeueLong"&&md==="()J"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wqd=function(a0,p){var st=a0[fQs]|0,en=a0[fQe]|0,len=a0[fQl]|0,arr=a0[fQa];if(st!==en&&(arr instanceof BigInt64Array)&&st>=0&&st<arr.length){var ns=st+1;if(ns===len)ns=0;var rem=en-ns;if(rem<0)rem+=len;if(!(len>4&&rem<=(len>>2))){var v=arr[st];a0[fQs]=ns;return v;}}return fn(a0,p);};wqd.__mwJit=1;return wqd;}}}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/LongOpenHashSet"||cn==="it/unimi/dsi/fastutil/longs/LongLinkedOpenHashSet"){' +
  'var isLnkS=cn.charCodeAt(32)===76;' +
  'var sf=__mwGetFieldMap(K);' +
  'if(sf.key&&sf.mask&&sf.n&&sf.minN&&sf.containsNull&&sf.size&&sf.maxFill&&(!isLnkS||(sf.first&&sf.last&&sf.link))){' +
  'if(mn==="add"&&md==="(J)Z")return __mwMakeLongSetWriteWrapper(true,isLnkS,fn,sf.key,sf.mask,sf.n,sf.minN,sf.containsNull,sf.size,sf.maxFill,sf.first||"",sf.last||"",sf.link||"");' +
  'if(mn==="remove"&&md==="(J)Z")return __mwMakeLongSetWriteWrapper(false,isLnkS,fn,sf.key,sf.mask,sf.n,sf.minN,sf.containsNull,sf.size,sf.maxFill,sf.first||"",sf.last||"",sf.link||"");' +
  'if(isLnkS&&mn==="removeFirstLong"&&md==="()J")return __mwMakeLongLinkedSetRemoveFirstWrapper(fn,sf.key,sf.mask,sf.n,sf.minN,sf.containsNull,sf.size,sf.maxFill,sf.first,sf.last,sf.link);}}' +
  'else{' +
  'var kind=-1,isLnk=false;' +
  'if(cn==="it/unimi/dsi/fastutil/longs/Long2ObjectOpenHashMap"){kind=0;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2ObjectLinkedOpenHashMap"){kind=0;isLnk=true;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2IntOpenHashMap"){kind=1;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2IntLinkedOpenHashMap"){kind=1;isLnk=true;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2ByteOpenHashMap"){kind=2;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2ByteLinkedOpenHashMap"){kind=2;isLnk=true;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2LongOpenHashMap"){kind=3;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2LongLinkedOpenHashMap"){kind=3;isLnk=true;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2FloatOpenHashMap"){kind=4;}' +
  'else if(cn==="it/unimi/dsi/fastutil/longs/Long2FloatLinkedOpenHashMap"){kind=4;isLnk=true;}' +
  'if(kind>=0){var fm=__mwGetFieldMap(K);' +
  'if(fm.key&&fm.value&&fm.mask&&fm.n&&fm.containsNullKey&&fm.defRetValue){' +
  'if(mn==="containsKey"&&md==="(J)Z")return __mwMakeLongColGetWrapper(3,fn,fm.key,"",fm.mask,"",fm.containsNullKey,"");' +
  'if(mn==="get"&&((kind===2&&md==="(J)B")||(kind===3&&md==="(J)J")))return __mwMakeLongColGetWrapper(kind===2?4:5,fn,fm.key,fm.value,fm.mask,fm.n,fm.containsNullKey,fm.defRetValue);' +
  'if(fm.size&&fm.maxFill&&fm.minN&&(!isLnk||(fm.first&&fm.last&&fm.link))){' +
  'if(mn==="put"&&((kind===0&&md==="(JLjava/lang/Object;)Ljava/lang/Object;")||(kind===1&&md==="(JI)I")||(kind===2&&md==="(JB)B")||(kind===3&&md==="(JJ)J")||(kind===4&&md==="(JF)F")))return __mwMakeLongMapPutWrapper(kind,isLnk,fn,fm.key,fm.value,fm.mask,fm.n,fm.containsNullKey,fm.defRetValue,fm.size,fm.maxFill,fm.first||"",fm.last||"",fm.link||"");' +
  'if(mn==="remove"&&((kind===0&&md==="(J)Ljava/lang/Object;")||(kind===1&&md==="(J)I")||(kind===2&&md==="(J)B")||(kind===3&&md==="(J)J")||(kind===4&&md==="(J)F")))return __mwMakeLongMapRemoveWrapper(kind,isLnk,fn,fm.key,fm.value,fm.mask,fm.n,fm.minN,fm.containsNullKey,fm.defRetValue,fm.size,fm.maxFill,fm.first||"",fm.last||"",fm.link||"");}}}}}' +
  'if(__mwHostLE&&c0===110&&cn==="net/minecraft/world/level/chunk/PalettedContainer"){' +
  'var pcf2=__mwGetFieldMap(K);' +
  'if(pcf2.data&&pcf2.strategy){var fPd=pcf2.data,fPs=pcf2.strategy,fTd=pcf2.threadingDetector||"";' +
  'if(mn==="set"&&md==="(ILjava/lang/Object;)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wps1=function(a0,a1,a2,p){if(__mwWritePCData(a0[fPd],a1|0,a2,false)!==undefined)return null;return fn(a0,a1,a2,p);};wps1.__mwJit=1;return wps1;}' +
  'if(mn==="getAndSet"&&md==="(ILjava/lang/Object;)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpgs1=function(a0,a1,a2,p){var r=__mwWritePCData(a0[fPd],a1|0,a2,true);if(r!==undefined)return r;return fn(a0,a1,a2,p);};wpgs1.__mwJit=1;return wpgs1;}' +
  'if((mn==="setUnchecked"||mn==="set")&&md==="(IIILjava/lang/Object;)V"){var chkTd=mn==="set"&&fTd!=="";self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wps3=function(a0,a1,a2,a3,a4,p){if(!chkTd||__mwCanBypassTd(a0[fTd])){var strat=a0[fPs];if(strat!==null&&strat!==undefined){var sc=strat.vt?(strat.vt.C|0):0;if(sc!==0){var fbpa=__mwPCStrats.get(sc);if(fbpa===undefined){fbpa=__mwGetFieldMap(sc).bitsPerAxis||"";__mwPCStrats.set(sc,fbpa);}if(fbpa!==""){var bpa=strat[fbpa]|0,idx=(((a2<<bpa)|a3)<<bpa)|a1;if(__mwWritePCData(a0[fPd],idx,a4,false)!==undefined)return null;}}}}return fn(a0,a1,a2,a3,a4,p);};wps3.__mwJit=1;return wps3;}' +
  'if((mn==="getAndSetUnchecked"||mn==="getAndSet")&&md==="(IIILjava/lang/Object;)Ljava/lang/Object;"){var chkTd2=mn==="getAndSet"&&fTd!=="";self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpgs3=function(a0,a1,a2,a3,a4,p){if(!chkTd2||__mwCanBypassTd(a0[fTd])){var strat=a0[fPs];if(strat!==null&&strat!==undefined){var sc=strat.vt?(strat.vt.C|0):0;if(sc!==0){var fbpa=__mwPCStrats.get(sc);if(fbpa===undefined){fbpa=__mwGetFieldMap(sc).bitsPerAxis||"";__mwPCStrats.set(sc,fbpa);}if(fbpa!==""){var bpa=strat[fbpa]|0,idx=(((a2<<bpa)|a3)<<bpa)|a1;var r=__mwWritePCData(a0[fPd],idx,a4,true);if(r!==undefined)return r;}}}}return fn(a0,a1,a2,a3,a4,p);};wpgs3.__mwJit=1;return wpgs3;}}}' +
  'if(__mwHostLE&&c0===110&&cn==="net/minecraft/world/level/chunk/DataLayer"&&mn==="isEmpty"&&md==="()Z"){' +
  'var dlf2=__mwGetFieldMap(K);if(dlf2.data&&dlf2.defaultValue){var fDlD2=dlf2.data,fDlDef2=dlf2.defaultValue;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var wdle=function(a0,p){var d=a0[fDlD2];return (d===null||d===undefined)&&(a0[fDlDef2]|0)===0?1:0;};wdle.__mwJit=1;return wdle;}}' +
  'if(__mwHostLE&&c0===110&&cn.startsWith("net/minecraft/world/level/lighting/")){' +
  'if(cn==="net/minecraft/world/level/lighting/DataLayerStorageMap"){' +
  'if(mn==="getLayer"&&md==="(J)Lnet/minecraft/world/level/chunk/DataLayer;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wdgl=function(a0,a1,a2,p){var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;var r=__mwDsmLookup(a0,lo,hi);if(r!==undefined)return r;return fn(a0,a1,a2,p);};wdgl.__mwJit=1;return wdgl;}' +
  'if(mn==="hasLayer"&&md==="(J)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wdhl=function(a0,a1,a2,p){var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;var r=__mwDsmHas(a0,lo,hi);if(r>=0)return r;return fn(a0,a1,a2,p);};wdhl.__mwJit=1;return wdhl;}}' +
  'else if(cn==="net/minecraft/world/level/lighting/LayerLightSectionStorage"){' +
  'var llf=__mwGetFieldMap(K);if(llf.updatingSectionData&&llf.visibleSectionData){var fUpd=llf.updatingSectionData,fVis=llf.visibleSectionData;' +
  'if(mn==="getDataLayer"&&md==="(JZ)Lnet/minecraft/world/level/chunk/DataLayer;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlgd=function(a0,a1,a2,a3,p){var dsm=(a3|0)!==0?a0[fUpd]:a0[fVis];var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;var r=__mwDsmLookup(dsm,lo,hi);if(r!==undefined)return r;return fn(a0,a1,a2,a3,p);};wlgd.__mwJit=1;return wlgd;}' +
  'if(mn==="getStoredLevel"&&md==="(J)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlgs=function(a0,a1,a2,p){var blo=Number(BigInt.asUintN(32,a2))>>>0,bhi=Number(BigInt.asIntN(32,a2>>32n))|0;var sx=bhi>>10,sy=(blo<<20)>>24,sz=(((bhi&63)<<26)|((blo>>>12)<<6))>>10;var slo=(((sz&4095)<<20)|(sy&1048575))>>>0,shi=(((sx&4194303)<<10)|((sz>>>12)&1023))>>>0;var dl=__mwDsmLookup(a0[fUpd],slo,shi);if(dl!==null&&dl!==undefined){var rx=(bhi>>6)&15,ry=blo&15,rz=(blo>>>12)&15;var lv=__mwDlReadNibble(dl,rx,ry,rz);if(lv>=0)return lv;}return fn(a0,a1,a2,p);};wlgs.__mwJit=1;return wlgs;}}}' +
  'else if(cn==="net/minecraft/world/level/lighting/BlockLightSectionStorage"&&mn==="getLightValue"&&md==="(J)I"){' +
  'var blf=__mwGetFieldMap(K);if(blf.visibleSectionData){var fBv=blf.visibleSectionData;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wblv=function(a0,a1,a2,p){var blo=Number(BigInt.asUintN(32,a2))>>>0,bhi=Number(BigInt.asIntN(32,a2>>32n))|0;var sx=bhi>>10,sy=(blo<<20)>>24,sz=(((bhi&63)<<26)|((blo>>>12)<<6))>>10;var slo=(((sz&4095)<<20)|(sy&1048575))>>>0,shi=(((sx&4194303)<<10)|((sz>>>12)&1023))>>>0;var dl=__mwDsmLookup(a0[fBv],slo,shi);if(dl===null)return 0;if(dl!==undefined){var rx=(bhi>>6)&15,ry=blo&15,rz=(blo>>>12)&15;var lv=__mwDlReadNibble(dl,rx,ry,rz);if(lv>=0)return lv;}return fn(a0,a1,a2,p);};wblv.__mwJit=1;return wblv;}}' +
  'else if(cn==="net/minecraft/world/level/lighting/LightEngine"){' +
  'var lef=__mwGetFieldMap(K);' +
  'if(mn==="enqueueDecrease"&&md==="(JJ)V"&&lef.decreaseQueue){var fDq=lef.decreaseQueue;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wled=function(a0,a1,a2,a3,a4,p){var q=a0[fDq],ff=q?__mwInitFifoF(q):null;if(ff!==null){var arr=q[ff.array],len=q[ff.length]|0,en=q[ff.end]|0,st=q[ff.start]|0;var ne1=en+1;if(ne1===len)ne1=0;var ne2=ne1+1;if(ne2===len)ne2=0;if(ne1!==st&&ne2!==st&&(arr instanceof BigInt64Array)&&en>=0&&en<arr.length&&ne1<arr.length){arr[en]=a2;arr[ne1]=a4;q[ff.end]=ne2;return null;}}return fn(a0,a1,a2,a3,a4,p);};wled.__mwJit=1;return wled;}' +
  'if(mn==="enqueueIncrease"&&md==="(JJ)V"&&lef.increaseQueue){var fIq=lef.increaseQueue;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlei=function(a0,a1,a2,a3,a4,p){var q=a0[fIq],ff=q?__mwInitFifoF(q):null;if(ff!==null){var arr=q[ff.array],len=q[ff.length]|0,en=q[ff.end]|0,st=q[ff.start]|0;var ne1=en+1;if(ne1===len)ne1=0;var ne2=ne1+1;if(ne2===len)ne2=0;if(ne1!==st&&ne2!==st&&(arr instanceof BigInt64Array)&&en>=0&&en<arr.length&&ne1<arr.length){arr[en]=a2;arr[ne1]=a4;q[ff.end]=ne2;return null;}}return fn(a0,a1,a2,a3,a4,p);};wlei.__mwJit=1;return wlei;}}' +
  'else if(cn==="net/minecraft/world/level/lighting/LeveledPriorityQueue"){' +
  'var lpf=__mwGetFieldMap(K);if(lpf.queues&&lpf.firstQueuedLevel&&lpf.levelCount){var fPq=lpf.queues,fFql=lpf.firstQueuedLevel,fLc=lpf.levelCount;' +
  'if(mn==="isEmpty"&&md==="()Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpe=function(a0,p){return (a0[fFql]|0)>=(a0[fLc]|0)?1:0;};wpe.__mwJit=1;return wpe;}' +
  'if(mn==="enqueue"&&md==="(JI)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpen=function(a0,a1,a2,a3,p){var qs=a0[fPq],lv=a3|0;if(qs&&lv>=0&&lv<qs.length){var q=qs[lv],sf=q?__mwInitLpqSetF(q):null;if(sf!==null){var r=__mwLongSetAddCore(q,a2,true,sf.key,sf.mask,sf.n,sf.containsNull,sf.size,sf.maxFill,sf.first,sf.last,sf.link);if(r>=0){if((a0[fFql]|0)>lv)a0[fFql]=lv;return null;}}}return fn(a0,a1,a2,a3,p);};wpen.__mwJit=1;return wpen;}' +
  'if(mn==="dequeue"&&md==="(JII)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpdq=function(a0,a1,a2,a3,a4,p){var qs=a0[fPq],lv=a3|0;if(qs&&lv>=0&&lv<qs.length){var q=qs[lv],sf=q?__mwInitLpqSetF(q):null;if(sf!==null){var r=__mwLongSetRemCore(q,a2,true,sf.key,sf.mask,sf.n,sf.minN,sf.containsNull,sf.size,sf.maxFill,sf.first,sf.last,sf.link);if(r>=0){if((q[sf.size]|0)===0&&(a0[fFql]|0)===lv){var mx=a4|0,nf=mx;for(var i=lv+1;i<mx;i++){if((qs[i][sf.size]|0)!==0){nf=i;break;}}a0[fFql]=nf;}return null;}}}return fn(a0,a1,a2,a3,a4,p);};wpdq.__mwJit=1;return wpdq;}' +
  'if(mn==="removeFirstLong"&&md==="()J"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wprf=function(a0,p){var qs=a0[fPq],fql=a0[fFql]|0;if(qs&&fql>=0&&fql<qs.length){var q=qs[fql],sf=q?__mwInitLpqSetF(q):null;if(sf!==null){var v=__mwLongLinkedSetRemFirstCore(q,sf.key,sf.mask,sf.n,sf.minN,sf.containsNull,sf.size,sf.maxFill,sf.first,sf.last,sf.link);if(v!==undefined){if((q[sf.size]|0)===0){var lc=a0[fLc]|0,nf=lc;for(var i=fql+1;i<lc;i++){if((qs[i][sf.size]|0)!==0){nf=i;break;}}a0[fFql]=nf;}return v;}}}return fn(a0,p);};wprf.__mwJit=1;return wprf;}}}' +
  'else if(cn==="net/minecraft/world/level/lighting/DynamicGraphMinFixedPoint"&&mn==="removeFromQueue"&&md==="(J)V"){' +
  'var dgf=__mwGetFieldMap(K);if(dgf.computedLevels){var fCl=dgf.computedLevels;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var wdgrm=function(a0,a1,a2,p){var mp=a0[fCl];if(mp!==null&&mp!==undefined){if(__mwDgMapF===null&&mp.vt){var mc=mp.vt.C|0;if(mc!==0){var mf=__mwGetFieldMap(mc);if(mf.key&&mf.mask&&mf.containsNullKey&&mf.defRetValue)__mwDgMapF={k:mf.key,m:mf.mask,nl:mf.containsNullKey,d:mf.defRetValue};}}if(__mwDgMapF!==null&&((mp[__mwDgMapF.d]|0)&255)===255){var ka=mp[__mwDgMapF.k];if(ka instanceof BigInt64Array){var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;if((lo|hi)===0){if(!mp[__mwDgMapF.nl])return null;}else{var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));var mask=mp[__mwDgMapF.m]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;var hit=false;while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];if((clo|chi)===0)break;if(clo===lo&&chi===hi){hit=true;break;}pos=(pos+1)&mask;if(pos===start)break;}if(!hit)return null;}}}}return fn(a0,a1,a2,p);};wdgrm.__mwJit=1;return wdgrm;}}}' +
  'if(c0===111&&cn==="org/joml/Matrix4f"){' +
  'if(__mwMat4F===null){var mf4=__mwGetFieldMap(K);if(mf4.properties&&mf4.m00&&mf4.m33){__mwMat4Cls=K|0;__mwMat4F={p:mf4.properties,m00:mf4.m00,m01:mf4.m01,m02:mf4.m02,m03:mf4.m03,m10:mf4.m10,m11:mf4.m11,m12:mf4.m12,m13:mf4.m13,m20:mf4.m20,m21:mf4.m21,m22:mf4.m22,m23:mf4.m23,m30:mf4.m30,m31:mf4.m31,m32:mf4.m32,m33:mf4.m33};}}' +
  'if(__mwMat4F!==null){var m4f=__mwMat4F,m4c=__mwMat4Cls;' +
  'if(mn==="mul"&&md==="(Lorg/joml/Matrix4fc;Lorg/joml/Matrix4f;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmm2=function(a0,a1,a2,p){if(a1!==null&&a2!==null&&a1.vt&&(a1.vt.C|0)===m4c)return __mwMat4Mul(a0,a1,a2,m4f);return fn(a0,a1,a2,p);};wmm2.__mwJit=1;return wmm2;}' +
  'if(mn==="mul"&&md==="(Lorg/joml/Matrix4fc;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmm1=function(a0,a1,p){if(a1!==null&&a1.vt&&(a1.vt.C|0)===m4c)return __mwMat4Mul(a0,a1,a0,m4f);return fn(a0,a1,p);};wmm1.__mwJit=1;return wmm1;}' +
  'if(mn==="translate"&&md==="(FFFLorg/joml/Matrix4f;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmt4=function(a0,a1,a2,a3,a4,p){if(a4!==null)return __mwMat4Translate(a0,a1,a2,a3,a4,m4f);return fn(a0,a1,a2,a3,a4,p);};wmt4.__mwJit=1;return wmt4;}' +
  'if(mn==="translate"&&md==="(FFF)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmt3=function(a0,a1,a2,a3,p){return __mwMat4Translate(a0,a1,a2,a3,a0,m4f);};wmt3.__mwJit=1;return wmt3;}' +
  'if(mn==="translate"&&md==="(Lorg/joml/Vector3fc;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmtv1=function(a0,a1,p){if(__mwEnsureVec3(a1))return __mwMat4Translate(a0,a1[__mwVec3F.x],a1[__mwVec3F.y],a1[__mwVec3F.z],a0,m4f);return fn(a0,a1,p);};wmtv1.__mwJit=1;return wmtv1;}' +
  'if(mn==="translate"&&md==="(Lorg/joml/Vector3fc;Lorg/joml/Matrix4f;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmtv2=function(a0,a1,a2,p){if(a2!==null&&__mwEnsureVec3(a1))return __mwMat4Translate(a0,a1[__mwVec3F.x],a1[__mwVec3F.y],a1[__mwVec3F.z],a2,m4f);return fn(a0,a1,a2,p);};wmtv2.__mwJit=1;return wmtv2;}' +
  'if(mn==="scale"&&md==="(FFFLorg/joml/Matrix4f;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wms4=function(a0,a1,a2,a3,a4,p){if(a4!==null)return __mwMat4Scale(a0,a1,a2,a3,a4,m4f);return fn(a0,a1,a2,a3,a4,p);};wms4.__mwJit=1;return wms4;}' +
  'if(mn==="scale"&&md==="(FFF)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wms3=function(a0,a1,a2,a3,p){return __mwMat4Scale(a0,a1,a2,a3,a0,m4f);};wms3.__mwJit=1;return wms3;}' +
  'if(mn==="scale"&&md==="(F)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wms1=function(a0,a1,p){return __mwMat4Scale(a0,a1,a1,a1,a0,m4f);};wms1.__mwJit=1;return wms1;}' +
  'if(mn==="scale"&&md==="(FLorg/joml/Matrix4f;)Lorg/joml/Matrix4f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wms2=function(a0,a1,a2,p){if(a2!==null)return __mwMat4Scale(a0,a1,a1,a1,a2,m4f);return fn(a0,a1,a2,p);};wms2.__mwJit=1;return wms2;}' +
  'if(mn==="transformPosition"&&md==="(Lorg/joml/Vector3f;)Lorg/joml/Vector3f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmtp1=function(a0,a1,p){if(__mwEnsureVec3(a1))return __mwMat4TransformPos(a0,a1[__mwVec3F.x],a1[__mwVec3F.y],a1[__mwVec3F.z],a1,m4f,__mwVec3F);return fn(a0,a1,p);};wmtp1.__mwJit=1;return wmtp1;}' +
  'if(mn==="transformPosition"&&md==="(Lorg/joml/Vector3fc;Lorg/joml/Vector3f;)Lorg/joml/Vector3f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmtp2=function(a0,a1,a2,p){if(__mwEnsureVec3(a1)&&__mwEnsureVec3(a2))return __mwMat4TransformPos(a0,a1[__mwVec3F.x],a1[__mwVec3F.y],a1[__mwVec3F.z],a2,m4f,__mwVec3F);return fn(a0,a1,a2,p);};wmtp2.__mwJit=1;return wmtp2;}' +
  'if(mn==="transformPosition"&&md==="(FFFLorg/joml/Vector3f;)Lorg/joml/Vector3f;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmtp4=function(a0,a1,a2,a3,a4,p){if(__mwEnsureVec3(a4))return __mwMat4TransformPos(a0,a1,a2,a3,a4,m4f,__mwVec3F);return fn(a0,a1,a2,a3,a4,p);};wmtp4.__mwJit=1;return wmtp4;}}}' +
  'if(c0===111&&cn==="org/joml/FrustumIntersection"&&mn==="intersectAab"&&md==="(FFFFFF)I"){' +
  'self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var wfi=function(a0,a1,a2,a3,a4,a5,a6,p){var r=__mwFrustTestAab(a0,a1,a2,a3,a4,a5,a6,false);return r!==-99?r:fn(a0,a1,a2,a3,a4,a5,a6,p);};wfi.__mwJit=1;return wfi;}' +
  'if(c0===110&&cn==="net/minecraft/client/renderer/culling/Frustum"){' +
  'var ff2=__mwGetFieldMap(K);if(ff2.intersection&&ff2.camX&&ff2.camY&&ff2.camZ){var fFi=ff2.intersection,fCx=ff2.camX,fCy=ff2.camY,fCz=ff2.camZ;' +
  'if(mn==="cubeInFrustum"&&md==="(DDDDDD)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wfc6=function(a0,_1,d0,_2,d1,_3,d2,_4,d3,_5,d4,_6,d5,p){var fi=a0[fFi];if(fi!==null&&fi!==undefined){var cx=a0[fCx],cy=a0[fCy],cz=a0[fCz],fr=Math.fround;var r=__mwFrustTestAab(fi,fr(d0-cx),fr(d1-cy),fr(d2-cz),fr(d3-cx),fr(d4-cy),fr(d5-cz),false);if(r!==-99)return r;}return fn(a0,_1,d0,_2,d1,_3,d2,_4,d3,_5,d4,_6,d5,p);};wfc6.__mwJit=1;return wfc6;}' +
  'if(mn==="isVisible"&&md==="(Lnet/minecraft/world/phys/AABB;)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wfv=function(a0,a1,p){var fi=a0[fFi];if(fi!==null&&fi!==undefined&&a1!==null&&a1!==undefined){if(__mwAabbF===null&&a1.vt){var ac=a1.vt.C|0;if(ac!==0){var af=__mwGetFieldMap(ac);if(af.minX&&af.minY&&af.minZ&&af.maxX&&af.maxY&&af.maxZ)__mwAabbF={x0:af.minX,y0:af.minY,z0:af.minZ,x1:af.maxX,y1:af.maxY,z1:af.maxZ};}}if(__mwAabbF!==null){var af0=__mwAabbF,cx=a0[fCx],cy=a0[fCy],cz=a0[fCz],fr=Math.fround;var r=__mwFrustTestAab(fi,fr(a1[af0.x0]-cx),fr(a1[af0.y0]-cy),fr(a1[af0.z0]-cz),fr(a1[af0.x1]-cx),fr(a1[af0.y1]-cy),fr(a1[af0.z1]-cz),true);if(r!==-99)return r;}}return fn(a0,a1,p);};wfv.__mwJit=1;return wfv;}' +
  'if(mn==="cubeInFrustum"&&md==="(Lnet/minecraft/world/level/levelgen/structure/BoundingBox;)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wfcb=function(a0,a1,p){var fi=a0[fFi];if(fi!==null&&fi!==undefined&&a1!==null&&a1!==undefined){if(__mwBBoxF===null&&a1.vt){var bc=a1.vt.C|0;if(bc!==0){var bf=__mwGetFieldMap(bc);if(bf.minX&&bf.minY&&bf.minZ&&bf.maxX&&bf.maxY&&bf.maxZ)__mwBBoxF={x0:bf.minX,y0:bf.minY,z0:bf.minZ,x1:bf.maxX,y1:bf.maxY,z1:bf.maxZ};}}if(__mwBBoxF!==null){var bf0=__mwBBoxF,cx=a0[fCx],cy=a0[fCy],cz=a0[fCz],fr=Math.fround;var r=__mwFrustTestAab(fi,fr((a1[bf0.x0]|0)-cx),fr((a1[bf0.y0]|0)-cy),fr((a1[bf0.z0]|0)-cz),fr(((a1[bf0.x1]|0)+1)-cx),fr(((a1[bf0.y1]|0)+1)-cy),fr(((a1[bf0.z1]|0)+1)-cz),false);if(r!==-99)return r;}}return fn(a0,a1,p);};wfcb.__mwJit=1;return wfcb;}}}' +
  'if(c0===110&&cn==="net/minecraft/world/phys/AABB"){' +
  'if(__mwAabbF===null){var abf=__mwGetFieldMap(K);if(abf.minX&&abf.minY&&abf.minZ&&abf.maxX&&abf.maxY&&abf.maxZ)__mwAabbF={x0:abf.minX,y0:abf.minY,z0:abf.minZ,x1:abf.maxX,y1:abf.maxY,z1:abf.maxZ};}' +
  'if(__mwAabbF!==null){var af2=__mwAabbF;' +
  'if(mn==="intersects"&&md==="(Lnet/minecraft/world/phys/AABB;)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wab1=function(a0,a1,p){if(a1!==null&&a1!==undefined)return (a0[af2.x0]<a1[af2.x1]&&a0[af2.x1]>a1[af2.x0]&&a0[af2.y0]<a1[af2.y1]&&a0[af2.y1]>a1[af2.y0]&&a0[af2.z0]<a1[af2.z1]&&a0[af2.z1]>a1[af2.z0])?1:0;return fn(a0,a1,p);};wab1.__mwJit=1;return wab1;}' +
  'if(mn==="intersects"&&md==="(DDDDDD)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wab6=function(a0,_1,d0,_2,d1,_3,d2,_4,d3,_5,d4,_6,d5,p){return (a0[af2.x0]<d3&&a0[af2.x1]>d0&&a0[af2.y0]<d4&&a0[af2.y1]>d1&&a0[af2.z0]<d5&&a0[af2.z1]>d2)?1:0;};wab6.__mwJit=1;return wab6;}' +
  'if(mn==="contains"&&md==="(DDD)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wabc=function(a0,_1,d0,_2,d1,_3,d2,p){return (d0>=a0[af2.x0]&&d0<a0[af2.x1]&&d1>=a0[af2.y0]&&d1<a0[af2.y1]&&d2>=a0[af2.z0]&&d2<a0[af2.z1])?1:0;};wabc.__mwJit=1;return wabc;}}}' +
  'if(c0===110&&cn==="net/minecraft/world/phys/shapes/VoxelShape"&&mn==="collide"&&md==="(Lnet/minecraft/core/Direction$Axis;Lnet/minecraft/world/phys/AABB;D)D"){' +
  'self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var wvsc=function(a0,a1,a2,_d,d0,p){if(a0!==null&&a1!==null&&a2!==null){var box=__mwResolveVoxelBox(a0);if(box===0)return +d0;if(box!==false){if(__mwAxisOrdF===""&&a1.vt){var oc=a1.vt.C|0;if(oc!==0)__mwAxisOrdF=__mwGetFieldMap(oc).ordinal||"";}if(__mwAabbF===null&&a2.vt){var ac=a2.vt.C|0;if(ac!==0){var af=__mwGetFieldMap(ac);if(af.minX&&af.minY&&af.minZ&&af.maxX&&af.maxY&&af.maxZ)__mwAabbF={x0:af.minX,y0:af.minY,z0:af.minZ,x1:af.maxX,y1:af.maxY,z1:af.maxZ};}}if(__mwAxisOrdF!==""&&__mwAabbF!==null)return +__mwVoxelCollideBox(box,a1[__mwAxisOrdF]|0,a2,__mwAabbF,d0);}}return fn(a0,a1,a2,_d,d0,p);};wvsc.__mwJit=1;return wvsc;}' +
  'if(c0===110&&cn==="net/minecraft/world/level/levelgen/Beardifier"&&mn==="sampleValueUnchecked"&&md==="(III)F"){' +
  'var bdf=__mwGetFieldMap(K);if(bdf.pieces&&bdf.junctions){var fBp=bdf.pieces,fBj=bdf.junctions;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;' +
  'var wbsv=function(a0,a1,a2,a3,p){var _k=self.__mwKernels;if(_k&&typeof _k.beardifierEvalPoint==="function"){var cmp=__mwCompileBeardifier(a0,fBp,fBj);if(cmp!==null)return Math.fround(_k.beardifierEvalPoint(a1|0,a2|0,a3|0,cmp.b,cmp.bn,cmp.j,cmp.jn));}return fn(a0,a1,a2,a3,p);};wbsv.__mwJit=1;return wbsv;}}' +
  'return fn;}';

const CHEERPJ_BE_HEAD_TARGET =
  'function Be(H,K,M){var p=null,R=0,y=0,z=0,B=null,a=null,n=0,h=0,c=0,E=0,f=null,l=null,j=null,v=null,t=null,r=null;p=ay();a=-16+p|0;P(a);R=HEAP8[29+M>>0]|0;y=HEAP8[28+M>>0]|0;';
const CHEERPJ_BE_HEAD_PATCHED =
  'var __mwHostLE=new Uint8Array(new Uint16Array([1]).buffer)[0]===1,__mwFieldMaps=new Map(),__mwClsNames=new Map(),__mwGX=[1,-1,1,-1,1,-1,1,-1,0,0,0,0,1,0,-1,0],__mwGY=[1,1,-1,-1,0,0,0,0,1,-1,1,-1,1,-1,1,-1],__mwGZ=[0,0,0,0,1,1,-1,-1,1,1,-1,-1,0,1,0,-1],__mwPCStrats=new Map(),__mwPCDataF=null,__mwPCStores=new Map(),__mwPCPals=new Map(),__mwDBufF=null,__mwDVolF=null,__mwLcgLo=0,__mwLcgHi=0,__mwSeedBig=null,__mwSeedLo=0,__mwSeedHi=0,__mwBBCls=0,__mwBBF=null,__mwBBBufF=null,__mwTopoLenF=null,__mwQuadF=null,__mwMatF=null,__mwQInstF=null,__mwVec3Cls=0,__mwVec3F=null,__mwBpF=new Map(),__mwSecCopyF=null,__mwRngSentinel=281474976710656n,__mwBBI=0,__mwBBF32=null,__mwBBI32=null,__mwBBSlab=null,__mwBBOff=0;' +
  'function __mwClassName(C){if((C|0)===0)return "";var c=__mwClsNames.get(C);if(c!==undefined)return c;var kl=HEAP32[4+C>>2]|0,kp=HEAP32[8+C>>2]|0;c="";for(var i=0;i<kl;i++)c+=String.fromCharCode(HEAP8[kp+i]|0);__mwClsNames.set(C,c);return c;}' +
  'function __mwGetFieldMap(ak){var cached=__mwFieldMaps.get(ak);if(cached!==undefined)return cached;var X=ay(),a=-48+X|0;P(a);var M=Object.create(null),p=24+a|0;iG(p|0);if((ak|0)!==0){var n=16+a|0,z=8+a|0,t=a|0,v=ak|0;while(1){d4(n|0,32+v|0);dQ(z|0,0);var h=HEAP32[n>>2]|0,U=HEAP32[z>>2]|0;if((h|0)!==(U|0)){while(1){h=8+h|0;jZ(t,p,h|0);var l=HEAP8[4+t>>0]|0;if((l&255)!==0){l=HEAP8[HEAP32[8+h>>2]|0]&255;var pfx=(l===73||l===90||l===66||l===67||l===83)?"n":((l===70||l===68)?"d":"f");var slot=HEAP16[16+h>>1]&65535;var fname=aT(h|0);if(M[fname]===undefined)M[fname]=pfx+slot;}gT(n)|0;h=HEAP32[n>>2]|0;if((h|0)!==(U|0))continue;break;}}v=HEAP32[132+v>>2]|0;if((v|0)!==0)continue;break;}}oe(p);P(X);__mwFieldMaps.set(ak,M);return M;}' +
  'function __mwGetBpF(bp){var c=bp.vt?(bp.vt.C|0):0;if(c===0)return null;var m=__mwBpF.get(c);if(m!==undefined)return m;var cn=__mwClassName(c);if(cn==="net/minecraft/core/BlockPos"||cn==="net/minecraft/core/BlockPos$MutableBlockPos"){var fm=__mwGetFieldMap(c);m=(fm.x&&fm.y&&fm.z)?fm:null;}else{m=null;}__mwBpF.set(c,m);return m;}' +
  'function __mwTryBBAlloc(bb,vCount,reqBlk){var sl=self.__mwSlabs,bf=__mwBBF;if(sl===undefined||bf===null)return 0;if((bb[bf.b]|0)===0||(bb[bf.ef]|0)!==0)return 0;var isBlk=(bb[bf.bk]|0)!==0,isEnt=!isBlk&&(bb[bf.en]|0)!==0;if(reqBlk?!isBlk:(!isBlk&&!isEnt))return 0;var vs=bb[bf.vs]|0;if((isBlk&&vs!==28)||(isEnt&&vs!==36))return 0;var verts=bb[bf.vc]|0;if(verts<0||verts+vCount>=16000000)return 0;var topo=bb[bf.tp];if(topo===null||topo===undefined)return 0;if(__mwTopoLenF===null){var tc=topo.vt?(topo.vt.C|0):0;if(tc===0)return 0;var tf=__mwGetFieldMap(tc);if(!tf.primitiveLength)return 0;__mwTopoLenF=tf.primitiveLength;}if((topo[__mwTopoLenF]|0)===2)return 0;var buf=bb[bf.buf];if(buf===null||buf===undefined)return 0;if(__mwBBBufF===null){var bc=buf.vt?(buf.vt.C|0):0;if(bc===0)return 0;var bff=__mwGetFieldMap(bc);if(!bff.pointer||!bff.capacity||!bff.writeOffset)return 0;__mwBBBufF={p:bff.pointer,c:bff.capacity,w:bff.writeOffset};}var ptr=buf[__mwBBBufF.p];if(typeof ptr!=="bigint"||ptr===0n)return 0;var bytes=vCount*vs,wOff=buf[__mwBBBufF.w],newWOff=wOff+BigInt(bytes);if(newWOff>buf[__mwBBBufF.c])return 0;var vPtr=ptr+wOff,vn=Number(vPtr),vsi=Math.floor(vn*9.313225746154785e-10)-1,s=vsi>=0?sl[vsi]:undefined,off=vn-(vsi+1)*1073741824;if(s===undefined||s===null||off<0||off+bytes>s.byteLength||(off&3)!==0||(s.byteOffset&3)!==0)return 0;buf[__mwBBBufF.w]=newWOff;bb[bf.vp]=vPtr+BigInt((vCount-1)*vs);bb[bf.vc]=(verts+vCount)|0;__mwBBI=off>>>2;__mwBBF32=s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,s.byteLength>>2));__mwBBI32=s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,s.byteLength>>2));__mwBBSlab=s;__mwBBOff=off;return isBlk?1:2;}' +
  'function __mwSplitLcgStep(o,bits){var lo=o.__mwLo,hi=o.__mwHi,p0=lo*15525485+11,nLo=p0&0xffffff,carry=Math.floor(p0*5.9604644775390625e-8),nHi=(carry+lo*1502+hi*15525485)&0xffffff;o.__mwLo=nLo;o.__mwHi=nHi;var sh=48-(bits|0);return sh>=24?((nHi>>>(sh-24))|0):(((nHi<<(24-sh))|(nLo>>>sh))|0);}' +
  'function __mwFastUtilMix32(lo,hi){var l0=lo&65535,l1=lo>>>16,p0=Math.imul(l0,0x7c15),p1=Math.imul(l0,0x7f4a)+Math.imul(l1,0x7c15)+(p0>>>16);var hLo=((p1<<16)|(p0&65535))>>>0,hHi=(Math.imul(l1,0x7f4a)+(p1>>>16)+Math.imul(lo,0x9e3779b9)+Math.imul(hi,0x7f4a7c15))>>>0;hLo=(hLo^hHi)>>>0;return (hLo^(hLo>>>16)^(hHi<<16))|0;}' +
  'function __mwMakeBitWriteWrapper(fn,fData,fBits,fMask,fSize,fVpl,returnOld){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var w=function(a0,a1,a2,p){var sz=a0[fSize]|0;if(a1>=0&&a1<sz){var m32=a0.__mwMask32;if(m32===undefined){m32=Number(BigInt.asUintN(32,a0[fMask]))|0;a0.__mwMask32=m32;}if(a2>=0&&(a2>>>0)<=(m32>>>0)){var b=a0[fBits]|0,vpl=a0[fVpl]|0,da=a0[fData];if(b>0&&b<=32&&vpl>0&&(da instanceof BigInt64Array)){var u32=da.__mwU32||(da.__mwU32=new Uint32Array(da.buffer,da.byteOffset,da.length<<1));var ci=(a1/vpl)|0,bi=(a1-ci*vpl)*b,wIdx=ci<<1,nv=a2&m32;if(bi+b<=32){var lo=u32[wIdx];var old=returnOld?(((lo>>>bi)&m32)|0):null;u32[wIdx]=(lo&~(m32<<bi))|(nv<<bi);return old;}else if(bi>=32){var sh=bi-32,hi=u32[wIdx+1];var old=returnOld?(((hi>>>sh)&m32)|0):null;u32[wIdx+1]=(hi&~(m32<<sh))|(nv<<sh);return old;}else{var lo=u32[wIdx],hi=u32[wIdx+1],loBits=32-bi;var old=returnOld?((((lo>>>bi)|(hi<<loBits))&m32)|0):null;u32[wIdx]=(lo&~(m32<<bi))|(nv<<bi);u32[wIdx+1]=(hi&~(m32>>>loBits))|(nv>>>loBits);return old;}}}}return fn(a0,a1,a2,p);};w.__mwJit=1;return w;}' +
  'function __mwMakeLongColGetWrapper(mode,fn,fKey,fVal,fMask,fN,fNull,fDef){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var w=function(a0,a1,a2,p){var ka=a0[fKey];if(!(ka instanceof BigInt64Array))return fn(a0,a1,a2,p);var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;if((lo|hi)===0){if(mode===3)return a0[fNull]?1:0;var r0=a0[fNull]?a0[fVal][a0[fN]|0]:a0[fDef];return mode===4?((r0<<24)>>24):r0;}var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));var mask=a0[fMask]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];if((clo|chi)===0){if(mode===3)return 0;var rd=a0[fDef];return mode===4?((rd<<24)>>24):rd;}if(clo===lo&&chi===hi){if(mode===3)return 1;var rv=a0[fVal][pos];return mode===4?((rv<<24)>>24):rv;}pos=(pos+1)&mask;if(pos===start){if(mode===3)return 0;var rd2=a0[fDef];return mode===4?((rd2<<24)>>24):rd2;}}};w.__mwJit=1;return w;}' +
  CHEERPJ_FASTUTIL_WRITE_HELPERS +
  'function __mwGetStoreMeta(st){var c=st.vt?(st.vt.C|0):0;if(c===0)return null;var m=__mwPCStores.get(c);if(m!==undefined)return m;var cn=__mwClassName(c);if(cn==="net/minecraft/util/SimpleBitStorage"){var f=__mwGetFieldMap(c);m=(f.data&&f.bits&&f.mask&&f.size&&f.valuesPerLong)?{k:1,d:f.data,b:f.bits,m:f.mask,s:f.size,v:f.valuesPerLong}:null;}else if(cn==="net/minecraft/util/ZeroBitStorage"){var f2=__mwGetFieldMap(c);m=f2.size?{k:2,s:f2.size}:null;}else{m=null;}__mwPCStores.set(c,m);return m;}' +
  'function __mwGetPalMeta(pal){var c=pal.vt?(pal.vt.C|0):0;if(c===0)return null;var m=__mwPCPals.get(c);if(m!==undefined)return m;var cn=__mwClassName(c);if(cn==="net/minecraft/world/level/chunk/SingleValuePalette"){var f=__mwGetFieldMap(c);m=f.value?{k:1,v:f.value}:null;}else if(cn==="net/minecraft/world/level/chunk/LinearPalette"){var f2=__mwGetFieldMap(c);m=(f2.values&&f2.size)?{k:2,a:f2.values,s:f2.size}:null;' +
  // Lithium resolves IDs through entries[]. Keep its writes and recovery path in Java.
  '}else if(cn==="net/caffeinemc/mods/lithium/common/world/chunk/LithiumHashPalette"){' +
  'var lf=__mwGetFieldMap(c);m=(lf.entries&&lf.size)?{k:4,a:lf.entries,s:lf.size}:null;' +
  '}else if(cn==="net/minecraft/world/level/chunk/HashMapPalette"){var f3=__mwGetFieldMap(c);m=f3.values?{k:3,m:f3.values,b:null,nx:""}:null;}else{m=null;}__mwPCPals.set(c,m);return m;}' +
  CHEERPJ_PALETTED_WRITE_HELPERS +
  CHEERPJ_LIGHTING_HELPERS +
  CHEERPJ_MATH3D_HELPERS +
  CHEERPJ_WASM_BRIDGE_HELPERS +
  'function __mwResolvePCData(dat,idx){var dfc=__mwEnsurePCFast(dat);if(dfc===null)return undefined;var idx0=idx|0;if(idx0<0||idx0>=dfc.sz)return undefined;var id0;if(dfc.k===1){var b0=dfc.b,vpl0=dfc.vpl,u320=dfc.u32,m320=dfc.m32,ci0=(idx0/vpl0)|0,bi0=(idx0-ci0*vpl0)*b0,w0=ci0<<1;if(bi0+b0<=32)id0=((u320[w0]>>>bi0)&m320)|0;else if(bi0>=32)id0=((u320[w0+1]>>>(bi0-32))&m320)|0;else id0=(((u320[w0]>>>bi0)|(u320[w0+1]<<(32-bi0)))&m320)|0;}else{id0=0;}if(dfc.pk===1){if(id0!==0)return undefined;var sv0=dfc.pal[dfc.pv];return (sv0!==null&&sv0!==undefined)?sv0:undefined;}if(dfc.pk===2||dfc.pk===4){if(id0<(dfc.pal[dfc.ps]|0)){var lv0=dfc.pal[dfc.pa][id0];return (lv0!==null&&lv0!==undefined)?lv0:undefined;}return undefined;}var arr0=dfc.bm[dfc.fb];if(!arr0||id0>=arr0.length)return undefined;var hv0=arr0[id0];return (hv0!==null&&hv0!==undefined)?hv0:undefined;}' +
  'function __mwPerlinLerp(perms,ix,iy,iz,dx,dy,dz,fy0){var _fr=Math.fround;var c0=perms[ix&255]&255,c1=perms[(ix+1)&255]&255;var c00=perms[(c0+iy)&255]&255,c01=perms[(c0+iy+1)&255]&255,c10=perms[(c1+iy)&255]&255,c11=perms[(c1+iy+1)&255]&255;var p000=perms[(c00+iz)&255]&15,p100=perms[(c10+iz)&255]&15,p010=perms[(c01+iz)&255]&15,p110=perms[(c11+iz)&255]&15,p001=perms[(c00+iz+1)&255]&15,p101=perms[(c10+iz+1)&255]&15,p011=perms[(c01+iz+1)&255]&15,p111=perms[(c11+iz+1)&255]&15;var dxm1=_fr(dx-1),dym1=_fr(dy-1),dzm1=_fr(dz-1);var d000=_fr(_fr(_fr(__mwGX[p000]*dx)+_fr(__mwGY[p000]*dy))+_fr(__mwGZ[p000]*dz));var d100=_fr(_fr(_fr(__mwGX[p100]*dxm1)+_fr(__mwGY[p100]*dy))+_fr(__mwGZ[p100]*dz));var d010=_fr(_fr(_fr(__mwGX[p010]*dx)+_fr(__mwGY[p010]*dym1))+_fr(__mwGZ[p010]*dz));var d110=_fr(_fr(_fr(__mwGX[p110]*dxm1)+_fr(__mwGY[p110]*dym1))+_fr(__mwGZ[p110]*dz));var d001=_fr(_fr(_fr(__mwGX[p001]*dx)+_fr(__mwGY[p001]*dy))+_fr(__mwGZ[p001]*dzm1));var d101=_fr(_fr(_fr(__mwGX[p101]*dxm1)+_fr(__mwGY[p101]*dy))+_fr(__mwGZ[p101]*dzm1));var d011=_fr(_fr(_fr(__mwGX[p011]*dx)+_fr(__mwGY[p011]*dym1))+_fr(__mwGZ[p011]*dzm1));var d111=_fr(_fr(_fr(__mwGX[p111]*dxm1)+_fr(__mwGY[p111]*dym1))+_fr(__mwGZ[p111]*dzm1));var fx=_fr(_fr(_fr(dx*dx)*dx)*_fr(_fr(dx*_fr(_fr(dx*6)-15))+10));var fy=_fr(_fr(_fr(fy0*fy0)*fy0)*_fr(_fr(fy0*_fr(_fr(fy0*6)-15))+10));var fz=_fr(_fr(_fr(dz*dz)*dz)*_fr(_fr(dz*_fr(_fr(dz*6)-15))+10));var x00=_fr(d000+_fr(fx*_fr(d100-d000))),x10=_fr(d010+_fr(fx*_fr(d110-d010))),y0=_fr(x00+_fr(fy*_fr(x10-x00)));var x01=_fr(d001+_fr(fx*_fr(d101-d001))),x11=_fr(d011+_fr(fx*_fr(d111-d011))),y1=_fr(x01+_fr(fy*_fr(x11-x01)));return _fr(y0+_fr(fz*_fr(y1-y0)));}' +
  'function __mwLcgNext(lLo,lHi,rLo,rHi){var x0=lLo&65535,x1=lLo>>>16;var p00=Math.imul(x0,0x7f2d)>>>0,p01=Math.imul(x0,0x4c95)>>>0,p10=Math.imul(x1,0x7f2d)>>>0;var mid=(p00>>>16)+(p01&65535)+(p10&65535);var tLo=((((mid&65535)<<16)|(p00&65535))>>>0)+0xf767814f;var tHi=((mid>>>16)+(p01>>>16)+(p10>>>16)+(Math.imul(x1,0x4c95)>>>0)+Math.imul(lLo,0x5851f42d)+Math.imul(lHi,0x4c957f2d)+0x14057b7e+(tLo>0xffffffff?1:0))>>>0;tLo=tLo>>>0;var y0=tLo&65535,y1=tLo>>>16;var q00=Math.imul(x0,y0)>>>0,q01=Math.imul(x0,y1)>>>0,q10=Math.imul(x1,y0)>>>0;var mid2=(q00>>>16)+(q01&65535)+(q10&65535);var oLo=((((mid2&65535)<<16)|(q00&65535))>>>0)+(rLo>>>0);var oHi=((mid2>>>16)+(q01>>>16)+(q10>>>16)+(Math.imul(x1,y1)>>>0)+Math.imul(lLo,tHi)+Math.imul(lHi,tLo)+(rHi>>>0)+(oLo>0xffffffff?1:0))>>>0;__mwLcgLo=oLo>>>0;__mwLcgHi=oHi;}' +
  'function __mwBiomeFiddledDist(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,p){var sLo,sHi;if(a1===__mwSeedBig){sLo=__mwSeedLo;sHi=__mwSeedHi;}else{sLo=Number(BigInt.asUintN(32,a1))>>>0;sHi=Number(BigInt.asUintN(32,a1>>32n))>>>0;__mwSeedBig=a1;__mwSeedLo=sLo;__mwSeedHi=sHi;}var xLo=a2>>>0,xHi=(a2|0)<0?0xffffffff:0,yLo=a3>>>0,yHi=(a3|0)<0?0xffffffff:0,zLo=a4>>>0,zHi=(a4|0)<0?0xffffffff:0;__mwLcgNext(sLo,sHi,xLo,xHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,yLo,yHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,zLo,zHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,xLo,xHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,yLo,yHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,zLo,zHi);var fx=(((__mwLcgLo>>>24|(__mwLcgHi&3)<<8)&1023)/1024.0-0.5)*0.9;__mwLcgNext(__mwLcgLo,__mwLcgHi,sLo,sHi);var fy=(((__mwLcgLo>>>24|(__mwLcgHi&3)<<8)&1023)/1024.0-0.5)*0.9;__mwLcgNext(__mwLcgLo,__mwLcgHi,sLo,sHi);var fz=(((__mwLcgLo>>>24|(__mwLcgHi&3)<<8)&1023)/1024.0-0.5)*0.9;var ox=a6+fx,oy=a8+fy,oz=a10+fz;return oz*oz+oy*oy+ox*ox;}' +
  'var __mwRecBuf=new ArrayBuffer(8),__mwRecF32=new Float32Array(__mwRecBuf),__mwRecI32=new Int32Array(__mwRecBuf),__mwRecF64=new Float64Array(__mwRecBuf),__mwRecDI32=new Int32Array(__mwRecBuf),__mwRhOk=new Uint8Array(1),__mwObjProto=null,__mwEqSlot="",__mwHashSlot="",__mwRecSuperCls=0,__mwEnumSuperCls=0,__mwEnumMap=new Map(),__mwStrCls=0,__mwStrValF="",__mwStrCodF="",__mwIdCls=0,__mwIdNsF="",__mwIdPathF="",__mwFilePathF="",__mwCParamF=null,__mwBeardKernel=null,__mwGchRefF="",__mwGchArrF="",__mwGchCsIdxF="",__mwGchCsParF="",__mwGchCfResF="",__mwCrSucCls=0,__mwCrSucValF="",__mwCrFailCls=0,__mwRtTpF=null,__mwRtTreeRootF="",__mwRtSubChF="",__mwRtLeafValF="",__mwRtSubCls=0,__mwRtLeafCls=0,__mwRtBestNode=null,__mwRtBestDist=0;' +
  'function __mwFastInvSqrt(x){__mwRecF64[0]=x;var lo=__mwRecDI32[0]>>>0,hi=__mwRecDI32[1]|0,rlo=((lo>>>1)|((hi&1)<<31))>>>0,rhi=(hi>>1)|0,dlo=3350542250-rlo,b=dlo<0?1:0;__mwRecDI32[0]=dlo|0;__mwRecDI32[1]=(1608969040-rhi-b)|0;var y=__mwRecF64[0];return +(y*(1.5-0.5*x*y*y));}' +
  'function __mwGetBeardKernel(){if(__mwBeardKernel!==null)return __mwBeardKernel;var k=new Float32Array(13824),idx=0;for(var iz=0;iz<24;iz++){var dz=iz-12;for(var ix=0;ix<24;ix++){var dx=ix-12;for(var iy=0;iy<24;iy++){var dy=(iy-12)+0.5;k[idx++]=Math.fround(Math.pow(2.718281828459045,-(dx*dx+dy*dy+dz*dz)/16.0));}}}__mwBeardKernel=k;return k;}' +
  'function __mwRTreeDist(cp,t0,t1,t2,t3,t4,t5){var s=0,l,d;l=t0-cp[1]+1;d=l>0?l:(cp[0]-t0);if(d>0)s+=d*d;l=t1-cp[3]+1;d=l>0?l:(cp[2]-t1);if(d>0)s+=d*d;l=t2-cp[5]+1;d=l>0?l:(cp[4]-t2);if(d>0)s+=d*d;l=t3-cp[7]+1;d=l>0?l:(cp[6]-t3);if(d>0)s+=d*d;l=t4-cp[9]+1;d=l>0?l:(cp[8]-t4);if(d>0)s+=d*d;l=t5-cp[11]+1;d=l>0?l:(cp[10]-t5);if(d>0)s+=d*d;l=1-cp[13];d=l>0?l:cp[12];if(d>0)s+=d*d;return s;}' +
  'function __mwCompileRTreeNode(nd){if(!nd||!nd.vt)return null;var nc=nd.vt.C|0;if(nc===0)return null;var isSub=false,isLeaf=false;if(nc===__mwRtSubCls)isSub=true;else if(nc===__mwRtLeafCls)isLeaf=true;else{var cn=__mwClassName(nc);if(cn==="net/minecraft/world/level/biome/Climate$RTree$SubTree"){__mwRtSubCls=nc;var sf=__mwGetFieldMap(nc);__mwRtSubChF=sf.children||"";if(!__mwRtTreeRootF&&sf.parameterSpace)__mwRtTreeRootF=sf.parameterSpace;isSub=true;}else if(cn==="net/minecraft/world/level/biome/Climate$RTree$Leaf"){__mwRtLeafCls=nc;var lf=__mwGetFieldMap(nc);__mwRtLeafValF=lf.value||"";if(!__mwRtTreeRootF&&lf.parameterSpace)__mwRtTreeRootF=lf.parameterSpace;isLeaf=true;}else return null;}var fPs=__mwGetFieldMap(nc).parameterSpace;if(!fPs)return null;var ps=nd[fPs];if(!ps||ps.length!==7)return null;if(__mwCParamF===null&&ps[0]&&ps[0].vt){var pc=ps[0].vt.C|0;if(pc!==0){var pf=__mwGetFieldMap(pc);if(pf.min&&pf.max)__mwCParamF={mn:pf.min,mx:pf.max};}}if(__mwCParamF===null)return null;var fMn=__mwCParamF.mn,fMx=__mwCParamF.mx,cp=new Int32Array(14);for(var k=0;k<7;k++){var pr=ps[k];if(!pr)return null;var mnV=pr[fMn],mxV=pr[fMx];if(mnV<-10000000n||mnV>10000000n||mxV<-10000000n||mxV>10000000n)return null;cp[k<<1]=Number(mnV)|0;cp[(k<<1)+1]=Number(mxV)|0;}if(isLeaf){if(!__mwRtLeafValF)return null;return {cp:cp,ch:null,val:nd[__mwRtLeafValF]};}if(!__mwRtSubChF)return null;var jch=nd[__mwRtSubChF];if(!jch)return null;var ch=new Array(jch.length);for(var i=0;i<jch.length;i++){var cm=__mwCompileRTreeNode(jch[i]);if(cm===null)return null;ch[i]=cm;}return {cp:cp,ch:ch,val:null};}' +
  'function __mwRTreeVisit(node,t0,t1,t2,t3,t4,t5){var ch=node.ch;for(var i=0,n=ch.length;i<n;i++){var c=ch[i],d=__mwRTreeDist(c.cp,t0,t1,t2,t3,t4,t5);if(d<__mwRtBestDist){if(c.ch===null){__mwRtBestDist=d;__mwRtBestNode=c;if(d===0)return;}else{__mwRTreeVisit(c,t0,t1,t2,t3,t4,t5);if(__mwRtBestDist===0)return;}}}}' +
  'function __mwGchReadFuture(fut){if(fut===null||fut===undefined)return null;if(__mwGchCfResF===""){var fc=fut.vt?(fut.vt.C|0):0;if(fc===0)return undefined;__mwGchCfResF=__mwGetFieldMap(fc).result||"";if(__mwGchCfResF==="")return undefined;}var res=fut[__mwGchCfResF];if(res===null||res===undefined)return null;if(!res.vt)return undefined;var rc=res.vt.C|0;if(rc===__mwCrSucCls)return res[__mwCrSucValF];if(rc===__mwCrFailCls)return null;var cn=__mwClassName(rc);if(cn==="net/minecraft/server/level/ChunkResult$Success"){var sf=__mwGetFieldMap(rc);if(sf.value){__mwCrSucCls=rc;__mwCrSucValF=sf.value;return res[sf.value];}}else if(cn==="net/minecraft/server/level/ChunkResult$Fail"){__mwCrFailCls=rc;return null;}return undefined;}' +
  'function __mwIsRecCls(K){var s=HEAP32[132+K>>2]|0;if(s===0)return false;if(s===__mwRecSuperCls)return true;if(__mwRecSuperCls===0&&(HEAP32[4+s>>2]|0)===16&&__mwClassName(s)==="java/lang/Record"){__mwRecSuperCls=s;return true;}return false;}' +
  'function __mwTryDirectRecord(H,K,M){var zc=HEAP32[40+M>>2]|0;if(zc===0||(HEAP8[4+zc]|HEAP8[5+zc]|HEAP8[6+zc])!==0)return null;var cl=HEAP8[7+zc]&255;if(cl===7){if((HEAP8[8+zc]&255)!==42||(HEAP8[9+zc]&255)!==186||(HEAP8[12+zc]&255)!==0||(HEAP8[13+zc]&255)!==0||(HEAP8[14+zc]&255)!==172)return null;if(!__mwIsRecCls(K)||aT(M|0)!=="hashCode"||aT(8+M|0)!=="()I")return null;__mwEnsureObjProto();if(__mwHashSlot===""&&(HEAP8[28+M>>0]&8)!==0)__mwHashSlot="v"+(HEAP16[36+M>>1]|0);var orig=H.a3[HEAP32[20+M>>2]|0];if(!orig)return null;var w=__mwBuildRecordHash(K,orig);w.__mwJit=2;HEAP8[28+M>>0]=HEAP8[28+M>>0]|2;HEAP8[31+M>>0]=68;lH(M|0,H,w);return w;}if(cl===8){if((HEAP8[8+zc]&255)!==42||(HEAP8[9+zc]&255)!==43||(HEAP8[10+zc]&255)!==186||(HEAP8[13+zc]&255)!==0||(HEAP8[14+zc]&255)!==0||(HEAP8[15+zc]&255)!==172)return null;if(!__mwIsRecCls(K)||aT(M|0)!=="equals"||aT(8+M|0)!=="(Ljava/lang/Object;)Z")return null;__mwEnsureObjProto();if(__mwEqSlot===""&&(HEAP8[28+M>>0]&8)!==0)__mwEqSlot="v"+(HEAP16[36+M>>1]|0);var orig2=H.a3[HEAP32[20+M>>2]|0];if(!orig2)return null;var w2=__mwBuildRecordEq(K,orig2);w2.__mwJit=2;HEAP8[28+M>>0]=HEAP8[28+M>>0]|2;HEAP8[31+M>>0]=68;lH(M|0,H,w2);return w2;}return null;}' +
  'function __mwObjIdHash(x){var h=x.__mwIdH;if(h!==undefined)return h;var c=T.a44.get(x);if(c===undefined){c={o:0,r:0,m:null,h:0,b:null,w:0};T.a44.set(x,c);}h=c.h|0;if(h===0){h=((T.i15|0)+1)|0;T.i15=h;c.h=h;}x.__mwIdH=h;return h;}' +
  'function __mwEnsureObjProto(){if(__mwObjProto!==null)return;var oc=HEAP32[156+(T.a29|0)>>2]|0;if(oc!==0){var idx=HEAP32[180+oc>>2]|0;if(idx!==0){var ctor=T.a3[idx];if(ctor&&ctor.prototype)__mwObjProto=ctor.prototype;}}}' +
  'function __mwInitStrCls(c){if(__mwStrCls!==0)return;__mwStrCls=c;var sf=__mwGetFieldMap(c);__mwStrValF=sf.value||"";__mwStrCodF=sf.coder||"";}' +
  'function __mwInitIdCls(c){if(__mwIdCls!==0)return;__mwIdCls=c;var idf=__mwGetFieldMap(c);__mwIdNsF=idf.namespace||"";__mwIdPathF=idf.path||"";}' +
  'function __mwIsEnumCls(c){var r=__mwEnumMap.get(c);if(r!==undefined)return r;var cur=HEAP32[132+c>>2]|0,res=0;for(var d=0;d<2&&cur!==0;d++){if(cur===__mwEnumSuperCls){res=1;break;}if(__mwEnumSuperCls===0&&(HEAP32[4+cur>>2]|0)===14&&__mwClassName(cur)==="java/lang/Enum"){__mwEnumSuperCls=cur;res=1;break;}cur=HEAP32[132+cur>>2]|0;}__mwEnumMap.set(c,res);return res;}' +
  'function __mwStrEq(a,b){if(a===b)return true;if(!__mwStrValF||!__mwStrCodF)return false;var va=a[__mwStrValF],vb=b[__mwStrValF];if(!va||!vb||va.length!==vb.length||(a[__mwStrCodF]|0)!==(b[__mwStrCodF]|0))return false;for(var i=0,n=va.length;i<n;i++)if(va[i]!==vb[i])return false;return true;}' +
  'function __mwStrHash(s){var h=s.__mwSH;if(h!==undefined)return h;if(!__mwStrValF||!__mwStrCodF){__mwRhOk[0]=0;return 0;}var v=s[__mwStrValF];if(!v){__mwRhOk[0]=0;return 0;}h=0;if((s[__mwStrCodF]|0)===0){for(var i=0,n=v.length;i<n;i++)h=(Math.imul(31,h)+(v[i]&255))|0;}else{for(var i=0,n=v.length;i<n;i+=2)h=(Math.imul(31,h)+((v[i]&255)|((v[i+1]&255)<<8)))|0;}s.__mwSH=h;return h;}' +
  'function __mwIdEq(a,b){if(a===b)return true;if(!__mwIdNsF||!__mwIdPathF)return false;var na=a[__mwIdNsF],nb=b[__mwIdNsF],pa=a[__mwIdPathF],pb=b[__mwIdPathF];if(!na||!nb||!pa||!pb)return false;if(__mwStrCls===0&&na.vt&&(na.vt.C|0)!==0&&__mwClassName(na.vt.C|0)==="java/lang/String")__mwInitStrCls(na.vt.C|0);return __mwStrCls!==0&&__mwStrEq(pa,pb)&&__mwStrEq(na,nb);}' +
  'function __mwIdHash(a){var h=a.__mwSH;if(h!==undefined)return h;if(!__mwIdNsF||!__mwIdPathF){__mwRhOk[0]=0;return 0;}var ns=a[__mwIdNsF],pa=a[__mwIdPathF];if(!ns||!pa){__mwRhOk[0]=0;return 0;}if(__mwStrCls===0&&ns.vt&&(ns.vt.C|0)!==0&&__mwClassName(ns.vt.C|0)==="java/lang/String")__mwInitStrCls(ns.vt.C|0);if(__mwStrCls===0){__mwRhOk[0]=0;return 0;}h=(Math.imul(31,__mwStrHash(ns))+__mwStrHash(pa))|0;if(__mwRhOk[0])a.__mwSH=h;return h;}' +
  'function __mwIsStrJarPath(s){if(s===null||s===undefined||!s.vt)return false;if(__mwStrCls===0){var sc=s.vt.C|0;if(sc!==0&&__mwClassName(sc)==="java/lang/String")__mwInitStrCls(sc);}if(!__mwStrValF||!__mwStrCodF||(s[__mwStrCodF]|0)!==0)return false;var v=s[__mwStrValF];if(!v||v.length<10)return false;if(v[0]!==47||v[1]!==115||v[2]!==116||v[3]!==114||v[4]!==47||v[9]!==47)return false;return (v[5]===106&&v[6]===97&&v[7]===114&&v[8]===115)||(v[5]===109&&v[6]===111&&v[7]===100&&v[8]===115);}' +
  'function __mwValEq(x,y){if(x===y)return 1;if(x===null||y===null||x===undefined||y===undefined)return 0;var xv=x.vt,yv=y.vt;if(xv===undefined||yv===undefined){if((x.E|0)!==0||(y.E|0)!==0)return 0;return -1;}var xc=xv.C|0,yc=yv.C|0;if(xc!==0){if(__mwStrCls===0&&(HEAP32[4+xc>>2]|0)===16&&__mwClassName(xc)==="java/lang/String")__mwInitStrCls(xc);if(xc===__mwStrCls)return yc===__mwStrCls?(__mwStrEq(x,y)?1:0):0;if(__mwIdCls===0&&(HEAP32[4+xc>>2]|0)===34&&__mwClassName(xc)==="net/minecraft/resources/Identifier")__mwInitIdCls(xc);if(xc===__mwIdCls)return yc===__mwIdCls?(__mwIdEq(x,y)?1:0):0;if(__mwIsEnumCls(xc))return 0;}if(__mwObjProto!==null&&__mwEqSlot!==""){var xf=xv[__mwEqSlot];if(xf===__mwObjProto[__mwEqSlot])return 0;if(xf&&xf.__mwFastEq!==undefined)return xc===yc?xf.__mwFastEq(x,y):0;}return -1;}' +
  'function __mwValHash(x){if(x===null||x===undefined)return 0;var xv=x.vt;if(xv===undefined){if((x.E|0)!==0)return __mwObjIdHash(x);__mwRhOk[0]=0;return 0;}var xc=xv.C|0;if(xc!==0){if(__mwStrCls===0&&(HEAP32[4+xc>>2]|0)===16&&__mwClassName(xc)==="java/lang/String")__mwInitStrCls(xc);if(xc===__mwStrCls)return __mwStrHash(x);if(__mwIdCls===0&&(HEAP32[4+xc>>2]|0)===34&&__mwClassName(xc)==="net/minecraft/resources/Identifier")__mwInitIdCls(xc);if(xc===__mwIdCls)return __mwIdHash(x);if(__mwIsEnumCls(xc))return __mwObjIdHash(x);}if(__mwObjProto!==null&&__mwHashSlot!==""&&__mwEqSlot!==""){var xh=xv[__mwHashSlot];if(xh===__mwObjProto[__mwHashSlot]&&xv[__mwEqSlot]===__mwObjProto[__mwEqSlot])return __mwObjIdHash(x);if(xh&&xh.__mwFastHash!==undefined)return xh.__mwFastHash(x);}__mwRhOk[0]=0;return 0;}' +
  'function __mwGetRecordFields(K){var X=ay(),a=-48+X|0;P(a);var fs=[],p=24+a|0;iG(p|0);var n=16+a|0,z=8+a|0,t=a|0;d4(n|0,32+K|0);dQ(z|0,0);var h=HEAP32[n>>2]|0,U=HEAP32[z>>2]|0;if((h|0)!==(U|0)){while(1){h=8+h|0;jZ(t,p,h|0);var l=HEAP8[4+t>>0]|0;if((l&255)!==0){var d=HEAP8[HEAP32[8+h>>2]|0]&255,slot=HEAP16[16+h>>1]&65535,pfx,tp;if(d===90){pfx="n";tp=5;}else if(d===73||d===66||d===67||d===83){pfx="n";tp=0;}else if(d===70){pfx="d";tp=1;}else if(d===68){pfx="d";tp=2;}else if(d===74){pfx="f";tp=3;}else{pfx="f";tp=4;}fs.push({k:pfx+slot,t:tp});}gT(n)|0;h=HEAP32[n>>2]|0;if((h|0)!==(U|0))continue;break;}}oe(p);P(X);return fs;}' +
  'function __mwBuildRecordEq(K,fn){var fs=__mwGetRecordFields(K),body="if(a0===a1)return 1;if(a1===null||a1===undefined||!a1.vt||(a1.vt.C|0)!=="+(K|0)+")return 0;";for(var i=0;i<fs.length;i++){var f=fs[i],k=f.k,t=f.t;if(t===0||t===5)body+="if((a0."+k+"|0)!==(a1."+k+"|0))return 0;";else if(t===1||t===2)body+="if(!Object.is(a0."+k+",a1."+k+"))return 0;";else if(t===3)body+="if(a0."+k+"!==a1."+k+")return 0;";}for(var j=0;j<fs.length;j++){var f2=fs[j];if(f2.t===4)body+="if(a0."+f2.k+"!==a1."+f2.k+"){var _r"+j+"=veq(a0."+f2.k+",a1."+f2.k+");if(_r"+j+"!==1)return _r"+j+";}";}body+="return 1;";var fastEq=new Function("veq","return function(a0,a1){"+body+"}")(__mwValEq);var w=function(a0,a1,p){var r=fastEq(a0,a1);if(r>=0)return r;return fn(a0,a1,p);};w.__mwFastEq=fastEq;w.__mwRecEq=1;w.__mwJit=1;self.__mwRecFast=(self.__mwRecFast||0)+1;return w;}' +
  'function __mwBuildRecordHash(K,fn){var fs=__mwGetRecordFields(K),body="var c=a0.__mwRH;if(c!==undefined)return c;var h=0;";for(var i=0;i<fs.length;i++){var f=fs[i],k=f.k,t=f.t;if(t===0)body+="h=(Math.imul(31,h)+(a0."+k+"|0))|0;";else if(t===5)body+="h=(Math.imul(31,h)+((a0."+k+"|0)!==0?1231:1237))|0;";else if(t===1)body+="var _f"+i+"=a0."+k+";h=(Math.imul(31,h)+(_f"+i+"!==_f"+i+"?2143289344:(_f"+i+"===0?(Object.is(_f"+i+",-0)?-2147483648:0):(f32[0]=_f"+i+",i32[0]))))|0;";else if(t===2)body+="var _d"+i+"=a0."+k+";h=(Math.imul(31,h)+(_d"+i+"!==_d"+i+"?2146959360:(_d"+i+"===0?(Object.is(_d"+i+",-0)?-2147483648:0):(f64[0]=_d"+i+",(di32[0]^di32[1])|0))))|0;";else if(t===3)body+="var _l"+i+"=a0."+k+";h=(Math.imul(31,h)+((Number(BigInt.asIntN(32,_l"+i+"))^Number(BigInt.asIntN(32,_l"+i+">>32n)))|0))|0;";else body+="h=(Math.imul(31,h)+vh(a0."+k+"))|0;if(!ok[0])return 0;";}body+="a0.__mwRH=h;return h;";var fastHash=new Function("vh","ok","f32","i32","f64","di32","return function(a0){"+body+"}")(__mwValHash,__mwRhOk,__mwRecF32,__mwRecI32,__mwRecF64,__mwRecDI32);var w=function(a0,p){var c=a0.__mwRH;if(c!==undefined)return c;__mwRhOk[0]=1;var h=fastHash(a0);if(__mwRhOk[0]===1)return h;return fn(a0,p);};w.__mwFastHash=fastHash;w.__mwRecHash=1;w.__mwJit=1;self.__mwRecFast=(self.__mwRecFast||0)+1;return w;}' +
  'function __mwLookupMathIntrinsic(kp,kl,M,slots){var cn="";for(var i=0;i<kl;i++)cn+=String.fromCharCode(HEAP8[kp+i]|0);if(cn==="java/lang/StrictMath"||cn==="java/lang/Math"){var mn=aT(M|0),md=aT(8+M|0);if(slots===8&&mn==="floorOrCeil"&&md==="(DDDD)D")return function(a0,a1,a2,a3,a4,a5,a6,a7,p){return a7<0?+Math.floor(a1):+Math.ceil(a1);};if(slots===2&&md==="(D)D"){switch(mn){case "floor":return function(a0,a1,p){return +Math.floor(a1);};case "ceil":return function(a0,a1,p){return +Math.ceil(a1);};case "sqrt":return function(a0,a1,p){return +Math.sqrt(a1);};case "cbrt":return function(a0,a1,p){return +Math.cbrt(a1);};case "sin":return function(a0,a1,p){return +Math.sin(a1);};case "cos":return function(a0,a1,p){return +Math.cos(a1);};case "tan":return function(a0,a1,p){return +Math.tan(a1);};case "asin":return function(a0,a1,p){return +Math.asin(a1);};case "acos":return function(a0,a1,p){return +Math.acos(a1);};case "atan":return function(a0,a1,p){return +Math.atan(a1);};case "exp":return function(a0,a1,p){return +Math.exp(a1);};case "log":return function(a0,a1,p){return +Math.log(a1);};case "log10":return function(a0,a1,p){return +Math.log10(a1);};case "sinh":return function(a0,a1,p){return +Math.sinh(a1);};case "cosh":return function(a0,a1,p){return +Math.cosh(a1);};case "tanh":return function(a0,a1,p){return +Math.tanh(a1);};case "expm1":return function(a0,a1,p){return +Math.expm1(a1);};case "log1p":return function(a0,a1,p){return +Math.log1p(a1);};case "abs":return function(a0,a1,p){return +Math.abs(a1);};}}if(slots===1){if(mn==="abs"&&md==="(F)F")return function(a0,p){return Math.fround(Math.abs(a0));};if(mn==="abs"&&md==="(I)I")return function(a0,p){return (a0<0?-a0:a0)|0;};}if(slots===2){if(mn==="min"&&md==="(II)I")return function(a0,a1,p){return (a0<=a1?a0:a1)|0;};if(mn==="max"&&md==="(II)I")return function(a0,a1,p){return (a0>=a1?a0:a1)|0;};if(mn==="min"&&md==="(FF)F")return function(a0,a1,p){return Math.fround(Math.min(a0,a1));};if(mn==="max"&&md==="(FF)F")return function(a0,a1,p){return Math.fround(Math.max(a0,a1));};}if(slots===4&&md==="(DD)D"){switch(mn){case "pow":return function(a0,a1,a2,a3,p){return +Math.pow(a1,a3);};case "hypot":return function(a0,a1,a2,a3,p){return +Math.hypot(a1,a3);};case "atan2":return function(a0,a1,a2,a3,p){return +Math.atan2(a1,a3);};}}}else if(cn==="java/lang/Long"){if(slots===2&&aT(M|0)==="reverseBytes"&&aT(8+M|0)==="(J)J")return function(a0,a1,p){var lo=Number(BigInt.asUintN(32,a1))>>>0,hi=Number(BigInt.asUintN(32,a1>>32n))>>>0;var rhi=(((lo&255)<<24)|((lo&65280)<<8)|((lo>>>8)&65280)|(lo>>>24))|0;var rlo=(((hi&255)<<24)|((hi&65280)<<8)|((hi>>>8)&65280)|(hi>>>24))>>>0;return (BigInt(rhi)<<32n)|BigInt(rlo);};}else if(cn==="org/joml/Math"){var mnJ=aT(M|0),mdJ=aT(8+M|0);if(mnJ==="fma"){if(slots===3&&mdJ==="(FFF)F")return function(a0,a1,a2,p){return Math.fround(a0*a1+a2);};if(slots===6&&mdJ==="(DDD)D")return function(a0,a1,a2,a3,a4,a5,p){return +(a1*a3+a5);};}}else if(cn==="net/minecraft/core/BlockPos"){var mnB=aT(M|0),mdB=aT(8+M|0);if(slots===2&&mdB==="(J)I"){if(mnB==="getX")return function(a0,a1,p){return Number(BigInt.asIntN(64,a1)>>38n)|0;};if(mnB==="getZ")return function(a0,a1,p){return (Number((a1>>12n)&67108863n)<<6)>>6;};if(mnB==="getY")return function(a0,a1,p){return (Number(a1&4095n)<<20)>>20;};}if(slots===3&&mnB==="asLong"&&mdB==="(III)J")return function(a0,a1,a2,p){var lo=(((a2&1048575)<<12)|(a1&4095))>>>0,hi=(((a0&67108863)<<6)|((a2>>>20)&63))|0;return (BigInt(hi)<<32n)|BigInt(lo);};if(slots===5&&mnB==="offset"&&mdB==="(JIII)J")return function(a0,a1,a2,a3,a4,p){var lo=Number(BigInt.asUintN(32,a1))>>>0,hi=Number(BigInt.asIntN(32,a1>>32n))|0;var x=((hi>>6)+(a2|0))|0,y=(((lo<<20)>>20)+(a3|0))|0,z=(((((hi&63)<<26)|((lo>>>12)<<6))>>6)+(a4|0))|0;var nlo=(((z&1048575)<<12)|(y&4095))>>>0,nhi=(((x&67108863)<<6)|((z>>>20)&63))|0;return (BigInt(nhi)<<32n)|BigInt(nlo);};}else if(cn==="net/minecraft/world/level/ChunkPos"&&slots===2){var mnC=aT(M|0),mdC=aT(8+M|0);if((mnC==="pack"||mnC==="asLong")&&mdC==="(II)J")return function(a0,a1,p){return (BigInt(a1|0)<<32n)|BigInt(a0>>>0);};if(mnC==="getX"&&mdC==="(J)I")return function(a0,a1,p){return Number(BigInt.asIntN(32,a1))|0;};if(mnC==="getZ"&&mdC==="(J)I")return function(a0,a1,p){return Number(BigInt.asIntN(32,a1>>32n))|0;};if(mnC==="fromSectionNode"&&mdC==="(J)J")return function(a0,a1,p){var lo=Number(BigInt.asUintN(32,a1))>>>0,hi=Number(BigInt.asIntN(32,a1>>32n))|0;var sx=hi>>10,sz=(((hi&1023)<<22)|((lo>>>20)<<10))>>10;return (BigInt(sz)<<32n)|BigInt(sx>>>0);};}else if(cn==="net/minecraft/core/SectionPos"){var mnS=aT(M|0),mdS=aT(8+M|0);if(slots===3&&mnS==="asLong"&&mdS==="(III)J")return function(a0,a1,a2,p){var lo=(((a2&4095)<<20)|(a1&1048575))>>>0,hi=(((a0&4194303)<<10)|((a2>>>12)&1023))|0;return (BigInt(hi)<<32n)|BigInt(lo);};if(slots===5&&mnS==="offset"&&mdS==="(JIII)J")return function(a0,a1,a2,a3,a4,p){var lo=Number(BigInt.asUintN(32,a1))>>>0,hi=Number(BigInt.asIntN(32,a1>>32n))|0;var x=((hi>>10)+(a2|0))|0,y=(((lo<<12)>>12)+(a3|0))|0,z=(((((hi&1023)<<22)|((lo>>>20)<<10))>>10)+(a4|0))|0;var nlo=(((z&4095)<<20)|(y&1048575))>>>0,nhi=(((x&4194303)<<10)|((z>>>12)&1023))|0;return (BigInt(nhi)<<32n)|BigInt(nlo);};if(slots===2&&mdS==="(J)I"){if(mnS==="x")return function(a0,a1,p){return Number(BigInt.asIntN(64,a1)>>42n)|0;};if(mnS==="y")return function(a0,a1,p){return (Number(BigInt.asUintN(32,a1))<<12)>>12;};if(mnS==="z")return function(a0,a1,p){return (Number((a1>>20n)&4194303n)<<10)>>10;};}if(slots===2&&mdS==="(J)J"){if(mnS==="blockToSection")return function(a0,a1,p){var lo=Number(BigInt.asUintN(32,a1))>>>0,hi=Number(BigInt.asIntN(32,a1>>32n))|0;var sx=hi>>10,sy=(lo<<20)>>24,sz=(((hi&63)<<26)|((lo>>>12)<<6))>>10;var nlo=(((sz&4095)<<20)|(sy&1048575))>>>0,nhi=(((sx&4194303)<<10)|((sz>>>12)&1023))|0;return (BigInt(nhi)<<32n)|BigInt(nlo);};if(mnS==="getZeroNode")return function(a0,a1,p){return a1&-1048576n;};}if(slots===1&&mdS==="(I)I"){if(mnS==="blockToSectionCoord")return function(a0,p){return (a0>>4)|0;};if(mnS==="sectionToBlockCoord")return function(a0,p){return (a0<<4)|0;};if(mnS==="sectionRelative")return function(a0,p){return a0&15;};}}else if(cn==="net/minecraft/util/Mth"){var mn2=aT(M|0),md2=aT(8+M|0);if(slots===2&&md2==="(D)D"&&mn2==="fastInvSqrt")return function(a0,a1,p){return __mwFastInvSqrt(a1);};if(slots===2&&md2==="(D)I"){if(mn2==="floor")return function(a0,a1,p){var f=Math.floor(a1);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};if(mn2==="ceil")return function(a0,a1,p){var f=Math.ceil(a1);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};}if(slots===1){if(mn2==="floor"&&md2==="(F)I")return function(a0,p){var f=Math.floor(a0);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};if(mn2==="ceil"&&md2==="(F)I")return function(a0,p){var f=Math.ceil(a0);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};if(mn2==="sqrt"&&md2==="(F)F")return function(a0,p){return Math.fround(Math.sqrt(a0));};}if(slots===3){if(mn2==="clamp"&&md2==="(III)I")return function(a0,a1,a2,p){return (a0<a1?a1:(a0>a2?a2:a0))|0;};if(mn2==="clamp"&&md2==="(FFF)F")return function(a0,a1,a2,p){return Math.fround(a0<a1?a1:(a0>a2?a2:a0));};if(mn2==="lerp"&&md2==="(FFF)F")return function(a0,a1,a2,p){return Math.fround(a1+Math.fround(a0*Math.fround(a2-a1)));};}if(slots===6){if(mn2==="clamp"&&md2==="(DDD)D")return function(a0,a1,a2,a3,a4,a5,p){return +(a1<a3?a3:(a1>a5?a5:a1));};if(mn2==="lerp"&&md2==="(DDD)D")return function(a0,a1,a2,a3,a4,a5,p){return +(a3+a1*(a5-a3));};}}else if(cn==="java/lang/FdLibm$Sqrt"&&slots===2&&aT(M|0)==="compute"&&aT(8+M|0)==="(D)D"){return function(a0,a1,p){return +Math.sqrt(a1);};}else if(cn==="java/lang/FdLibm$Cbrt"&&slots===2&&aT(M|0)==="compute"&&aT(8+M|0)==="(D)D"){return function(a0,a1,p){return +Math.cbrt(a1);};}else if(cn==="java/lang/FdLibm$Pow"&&slots===4&&aT(M|0)==="compute"&&aT(8+M|0)==="(DD)D"){return function(a0,a1,a2,a3,p){return +Math.pow(a1,a3);};}else if(cn==="java/lang/FdLibm$Hypot"&&slots===4&&aT(M|0)==="compute"&&aT(8+M|0)==="(DD)D"){return function(a0,a1,a2,a3,p){return +Math.hypot(a1,a3);};}return null;}function __mwMakeServerTagWrapper(fn){var w=function(){var q=Q;if(q!==null&&q!==T.__mwRenderThread&&T.__mwServerThread!==q){T.__mwServerTid=q.i3|0;T.__mwServerThread=q;}return fn.apply(this,arguments);};w.__mwJit=1;return w;}function __mwMakePreemptWrapper(M,fn,mask,allowServer){if((HEAP8[28+M>>0]&32)!==0)return fn;var _c=0;var w=function(){var q=Q,rt=T.__mwRenderThread,st=T.__mwServerThread;if(q!==null&&q!==rt&&(allowServer||q!==st)){if(q.__mwJustYielded===M){q.__mwJustYielded=0;}else if(mask===0||((++_c&mask)===0)){var n=arguments.length;if(n>0){var _p=arguments[n-1];if(_p===null||(typeof _p==="object"&&_p.f!==undefined)){var _now=+Date.now();var _isS=(q===st);var _rtSt=(rt!==undefined&&rt!==null)?(rt.i27&255):-1;var _rtReady=(_rtSt===0||(_rtSt===4&&+rt.d18<=_now));var _wantR=(_rtReady&&T.__mwWorldLoading!==1&&T.__mwWantRender===1&&(_now-+(T.__mwLastRenderEnd||0)>=(_isS?6:5)));var _waitJs=(_isS&&_rtSt===7&&T.__mwInWorld===1&&T.__mwWorldLoading!==1&&(_now-+(T.__mwLastRenderEnd||0)>=6)&&(_now-+T.d7>16));var _stSt=(!_isS&&!_wantR&&st!==undefined&&st!==null)?(st.i27&255):-1;var _wantS=(_stSt===0||(_stSt===4&&+st.d18<=_now));var _bgExit=(!_isS&&(T.__mwWorldLoading===1?(_now-+T.d7>=60):(_now-+T.d7>16)));if(_wantR||_waitJs||_wantS||_bgExit){q.__mwJustYielded=M;if(_isS)self.__mwServerPreemptYields=(self.__mwServerPreemptYields||0)+1;else self.__mwPreemptYields=(self.__mwPreemptYields||0)+1;var args=new Array(n-1);for(var i=0;i<n-1;i++)args[i]=arguments[i];aZ({p:_p,f:(M|1),pc:0,a:args,o:0,__mwFresh:1});throw "CheerpJContinue";}}}}}return fn.apply(this,arguments);};w.__mwJit=1;return w;}function __mwMaybeWrapBgPreempt(K,M,fn){var mn=aT(M|0);if((HEAP8[28+M>>0]&8)!==0&&(HEAP16[140+K>>1]&512)===0){if(__mwEqSlot===""&&mn==="equals"&&aT(8+M|0)==="(Ljava/lang/Object;)Z"){__mwEnsureObjProto();__mwEqSlot="v"+(HEAP16[36+M>>1]|0);}else if(__mwHashSlot===""&&mn==="hashCode"&&aT(8+M|0)==="()I"){__mwEnsureObjProto();__mwHashSlot="v"+(HEAP16[36+M>>1]|0);}}var _sup=HEAP32[132+K>>2]|0;if(_sup!==0&&(_sup===__mwRecSuperCls||(__mwRecSuperCls===0&&(HEAP32[4+_sup>>2]|0)===16&&__mwClassName(_sup)==="java/lang/Record"))){if(__mwRecSuperCls===0)__mwRecSuperCls=_sup;var _zc=HEAP32[40+M>>2]|0;if(_zc!==0){var _cl=((HEAP8[4+_zc]&255)<<24)|((HEAP8[5+_zc]&255)<<16)|((HEAP8[6+_zc]&255)<<8)|(HEAP8[7+_zc]&255);if(_cl===7&&mn==="hashCode"&&aT(8+M|0)==="()I"&&(HEAP8[8+_zc]&255)===42&&(HEAP8[9+_zc]&255)===186&&(HEAP8[12+_zc]&255)===0&&(HEAP8[13+_zc]&255)===0&&(HEAP8[14+_zc]&255)===172){__mwEnsureObjProto();return __mwBuildRecordHash(K,fn);}if(_cl===8&&mn==="equals"&&aT(8+M|0)==="(Ljava/lang/Object;)Z"&&(HEAP8[8+_zc]&255)===42&&(HEAP8[9+_zc]&255)===43&&(HEAP8[10+_zc]&255)===186&&(HEAP8[13+_zc]&255)===0&&(HEAP8[14+_zc]&255)===0&&(HEAP8[15+_zc]&255)===172){__mwEnsureObjProto();return __mwBuildRecordEq(K,fn);}}}var kl=HEAP32[4+K>>2]|0,kp=HEAP32[8+K>>2]|0,c0=HEAP8[kp]&255;if(kl<14||kl>110||(c0!==99&&c0!==105&&c0!==106&&c0!==110&&c0!==111))return fn;var cn="";for(var i=0;i<kl;i++)cn+=String.fromCharCode(HEAP8[kp+i]|0);if(c0===106&&(kl===14||kl===20)&&(cn==="java/lang/Math"||cn==="java/lang/StrictMath")&&mn==="clamp"){var mcd=aT(8+M|0);if(mcd==="(FFF)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcf=function(a0,a1,a2,p){if(a1<a2||(a1===a2&&(a1!==0||Object.is(a1,a2))))return Math.fround(Math.min(a2,Math.max(a0,a1)));return fn(a0,a1,a2,p);};wcf.__mwJit=1;return wcf;}if(mcd==="(JII)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcji=function(a0,a1,a2,a3,p){if((a2|0)<=(a3|0)){var n=Number(a1);return (n<=a2?a2:(n>=a3?a3:(n|0)))|0;}return fn(a0,a1,a2,a3,p);};wcji.__mwJit=1;return wcji;}if(mcd==="(DDD)D"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcdd=function(a0,a1,a2,a3,a4,a5,p){if(a3<a5||(a3===a5&&(a3!==0||Object.is(a3,a5))))return +Math.min(a5,Math.max(a1,a3));return fn(a0,a1,a2,a3,a4,a5,p);};wcdd.__mwJit=1;return wcdd;}}if(kl===22&&c0===106&&cn==="java/lang/StringLatin1"&&mn==="equals"&&aT(8+M|0)==="([B[B)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wsle=function(a0,a1,p){if(a0!==null&&a1!==null){if(a0===a1)return 1;var n=a0.length|0;if(n!==(a1.length|0))return 0;for(var i=0;i<n;i++)if(a0[i]!==a1[i])return 0;return 1;}return fn(a0,a1,p);};wsle.__mwJit=1;return wsle;}if(kl===21&&c0===106&&cn==="java/util/jar/JarFile"){var jmd=aT(8+M|0),jff=__mwGetFieldMap(K),fJp=jff.filePath||jff.name||"",fJv=jff.jv||"",fJvi=jff.jvInitialized||"",fJvr=jff.verify||"";if(mn==="<init>"&&jmd==="(Ljava/io/File;ZILjava/lang/Runtime$Version;)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wjfi=function(a0,a1,a2,a3,a4,p){if((a2|0)!==0&&a1!==null&&a1!==undefined&&a1.vt){if(__mwFilePathF===""){var fc=a1.vt.C|0;if(fc!==0)__mwFilePathF=__mwGetFieldMap(fc).path||"";}if(__mwFilePathF!==""&&__mwIsStrJarPath(a1[__mwFilePathF])){a2=0;self.__mwJarVerifySkipped=(self.__mwJarVerifySkipped||0)+1;}}return fn(a0,a1,a2,a3,a4,p);};wjfi.__mwJit=1;return wjfi;}if(mn==="getInputStream"&&jmd==="(Ljava/util/zip/ZipEntry;)Ljava/io/InputStream;"&&fJp!==""&&fJv!==""&&fJvr!==""){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wjfg=function(a0,a1,p){if(a0!==null&&a0!==undefined&&a0.__mwNoVer!==1){if(__mwIsStrJarPath(a0[fJp])){a0[fJvr]=0;a0[fJv]=null;if(fJvi!=="")a0[fJvi]=1;a0.__mwNoVer=1;self.__mwJarVerifySkipped=(self.__mwJarVerifySkipped||0)+1;}else{a0.__mwNoVer=-1;}}return fn(a0,a1,p);};wjfg.__mwJit=1;return wjfg;}if(mn==="maybeInstantiateVerifier"&&jmd==="()V"&&fJp!==""&&fJv!==""&&fJvr!==""){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wjfm=function(a0,p){if(a0!==null&&a0!==undefined){if(a0.__mwNoVer===1)return null;if(a0.__mwNoVer===undefined){if(__mwIsStrJarPath(a0[fJp])){a0[fJvr]=0;a0[fJv]=null;if(fJvi!=="")a0[fJvi]=1;a0.__mwNoVer=1;self.__mwJarVerifySkipped=(self.__mwJarVerifySkipped||0)+1;return null;}a0.__mwNoVer=-1;}}return fn(a0,p);};wjfm.__mwJit=1;return wjfm;}}if(kl===34&&c0===110&&cn==="net/minecraft/resources/Identifier"){__mwInitIdCls(K|0);if(mn==="equals"&&aT(8+M|0)==="(Ljava/lang/Object;)Z"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wide=function(a0,a1,p){if(a0===a1)return 1;if(a1===null||a1===undefined||!a1.vt||(a1.vt.C|0)!==__mwIdCls)return 0;return __mwIdEq(a0,a1)?1:0;};wide.__mwJit=1;return wide;}if(mn==="hashCode"&&aT(8+M|0)==="()I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var widh=function(a0,p){var c=a0.__mwSH;if(c!==undefined)return c;__mwRhOk[0]=1;var h=__mwIdHash(a0);if(__mwRhOk[0]===1)return h;return fn(a0,p);};widh.__mwJit=1;return widh;}}if(kl===44&&c0===105&&cn==="it/unimi/dsi/fastutil/objects/ObjectArraySet"&&mn==="findKey"&&aT(8+M|0)==="(Ljava/lang/Object;)I"){var oaf=__mwGetFieldMap(K);if(oaf.a&&oaf.size){var fOa=oaf.a,fOs=oaf.size;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var woaf=function(a0,a1,p){var arr=a0[fOa],sz=a0[fOs]|0;if(arr!==null&&arr!==undefined&&sz<=arr.length){if(a1===null){for(var i=sz-1;i>=0;i--)if(arr[i]===null)return i;return -1;}for(var i2=sz-1;i2>=0;i2--)if(arr[i2]===a1)return i2;var av=a1.vt;if(av!==undefined){var ac=av.C|0;if(__mwObjProto!==null&&__mwEqSlot!==""){var ef=av[__mwEqSlot];if(ef===__mwObjProto[__mwEqSlot])return -1;if(ef&&ef.__mwFastEq!==undefined){var fe=ef.__mwFastEq;for(var j=sz-1;j>=0;j--){var ej=arr[j];if(ej!==null&&ej!==undefined&&ej.vt&&(ej.vt.C|0)===ac){var r=fe(a1,ej);if(r===1)return j;if(r<0)return fn(a0,a1,p);}}return -1;}}if(ac!==0){if(ac===__mwStrCls){for(var j2=sz-1;j2>=0;j2--){var ej2=arr[j2];if(ej2!==null&&ej2!==undefined&&ej2.vt&&(ej2.vt.C|0)===ac&&__mwStrEq(a1,ej2))return j2;}return -1;}if(ac===__mwIdCls){for(var j3=sz-1;j3>=0;j3--){var ej3=arr[j3];if(ej3!==null&&ej3!==undefined&&ej3.vt&&(ej3.vt.C|0)===ac&&__mwIdEq(a1,ej3))return j3;}return -1;}if(__mwIsEnumCls(ac))return -1;}}else if((a1.E|0)!==0){return -1;}}return fn(a0,a1,p);};woaf.__mwJit=1;return woaf;}}if(kl===45&&c0===110&&cn==="net/minecraft/world/level/levelgen/Beardifier"&&mn==="getBeardContribution"&&aT(8+M|0)==="(IIII)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wbc=function(a0,a1,a2,a3,p){var _k=self.__mwKernels;if(_k&&typeof _k.beardifierContrib==="function")return Math.fround(_k.beardifierContrib(a0|0,a1|0,a2|0,a3|0));var i=(a0+12)|0,j=(a1+12)|0,k=(a2+12)|0;if((i>>>0)>=24||(j>>>0)>=24||(k>>>0)>=24)return 0;var _fr=Math.fround,yOff=_fr(a3+0.5),dSq=_fr(_fr(_fr(a0*a0)+_fr(yOff*yOff))+_fr(a2*a2));var fac=_fr(_fr(-yOff*_fr(__mwFastInvSqrt(_fr(dSq*0.5))))*0.5);return _fr(fac*__mwGetBeardKernel()[k*576+i*24+j]);};wbc.__mwJit=1;return wbc;}if(kl===48&&c0===110&&cn==="net/minecraft/server/level/GenerationChunkHolder"){var gmd=aT(8+M|0),gf=__mwGetFieldMap(K);if(gf.startedWork&&gf.futures){var fGsw=gf.startedWork,fGfu=gf.futures;if(mn==="getLatestStatus"&&gmd==="()Lnet/minecraft/world/level/chunk/status/ChunkStatus;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgls=function(a0,p){var sw=a0[fGsw];if(sw){if(__mwGchRefF===""){var sc=sw.vt?(sw.vt.C|0):0;if(sc!==0)__mwGchRefF=__mwGetFieldMap(sc).value||"";}if(__mwGchRefF!==""){var st=sw[__mwGchRefF];if(st===null||st===undefined)return null;if(__mwGchCsIdxF===""){var stc=st.vt?(st.vt.C|0):0;if(stc!==0){var stf=__mwGetFieldMap(stc);__mwGchCsIdxF=stf.index||"";__mwGchCsParF=stf.parent||"";}}var fa=a0[fGfu];if(fa&&__mwGchCsIdxF!==""&&__mwGchCsParF!==""){if(__mwGchArrF===""){var ac=fa.vt?(fa.vt.C|0):0;if(ac!==0)__mwGchArrF=__mwGetFieldMap(ac).array||"";}if(__mwGchArrF!==""){var arr=fa[__mwGchArrF],idx=st[__mwGchCsIdxF]|0;if(arr&&idx>=0&&idx<arr.length){var ch=__mwGchReadFuture(arr[idx]);if(ch!==undefined)return ch!==null?st:st[__mwGchCsParF];}}}}}return fn(a0,p);};wgls.__mwJit=1;return wgls;}if(mn==="getChunkIfPresentUnchecked"&&gmd==="(Lnet/minecraft/world/level/chunk/status/ChunkStatus;)Lnet/minecraft/world/level/chunk/ChunkAccess;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgcp=function(a0,a1,p){if(a1!==null&&a1!==undefined){if(__mwGchCsIdxF===""){var stc=a1.vt?(a1.vt.C|0):0;if(stc!==0){var stf=__mwGetFieldMap(stc);__mwGchCsIdxF=stf.index||"";__mwGchCsParF=stf.parent||"";}}var fa=a0[fGfu];if(fa&&__mwGchCsIdxF!==""){if(__mwGchArrF===""){var ac=fa.vt?(fa.vt.C|0):0;if(ac!==0)__mwGchArrF=__mwGetFieldMap(ac).array||"";}if(__mwGchArrF!==""){var arr=fa[__mwGchArrF],idx=a1[__mwGchCsIdxF]|0;if(arr&&idx>=0&&idx<arr.length){var ch=__mwGchReadFuture(arr[idx]);if(ch!==undefined)return ch;}}}}return fn(a0,a1,p);};wgcp.__mwJit=1;return wgcp;}}}if(kl===53&&c0===110&&cn==="net/minecraft/world/level/biome/Climate$ParameterList"&&mn==="findValueIndex"&&aT(8+M|0)==="(Lnet/minecraft/world/level/biome/Climate$TargetPoint;)Ljava/lang/Object;"){var plf=__mwGetFieldMap(K);if(plf.index){var fPlI=plf.index,fRtRoot="";self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wplf=function(a0,a1,p){var tree=a0[fPlI];if(tree&&a1){if(__mwRtTpF===null&&a1.vt){var tpc=a1.vt.C|0;if(tpc!==0){var tpf=__mwGetFieldMap(tpc);if(tpf.temperature&&tpf.humidity&&tpf.continentalness&&tpf.erosion&&tpf.depth&&tpf.weirdness)__mwRtTpF={t:tpf.temperature,h:tpf.humidity,c:tpf.continentalness,e:tpf.erosion,d:tpf.depth,w:tpf.weirdness};}}var rootM=tree.__mwRtMirror;if(rootM===undefined){if(fRtRoot===""&&tree.vt){var rtc=tree.vt.C|0;if(rtc!==0)fRtRoot=__mwGetFieldMap(rtc).root||"";}if(fRtRoot!==""){var rn=tree[fRtRoot];rootM=rn?__mwCompileRTreeNode(rn):null;tree.__mwRtMirror=rootM;}}if(rootM&&__mwRtTpF){var tp=__mwRtTpF,b0=a1[tp.t],b1=a1[tp.h],b2=a1[tp.c],b3=a1[tp.e],b4=a1[tp.d],b5=a1[tp.w];if(b0>=-10000000n&&b0<=10000000n&&b1>=-10000000n&&b1<=10000000n&&b2>=-10000000n&&b2<=10000000n&&b3>=-10000000n&&b3<=10000000n&&b4>=-10000000n&&b4<=10000000n&&b5>=-10000000n&&b5<=10000000n){var t0=Number(b0)|0,t1=Number(b1)|0,t2=Number(b2)|0,t3=Number(b3)|0,t4=Number(b4)|0,t5=Number(b5)|0;var _kr=self.__mwKernels;if(_kr&&typeof _kr.rtreeSearch==="function"){var tid=tree.__mwRtWasmId;if(tid===undefined)tid=__mwRegisterWasmRTree(_kr,rootM,tree);if(tid>=0){var lastIdx=tree.__mwRtLastIdx!==undefined?tree.__mwRtLastIdx:-1;var winIdx=_kr.rtreeSearch(tid,t0,t1,t2,t3,t4,t5,lastIdx);if(winIdx>=0){tree.__mwRtLastIdx=winIdx;return tree.__mwRtLeafVals[tree.__mwRtFlat[(winIdx<<4)+11]];}}}var last=tree.__mwRtLast;if(last){__mwRtBestNode=last;__mwRtBestDist=__mwRTreeDist(last.cp,t0,t1,t2,t3,t4,t5);if(__mwRtBestDist===0)return last.val;}else{__mwRtBestNode=null;__mwRtBestDist=9007199254740991;}if(rootM.ch===null){__mwRtBestNode=rootM;}else{__mwRTreeVisit(rootM,t0,t1,t2,t3,t4,t5);}if(__mwRtBestNode!==null){tree.__mwRtLast=__mwRtBestNode;return __mwRtBestNode.val;}}}}return fn(a0,a1,p);};wplf.__mwJit=1;return wplf;}}if(kl===55&&c0===110&&cn==="net/minecraft/world/level/levelgen/Xoroshiro128PlusPlus"&&mn==="nextLong"&&aT(8+M|0)==="()J"){var xf=__mwGetFieldMap(K);if(xf.seedLo&&xf.seedHi){var fXlo=xf.seedLo,fXhi=xf.seedHi;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wxnl=function(a0,p){var s0=a0[fXlo],s1=a0[fXhi];if(typeof s0==="bigint"&&typeof s1==="bigint"){var l0=Number(BigInt.asUintN(32,s0))>>>0,h0=Number(BigInt.asUintN(32,s0>>32n))>>>0,l1=Number(BigInt.asUintN(32,s1))>>>0,h1=Number(BigInt.asUintN(32,s1>>32n))>>>0;var sl=l0+l1,sumLo=sl>>>0,sumHi=(h0+h1+(sl>4294967295?1:0))>>>0;var rLo=((sumLo<<17)|(sumHi>>>15))>>>0,rHi=((sumHi<<17)|(sumLo>>>15))>>>0;var rl=rLo+l0,resLo=rl>>>0,resHi=(rHi+h0+(rl>4294967295?1:0))|0;var tLo=(l1^l0)>>>0,tHi=(h1^h0)>>>0;var pLo=((l0>>>15)|(h0<<17))>>>0,pHi=((h0>>>15)|(l0<<17))>>>0;var shLo=(tLo<<21)>>>0,shHi=((tHi<<21)|(tLo>>>11))>>>0;var n0Lo=(pLo^tLo^shLo)>>>0,n0Hi=(pHi^tHi^shHi)|0;var n1Lo=((tLo<<28)|(tHi>>>4))>>>0,n1Hi=((tHi<<28)|(tLo>>>4))|0;a0[fXlo]=(BigInt(n0Hi)<<32n)|BigInt(n0Lo);a0[fXhi]=(BigInt(n1Hi)<<32n)|BigInt(n1Lo);return (BigInt(resHi)<<32n)|BigInt(resLo);}return fn(a0,p);};wxnl.__mwJit=1;return wxnl;}}if(kl===59&&c0===110&&cn==="net/minecraft/world/level/levelgen/synth/SmearedPerlinNoise"){var spmd=aT(8+M|0),spf=__mwGetFieldMap(K);if(spf.perms&&spf.offsetX&&spf.offsetY&&spf.offsetZ&&spf.fudgeYScale){var fSPm=spf.perms,fSOx=spf.offsetX,fSOy=spf.offsetY,fSOz=spf.offsetZ,fSFy=spf.fudgeYScale,_snc=0;if(mn==="get"&&spmd==="(DDD)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wspg=function(a0,a1,a2,a3,a4,a5,a6,p){var perms=a0[fSPm];if(perms!==null&&perms!==undefined){if((++_snc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;var wx=(a2>=-16777216&&a2<16777216)?a2:(a2-Math.floor(a2/33554432+0.5)*33554432);var wy=(a4>=-16777216&&a4<16777216)?a4:(a4-Math.floor(a4/33554432+0.5)*33554432);var wz=(a6>=-16777216&&a6<16777216)?a6:(a6-Math.floor(a6/33554432+0.5)*33554432);var sx=wx+a0[fSOx],sy=wy+a0[fSOy],sz=wz+a0[fSOz];var ix=Math.floor(sx)|0,iy=Math.floor(sy)|0,iz=Math.floor(sz)|0;var _fr=Math.fround,dx=_fr(sx-ix),dyD=sy-iy,dz=_fr(sz-iz),fSc=a0[fSFy];var base=(a4>=0&&a4<dyD)?a4:dyD,fudge=Math.floor(base/fSc+1.0000000116860974e-7)*fSc;return +__mwPerlinLerp(perms,ix,iy,iz,dx,_fr(dyD-fudge),dz,_fr(dyD));}return fn(a0,a1,a2,a3,a4,a5,a6,p);};wspg.__mwJit=1;return wspg;}if(mn==="addToVolume"&&spmd==="(Lnet/minecraft/world/level/levelgen/densityfunction/DensityBuffer;Lnet/minecraft/world/level/levelgen/densityfunction/DensityVolume;DDF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wspatv=function(a0,a1,a2,a3,a4,a5,a6,a7,p){var perms=a0[fSPm];if(perms!==null&&perms!==undefined&&a1!==null&&a1!==undefined&&a2!==null&&a2!==undefined){if(__mwDBufF===null){var dbc=a1.vt?(a1.vt.C|0):0;if(dbc!==0){var dbf=__mwGetFieldMap(dbc);if(dbf.values)__mwDBufF=dbf.values;}}if(__mwDVolF===null){var dvc=a2.vt?(a2.vt.C|0):0;if(dvc!==0){var dvf=__mwGetFieldMap(dvc);if(dvf.sizeX&&dvf.sizeY&&dvf.sizeZ&&dvf.minBlockX&&dvf.minBlockY&&dvf.minBlockZ&&dvf.stepBlockX&&dvf.stepBlockY&&dvf.stepBlockZ)__mwDVolF=dvf;}}var vals=__mwDBufF?a1[__mwDBufF]:null,vf=__mwDVolF;if(vals&&vf){var sX=a2[vf.sizeX]|0,sY=a2[vf.sizeY]|0,sZ=a2[vf.sizeZ]|0;if(sX>=0&&sY>=0&&sZ>=0&&Math.imul(Math.imul(sX,sY),sZ)<=vals.length){if((++_snc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;var _fr=Math.fround,mbX=a2[vf.minBlockX]|0,mbY=a2[vf.minBlockY]|0,mbZ=a2[vf.minBlockZ]|0,stX=a2[vf.stepBlockX]|0,stY=a2[vf.stepBlockY]|0,stZ=a2[vf.stepBlockZ]|0,ox=a0[fSOx],oy=a0[fSOy],oz=a0[fSOz],fSc=a0[fSFy],xzS=a4,yS=a6,amp=_fr(a7),out=0;var _ks=self.__mwKernels;if(_ks&&typeof _ks.smearedPerlinAddToVolume==="function"&&(vals instanceof Float32Array)){_ks.smearedPerlinAddToVolume(perms,vals,sX,sY,sZ,mbX,mbY,mbZ,stX,stY,stZ,ox,oy,oz,xzS,yS,amp,fSc);return null;}var dxz0=0,dxz1=0,dxz2=0,dxz3=0,dxz4=0,dxz5=0,dxz6=0,dxz7=0,gy0=0,gy1=0,gy2=0,gy3=0,gy4=0,gy5=0,gy6=0,gy7=0;for(var xi=0;xi<sX;xi++){var bx=(mbX+Math.imul(xi,stX))*xzS;var wx=(bx>=-16777216&&bx<16777216)?bx:(bx-Math.floor(bx/33554432+0.5)*33554432);var sx=wx+ox,ix=Math.floor(sx)|0,dx=_fr(sx-ix),fx=_fr(_fr(_fr(dx*dx)*dx)*_fr(_fr(dx*_fr(_fr(dx*6)-15))+10)),dxm1=_fr(dx-1);var c0=perms[ix&255]&255,c1=perms[(ix+1)&255]&255;for(var zi=0;zi<sZ;zi++){var bz=(mbZ+Math.imul(zi,stZ))*xzS;var wz=(bz>=-16777216&&bz<16777216)?bz:(bz-Math.floor(bz/33554432+0.5)*33554432);var sz=wz+oz,iz=Math.floor(sz)|0,dz=_fr(sz-iz),fz=_fr(_fr(_fr(dz*dz)*dz)*_fr(_fr(dz*_fr(_fr(dz*6)-15))+10)),dzm1=_fr(dz-1),prevIy=-2147483648;for(var yi=0;yi<sY;yi++){var by=(mbY+Math.imul(yi,stY))*yS;var wy=(by>=-16777216&&by<16777216)?by:(by-Math.floor(by/33554432+0.5)*33554432);var sy=wy+oy,iy=Math.floor(sy)|0,dyD=sy-iy,fy0=_fr(dyD),fy=_fr(_fr(_fr(fy0*fy0)*fy0)*_fr(_fr(fy0*_fr(_fr(fy0*6)-15))+10));if(iy!==prevIy){var c00=perms[(c0+iy)&255]&255,c01=perms[(c0+iy+1)&255]&255,c10=perms[(c1+iy)&255]&255,c11=perms[(c1+iy+1)&255]&255;var p0=perms[(c00+iz)&255]&15,p1=perms[(c10+iz)&255]&15,p2=perms[(c01+iz)&255]&15,p3=perms[(c11+iz)&255]&15,p4=perms[(c00+iz+1)&255]&15,p5=perms[(c10+iz+1)&255]&15,p6=perms[(c01+iz+1)&255]&15,p7=perms[(c11+iz+1)&255]&15;dxz0=_fr(_fr(__mwGX[p0]*dx)+_fr(__mwGZ[p0]*dz));gy0=__mwGY[p0];dxz1=_fr(_fr(__mwGX[p1]*dxm1)+_fr(__mwGZ[p1]*dz));gy1=__mwGY[p1];dxz2=_fr(_fr(__mwGX[p2]*dx)+_fr(__mwGZ[p2]*dz));gy2=__mwGY[p2];dxz3=_fr(_fr(__mwGX[p3]*dxm1)+_fr(__mwGZ[p3]*dz));gy3=__mwGY[p3];dxz4=_fr(_fr(__mwGX[p4]*dx)+_fr(__mwGZ[p4]*dzm1));gy4=__mwGY[p4];dxz5=_fr(_fr(__mwGX[p5]*dxm1)+_fr(__mwGZ[p5]*dzm1));gy5=__mwGY[p5];dxz6=_fr(_fr(__mwGX[p6]*dx)+_fr(__mwGZ[p6]*dzm1));gy6=__mwGY[p6];dxz7=_fr(_fr(__mwGX[p7]*dxm1)+_fr(__mwGZ[p7]*dzm1));gy7=__mwGY[p7];prevIy=iy;}var base=(by>=0&&by<dyD)?by:dyD,fudge=Math.floor(base/fSc+1.0000000116860974e-7)*fSc,dy=_fr(dyD-fudge),dym1=_fr(dy-1);var n000=_fr(dxz0+_fr(gy0*dy)),n100=_fr(dxz1+_fr(gy1*dy)),n010=_fr(dxz2+_fr(gy2*dym1)),n110=_fr(dxz3+_fr(gy3*dym1));var n001=_fr(dxz4+_fr(gy4*dy)),n101=_fr(dxz5+_fr(gy5*dy)),n011=_fr(dxz6+_fr(gy6*dym1)),n111=_fr(dxz7+_fr(gy7*dym1));var x00=_fr(n000+_fr(fx*_fr(n100-n000))),x10=_fr(n010+_fr(fx*_fr(n110-n010))),y0=_fr(x00+_fr(fy*_fr(x10-x00)));var x01=_fr(n001+_fr(fx*_fr(n101-n001))),x11=_fr(n011+_fr(fx*_fr(n111-n011))),y1=_fr(x01+_fr(fy*_fr(x11-x01)));var nv=_fr(y0+_fr(fz*_fr(y1-y0)));vals[out]=_fr(vals[out]+_fr(amp*nv));out++;}}}return null;}}}return fn(a0,a1,a2,a3,a4,a5,a6,a7,p);};return __mwMakePreemptWrapper(M|0,wspatv,0,false);}}}if(kl===49&&c0===110&&cn==="net/minecraft/world/level/biome/Climate$Parameter"&&mn==="distance"&&aT(8+M|0)==="(J)J"){var cpf=__mwGetFieldMap(K);if(cpf.min&&cpf.max){__mwCParamF={mn:cpf.min,mx:cpf.max};var fCmn=cpf.min,fCmx=cpf.max;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcpd=function(a0,a1,a2,p){var l=a2-a0[fCmx]+1n;if(l>0n)return l;var m=a0[fCmn]-a2;return m>0n?m:0n;};wcpd.__mwJit=1;return wcpd;}}if(__mwHostLE&&kl===50&&c0===110&&cn==="net/minecraft/world/level/biome/Climate$RTree$Node"&&mn==="distance"&&aT(8+M|0)==="([J)J"){var cnf=__mwGetFieldMap(K);if(cnf.parameterSpace){var fCps=cnf.parameterSpace;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcnd=function(a0,a1,p){var cp=a0.__mwCP;if(cp===undefined){var ps=a0[fCps];if(ps&&ps.length===7){if(__mwCParamF===null&&ps[0]&&ps[0].vt){var pc=ps[0].vt.C|0;if(pc!==0){var pf=__mwGetFieldMap(pc);if(pf.min&&pf.max)__mwCParamF={mn:pf.min,mx:pf.max};}}if(__mwCParamF!==null){var fMn=__mwCParamF.mn,fMx=__mwCParamF.mx,arr=new Int32Array(14),ok=true;for(var k=0;k<7;k++){var pr=ps[k];if(!pr){ok=false;break;}var mnV=pr[fMn],mxV=pr[fMx];if(mnV<-10000000n||mnV>10000000n||mxV<-10000000n||mxV>10000000n){ok=false;break;}arr[k<<1]=Number(mnV)|0;arr[(k<<1)+1]=Number(mxV)|0;}cp=ok?arr:null;a0.__mwCP=cp;}}}if(cp!==null&&cp!==undefined&&(a1 instanceof BigInt64Array)&&a1.length>=7){var i32=a1.__mwI32||(a1.__mwI32=new Int32Array(a1.buffer,a1.byteOffset,a1.length<<1));var sum=0;for(var i=0;i<7;i++){var v=i32[i<<1],hi=i32[(i<<1)+1];if(hi!==(v>>31)||((v+10000000)>>>0)>20000000)return fn(a0,a1,p);var l=v-cp[(i<<1)+1]+1;var d=l>0?l:(cp[i<<1]-v);if(d>0)sum+=d*d;}return sum===0?0n:BigInt(sum);}return fn(a0,a1,p);};wcnd.__mwJit=1;return wcnd;}}if(cn==="net/minecraft/network/Connection"&&mn==="channelRead0"&&aT(8+M|0)==="(Lio/netty/channel/ChannelHandlerContext;Lnet/minecraft/network/protocol/Packet;)V"){var fm=__mwGetFieldMap(K),fRecv=fm.receivedPackets;var wc=function(){var _prevT=self.__mwRDTThread;self.__mwRDTThread=Q;self.__mwRDTDepth=(self.__mwRDTDepth||0)+1;try{return fn.apply(this,arguments);}catch(_e){if(_e===self.__mwRDT){if(fRecv&&arguments[0])arguments[0][fRecv]=(arguments[0][fRecv]+1)|0;return null;}throw _e;}finally{self.__mwRDTDepth--;self.__mwRDTThread=_prevT;}};wc.__mwJit=1;return wc;}if(__mwHostLE&&kl===27&&cn==="org/lwjgl/system/MemoryUtil"){var mmd=aT(8+M|0);if(mmd==="(J)I"&&mn==="memGetInt"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _giSi=-1,_giA=null,_giS=null,_giL=0;var wgi=function(a0,a1,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_giSi){if(off>=0&&off+4<=_giL){if((off&3)===0&&_giA!==null)return _giA[off>>>2]|0;return (_giS.__mwDV||(_giS.__mwDV=new DataView(_giS.buffer,_giS.byteOffset,_giL))).getInt32(off,true)|0;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_giSi=si;_giS=s;_giL=s.byteLength;_giA=(s.byteOffset&3)===0?(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,_giL>>2))):null;if(off>=0&&off+4<=_giL){if((off&3)===0&&_giA!==null)return _giA[off>>>2]|0;return (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_giL))).getInt32(off,true)|0;}}}}return fn(a0,a1,p);};wgi.__mwJit=1;return wgi;}if(mmd==="(J)F"&&mn==="memGetFloat"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _gfSi=-1,_gfA=null,_gfS=null,_gfL=0;var wgf=function(a0,a1,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_gfSi){if(off>=0&&off+4<=_gfL){if((off&3)===0&&_gfA!==null)return +_gfA[off>>>2];return +(_gfS.__mwDV||(_gfS.__mwDV=new DataView(_gfS.buffer,_gfS.byteOffset,_gfL))).getFloat32(off,true);}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_gfSi=si;_gfS=s;_gfL=s.byteLength;_gfA=(s.byteOffset&3)===0?(s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,_gfL>>2))):null;if(off>=0&&off+4<=_gfL){if((off&3)===0&&_gfA!==null)return +_gfA[off>>>2];return +(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_gfL))).getFloat32(off,true);}}}}return fn(a0,a1,p);};wgf.__mwJit=1;return wgf;}if(mmd==="(J)S"&&mn==="memGetShort"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _gsSi=-1,_gsA=null,_gsS=null,_gsL=0;var wgs=function(a0,a1,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_gsSi){if(off>=0&&off+2<=_gsL){if((off&1)===0&&_gsA!==null)return _gsA[off>>>1]|0;return (_gsS.__mwDV||(_gsS.__mwDV=new DataView(_gsS.buffer,_gsS.byteOffset,_gsL))).getInt16(off,true)|0;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_gsSi=si;_gsS=s;_gsL=s.byteLength;_gsA=(s.byteOffset&1)===0?(s.__mwI16||(s.__mwI16=new Int16Array(s.buffer,s.byteOffset,_gsL>>1))):null;if(off>=0&&off+2<=_gsL){if((off&1)===0&&_gsA!==null)return _gsA[off>>>1]|0;return (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_gsL))).getInt16(off,true)|0;}}}}return fn(a0,a1,p);};wgs.__mwJit=1;return wgs;}if(mmd==="(J)B"&&mn==="memGetByte"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _gbSi=-1,_gbS=null,_gbL=0;var wgb=function(a0,a1,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_gbSi){if(off>=0&&off<_gbL)return _gbS[off]|0;}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_gbSi=si;_gbS=s;_gbL=s.byteLength;if(off>=0&&off<_gbL)return s[off]|0;}}}return fn(a0,a1,p);};wgb.__mwJit=1;return wgb;}if(mmd==="(J)J"&&(mn==="memGetLong"||mn==="memGetCLong"||mn==="memGetAddress")){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _glSi=-1,_glA=null,_glS=null,_glL=0;var wgl=function(a0,a1,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_glSi){if(off>=0&&off+8<=_glL){if((off&7)===0&&_glA!==null)return _glA[off>>>3];return (_glS.__mwDV||(_glS.__mwDV=new DataView(_glS.buffer,_glS.byteOffset,_glL))).getBigInt64(off,true);}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_glSi=si;_glS=s;_glL=s.byteLength;_glA=(s.byteOffset&7)===0?(s.__mwI64||(s.__mwI64=new BigInt64Array(s.buffer,s.byteOffset,_glL>>3))):null;if(off>=0&&off+8<=_glL){if((off&7)===0&&_glA!==null)return _glA[off>>>3];return (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_glL))).getBigInt64(off,true);}}}}return fn(a0,a1,p);};wgl.__mwJit=1;return wgl;}if(mmd==="(JI)V"&&mn==="memPutInt"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _piSi=-1,_piA=null,_piS=null,_piL=0;var wpi=function(a0,a1,a2,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_piSi){if(off>=0&&off+4<=_piL){if((off&3)===0&&_piA!==null){_piA[off>>>2]=a2;return null;}(_piS.__mwDV||(_piS.__mwDV=new DataView(_piS.buffer,_piS.byteOffset,_piL))).setInt32(off,a2,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_piSi=si;_piS=s;_piL=s.byteLength;_piA=(s.byteOffset&3)===0?(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,_piL>>2))):null;if(off>=0&&off+4<=_piL){if((off&3)===0&&_piA!==null){_piA[off>>>2]=a2;return null;}(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_piL))).setInt32(off,a2,true);return null;}}}}return fn(a0,a1,a2,p);};wpi.__mwJit=1;return wpi;}if(mmd==="(JF)V"&&mn==="memPutFloat"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _pfSi=-1,_pfA=null,_pfS=null,_pfL=0;var wpf=function(a0,a1,a2,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_pfSi){if(off>=0&&off+4<=_pfL){if((off&3)===0&&_pfA!==null){_pfA[off>>>2]=a2;return null;}(_pfS.__mwDV||(_pfS.__mwDV=new DataView(_pfS.buffer,_pfS.byteOffset,_pfL))).setFloat32(off,a2,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_pfSi=si;_pfS=s;_pfL=s.byteLength;_pfA=(s.byteOffset&3)===0?(s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,_pfL>>2))):null;if(off>=0&&off+4<=_pfL){if((off&3)===0&&_pfA!==null){_pfA[off>>>2]=a2;return null;}(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_pfL))).setFloat32(off,a2,true);return null;}}}}return fn(a0,a1,a2,p);};wpf.__mwJit=1;return wpf;}if(mmd==="(JS)V"&&mn==="memPutShort"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _psSi=-1,_psA=null,_psS=null,_psL=0;var wps=function(a0,a1,a2,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_psSi){if(off>=0&&off+2<=_psL){if((off&1)===0&&_psA!==null){_psA[off>>>1]=a2;return null;}(_psS.__mwDV||(_psS.__mwDV=new DataView(_psS.buffer,_psS.byteOffset,_psL))).setInt16(off,a2,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_psSi=si;_psS=s;_psL=s.byteLength;_psA=(s.byteOffset&1)===0?(s.__mwI16||(s.__mwI16=new Int16Array(s.buffer,s.byteOffset,_psL>>1))):null;if(off>=0&&off+2<=_psL){if((off&1)===0&&_psA!==null){_psA[off>>>1]=a2;return null;}(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_psL))).setInt16(off,a2,true);return null;}}}}return fn(a0,a1,a2,p);};wps.__mwJit=1;return wps;}if(mmd==="(JB)V"&&mn==="memPutByte"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _pbSi=-1,_pbS=null,_pbL=0;var wpb=function(a0,a1,a2,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_pbSi){if(off>=0&&off<_pbL){_pbS[off]=a2;return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_pbSi=si;_pbS=s;_pbL=s.byteLength;if(off>=0&&off<_pbL){s[off]=a2;return null;}}}}return fn(a0,a1,a2,p);};wpb.__mwJit=1;return wpb;}if(mmd==="(JJ)V"&&(mn==="memPutLong"||mn==="memPutCLong"||mn==="memPutAddress")){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _plSi=-1,_plA=null,_plS=null,_plL=0;var wpl=function(a0,a1,a2,a3,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(typeof a3==="bigint"){if(si===_plSi){if(off>=0&&off+8<=_plL){if((off&7)===0&&_plA!==null){_plA[off>>>3]=a3;return null;}(_plS.__mwDV||(_plS.__mwDV=new DataView(_plS.buffer,_plS.byteOffset,_plL))).setBigInt64(off,a3,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_plSi=si;_plS=s;_plL=s.byteLength;_plA=(s.byteOffset&7)===0?(s.__mwI64||(s.__mwI64=new BigInt64Array(s.buffer,s.byteOffset,_plL>>3))):null;if(off>=0&&off+8<=_plL){if((off&7)===0&&_plA!==null){_plA[off>>>3]=a3;return null;}(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_plL))).setBigInt64(off,a3,true);return null;}}}}}return fn(a0,a1,a2,a3,p);};wpl.__mwJit=1;return wpl;}}if(__mwHostLE&&cn==="net/minecraft/world/level/chunk/DataLayer"){var dlmd=aT(8+M|0),dlf=__mwGetFieldMap(K);if(dlf.data&&dlf.defaultValue){var fDlD=dlf.data,fDlDef=dlf.defaultValue,_dc=0;if(mn==="get"&&dlmd==="(III)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wdl=function(a0,a1,a2,a3,p){if((++_dc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;var d=a0[fDlD];if(d===null||d===undefined)return a0[fDlDef]|0;var idx=((a2<<8)|(a3<<4)|a1)|0,bi=idx>>1;if(bi>=0&&bi<d.length)return (((idx&1)===0?d[bi]:(d[bi]>>4))&15)|0;return fn(a0,a1,a2,a3,p);};wdl.__mwJit=1;return wdl;}if(mn==="set"&&dlmd==="(IIII)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wdls=function(a0,a1,a2,a3,a4,p){var d=a0[fDlD];if(d!==null&&d!==undefined){var idx=((a2<<8)|(a3<<4)|a1)|0,bi=idx>>1;if(bi>=0&&bi<d.length){if((++_dc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;if((idx&1)===0)d[bi]=(d[bi]&0xf0)|(a4&15);else d[bi]=(d[bi]&0x0f)|((a4&15)<<4);return null;}}return fn(a0,a1,a2,a3,a4,p);};wdls.__mwJit=1;return wdls;}}}if(__mwHostLE&&cn==="net/minecraft/world/level/chunk/PalettedContainer"&&mn==="get"){var pcmd=aT(8+M|0),pcf=__mwGetFieldMap(K);if(pcf.data&&pcf.strategy){var fPcD=pcf.data,fPcS=pcf.strategy,_pcc=0;if(pcmd==="(III)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpc3=function(a0,a1,a2,a3,p){var strat=a0[fPcS];if(strat!==null&&strat!==undefined){var sc=strat.vt?(strat.vt.C|0):0;if(sc!==0){var fbpa=__mwPCStrats.get(sc);if(fbpa===undefined){var stf=__mwGetFieldMap(sc);fbpa=stf.bitsPerAxis||"";__mwPCStrats.set(sc,fbpa);}if(fbpa!==""){var bpa=strat[fbpa]|0,idx=(((a2<<bpa)|a3)<<bpa)|a1;var res=__mwResolvePCData(a0[fPcD],idx);if(res!==undefined){if((++_pcc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;return res;}}}}return fn(a0,a1,a2,a3,p);};wpc3.__mwJit=1;return wpc3;}if(pcmd==="(I)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpc1=function(a0,a1,p){var res=__mwResolvePCData(a0[fPcD],a1|0);if(res!==undefined){if((++_pcc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;return res;}return fn(a0,a1,p);};wpc1.__mwJit=1;return wpc1;}}}if(kl===52&&cn==="net/minecraft/world/level/levelgen/synth/PerlinNoise"){var pnmd=aT(8+M|0),pnf=__mwGetFieldMap(K);if(pnf.perms&&pnf.offsetX&&pnf.offsetY&&pnf.offsetZ){var fPm=pnf.perms,fOx=pnf.offsetX,fOy=pnf.offsetY,fOz=pnf.offsetZ,_nc=0;if(mn==="sampleAndLerp"&&pnmd==="(IIIFFFF)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpsl=function(a0,a1,a2,a3,a4,a5,a6,a7,p){var perms=a0[fPm];if(perms!==null&&perms!==undefined){if((++_nc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;return +__mwPerlinLerp(perms,a1|0,a2|0,a3|0,a4,a5,a6,a7);}return fn(a0,a1,a2,a3,a4,a5,a6,a7,p);};wpsl.__mwJit=1;return wpsl;}if(mn==="get"&&pnmd==="(DDD)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpg=function(a0,a1,a2,a3,a4,a5,a6,p){var perms=a0[fPm];if(perms!==null&&perms!==undefined){if((++_nc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;var wx=(a2>=-16777216&&a2<16777216)?a2:(a2-Math.floor(a2/33554432+0.5)*33554432);var wy=(a4>=-16777216&&a4<16777216)?a4:(a4-Math.floor(a4/33554432+0.5)*33554432);var wz=(a6>=-16777216&&a6<16777216)?a6:(a6-Math.floor(a6/33554432+0.5)*33554432);var sx=wx+a0[fOx],sy=wy+a0[fOy],sz=wz+a0[fOz];var ix=Math.floor(sx)|0,iy=Math.floor(sy)|0,iz=Math.floor(sz)|0;var _fr=Math.fround,dx=_fr(sx-ix),dy=_fr(sy-iy),dz=_fr(sz-iz);return +__mwPerlinLerp(perms,ix,iy,iz,dx,dy,dz,dy);}return fn(a0,a1,a2,a3,a4,a5,a6,p);};wpg.__mwJit=1;return wpg;}if(mn==="addToVolume"&&pnmd==="(Lnet/minecraft/world/level/levelgen/densityfunction/DensityBuffer;Lnet/minecraft/world/level/levelgen/densityfunction/DensityVolume;DDF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpatv=function(a0,a1,a2,a3,a4,a5,a6,a7,p){var perms=a0[fPm];if(perms!==null&&perms!==undefined&&a1!==null&&a1!==undefined&&a2!==null&&a2!==undefined){if(__mwDBufF===null){var dbc=a1.vt?(a1.vt.C|0):0;if(dbc!==0){var dbf=__mwGetFieldMap(dbc);if(dbf.values)__mwDBufF=dbf.values;}}if(__mwDVolF===null){var dvc=a2.vt?(a2.vt.C|0):0;if(dvc!==0){var dvf=__mwGetFieldMap(dvc);if(dvf.sizeX&&dvf.sizeY&&dvf.sizeZ&&dvf.minBlockX&&dvf.minBlockY&&dvf.minBlockZ&&dvf.stepBlockX&&dvf.stepBlockY&&dvf.stepBlockZ)__mwDVolF=dvf;}}var vals=__mwDBufF?a1[__mwDBufF]:null,vf=__mwDVolF;if(vals&&vf){var sX=a2[vf.sizeX]|0,sY=a2[vf.sizeY]|0,sZ=a2[vf.sizeZ]|0;if(sX>=0&&sY>=0&&sZ>=0&&Math.imul(Math.imul(sX,sY),sZ)<=vals.length){if((++_nc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;var _fr=Math.fround,mbX=a2[vf.minBlockX]|0,mbY=a2[vf.minBlockY]|0,mbZ=a2[vf.minBlockZ]|0,stX=a2[vf.stepBlockX]|0,stY=a2[vf.stepBlockY]|0,stZ=a2[vf.stepBlockZ]|0,ox=a0[fOx],oy=a0[fOy],oz=a0[fOz],xzS=a4,yS=a6,amp=_fr(a7),out=0;var _kp=self.__mwKernels;if(_kp&&typeof _kp.perlinAddToVolume==="function"&&(vals instanceof Float32Array)){_kp.perlinAddToVolume(perms,vals,sX,sY,sZ,mbX,mbY,mbZ,stX,stY,stZ,ox,oy,oz,xzS,yS,amp);return null;}var dxz0=0,dxz1=0,dxz2=0,dxz3=0,dxz4=0,dxz5=0,dxz6=0,dxz7=0,gy0=0,gy1=0,gy2=0,gy3=0,gy4=0,gy5=0,gy6=0,gy7=0;for(var xi=0;xi<sX;xi++){var bx=(mbX+Math.imul(xi,stX))*xzS;var wx=(bx>=-16777216&&bx<16777216)?bx:(bx-Math.floor(bx/33554432+0.5)*33554432);var sx=wx+ox,ix=Math.floor(sx)|0,dx=_fr(sx-ix),fx=_fr(_fr(_fr(dx*dx)*dx)*_fr(_fr(dx*_fr(_fr(dx*6)-15))+10)),dxm1=_fr(dx-1);var c0=perms[ix&255]&255,c1=perms[(ix+1)&255]&255;for(var zi=0;zi<sZ;zi++){var bz=(mbZ+Math.imul(zi,stZ))*xzS;var wz=(bz>=-16777216&&bz<16777216)?bz:(bz-Math.floor(bz/33554432+0.5)*33554432);var sz=wz+oz,iz=Math.floor(sz)|0,dz=_fr(sz-iz),fz=_fr(_fr(_fr(dz*dz)*dz)*_fr(_fr(dz*_fr(_fr(dz*6)-15))+10)),dzm1=_fr(dz-1),prevIy=-2147483648;for(var yi=0;yi<sY;yi++){var by=(mbY+Math.imul(yi,stY))*yS;var wy=(by>=-16777216&&by<16777216)?by:(by-Math.floor(by/33554432+0.5)*33554432);var sy=wy+oy,iy=Math.floor(sy)|0,dy=_fr(sy-iy),fy=_fr(_fr(_fr(dy*dy)*dy)*_fr(_fr(dy*_fr(_fr(dy*6)-15))+10));if(iy!==prevIy){var c00=perms[(c0+iy)&255]&255,c01=perms[(c0+iy+1)&255]&255,c10=perms[(c1+iy)&255]&255,c11=perms[(c1+iy+1)&255]&255;var p0=perms[(c00+iz)&255]&15,p1=perms[(c10+iz)&255]&15,p2=perms[(c01+iz)&255]&15,p3=perms[(c11+iz)&255]&15,p4=perms[(c00+iz+1)&255]&15,p5=perms[(c10+iz+1)&255]&15,p6=perms[(c01+iz+1)&255]&15,p7=perms[(c11+iz+1)&255]&15;dxz0=_fr(_fr(__mwGX[p0]*dx)+_fr(__mwGZ[p0]*dz));gy0=__mwGY[p0];dxz1=_fr(_fr(__mwGX[p1]*dxm1)+_fr(__mwGZ[p1]*dz));gy1=__mwGY[p1];dxz2=_fr(_fr(__mwGX[p2]*dx)+_fr(__mwGZ[p2]*dz));gy2=__mwGY[p2];dxz3=_fr(_fr(__mwGX[p3]*dxm1)+_fr(__mwGZ[p3]*dz));gy3=__mwGY[p3];dxz4=_fr(_fr(__mwGX[p4]*dx)+_fr(__mwGZ[p4]*dzm1));gy4=__mwGY[p4];dxz5=_fr(_fr(__mwGX[p5]*dxm1)+_fr(__mwGZ[p5]*dzm1));gy5=__mwGY[p5];dxz6=_fr(_fr(__mwGX[p6]*dx)+_fr(__mwGZ[p6]*dzm1));gy6=__mwGY[p6];dxz7=_fr(_fr(__mwGX[p7]*dxm1)+_fr(__mwGZ[p7]*dzm1));gy7=__mwGY[p7];prevIy=iy;}var dym1=_fr(dy-1);var n000=_fr(dxz0+_fr(gy0*dy)),n100=_fr(dxz1+_fr(gy1*dy)),n010=_fr(dxz2+_fr(gy2*dym1)),n110=_fr(dxz3+_fr(gy3*dym1));var n001=_fr(dxz4+_fr(gy4*dy)),n101=_fr(dxz5+_fr(gy5*dy)),n011=_fr(dxz6+_fr(gy6*dym1)),n111=_fr(dxz7+_fr(gy7*dym1));var x00=_fr(n000+_fr(fx*_fr(n100-n000))),x10=_fr(n010+_fr(fx*_fr(n110-n010))),y0=_fr(x00+_fr(fy*_fr(x10-x00)));var x01=_fr(n001+_fr(fx*_fr(n101-n001))),x11=_fr(n011+_fr(fx*_fr(n111-n011))),y1=_fr(x01+_fr(fy*_fr(x11-x01)));var nv=_fr(y0+_fr(fz*_fr(y1-y0)));vals[out]=_fr(vals[out]+_fr(amp*nv));out++;}}}return null;}}}return fn(a0,a1,a2,a3,a4,a5,a6,a7,p);};return __mwMakePreemptWrapper(M|0,wpatv,0);}}}if(__mwHostLE&&cn==="net/minecraft/util/SimpleBitStorage"){var md=aT(8+M|0),sbf=__mwGetFieldMap(K);if(sbf.data&&sbf.bits&&sbf.mask&&sbf.size&&sbf.valuesPerLong){if(mn==="get"&&md==="(I)I"){var fD=sbf.data,fB=sbf.bits,fM=sbf.mask,fS=sbf.size,fV=sbf.valuesPerLong;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wg=function(a0,a1,p){var sz=a0[fS]|0;if(a1>=0&&a1<sz){var b=a0[fB]|0,vpl=a0[fV]|0,da=a0[fD];if(b>0&&b<=32&&vpl>0&&(da instanceof BigInt64Array)){var m32=a0.__mwMask32;if(m32===undefined){m32=Number(BigInt.asUintN(32,a0[fM]))|0;a0.__mwMask32=m32;}var u32=da.__mwU32||(da.__mwU32=new Uint32Array(da.buffer,da.byteOffset,da.length<<1));var ci=(a1/vpl)|0,bi=(a1-ci*vpl)*b,wIdx=ci<<1;if(bi+b<=32)return ((u32[wIdx]>>>bi)&m32)|0;if(bi>=32)return ((u32[wIdx+1]>>>(bi-32))&m32)|0;return (((u32[wIdx]>>>bi)|(u32[wIdx+1]<<(32-bi)))&m32)|0;}}return fn(a0,a1,p);};wg.__mwJit=1;return wg;}if(mn==="getAndSet"&&md==="(II)I")return __mwMakeBitWriteWrapper(fn,sbf.data,sbf.bits,sbf.mask,sbf.size,sbf.valuesPerLong,true);if(mn==="set"&&md==="(II)V")return __mwMakeBitWriteWrapper(fn,sbf.data,sbf.bits,sbf.mask,sbf.size,sbf.valuesPerLong,false);}}if(__mwHostLE&&c0===105&&mn==="get"&&(cn==="it/unimi/dsi/fastutil/longs/Long2FloatLinkedOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2FloatOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2ObjectOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2ObjectLinkedOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2IntOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2IntLinkedOpenHashMap")){var md2=aT(8+M|0),mode2=md2==="(J)F"?0:(md2==="(J)Ljava/lang/Object;"?1:(md2==="(J)I"?2:-1));if(mode2>=0){var fmf=__mwGetFieldMap(K);if(fmf.key&&fmf.value&&fmf.mask&&fmf.n&&fmf.containsNullKey&&fmf.defRetValue)return __mwMakeLongColGetWrapper(mode2,fn,fmf.key,fmf.value,fmf.mask,fmf.n,fmf.containsNullKey,fmf.defRetValue);}}if(__mwHostLE&&c0===105&&mn==="contains"&&(cn==="it/unimi/dsi/fastutil/longs/LongOpenHashSet"||cn==="it/unimi/dsi/fastutil/longs/LongLinkedOpenHashSet")&&aT(8+M|0)==="(J)Z"){var fms=__mwGetFieldMap(K);if(fms.key&&fms.mask&&fms.containsNull)return __mwMakeLongColGetWrapper(3,fn,fms.key,"",fms.mask,"",fms.containsNull,"");}if(kl===49&&cn==="net/minecraft/client/multiplayer/ClientChunkCache"&&mn==="getChunk"){var mdc=aT(8+M|0);if(mdc==="(IILnet/minecraft/world/level/chunk/status/ChunkStatus;Z)Lnet/minecraft/world/level/chunk/LevelChunk;"||mdc==="(IILnet/minecraft/world/level/chunk/status/ChunkStatus;Z)Lnet/minecraft/world/level/chunk/ChunkAccess;"){var ccf=__mwGetFieldMap(K);if(ccf.storage&&ccf.emptyChunk){var fSt=ccf.storage,fEm=ccf.emptyChunk,fRad=null,fVr=null,fCx=null,fCz=null,fCh=null,fArr=null,fPos=null,fPx=null,fPz=null;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wccc=function(a0,a1,a2,a3,a4,p){var st=a0[fSt];if(st===null||st===undefined)return fn(a0,a1,a2,a3,a4,p);if(fRad===null){var _stc=st.vt?(st.vt.C|0):0;if(_stc===0)return fn(a0,a1,a2,a3,a4,p);var stf=__mwGetFieldMap(_stc);if(!stf.chunks||!stf.chunkRadius||!stf.viewRange||!stf.viewCenterX||!stf.viewCenterZ)return fn(a0,a1,a2,a3,a4,p);fCh=stf.chunks;fRad=stf.chunkRadius;fVr=stf.viewRange;fCx=stf.viewCenterX;fCz=stf.viewCenterZ;}var x=a1|0,z=a2|0,dx=(x-(st[fCx]|0))|0,dz=(z-(st[fCz]|0))|0;if(dx<0)dx=(-dx)|0;if(dz<0)dz=(-dz)|0;var rad=st[fRad]|0;if(dx<=rad&&dz<=rad){var vr=st[fVr]|0,ca=st[fCh];if(vr>0&&ca!==null&&ca!==undefined){if(fArr===null){var _cac=ca.vt?(ca.vt.C|0):0;if(_cac===0)return fn(a0,a1,a2,a3,a4,p);var caf=__mwGetFieldMap(_cac);if(!caf.array)return fn(a0,a1,a2,a3,a4,p);fArr=caf.array;}var arr=ca[fArr];var mz=(z%vr)|0;if(mz<0)mz=(mz+vr)|0;var mx=(x%vr)|0;if(mx<0)mx=(mx+vr)|0;var idx=(Math.imul(mz,vr)+mx)|0;if(arr!==null&&arr!==undefined&&idx>=0&&idx<arr.length){var ch=arr[idx];if(ch===null||ch===undefined)return (a4|0)!==0?a0[fEm]:null;if(fPos===null){var _chc=ch.vt?(ch.vt.C|0):0;if(_chc===0)return fn(a0,a1,a2,a3,a4,p);var chf=__mwGetFieldMap(_chc);if(!chf.chunkPos)return fn(a0,a1,a2,a3,a4,p);fPos=chf.chunkPos;}var pos=ch[fPos];if(pos!==null&&pos!==undefined){if(fPx===null){var _pc=pos.vt?(pos.vt.C|0):0;if(_pc===0)return fn(a0,a1,a2,a3,a4,p);var pf=__mwGetFieldMap(_pc);if(!pf.x||!pf.z)return fn(a0,a1,a2,a3,a4,p);fPx=pf.x;fPz=pf.z;}if((pos[fPx]|0)===x&&(pos[fPz]|0)===z)return ch;return (a4|0)!==0?a0[fEm]:null;}}}return fn(a0,a1,a2,a3,a4,p);}return (a4|0)!==0?a0[fEm]:null;};wccc.__mwJit=1;return wccc;}}}if(kl===42&&c0===106&&cn==="java/lang/invoke/VarHandleReferences$Array"&&(mn==="getVolatile"||mn==="get"||mn==="getOpaque"||mn==="getAcquire")&&aT(8+M|0)==="(Ljava/lang/invoke/VarHandle;Ljava/lang/Object;I)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wvh=function(a0,a1,a2,p){var idx=a2|0;if(a0!==null&&a1!==null&&Array.isArray(a1)&&(a1.E|0)!==0&&a0.__mwArrE===(a1.E|0)&&idx>=0&&idx<a1.length)return a1[idx];var r=fn(a0,a1,a2,p);if(a0!==null&&a1!==null&&Array.isArray(a1)&&(a1.E|0)!==0&&a0.__mwArrE===undefined)a0.__mwArrE=a1.E|0;return r;};wvh.__mwJit=1;return wvh;}if(cn==="net/minecraft/world/level/chunk/PalettedContainer"&&mn==="pack"){return __mwMakePreemptWrapper(M|0,fn,0,true);}if(cn==="net/minecraft/util/SimpleBitStorage"&&mn==="lithium$compact"){return __mwMakePreemptWrapper(M|0,fn,0,true);}if((cn==="net/minecraft/server/level/ServerLevel"&&(mn==="tickNonPassenger"||mn==="tickChunk"))){return __mwMakePreemptWrapper(M|0,fn,3,true);}if(cn==="net/minecraft/server/level/ServerChunkCache"&&mn==="tickChunks"){return __mwMakePreemptWrapper(M|0,fn,0,true);}if((cn==="net/minecraft/server/MinecraftServer"&&(mn==="runServer"||mn==="loadLevel"||mn==="prepareLevels"||mn==="tickServer"||mn==="waitUntilNextTick"||mn==="pollTask"))||(cn==="net/minecraft/client/server/IntegratedServer"&&(mn==="initServer"||mn==="tickServer"))||(cn==="net/minecraft/server/level/ServerLevel"&&mn==="tick")){return __mwMakeServerTagWrapper(fn);}if((cn==="net/minecraft/server/level/ChunkGenerationTask"&&mn==="runUntilWait")||(cn==="net/minecraft/world/level/levelgen/NoiseBasedChunkGenerator"&&(mn==="doFill"||mn==="buildTerrain"))||(cn==="net/minecraft/world/level/levelgen/material/MaterialSystem"&&mn==="buildSurface")||(cn==="net/minecraft/world/level/levelgen/synth/SmearedPerlinNoise"&&mn==="addToVolume")||(cn==="net/minecraft/client/renderer/chunk/SectionCompiler"&&mn==="compile")||(cn==="net/minecraft/client/renderer/SectionOcclusionGraph"&&(mn==="runUpdates"||mn==="initializeQueueForFullUpdate"))||(cn==="net/minecraft/client/renderer/chunk/SectionRenderDispatcher"&&mn==="runTask")||((cn==="net/minecraft/client/renderer/chunk/SectionRenderDispatcher$RenderSection$CompileTask"||cn==="net/minecraft/client/renderer/chunk/SectionRenderDispatcher$RenderSection$ResortTransparencyTask")&&mn==="doTask")||(cn==="net/minecraft/world/level/levelgen/placement/FeaturePlacer"&&mn==="place")||((cn==="java/util/concurrent/CompletableFuture$AsyncSupply"||cn==="java/util/concurrent/CompletableFuture$AsyncRun")&&mn==="run")){return __mwMakePreemptWrapper(M|0,fn,0,false);}if((cn==="net/minecraft/world/level/lighting/LayerLightEngine"||cn==="net/minecraft/world/level/lighting/LightEngine")&&mn==="runLightUpdates"){return __mwMakePreemptWrapper(M|0,fn,0,true);}if(cn==="net/minecraft/world/level/lighting/DynamicGraphMinFixedPoint"&&mn==="checkNeighbor"){return __mwMakePreemptWrapper(M|0,fn,63,true);}if(cn==="net/minecraft/world/level/biome/Climate$RTree"&&mn==="search"){return __mwMakePreemptWrapper(M|0,fn,63,false);}if(cn==="net/minecraft/server/level/WorldGenRegion"&&mn==="setBlock"){return __mwMakePreemptWrapper(M|0,fn,127,false);}if(cn==="net/minecraft/client/renderer/block/ModelBlockRenderer"&&mn==="tesselateBlock"){return __mwMakePreemptWrapper(M|0,fn,255);}if(kl===44&&c0===110&&cn==="net/minecraft/world/level/biome/BiomeManager"){if(mn==="getFiddledDistance"&&aT(8+M|0)==="(JIIIDDD)D"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;__mwBiomeFiddledDist.__mwJit=1;return __mwBiomeFiddledDist;}if(mn==="getBiome")return __mwMakePreemptWrapper(M|0,fn,63);}if(__mwHostLE&&kl===39&&c0===99&&cn==="com/mojang/blaze3d/vertex/BufferBuilder"){if(__mwBBCls===0){__mwBBCls=K|0;var bbf=__mwGetFieldMap(K);if(bbf.building&&bbf.elementsToFill&&bbf.blockFormat&&bbf.entityFormat&&bbf.vertexSize&&bbf.vertices&&bbf.primitiveTopology&&bbf.buffer&&bbf.vertexPointer)__mwBBF={b:bbf.building,ef:bbf.elementsToFill,bk:bbf.blockFormat,en:bbf.entityFormat,vs:bbf.vertexSize,vc:bbf.vertices,tp:bbf.primitiveTopology,buf:bbf.buffer,vp:bbf.vertexPointer};}var bmd=aT(8+M|0);if(mn==="putVec3f"&&bmd==="(JFFF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _bvSi=-1,_bvA=null,_bvS=null,_bvL=0;var wbv=function(a0,a1,a2,a3,a4,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_bvSi){if(off>=0&&off+12<=_bvL){if((off&3)===0&&_bvA!==null){var i=off>>>2;_bvA[i]=a2;_bvA[i+1]=a3;_bvA[i+2]=a4;return null;}var dv=_bvS.__mwDV||(_bvS.__mwDV=new DataView(_bvS.buffer,_bvS.byteOffset,_bvL));dv.setFloat32(off,a2,true);dv.setFloat32(off+4,a3,true);dv.setFloat32(off+8,a4,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_bvSi=si;_bvS=s;_bvL=s.byteLength;_bvA=(s.byteOffset&3)===0?(s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,_bvL>>2))):null;if(off>=0&&off+12<=_bvL){if((off&3)===0&&_bvA!==null){var i2=off>>>2;_bvA[i2]=a2;_bvA[i2+1]=a3;_bvA[i2+2]=a4;return null;}var dv2=s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_bvL));dv2.setFloat32(off,a2,true);dv2.setFloat32(off+4,a3,true);dv2.setFloat32(off+8,a4,true);return null;}}}}return fn(a0,a1,a2,a3,a4,p);};wbv.__mwJit=1;return wbv;}if(mn==="putRgba"&&bmd==="(JI)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _brSi=-1,_brA=null,_brS=null,_brL=0;var wbr=function(a0,a1,a2,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_brSi){if(off>=0&&off+4<=_brL){var abgr=(a2&-16711936)|((a2&16711680)>>>16)|((a2&255)<<16);if((off&3)===0&&_brA!==null){_brA[off>>>2]=abgr;return null;}(_brS.__mwDV||(_brS.__mwDV=new DataView(_brS.buffer,_brS.byteOffset,_brL))).setInt32(off,abgr,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_brSi=si;_brS=s;_brL=s.byteLength;_brA=(s.byteOffset&3)===0?(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,_brL>>2))):null;if(off>=0&&off+4<=_brL){var abgr2=(a2&-16711936)|((a2&16711680)>>>16)|((a2&255)<<16);if((off&3)===0&&_brA!==null){_brA[off>>>2]=abgr2;return null;}(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_brL))).setInt32(off,abgr2,true);return null;}}}}return fn(a0,a1,a2,p);};wbr.__mwJit=1;return wbr;}if(mn==="putPackedUv"&&bmd==="(JI)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _buSi=-1,_buA=null,_buS=null,_buL=0;var wbu=function(a0,a1,a2,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_buSi){if(off>=0&&off+4<=_buL){if((off&3)===0&&_buA!==null){_buA[off>>>2]=a2|0;return null;}(_buS.__mwDV||(_buS.__mwDV=new DataView(_buS.buffer,_buS.byteOffset,_buL))).setInt32(off,a2|0,true);return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_buSi=si;_buS=s;_buL=s.byteLength;_buA=(s.byteOffset&3)===0?(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,_buL>>2))):null;if(off>=0&&off+4<=_buL){if((off&3)===0&&_buA!==null){_buA[off>>>2]=a2|0;return null;}(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,_buL))).setInt32(off,a2|0,true);return null;}}}}return fn(a0,a1,a2,p);};wbu.__mwJit=1;return wbu;}if(mn==="putNormals"&&bmd==="(JFFF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _bnSi=-1,_bnS=null,_bnL=0;var wbn=function(a0,a1,a2,a3,a4,p){var n=Number(a1),si=Math.floor(n*9.313225746154785e-10)-1,off=n-(si+1)*1073741824;if(si===_bnSi){if(off>=0&&off+3<=_bnL){var x=a2<-1?-1:(a2>1?1:a2),y=a3<-1?-1:(a3>1?1:a3),z=a4<-1?-1:(a4>1?1:a4);_bnS[off]=Math.trunc(Math.fround(x*127))&255;_bnS[off+1]=Math.trunc(Math.fround(y*127))&255;_bnS[off+2]=Math.trunc(Math.fround(z*127))&255;return null;}}else if(si>=0&&n<4503599627370496){var sl=self.__mwSlabs;if(sl!==undefined){var s=sl[si];if(s!==undefined&&s!==null){_bnSi=si;_bnS=s;_bnL=s.byteLength;if(off>=0&&off+3<=_bnL){var x2=a2<-1?-1:(a2>1?1:a2),y2=a3<-1?-1:(a3>1?1:a3),z2=a4<-1?-1:(a4>1?1:a4);s[off]=Math.trunc(Math.fround(x2*127))&255;s[off+1]=Math.trunc(Math.fround(y2*127))&255;s[off+2]=Math.trunc(Math.fround(z2*127))&255;return null;}}}}return fn(a0,a1,a2,a3,a4,p);};wbn.__mwJit=1;return wbn;}if(mn==="addVertex"&&bmd==="(FFFIFFIIFFF)V"&&__mwBBF!==null){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _avc=0;var wav=function(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,p){var kind=a0!==null?__mwTryBBAlloc(a0,1,false):0;if(kind!==0){if((++_avc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;var f32=__mwBBF32,i32=__mwBBI32,i=__mwBBI;f32[i]=a1;f32[i+1]=a2;f32[i+2]=a3;i32[i+3]=(a4&-16711936)|((a4&16711680)>>>16)|((a4&255)<<16);f32[i+4]=a5;f32[i+5]=a6;if(kind===1){i32[i+6]=a8|0;}else{i32[i+6]=a7|0;i32[i+7]=a8|0;var nx=a9<-1?-1:(a9>1?1:a9),ny=a10<-1?-1:(a10>1?1:a10),nz=a11<-1?-1:(a11>1?1:a11),s=__mwBBSlab,o32=__mwBBOff+32;s[o32]=Math.trunc(Math.fround(nx*127))&255;s[o32+1]=Math.trunc(Math.fround(ny*127))&255;s[o32+2]=Math.trunc(Math.fround(nz*127))&255;}return null;}return fn(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,p);};wav.__mwJit=1;return wav;}}if(__mwHostLE&&kl===40&&c0===99&&cn==="com/mojang/blaze3d/vertex/VertexConsumer"&&mn==="putBlockBakedQuad"&&aT(8+M|0)==="(FFFLnet/minecraft/client/resources/model/geometry/BakedQuad;Lcom/mojang/blaze3d/vertex/QuadInstance;)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _qc=0;var wpbq=function(a0,a1,a2,a3,a4,a5,p){if(a0!==null&&a0.vt&&__mwBBCls!==0&&(a0.vt.C|0)===__mwBBCls&&a4!==null&&a5!==null){var q=a4.__mwQ;if(q===undefined){if(__mwQuadF===null){var qc=a4.vt?(a4.vt.C|0):0;if(qc!==0){var qf=__mwGetFieldMap(qc);if(qf.position0&&qf.position1&&qf.position2&&qf.position3&&qf.packedUV0&&qf.packedUV1&&qf.packedUV2&&qf.packedUV3&&qf.materialInfo)__mwQuadF=qf;}}if(__mwQInstF===null){var qic=a5.vt?(a5.vt.C|0):0;if(qic!==0){var qif=__mwGetFieldMap(qic);if(qif.color0&&qif.color1&&qif.color2&&qif.color3&&qif.lightCoords0&&qif.lightCoords1&&qif.lightCoords2&&qif.lightCoords3)__mwQInstF=qif;}}if(__mwQuadF!==null&&__mwQInstF!==null){var qf0=__mwQuadF,mi=a4[qf0.materialInfo];if(mi!==null&&mi!==undefined&&__mwMatF===null){var mc=mi.vt?(mi.vt.C|0):0;if(mc!==0){var mf=__mwGetFieldMap(mc);if(mf.lightEmission)__mwMatF=mf.lightEmission;}}var p0=a4[qf0.position0],p1=a4[qf0.position1],p2=a4[qf0.position2],p3=a4[qf0.position3];if(p0&&p1&&p2&&p3&&__mwVec3Cls===0&&p0.vt){var vc=p0.vt.C|0;if(vc!==0&&__mwClassName(vc)==="org/joml/Vector3f"){var vf=__mwGetFieldMap(vc);if(vf.x&&vf.y&&vf.z){__mwVec3Cls=vc;__mwVec3F=vf;}}}if(__mwMatF!==null&&__mwVec3Cls!==0&&p0.vt&&p1.vt&&p2.vt&&p3.vt&&(p0.vt.C|0)===__mwVec3Cls&&(p1.vt.C|0)===__mwVec3Cls&&(p2.vt.C|0)===__mwVec3Cls&&(p3.vt.C|0)===__mwVec3Cls){var vf0=__mwVec3F,uv0=a4[qf0.packedUV0],uv1=a4[qf0.packedUV1],uv2=a4[qf0.packedUV2],uv3=a4[qf0.packedUV3];q={x0:p0[vf0.x],y0:p0[vf0.y],z0:p0[vf0.z],u0:Number(BigInt.asIntN(32,uv0>>32n)),v0:Number(BigInt.asIntN(32,uv0)),x1:p1[vf0.x],y1:p1[vf0.y],z1:p1[vf0.z],u1:Number(BigInt.asIntN(32,uv1>>32n)),v1:Number(BigInt.asIntN(32,uv1)),x2:p2[vf0.x],y2:p2[vf0.y],z2:p2[vf0.z],u2:Number(BigInt.asIntN(32,uv2>>32n)),v2:Number(BigInt.asIntN(32,uv2)),x3:p3[vf0.x],y3:p3[vf0.y],z3:p3[vf0.z],u3:Number(BigInt.asIntN(32,uv3>>32n)),v3:Number(BigInt.asIntN(32,uv3)),em:mi[__mwMatF]|0};a4.__mwQ=q;}else if(mi!==null&&mi!==undefined&&p0&&p1&&p2&&p3&&p0.vt){q=false;a4.__mwQ=false;}}}if(q&&__mwTryBBAlloc(a0,4,true)===1){if((++_qc&255)===1)self.__mwQuadFast=(self.__mwQuadFast||0)+1;var f32=__mwBBF32,i32=__mwBBI32,i=__mwBBI,qif0=__mwQInstF,em=q.em;var c0q=a5[qif0.color0]|0,c1q=a5[qif0.color1]|0,c2q=a5[qif0.color2]|0,c3q=a5[qif0.color3]|0;var l0=a5[qif0.lightCoords0]|0,l1=a5[qif0.lightCoords1]|0,l2=a5[qif0.lightCoords2]|0,l3=a5[qif0.lightCoords3]|0;if(em!==0){var b0=(l0>>4)&15,sk0=(l0>>20)&15;if(em>b0)b0=em;if(em>sk0)sk0=em;l0=(b0<<4)|(sk0<<20);var b1=(l1>>4)&15,sk1=(l1>>20)&15;if(em>b1)b1=em;if(em>sk1)sk1=em;l1=(b1<<4)|(sk1<<20);var b2=(l2>>4)&15,sk2=(l2>>20)&15;if(em>b2)b2=em;if(em>sk2)sk2=em;l2=(b2<<4)|(sk2<<20);var b3=(l3>>4)&15,sk3=(l3>>20)&15;if(em>b3)b3=em;if(em>sk3)sk3=em;l3=(b3<<4)|(sk3<<20);}f32[i]=a1+q.x0;f32[i+1]=a2+q.y0;f32[i+2]=a3+q.z0;i32[i+3]=(c0q&-16711936)|((c0q&16711680)>>>16)|((c0q&255)<<16);i32[i+4]=q.u0;i32[i+5]=q.v0;i32[i+6]=l0;f32[i+7]=a1+q.x1;f32[i+8]=a2+q.y1;f32[i+9]=a3+q.z1;i32[i+10]=(c1q&-16711936)|((c1q&16711680)>>>16)|((c1q&255)<<16);i32[i+11]=q.u1;i32[i+12]=q.v1;i32[i+13]=l1;f32[i+14]=a1+q.x2;f32[i+15]=a2+q.y2;f32[i+16]=a3+q.z2;i32[i+17]=(c2q&-16711936)|((c2q&16711680)>>>16)|((c2q&255)<<16);i32[i+18]=q.u2;i32[i+19]=q.v2;i32[i+20]=l2;f32[i+21]=a1+q.x3;f32[i+22]=a2+q.y3;f32[i+23]=a3+q.z3;i32[i+24]=(c3q&-16711936)|((c3q&16711680)>>>16)|((c3q&255)<<16);i32[i+25]=q.u3;i32[i+26]=q.v3;i32[i+27]=l3;return null;}}return fn(a0,a1,a2,a3,a4,a5,p);};wpbq.__mwJit=1;return wpbq;}if(kl===59&&c0===110&&cn==="net/minecraft/client/renderer/block/BlockModelLighter$Cache"){var bmlf=__mwGetFieldMap(K),bmlmd=aT(8+M|0);if(bmlf.enabled){var fEn=bmlf.enabled;if((mn==="enable"||mn==="disable")&&bmlmd==="()V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmld=function(a0,p){if(a0!==null){var g=((a0.__mwGen|0)+1)|0;a0.__mwGen=g===0?1:g;}return fn(a0,p);};wmld.__mwJit=1;return wmld;}if(mn==="getShadeBrightness"&&bmlmd==="(Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/client/renderer/block/BlockAndTintGetter;Lnet/minecraft/core/BlockPos;)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmsb=function(a0,a1,a2,a3,p){if(a0!==null&&(a0[fEn]|0)!==0&&a3!==null){var bpf=__mwGetBpF(a3);if(bpf!==null){var x=a3[bpf.x]|0,y=a3[bpf.y]|0,z=a3[bpf.z]|0,h=((Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))>>>0)&255;var gx=a0.__mwSbX;if(gx===undefined){gx=a0.__mwSbX=new Int32Array(256);a0.__mwSbY=new Int32Array(256);a0.__mwSbZ=new Int32Array(256);a0.__mwSbG=new Int32Array(256);a0.__mwSbV=new Float32Array(256);}if(a0.__mwSbLvl!==a2){a0.__mwSbLvl=a2;a0.__mwSbG.fill(0);}var gy=a0.__mwSbY,gz=a0.__mwSbZ,gg=a0.__mwSbG,gv=a0.__mwSbV,gen=(a0.__mwGen|0)||1;if(gg[h]===gen&&gx[h]===x&&gy[h]===y&&gz[h]===z)return +gv[h];var rs=fn(a0,a1,a2,a3,p);if(typeof rs==="number"&&rs===rs&&(a0[fEn]|0)!==0){gx[h]=x;gy[h]=y;gz[h]=z;gv[h]=rs;gg[h]=gen;}return rs;}}return fn(a0,a1,a2,a3,p);};wmsb.__mwJit=1;return wmsb;}if(mn==="lambda$new$2"&&bmlmd==="(Lnet/minecraft/world/level/BlockAndLightGetter;Lnet/minecraft/core/BlockPos;)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmlc=function(a0,a1,a2,p){if(a0!==null&&a2!==null){var bpf=__mwGetBpF(a2);if(bpf!==null){var x=a2[bpf.x]|0,y=a2[bpf.y]|0,z=a2[bpf.z]|0,h=((Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))>>>0)&255;var lx=a0.__mwLcX;if(lx===undefined){lx=a0.__mwLcX=new Int32Array(256);a0.__mwLcY=new Int32Array(256);a0.__mwLcZ=new Int32Array(256);a0.__mwLcG=new Int32Array(256);a0.__mwLcV=new Int32Array(256);}if(a0.__mwLcLvl!==a1){a0.__mwLcLvl=a1;a0.__mwLcGen=((a0.__mwLcGen|0)+1)|0;}var gen=(Math.imul((a0.__mwGen|0)||1,131)+(a0.__mwLcGen|0))|1;var ly=a0.__mwLcY,lz=a0.__mwLcZ,lg=a0.__mwLcG,lv=a0.__mwLcV;if(lg[h]===gen&&lx[h]===x&&ly[h]===y&&lz[h]===z)return lv[h]|0;var rc=fn(a0,a1,a2,p);if(typeof rc==="number"){lx[h]=x;ly[h]=y;lz[h]=z;lv[h]=rc|0;lg[h]=gen;return rc|0;}return rc;}}return fn(a0,a1,a2,p);};wmlc.__mwJit=1;return wmlc;}}}if(kl===47&&c0===110&&cn==="net/minecraft/client/renderer/chunk/SectionCopy"&&mn==="getBlockState"&&aT(8+M|0)==="(Lnet/minecraft/core/BlockPos;)Lnet/minecraft/world/level/block/state/BlockState;"){var scf=__mwGetFieldMap(K);if(scf.section){var fScS=scf.section,fScD=scf.debug||null;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wscb=function(a0,a1,p){if(a0!==null&&a1!==null&&(fScD===null||(a0[fScD]|0)===0)){var su=a0.__mwSingle;if(su!==undefined)return su;var sec=a0[fScS];if(sec===null||sec===undefined){var r0=fn(a0,a1,p);if(r0!==null&&!(r0 instanceof Promise))a0.__mwSingle=r0;return r0;}var bpf=__mwGetBpF(a1);if(bpf!==null){var x=a1[bpf.x]|0,y=a1[bpf.y]|0,z=a1[bpf.z]|0,idx=((y&15)<<8)|((z&15)<<4)|(x&15);var flat=a0.__mwFlat;if(flat!==undefined){var fv=flat[idx];if(fv!==undefined)return fv;}if(__mwSecCopyF===null&&sec.vt){var scc=sec.vt.C|0;if(scc!==0){var scmf=__mwGetFieldMap(scc);if(scmf.data&&scmf.strategy)__mwSecCopyF={d:scmf.data,s:scmf.strategy};}}if(__mwSecCopyF!==null){var ok=a0.__mwSecOk;if(ok===undefined){var strat=sec[__mwSecCopyF.s],fbpa="";if(strat&&strat.vt){var sc2=strat.vt.C|0;if(sc2!==0){fbpa=__mwPCStrats.get(sc2);if(fbpa===undefined){fbpa=__mwGetFieldMap(sc2).bitsPerAxis||"";__mwPCStrats.set(sc2,fbpa);}}}ok=(fbpa!==""&&(strat[fbpa]|0)===4)?1:0;a0.__mwSecOk=ok;}if(ok===1){var dat=sec[__mwSecCopyF.d],res=__mwResolvePCData(dat,idx);if(res!==undefined){if(dat.__mwFast&&dat.__mwFast.pk===1){a0.__mwSingle=res;}else{(flat||(a0.__mwFlat=new Array(4096)))[idx]=res;}return res;}}}}}return fn(a0,a1,p);};wscb.__mwJit=1;return wscb;}}if(kl===53&&c0===110&&cn==="net/minecraft/world/level/levelgen/LegacyRandomSource"){var lrf=__mwGetFieldMap(K),lrmd=aT(8+M|0);if(lrf.seed&&lrf.gaussianSource){var fLrS=lrf.seed,fLrG=lrf.gaussianSource,fLrVal=null,fLrHasG=null;if(mn==="setSeed"&&lrmd==="(J)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlrs=function(a0,a1,a2,p){if(a0!==null&&typeof a2==="bigint"){var sObj=a0[fLrS];if(sObj!==null&&sObj!==undefined){if(fLrVal===null&&sObj.vt){fLrVal=__mwGetFieldMap(sObj.vt.C|0).value||null;}if(fLrVal!==null){var gObj=a0[fLrG];if(gObj!==null&&gObj!==undefined){if(fLrHasG===null&&gObj.vt){fLrHasG=__mwGetFieldMap(gObj.vt.C|0).haveNextNextGaussian||null;}if(fLrHasG===null)return fn(a0,a1,a2,p);gObj[fLrHasG]=0;}sObj[fLrVal]=(a2^25214903917n)&281474976710655n;return null;}}}return fn(a0,a1,a2,p);};wlrs.__mwJit=1;return wlrs;}if(mn==="next"&&lrmd==="(I)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlrn=function(a0,a1,p){var bits=a1|0;if(a0!==null&&bits>0&&bits<=32){var sObj=a0[fLrS];if(sObj!==null&&sObj!==undefined){if(fLrVal===null&&sObj.vt){fLrVal=__mwGetFieldMap(sObj.vt.C|0).value||null;}if(fLrVal!==null){var cur=sObj[fLrVal];if(cur!==__mwRngSentinel){if(typeof cur!=="bigint")return fn(a0,a1,p);a0.__mwLo=Number(cur&0xffffffn);a0.__mwHi=Number((cur>>24n)&0xffffffn);sObj[fLrVal]=__mwRngSentinel;}return __mwSplitLcgStep(a0,bits);}}}return fn(a0,a1,p);};wlrn.__mwJit=1;return wlrn;}}}if(kl===61&&c0===110&&cn==="net/minecraft/world/level/levelgen/SingleThreadedRandomSource"){var stf=__mwGetFieldMap(K),stmd=aT(8+M|0);if(stf.seed&&stf.gaussianSource){var fStS=stf.seed,fStG=stf.gaussianSource,fStHasG=null;if(mn==="setSeed"&&stmd==="(J)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wsts=function(a0,a1,a2,p){if(a0!==null&&typeof a2==="bigint"){var gObj=a0[fStG];if(gObj!==null&&gObj!==undefined){if(fStHasG===null&&gObj.vt){fStHasG=__mwGetFieldMap(gObj.vt.C|0).haveNextNextGaussian||null;}if(fStHasG===null)return fn(a0,a1,a2,p);gObj[fStHasG]=0;}a0[fStS]=(a2^25214903917n)&281474976710655n;return null;}return fn(a0,a1,a2,p);};wsts.__mwJit=1;return wsts;}if(mn==="next"&&stmd==="(I)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wstn=function(a0,a1,p){var bits=a1|0;if(a0!==null&&bits>0&&bits<=32){var cur=a0[fStS];if(cur!==__mwRngSentinel){if(typeof cur!=="bigint")return fn(a0,a1,p);a0.__mwLo=Number(cur&0xffffffn);a0.__mwHi=Number((cur>>24n)&0xffffffn);a0[fStS]=__mwRngSentinel;}return __mwSplitLcgStep(a0,bits);};return fn(a0,a1,p);};wstn.__mwJit=1;return wstn;}}}if(kl===37&&c0===110&&cn==="net/minecraft/client/FramerateLimiter"&&mn==="limitDisplayFPS"&&aT(8+M|0)==="(I)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wfl=function(a0,p){if((a0|0)>=60)return null;return fn(a0,p);};wfl.__mwJit=1;return wfl;}if(kl===24&&c0===110&&cn==="net/minecraft/util/Crypt"&&mn==="getCipher"&&aT(8+M|0)==="(ILjava/security/Key;)Ljavax/crypto/Cipher;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcg=function(a0,a1,p){var c=fn(a0,a1,p);if(c&&!(c instanceof Promise)&&typeof self.__mwCreateAes128Cfb8==="function"&&((a0|0)===1||(a0|0)===2)&&a1&&a1.vt){var kf=__mwGetFieldMap(a1.vt.C|0).key;if(kf){var kb=a1[kf];if(kb&&kb.length===16)c.__mwAes=self.__mwCreateAes128Cfb8(kb,(a0|0)===1);}}return c;};wcg.__mwJit=1;return wcg;}if(kl===43&&c0===110&&cn==="net/minecraft/util/crypto/StreamCryptoUtils"&&mn==="getCipher"&&aT(8+M|0)==="(ILjava/security/Key;Ljavax/crypto/spec/IvParameterSpec;)Ljavax/crypto/Cipher;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wscg=function(a0,a1,a2,p){var c=fn(a0,a1,a2,p);if(c&&!(c instanceof Promise)&&typeof self.__mwCreateAes128Cfb8==="function"&&((a0|0)===1||(a0|0)===2)&&a1&&a1.vt&&a2&&a2.vt){var kf=__mwGetFieldMap(a1.vt.C|0).key,ivf=__mwGetFieldMap(a2.vt.C|0).iv;if(kf&&ivf){var kb=a1[kf],ivb=a2[ivf];if(kb&&kb.length===16&&ivb&&ivb.length===16)c.__mwAes=self.__mwCreateAes128Cfb8(kb,(a0|0)===1,ivb);}}return c;};wscg.__mwJit=1;return wscg;}if(kl===19&&c0===106&&cn==="javax/crypto/Cipher"){var jcmd=aT(8+M|0);if(mn==="update"&&jcmd==="([BII[BI)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcu5=function(a0,a1,a2,a3,a4,a5,p){var aes=a0?a0.__mwAes:null;if(aes&&a1&&a4){var io=a2|0,ln=a3|0,oo=a5|0;if(io>=0&&ln>=0&&io+ln<=a1.length&&oo>=0&&oo+ln<=a4.length)return aes.update(a1,io,ln,a4,oo)|0;}return fn(a0,a1,a2,a3,a4,a5,p);};wcu5.__mwJit=1;return wcu5;}if(mn==="update"&&jcmd==="([BII[B)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcu4=function(a0,a1,a2,a3,a4,p){var aes=a0?a0.__mwAes:null;if(aes&&a1&&a4){var io=a2|0,ln=a3|0;if(io>=0&&ln>=0&&io+ln<=a1.length&&ln<=a4.length)return aes.update(a1,io,ln,a4,0)|0;}return fn(a0,a1,a2,a3,a4,p);};wcu4.__mwJit=1;return wcu4;}if(mn==="getOutputSize"&&jcmd==="(I)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcos=function(a0,a1,p){if(a0&&a0.__mwAes&&(a1|0)>=0)return a1|0;return fn(a0,a1,p);};wcos.__mwJit=1;return wcos;}if(mn==="init"){var wci=function(){if(arguments[0]&&arguments[0].__mwAes)arguments[0].__mwAes=null;return fn.apply(this,arguments);};wci.__mwJit=1;return wci;}}if(kl===43&&c0===110&&cn==="net/minecraft/world/level/chunk/ChunkAccess"){var cmd=aT(8+M|0);if(mn==="getMinY"&&cmd==="()I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcy=function(a0,p){if(a0!==null&&a0!==undefined){var v=a0.__mwMinY;if(v!==undefined)return v|0;var r=fn(a0,p);if(typeof r==="number"){v=r|0;a0.__mwMinY=v;return v;}return r;}return fn(a0,p);};wcy.__mwJit=1;return wcy;}if(mn==="getHeight"&&cmd==="()I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wch=function(a0,p){if(a0!==null&&a0!==undefined){var v=a0.__mwHeight;if(v!==undefined)return v|0;var r=fn(a0,p);if(typeof r==="number"){v=r|0;a0.__mwHeight=v;return v;}return r;}return fn(a0,p);};wch.__mwJit=1;return wch;}}if(kl===51&&c0===110&&cn==="net/minecraft/client/gui/screens/LevelLoadingScreen"&&(mn==="tick"||mn==="extractRenderState")){var wlls=function(){var _t=+Date.now();T.__mwLevelLoadingAt=_t;self.__mwLevelLoadingAt=_t;T.__mwWorldLoading=1;self.__mwIsWorldLoading=true;return fn.apply(this,arguments);};wlls.__mwJit=1;return wlls;}if(kl===26&&c0===110&&cn==="net/minecraft/SystemReport"&&mn==="printMemoryUsage"&&aT(8+M|0)==="(Ljava/lang/management/MemoryUsage;)Ljava/lang/String;"){var wpmu=function(a0,p){if(a0===null||a0===undefined)return null;return fn(a0,p);};wpmu.__mwJit=1;return wpmu;}if(cn==="net/minecraft/world/level/levelgen/Aquifer$NoiseBasedAquifer"&&mn==="computeSubstance"){return __mwMakePreemptWrapper(M|0,fn,63);}if(cn==="net/minecraft/client/renderer/block/FluidRenderer"&&mn==="tesselate"){return __mwMakePreemptWrapper(M|0,fn,15);}return __mwLookupExtraIntrinsic(K,M,cn,c0,mn,fn);}' + CHEERPJ_EXTRA_INTRINSICS_DISPATCH + 'function Be(H,K,M){var p=null,R=0,y=0,z=0,B=null,a=null,n=0,h=0,c=0,E=0,f=null,l=null,j=null,v=null,t=null,r=null;p=ay();a=-16+p|0;P(a);R=HEAP8[29+M>>0]|0;y=HEAP8[28+M>>0]|0;if((y&12)===0&&(R&255)>=1){var _kl=HEAP32[4+K>>2]|0,_kp=HEAP32[8+K>>2]|0,_c0=HEAP8[_kp]&255;if((_kl>=14&&_kl<=24&&_c0===106)||((_kl===22||_kl===27||_kl===29||_kl===34)&&_c0===110)||(_kl===13&&_c0===111)){var _ifn=__mwLookupMathIntrinsic(_kp,_kl,M,R&255);if(_ifn!==null){_ifn.__mwJit=1;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;lH(M|0,H,_ifn);P(p);return _ifn;}}}';
const CHEERPJ_BE_EVAL_RET_TARGET =
  'a=fa(j);if(a!==null){lH(M|0,H,a);P(p);return a;}a=ay();P(a|0);c3(1059052|0);P(a);i8(M|0);P(p);return null;';
const CHEERPJ_BE_EVAL_RET_PATCHED =
  'a=fa(j);if(a!==null){a=__mwMaybeWrapBgPreempt(K,M,a);a.__mwJit=1;self.__mwJitCompiledCount=(self.__mwJitCompiledCount||0)+1;lH(M|0,H,a);P(p);return a;}if(typeof __mwSkipWholeJitMethods!=="undefined")__mwSkipWholeJitMethods.add(M|0);if(typeof __mwProfRecSkip==="function")__mwProfRecSkip(3,M|0,null);a=ay();P(a|0);c3(1059052|0);P(a);i8(M|0);P(p);return null;';

const CHEERPJ_APO_HEAD_TARGET = 'function apo(){';
const CHEERPJ_APO_HEAD_PATCHED =
  'self.__mwMarkRenderThread=function(){if(typeof Q!=="undefined"&&Q!==null&&typeof T!=="undefined"&&T!==null){T.__mwRenderTid=Q.i3|0;T.__mwRenderThread=Q;}};self.__mwSetWantRender=function(v){if(typeof T!=="undefined"&&T!==null){var now=+Date.now();if(v){T.__mwWantRender=1;T.__mwRenderDueAt=now;}else{T.__mwWantRender=0;T.__mwLastRenderEnd=now;}}};self.__mwSetInWorld=function(v){if(typeof T!=="undefined"&&T!==null){T.__mwInWorld=v?1:0;}};self.__mwSetWorldLoading=function(v){if(typeof T!=="undefined"&&T!==null){T.__mwWorldLoading=v?1:0;}};function apo(){';
const CHEERPJ_APO_PRIO_TARGET = 'p=+f.d17;';
const CHEERPJ_APO_PRIO_PATCHED =
  'var _mwR0=T.__mwRenderThread,_mwR0St=(_mwR0!==undefined&&_mwR0!==null)?(_mwR0.i27&255):-1,_mwFrameDue=(T.__mwWorldLoading!==1&&T.__mwWantRender===1&&(_mwR0St===0||(_mwR0St===4&&+_mwR0.d18<=n))&&(n-+(T.__mwLastRenderEnd||0)>=5));p=+f.d17-(((T.__mwRenderTid|0)!==0&&(f.i3|0)===(T.__mwRenderTid|0)&&_mwFrameDue)?200:(((T.__mwServerTid|0)!==0&&(f.i3|0)===(T.__mwServerTid|0))?(_mwFrameDue?100:150):0));';
const CHEERPJ_APO_WAKEUP_TARGET = 'Q=null;n=+Date.now();l=a.i27|0;if((l&255)!==0){';
const CHEERPJ_APO_WAKEUP_PATCHED =
  'Q=null;n=+Date.now();l=a.i27|0;var _mwR=T.__mwRenderThread,_mwS=T.__mwServerThread,_mwRSt=(_mwR!==undefined&&_mwR!==null)?(_mwR.i27&255):-1,_mwFrameDue=(T.__mwWorldLoading!==1&&T.__mwWantRender===1&&(_mwRSt===0||(_mwRSt===4&&+_mwR.d18<=n))&&(n-+(T.__mwLastRenderEnd||0)>=5)),_mwSSt=(_mwS!==undefined&&_mwS!==null)?(_mwS.i27&255):-1,_mwSRun=(_mwSSt===0||(_mwSSt===4&&+_mwS.d18<=n));if((l&255)!==0||(_mwFrameDue&&a!==_mwR)||(!_mwFrameDue&&_mwSRun&&a!==_mwS&&a!==_mwR)){';

const CHEERPJ_APO_RAF_TARGET = 'if((l&8650752|0)===0){c=pF;+requestAnimationFrame(c);';
const CHEERPJ_APO_RAF_PATCHED =
  'if((l&8650752|0)===0){c=pF;if(T.a51!==null){+requestAnimationFrame(c);}else{setTimeout(c,0);}';

const CHEERPJ_WEAKREF_CLEAR_TARGET = 'h=c.a34.indexOf(a);c=c.a34;c[0+h|0]=null;';
const CHEERPJ_WEAKREF_CLEAR_PATCHED =
  'c=c.a34;h=a.__mwRefIdx;if(h===undefined||c[h]!==a)h=c.indexOf(a);if(h>=0){c[0+h|0]=null;(c.__mwFree||(c.__mwFree=[])).push(h);}a.__mwRefIdx=-1;';
const CHEERPJ_WEAKREF_ALE_REM_TARGET = 'c=f.a34.indexOf(j);a=f.a34;a[0+c|0]=null;';
const CHEERPJ_WEAKREF_ALE_REM_PATCHED =
  'a=f.a34;c=j.__mwRefIdx;if(c===undefined||a[c]!==j)c=a.indexOf(j);if(c>=0){a[0+c|0]=null;(a.__mwFree||(a.__mwFree=[])).push(c);}j.__mwRefIdx=-1;';
const CHEERPJ_WEAKREF_ALE_INS_TARGET = 'c=f.a34.indexOf(null);if((c|0)<0)c=f.a34.length;a=f.a34;a[0+c|0]=j;';
const CHEERPJ_WEAKREF_ALE_INS_PATCHED =
  'a=f.a34;var _fr=a.__mwFree;c=(_fr!==undefined&&_fr.length>0)?_fr.pop():a.length;a[0+c|0]=j;j.__mwRefIdx=c;';
const CHEERPJ_WEAKREF_AWW_REM_TARGET = 'f=a.a34.indexOf(h);c=a.a34;c[0+f|0]=null;';
const CHEERPJ_WEAKREF_AWW_REM_PATCHED =
  'c=a.a34;f=h.__mwRefIdx;if(f===undefined||c[f]!==h)f=c.indexOf(h);if(f>=0){c[0+f|0]=null;(c.__mwFree||(c.__mwFree=[])).push(f);}h.__mwRefIdx=-1;';

const CHEERPJ_YD_JS_TARGET =
  '}else{p=E;y=+Number(K);if(p!==null){if((~~ +p.BYTES_PER_ELEMENT|0)!==1){t=p.buffer;p=new Uint8Array(t);}}else{p=r.a12;}t=M;z=+Number(U);if(t!==null){if((~~ +t.BYTES_PER_ELEMENT|0)!==1){v=t.buffer;t=new Uint8Array(v);}}else{t=r.a12;}c=~~z;f=~~y;a=~~ +Number(aa);if(c>>>0>f>>>0){if((a|0)!==0){if((a|0)===1){j=-1;}else{j=a& -2;l=0;while(1){h=(l^ -1)+a|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=( -2-l|0)+a|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=l+2|0;if((h|0)!==(j|0)){l=h;continue;}break;}if((a&1|0)===0)break a;j= -3-l|0;}a=j+a|0;t[0+(a+c|0)|0]=p[0+(a+f|0)|0]|0;}}else if((a|0)!==0){if(a>>>0<4){j=0;}else{j=a& -4;l=0;while(1){t[0+(l+c|0)|0]=p[0+(l+f|0)|0]|0;h=l+1|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=l+2|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=l+3|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;l=l+4|0;if((l|0)!==(j|0))continue;break;}}a&=3;if((a|0)!==0){l=0;while(1){t[0+(j+c|0)|0]=p[0+(j+f|0)|0]|0;l=l+1|0;if((l|0)!==(a|0)){j=j+1|0;continue;}break;}}}}}';
const CHEERPJ_YD_JS_PATCHED =
  '}else{p=E;y=+Number(K);if(p===null){p=r.a12;}else if((p.BYTES_PER_ELEMENT|0)!==1){p=p.__mwBufU8B===p.buffer?p.__mwBufU8:(p.__mwBufU8B=p.buffer,p.__mwBufU8=new Uint8Array(p.buffer));}t=M;z=+Number(U);if(t===null){t=r.a12;}else if((t.BYTES_PER_ELEMENT|0)!==1){t=t.__mwBufU8B===t.buffer?t.__mwBufU8:(t.__mwBufU8B=t.buffer,t.__mwBufU8=new Uint8Array(t.buffer));}c=(~~z)>>>0;f=(~~y)>>>0;a=(~~ +Number(aa))>>>0;if(a!==0){if(a<16){if(c>f){for(var _yi=a-1;_yi>=0;_yi--)t[c+_yi]=p[f+_yi]|0;}else{for(var _yi=0;_yi<a;_yi++)t[c+_yi]=p[f+_yi]|0;}}else if(p===t){t.copyWithin(c,f,f+a);}else if(p.buffer===t.buffer){var _yu=t.__mwBufU8B===t.buffer?t.__mwBufU8:(t.__mwBufU8B=t.buffer,t.__mwBufU8=new Uint8Array(t.buffer));_yu.copyWithin(c+t.byteOffset,f+p.byteOffset,f+p.byteOffset+a);}else if(p.constructor===t.constructor){t.set(p.subarray(f,f+a),c);}else{var _yp=p instanceof Uint8Array?p:(p.__mwViewU8B===p.buffer?p.__mwViewU8:(p.__mwViewU8B=p.buffer,p.__mwViewU8=new Uint8Array(p.buffer,p.byteOffset,p.byteLength)));var _yt=t instanceof Uint8Array?t:(t.__mwViewU8B===t.buffer?t.__mwViewU8:(t.__mwViewU8B=t.buffer,t.__mwViewU8=new Uint8Array(t.buffer,t.byteOffset,t.byteLength)));_yt.set(_yp.subarray(f,f+a),c);}}}}';

const CHEERPJ_AGV_TYPED_TARGET =
  [
    'Int8Array',
    'Uint16Array',
    'Int32Array',
    'Float32Array',
    'Float64Array',
    'Uint8Array',
    'Int16Array',
    'BigInt64Array',
  ]
    .map(
      (ta) =>
        `}else if(((p instanceof ${ta}|0)&1)!==0){if((j|0)>(n|0)){if((h|0)!==0){if((h|0)===1){f=-1;}else{f=h& -2;c=0;while(1){a=(c^ -1)+h|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=( -2-c|0)+h|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=c+2|0;if((a|0)!==(f|0)){c=a;continue;}break;}if((h&1|0)===0)break a;f= -3-c|0;}f=f+h|0;l[0+(f+j|0)|0]=p[0+(f+n|0)|0];}}else if((h|0)!==0){if(h>>>0<4){f=0;}else{f=h& -4;c=0;while(1){l[0+(c+j|0)|0]=p[0+(c+n|0)|0];a=c+1|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=c+2|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=c+3|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];c=c+4|0;if((c|0)!==(f|0))continue;break;}}c=h&3;if((c|0)!==0){a=0;while(1){l[0+(f+j|0)|0]=p[0+(f+n|0)|0];a=a+1|0;if((a|0)!==(c|0)){f=f+1|0;continue;}break;}}}`,
    )
    .join('') + '}else debugger;}';
const CHEERPJ_AGV_TYPED_PATCHED =
  '}else if(p!==null&&typeof p==="object"&&p.BYTES_PER_ELEMENT!==undefined){n|=0;j|=0;h|=0;if(h>0){if(p===l){p.copyWithin(j,n,n+h);}else if(h>=8&&p.buffer!==l.buffer&&p.constructor===l.constructor){l.set(p.subarray(n,n+h),j);}else if(j>n){for(var _ai=h-1;_ai>=0;_ai--)l[j+_ai]=p[n+_ai];}else{for(var _ai=0;_ai<h;_ai++)l[j+_ai]=p[n+_ai];}}}else debugger;}';

const CHEERPJ_RT_GUARD_TARGET =
  'function rt(j,h){var n=null,l=null,f=0,a=null,c=null;n=Q;if(n.a4.a1===h){f=h.f;if((HEAP8[28+f>>0]&64)!==0){';
const CHEERPJ_RT_GUARD_PATCHED =
  'function rt(j,h){var n=null,l=null,f=0,a=null,c=null;n=Q;if(n.a4.a1===h){f=h.f;if((f>>>0)>=34&&(HEAP8[28+f>>0]&64)!==0){';

const CHEERPJ_TY_CACHE_TARGET =
  'function ty(j,h,f,c){var a=null;j.a0=h;j.a1=f;j.a2=c;j.a3=null;j.a4=null;j.i5=0;a="(function(l,c,o){return function CJ3Class(){var args=[].splice.call(arguments,0);return new Promise(function(f,r){l.callMethod(f,r,c,new o(),null,args);})}})";j.a3=fa(a);a="(function(l,c,o,n){return function(){return l.lazyMethod(c,o,n,[].splice.call(arguments,0));}});";j.a4=fa(a);';
const CHEERPJ_TY_CACHE_PATCHED =
  'var __mwTyA3=null,__mwTyA4=null;' +
  'function __mwBuildDirectNative(c,j){' +
  'if(c.__mwSyncDirect!==1||(HEAP8[28+j>>0]&12)!==0)return null;' +
  'var _d=aT(8+j|0),_ci=_d.indexOf(")");' +
  'if(_d.charCodeAt(0)!==40||_ci<=0)return null;' +
  'var _ps=_d.slice(1,_ci),_rs=_d.slice(_ci+1),_sl=0,_pa=[],_ca=[];' +
  'for(var _i=0;_i<_ps.length;){' +
  'var _ch=_ps.charCodeAt(_i);' +
  'if(_ch===91){_i++;var _el=_ps.charCodeAt(_i);if(_el===66||_el===67||_el===68||_el===70||_el===73||_el===74||_el===83||_el===90){_pa.push("a"+_sl);_ca.push("a"+_sl);_sl++;_i++;}else return null;}' +
  'else if(_ch===68||_ch===74){_pa.push("a"+_sl,"a"+(_sl+1));_ca.push("a"+(_sl+1));_sl+=2;_i++;}' +
  'else if(_ch===90){_pa.push("a"+_sl);_ca.push("!!a"+_sl);_sl++;_i++;}' +
  'else if(_ch===66||_ch===67||_ch===70||_ch===73||_ch===83){_pa.push("a"+_sl);_ca.push("a"+_sl);_sl++;_i++;}' +
  'else return null;}' +
  '_pa.push("p");' +
  'var _args=_ca.length?", "+_ca.join(","):"",_call="u(null"+_args+")",_body=null;' +
  'if(_rs==="V")_body=_call+";";' +
  'else if(_rs==="I")_body="return "+_call+"|0;";' +
  'else if(_rs==="Z")_body="return "+_call+"?1:0;";' +
  'else if(_rs==="F")_body="return Math.fround("+_call+");";' +
  'else if(_rs==="D")_body="return +"+_call+";";' +
  'else if(_rs==="J")_body="var _r="+_call+";return typeof _r===\'bigint\'?_r:BigInt(Math.floor(_r));";' +
  'else if(_rs==="B")_body="return ("+_call+"<<24)>>24;";' +
  'else if(_rs==="S")_body="return ("+_call+"<<16)>>16;";' +
  'else if(_rs==="C")_body="return "+_call+"&65535;";' +
  'else return null;' +
  'var _fn=new Function("u","return function("+_pa.join(",")+"){"+_body+"}")(c);' +
  '_fn.__mwJit=1;self.__mwDirectNatives=(self.__mwDirectNatives||0)+1;return _fn;}' +
  'function ty(j,h,f,c){var a=null;j.a0=h;j.a1=f;j.a2=c;j.i5=0;if(__mwTyA3===null){__mwTyA3=fa("(function(l,c,o){return function CJ3Class(){var args=[].splice.call(arguments,0);return new Promise(function(f,r){l.callMethod(f,r,c,new o(),null,args);})}})");__mwTyA4=fa("(function(l,c,o,n){return function(){return l.lazyMethod(c,o,n,[].splice.call(arguments,0));}});");}j.a3=__mwTyA3;j.a4=__mwTyA4;';
const CHEERPJ_APR_DIRECT_TARGET =
  'c=T.a27;if(c!==null){c=c[v];if(c!==undefined){f=yp(j);a="u";f=new Function(a,"cl",f);l=HEAP32[192+l>>2]|0;if((l|0)!==0){a=t.a3;a=a[0+l|0];}else{a=null;}f=f(c,a);lH(j,t,f);P(B);return f;}}';
const CHEERPJ_APR_DIRECT_PATCHED =
  'c=T.a27;if(c!==null){c=c[v];if(c!==undefined){f=__mwBuildDirectNative(c,j);if(f===null){f=yp(j);a="u";f=new Function(a,"cl",f);l=HEAP32[192+l>>2]|0;if((l|0)!==0){a=t.a3;a=a[0+l|0];}else{a=null;}f=f(c,a);}lH(j,t,f);P(B);return f;}}';
const CHEERPJ_AP7_DIRECT_TARGET =
  'K=T.a27;if(K===null)break b;j=K[r];if(j===undefined){j=r;break b;}c=yp(a);K="u";c=new Function(K,"cl",c)(j,U);j=r;';
const CHEERPJ_AP7_DIRECT_PATCHED =
  'K=T.a27;if(K===null)break b;j=K[r];if(j===undefined){j=r;break b;}c=__mwBuildDirectNative(j,a);if(c===null){c=yp(a);K="u";c=new Function(K,"cl",c)(j,U);}j=r;';

const CHEERPJ_CHEERPOS_URL_TARGET = 'p="/cheerpOS.js";t=(ce+p);H.src=t;';
const CHEERPJ_CHEERPOS_URL_PATCHED = 'p="/cheerpOS.js";t=globalThis.__mwCheerpOSUrl||(ce+p);H.src=t;';

const CHEERPJ_CF_DECL_TARGET = 'function CF(';
const CHEERPJ_AP7_CF_TARGET =
  "c=CF(T,(HEAP8[29+a>>0]&255)+(((h&12)===0?1:0)^1?1:0)|0,(h&96)!==0?1:0)((a|0));r=M;}";
const CHEERPJ_AP7_CF_PATCHED =
  "c=CF(T,(HEAP8[29+a>>0]&255)+(((h&12)===0?1:0)^1?1:0)|0,(h&96)!==0?1:0)((a|0));c=__mwMaybePatchUnsafeSubword(bV,a,c);r=M;}";
const CHEERPJ_UNSAFE_SUBWORD_HELPER =
  'function __mwCasObjByte(orig,_u,o,_hi,off,exp,nv,p){' +
  'if((T.i0&134217728|0)!==0)return orig(_u,o,_hi,off,exp,nv,p);' +
  'var e=(exp<<24)>>24,x=(nv<<24)>>24,bi=~~(+Number(off));' +
  'if(o===null){var dv=Q.a2.a18,cur=dv.getInt8(bi>>>0)|0;if(cur===e)dv.setInt8(bi>>>0,x);return cur;}' +
  'var oe=o.E|0;' +
  'if(oe===0){var k="n"+bi,cur=((o[k]|0)<<24)>>24;if(cur===e)o[k]=x;return cur;}' +
  'if((oe>>>0)<128){' +
  'if((o.BYTES_PER_ELEMENT|0)===1){var cur=((o[bi]|0)<<24)>>24;if(cur===e)o[bi]=x;return cur;}' +
  'var ab=o.buffer,i8=ab.__mwI8||(ab.__mwI8=new Int8Array(ab)),idx=(o.byteOffset||0)+bi,cur=i8[idx]|0;' +
  'if(cur===e)i8[idx]=x;return cur;}' +
  'return orig(_u,o,_hi,off,exp,nv,p);}' +
  'function __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,unsigned,retBool){' +
  'if((T.i0&134217728|0)!==0)return orig(_u,o,_hi,off,exp,nv,p);' +
  'var e=unsigned?(exp&65535):((exp<<16)>>16),x=unsigned?(nv&65535):((nv<<16)>>16),bi=~~(+Number(off)),cur=0;' +
  'if(o===null){var dv=Q.a2.a18;cur=unsigned?(dv.getUint16(bi>>>0,!!1)&65535):(dv.getInt16(bi>>>0,!!1)|0);if(cur===e){if(unsigned)dv.setUint16(bi>>>0,x,!!1);else dv.setInt16(bi>>>0,x,!!1);}return retBool?(cur===e?1:0):cur;}' +
  'var oe=o.E|0;' +
  'if(oe===0){var k="n"+bi,raw=o[k]|0;cur=unsigned?(raw&65535):((raw<<16)>>16);if(cur===e)o[k]=x;return retBool?(cur===e?1:0):cur;}' +
  'if((oe>>>0)<128){' +
  'if((o.BYTES_PER_ELEMENT|0)===2&&(bi&1)===0){var si=bi>>>1,raw2=o[si]|0;cur=unsigned?(raw2&65535):((raw2<<16)>>16);if(cur===e)o[si]=x;return retBool?(cur===e?1:0):cur;}' +
  'var ab=o.buffer,dv2=ab.__mwDv||(ab.__mwDv=new DataView(ab)),off2=(o.byteOffset||0)+bi;' +
  'cur=unsigned?(dv2.getUint16(off2,!!1)&65535):(dv2.getInt16(off2,!!1)|0);' +
  'if(cur===e){if(unsigned)dv2.setUint16(off2,x,!!1);else dv2.setInt16(off2,x,!!1);}' +
  'return retBool?(cur===e?1:0):cur;}' +
  'return orig(_u,o,_hi,off,exp,nv,p);}' +
  'function __mwMaybePatchUnsafeSubword(bV,a,orig){' +
  'var kl=HEAP32[4+bV>>2]|0;if(kl!==24)return orig;' +
  'var kp=HEAP32[8+bV>>2]|0;if((HEAP8[kp]&255)!==106||(HEAP8[kp+23]&255)!==101)return orig;' +
  'var cn="";for(var i=0;i<24;i++)cn+=String.fromCharCode(HEAP8[kp+i]|0);' +
  'if(cn!=="jdk/internal/misc/Unsafe")return orig;' +
  'var mn=aT(a|0),md=aT(8+a|0),w=null;' +
  'if(mn==="compareAndExchangeByte"&&md==="(Ljava/lang/Object;JBB)B"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjByte(orig,_u,o,_hi,off,exp,nv,p);};' +
  '}else if(mn==="compareAndExchangeShort"&&md==="(Ljava/lang/Object;JSS)S"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,false,false);};' +
  '}else if(mn==="compareAndExchangeChar"&&md==="(Ljava/lang/Object;JCC)C"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,true,false);};' +
  '}else if(mn==="compareAndSetChar"&&md==="(Ljava/lang/Object;JCC)Z"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,true,true);};' +
  '}else{return orig;}' +
  'w.__mwJit=1;self.__mwUnsafeSubwordPatched=(self.__mwUnsafeSubwordPatched||0)+1;return w;}';

const CHEERPJ_UNSAFE_EXPORTS_TARGET =
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeLong:Java_jdk_internal_misc_Unsafe_compareAndExchangeLong,';
const CHEERPJ_UNSAFE_EXPORTS_PATCHED =
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeLong:Java_jdk_internal_misc_Unsafe_compareAndExchangeLong,' +
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeInt:function(u,o,h,f,e,x){var c=aN6(u,o,h,f)|0;if(c===(e|0)){if(o!==null)k8(T,o,f,x|0);else Q.a2.a18.setInt32(~~(+Number(f))>>>0,x|0,!!1);}return c|0;},' +
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeObject:aNH,' +
  'Java_jdk_internal_misc_Unsafe_getCharVolatile:aN2,' +
  'Java_jdk_internal_misc_Unsafe_getShortVolatile:aLS,' +
  'Java_jdk_internal_misc_Unsafe_getFloatVolatile:aN3,' +
  'Java_jdk_internal_misc_Unsafe_putByteVolatile:aLO,' +
  'Java_jdk_internal_misc_Unsafe_putCharVolatile:aLr,' +
  'Java_jdk_internal_misc_Unsafe_putShortVolatile:aLq,' +
  'Java_sun_nio_ch_UnixDispatcher_init:function(){},' +
  'Java_sun_nio_ch_UnixDispatcher_close0:function(){},' +
  'Java_sun_nio_ch_UnixDispatcher_preClose0:function(){},';

const CHEERPJ_CALLSITE_AMV_TARGET = 'function aMV(c,a){}';
const CHEERPJ_CALLSITE_AMV_PATCHED =
  'var __mwCsTargetKey=null;' +
  'function __mwResolveCsTargetKey(s){' +
  'var v=s.vt?(s.vt.C|0):0;if(v===0)return null;' +
  'var sp=ay(),st=(-32+sp)|0;P(st);' +
  'var it=(16+st)|0,ed=(8+st)|0,found=null;' +
  'while(v!==0){' +
  'd4(it|0,(32+v)|0);dQ(ed|0,0);' +
  'var cur=HEAP32[it>>2]|0,stop=HEAP32[ed>>2]|0;' +
  'while(cur!==stop){' +
  'var fld=(8+cur)|0;' +
  'if(aT(fld|0)==="target"){found="f"+(HEAP16[(16+fld)>>1]&65535);}' +
  'gT(it)|0;cur=HEAP32[it>>2]|0;}' +
  'v=HEAP32[(132+v)>>2]|0;}' +
  'P(sp);if(found!==null)__mwCsTargetKey=found;return found;}' +
  'function aMV(c,a){' +
  'if(c===null||c===undefined||(T.i0&134217728|0)!==0)return;' +
  'var k=__mwCsTargetKey||__mwResolveCsTargetKey(c);' +
  'if(k!==null)c[k]=a;}';

const CHEERPJ_CALLSITE_EXPORTS_TARGET =
  'Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetNormal:Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetNormal,';
const CHEERPJ_CALLSITE_EXPORTS_PATCHED =
  'Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetNormal:Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetNormal,' +
  'Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetVolatile:aMV,' +
  'Java_java_lang_invoke_MethodHandleNatives_clearCallSiteContext:function(){},';

/**
 * Fix CheerpJ 5.0 ldc/ldc_w (sv) ignoring CONSTANT_MethodType (tag 16) and
 * CONSTANT_MethodHandle (tag 15). Java 25 MethodHandleProxies.asInterfaceInstance
 * (used by Fabric Loader for Class::method entrypoints such as fabric-networking-api-v1)
 * emits `ldc CONSTANT_MethodType` inside hidden proxy constructors; without this patch
 * CheerpJ leaves the operand stack slot null and throws NullPointerException in
 * MethodHandle.asType(null).
 */
const CHEERPJ_LDC_AV_TARGET = 'case 3:f=nm;break;';
const CHEERPJ_LDC_AV_PATCHED = 'case 3:f=nm;break;case 4:f=__mwCacheLdcCont;break;';
const CHEERPJ_LDC_SV_HEAD_TARGET = 'function sv(y,z,B,E,H,K,M,U){';
const CHEERPJ_LDC_SV_HEAD_PATCHED =
  'var __mwLdcMhTmp=new Map();' +
  'function __mwCacheLdcCont(c,a){' +
  'if(c.a!==null){__mwLdcMhTmp.set(c.a,a);return null;}' +
  'if((c.pc|0)!==0){var sp=ay(),tmp=-16+sp|0;P(tmp);var g=gw(a)|0;HEAP32[tmp>>2]=g;HEAP32[4+tmp>>2]=8;fK(c.pc|0,c.o|0,tmp)|0;P(sp);}' +
  'return null;}' +
  'function __mwResolveMethodType(B,E,R,U,stk,descPtr,contFrame){' +
  'var clsArrType=aB(R,1063208|0)|0;var ptypes=[];ptypes.E=clsArrType;' +
  'var descObj=56+stk|0;cQ(descObj,descPtr);' +
  'var it=32+stk|0;dE(it,descObj);var end=8+stk|0;dH(end,descObj);' +
  'var endPos=HEAP32[8+end>>2]|0;var tok=stk|0;var pos=HEAP32[8+it>>2]|0;var retCls=0;' +
  'while(1){' +
  'if((pos|0)===(endPos|0)){if((HEAP8[18+it>>0]&255)===(HEAP8[18+end>>0]&255)){' +
  'ptypes.__proto__=T.a43;var mtMethod=wI(R,U)|0;if((mtMethod|0)===0)return {s:1,v:null};' +
  'if((retCls|0)===0)return {s:0,v:null};' +
  'var retSlot=HEAP32[188+retCls>>2]|0;var retMirror=B.a3[0+retSlot|0];' +
  'var fnSlot=HEAP32[20+mtMethod>>2]|0;var fn=Q.a2.a3[0+fnSlot|0];' +
  'var resObj={r:null,e:null};try{resObj.r=fn(retMirror,ptypes,1,contFrame);}catch(e){resObj.e=e;}' +
  'if(resObj.e!==null){gt(resObj.e);return {s:1,v:null};}' +
  'return {s:0,v:resObj.r};}}' +
  'var tagCh=HEAP8[16+it>>0]|0;gc(tok,it);' +
  'var clsPtr=wO(B,E|0,tagCh,tok,U)|0;if((clsPtr|0)===0)return {s:1,v:null};' +
  'var isRet=HEAP8[17+it>>0]|0;' +
  'if((isRet&255)!==0){retCls=clsPtr;}else{var pSlot=HEAP32[188+clsPtr>>2]|0;ptypes.push(B.a3[0+pSlot|0]);}' +
  'if((pos|0)===(HEAP32[4+it>>2]|0)){HEAP8[18+it>>0]=1;continue;}' +
  'var base=HEAP32[it>>2]|0;var ch=HEAP8[base+pos|0]|0;var curK,curH;' +
  'a:while(1){curK=ch;curH=pos;while(1){' +
  'if((((curK<<24>>24)-59|0)^17)+1>>>0<2){' +
  'if((curK&255)===41){pos=curH+1|0;ch=HEAP8[base+pos|0]|0;isRet=1;continue a;}' +
  'HEAP8[17+it>>0]=isRet;HEAP32[12+it>>2]=pos;HEAP8[16+it>>0]=ch;' +
  'while(1){curH=curH+1|0;if((HEAP8[base+curH|0]&255)!==59)continue;break;}}' +
  'else{if((curK&255)===91){curH=curH+1|0;curK=HEAP8[base+curH|0]|0;continue;}' +
  'HEAP8[17+it>>0]=isRet;HEAP32[12+it>>2]=pos;HEAP8[16+it>>0]=ch;}break;}break;}' +
  'pos=curH+1|0;HEAP32[8+it>>2]=pos;}}' +
  'function __mwLdcResolve(y,z,B,E,K,M,U,cf,n,tag){' +
  'var sp=ay(),stk=-112+sp|0;P(stk);' +
  'U.pc=(M<<1)-1|0;U.o=z;' +
  'var R=B.a29|0;var descPtr=80+stk|0;var cpTmp=104+stk|0;' +
  'var cacheFrame={p:U,f:4,pc:E|0,a:null,o:K|0};' +
  'if(tag===16){' +
  'bq(descPtr,cf|0,(HEAP8[1+n>>0]<<8)|HEAP8[2+n>>0]);' +
  'var mtRes=__mwResolveMethodType(B,E|0,R,U,stk,descPtr,cacheFrame);' +
  'if(mtRes.s!==0){P(sp);return -65543|0;}' +
  'var g16=gw(mtRes.v)|0;HEAP32[cpTmp>>2]=g16;HEAP32[4+cpTmp>>2]=8;fK(E|0,K|0,cpTmp)|0;' +
  'y[0+z|0]=mtRes.v;P(sp);return 0|0;}' +
  'var refKind=HEAP8[1+n>>0]&255;var refIdx=(HEAP8[2+n>>0]<<8)|HEAP8[3+n>>0];' +
  'var cpTab=HEAP32[12+cf>>2]>>2|0;var rawBase=HEAP32[cf>>2]|0;' +
  'var refPtr=rawBase+(HEAP32[cpTab+(refIdx-1|0)|0]|0)|0;' +
  'var clsIdx=(HEAP8[1+refPtr>>0]<<8)|HEAP8[2+refPtr>>0];' +
  'var natIdx=(HEAP8[3+refPtr>>0]<<8)|HEAP8[4+refPtr>>0];' +
  'var clsEntry=rawBase+(HEAP32[cpTab+(clsIdx-1|0)|0]|0)|0;' +
  'var natEntry=rawBase+(HEAP32[cpTab+(natIdx-1|0)|0]|0)|0;' +
  'var ownerPtr=88+stk|0;var namePtr=96+stk|0;' +
  'bq(ownerPtr,cf|0,(HEAP8[1+clsEntry>>0]<<8)|HEAP8[2+clsEntry>>0]);' +
  'bq(namePtr,cf|0,(HEAP8[1+natEntry>>0]<<8)|HEAP8[2+natEntry>>0]);' +
  'bq(descPtr,cf|0,(HEAP8[3+natEntry>>0]<<8)|HEAP8[4+natEntry>>0]);' +
  'if((HEAP32[188+E>>2]|0)===0)cF(T,B,E|0);' +
  'var ldrIdx=HEAP32[192+E>>2]|0;var defcPtr=0;' +
  'if((HEAP8[HEAP32[ownerPtr>>2]>>0]&255)===91){' +
  'defcPtr=wO(B,E|0,91,ownerPtr,U)|0;if((defcPtr|0)===0){P(sp);return -65543|0;}}' +
  'else{defcPtr=cE(R,ownerPtr,ldrIdx)|0;' +
  'if((defcPtr|0)===0){var ldrObj=(ldrIdx|0)!==0?B.a3[0+ldrIdx|0]:null;aZ({p:U,f:19,pc:0,a:[aT(ownerPtr),ldrObj],o:0});P(sp);return -65543|0;}' +
  'if((HEAP16[142+defcPtr>>1]&65535)===0){aZ({p:U,f:1,pc:1,a:null,o:defcPtr|0});P(sp);return -65543|0;}' +
  'if((HEAP32[188+defcPtr>>2]|0)===0)cF(T,B,defcPtr|0);}' +
  'var mhnCls=aB(R,1062672|0)|0;' +
  'if((mhnCls|0)===0){aZ({p:U,f:19,pc:0,a:["java/lang/invoke/MethodHandleNatives",null],o:0});P(sp);return -65543|0;}' +
  'if((HEAP16[142+mhnCls>>1]&65535)<2){aZ({p:U,f:1,pc:2,a:null,o:mhnCls|0});P(sp);return -65543|0;}' +
  'var typeObj=null;' +
  'if(refKind<5){' +
  'var fCh=HEAP8[HEAP32[descPtr>>2]>>0]|0;var fCls=wO(B,E|0,fCh,descPtr,U)|0;' +
  'if((fCls|0)===0){P(sp);return -65543|0;}' +
  'typeObj=B.a3[0+(HEAP32[188+fCls>>2]|0)|0];}' +
  'else{' +
  'var tmpKey=(E|0)+":"+(K|0);' +
  'if(__mwLdcMhTmp.has(tmpKey)){typeObj=__mwLdcMhTmp.get(tmpKey);__mwLdcMhTmp.delete(tmpKey);}' +
  'else{var mtCont={p:U,f:4,pc:0,a:tmpKey,o:0};' +
  'var mtRes2=__mwResolveMethodType(B,E|0,R,U,stk,descPtr,mtCont);' +
  'if(mtRes2.s!==0){P(sp);return -65543|0;}typeObj=mtRes2.v;}}' +
  'var linkMethod=bi(mhnCls,1062564|0,1063100|0)|0;' +
  'var callerMirror=B.a3[0+(HEAP32[188+E>>2]|0)|0];' +
  'var defcMirror=B.a3[0+(HEAP32[188+defcPtr>>2]|0)|0];' +
  'var nameStr=gj(B,namePtr);' +
  'var linkFn=Q.a2.a3[0+(HEAP32[20+linkMethod>>2]|0)|0];' +
  'var linkRes={r:null,e:null};' +
  'try{linkRes.r=linkFn(callerMirror,refKind,defcMirror,nameStr,typeObj,cacheFrame);}catch(e){linkRes.e=e;}' +
  'if(linkRes.e!==null){gt(linkRes.e);P(sp);return -65543|0;}' +
  'var g15=gw(linkRes.r)|0;HEAP32[cpTmp>>2]=g15;HEAP32[4+cpTmp>>2]=8;fK(E|0,K|0,cpTmp)|0;' +
  'y[0+z|0]=linkRes.r;P(sp);return 0|0;}' +
  'function sv(y,z,B,E,H,K,M,U){';
const CHEERPJ_LDC_SV_TAIL_TARGET = 'else{a=-1;}}cA(h);}else{a=0;}cA(t);P(j);return a|0;}';
const CHEERPJ_LDC_SV_TAIL_PATCHED =
  'else{a=-1;}}cA(h);}else if((h&255)===16||(h&255)===15){a=__mwLdcResolve(y,z,B,E|0,K,M,U,a|0,n|0,h&255)|0;}else{a=0;}cA(t);P(j);return a|0;}';

/**
 * Fix CheerpJ 5.0 CONSTANT_Dynamic bootstrap argument resolver (ws) only handling
 * CONSTANT_Long (5) and CONSTANT_MethodHandle (15). Fabric API 26.4 UnrolledEvent
 * classes use `ConstantBootstraps.classDataAt(lookup, "_", type, index)` whose
 * bootstrap argument is CONSTANT_Integer (tag 3). Without this patch, ws() fails
 * to advance its state machine and returns the raw CP byte offset, causing an
 * infinite synchronous `continue b` loop in the bytecode interpreter.
 */
const CHEERPJ_CONDY_WS_TAIL_TARGET =
  'c=pC(an,ah,h,t,v,HEAP32[16+aa>>2]|0,HEAP8[1+(l+c|0)>>0]&255,R|0,M,K|0)|0;if((HEAP16[8+K>>1]&65535)===2){HEAP16[8+K>>1]=0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;}}}else{HEAP16[10+K>>1]=65235;c=-M|0;}P(y);return c|0;}';
const CHEERPJ_CONDY_WS_TAIL_PATCHED =
  'c=pC(an,ah,h,t,v,HEAP32[16+aa>>2]|0,HEAP8[1+(l+c|0)>>0]&255,R|0,M,K|0)|0;if((HEAP16[8+K>>1]&65535)===2){HEAP16[8+K>>1]=0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;}}' +
  'else if((a&255)===3){var _ep3=l+c|0;j=an.a;a=an.o;var _io=kt(ah,(aB(R|0,1062632|0)|0)|0);_io.n0=(HEAP8[1+_ep3>>0]<<24)|(HEAP8[2+_ep3>>0]<<16)|(HEAP8[3+_ep3>>0]<<8)|HEAP8[4+_ep3>>0];j[0+a|0]=_io;an.o=a+1|0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;c=-M|0;}' +
  'else if((a&255)===4){var _ep4=l+c|0;HEAP32[1080968>>2]=(HEAP8[1+_ep4>>0]<<24)|(HEAP8[2+_ep4>>0]<<16)|(HEAP8[3+_ep4>>0]<<8)|HEAP8[4+_ep4>>0];j=an.a;a=an.o;j[0+a|0]=gP(ah,70,+HEAPF32[1080968>>2]);an.o=a+1|0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;c=-M|0;}' +
  'else if((a&255)===6){var _ep6=l+c|0;HEAP32[1080968>>2]=(HEAP8[5+_ep6>>0]<<24)|(HEAP8[6+_ep6>>0]<<16)|(HEAP8[7+_ep6>>0]<<8)|HEAP8[8+_ep6>>0];HEAP32[1080972>>2]=(HEAP8[1+_ep6>>0]<<24)|(HEAP8[2+_ep6>>0]<<16)|(HEAP8[3+_ep6>>0]<<8)|HEAP8[4+_ep6>>0];j=an.a;a=an.o;j[0+a|0]=gP(ah,68,+HEAPF64[1080968>>3]);an.o=a+1|0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;c=-M|0;}' +
  'else if((a&255)===7){var _ep7=l+c|0, _tp7=64+n|0;bq(_tp7,r|0,(HEAP8[1+_ep7>>0]<<8)|HEAP8[2+_ep7>>0]);c=wE(an,ah,_tp7,ad|0,R|0,M,K|0,0)|0;if((HEAP16[8+K>>1]&65535)===1){HEAP16[8+K>>1]=0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;}}' +
  'else if((a&255)===8){var _ep8=l+c|0,_tp8=64+n|0;aB(R|0,1062652|0)|0;bq(_tp8,r|0,(HEAP8[1+_ep8>>0]<<8)|HEAP8[2+_ep8>>0]);var _sid8=hd(ah.a30|0,_tp8)|0;if((_sid8|0)===0){gj(ah,_tp8);_sid8=hd(ah.a30|0,_tp8)|0;}j=an.a;a=an.o;j[0+a|0]=ah.a3[0+_sid8|0];an.o=a+1|0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;c=-M|0;}' +
  'else if((a&255)===16){var _ep16=l+c|0,_tp16=64+n|0;bq(_tp16,r|0,(HEAP8[1+_ep16>>0]<<8)|HEAP8[2+_ep16>>0]);c=sl(an,ah,_tp16,R|0,M,K|0,ad|0,0)|0;if((HEAP16[8+K>>1]&65535)===1){HEAP16[8+K>>1]=0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;}}' +
  '}else{HEAP16[10+K>>1]=65235;c=-M|0;}P(y);return c|0;}';

const CHEERPJ_CONDY_WS_CLS_TARGET =
  'b:if((c&255)===76){c=16+n|0;he(c,f,1,(HEAP32[4+f>>2]|0)-1|0);h=cE(R|0,c,HEAP32[192+h>>2]|0)|0;}';
const CHEERPJ_CONDY_WS_CLS_PATCHED =
  'b:if((c&255)===76){c=16+n|0;he(c,f,1,(HEAP32[4+f>>2]|0)-1|0);var _ldr65234=HEAP32[192+h>>2]|0;h=cE(R|0,c,_ldr65234)|0;if((h|0)===0){var _lo65234=(_ldr65234|0)!==0?ah.a3[0+_ldr65234|0]:null;aZ({p:an,f:19,pc:0,a:[aT(c),_lo65234],o:0});c=-65543;break a;}if((HEAP16[142+h>>1]&65535)===0){aZ({p:an,f:1,pc:1,a:null,o:h|0});c=-65543;break a;}}';

/**
 * Fix CheerpJ 5.0 `java.lang.Thread.scopedValueCache` / `setScopedValueCache`
 * JNI local-ref corruption. CheerpJ's Wasm `JVM_SetScopedValueCache` stores the
 * ephemeral JNI local ref index passed in by the `RegisterNatives` trampoline
 * (which `tT`/`iX` immediately clears to `null` upon return). Subsequent
 * `Thread.scopedValueCache()` calls return either `null` or whatever unrelated
 * object/number later occupies that local-ref slot, breaking `java.lang.ScopedValue`
 * (used by Fabric Renderer API v1 `SimpleModelWrapperMixin`) with `TypeError` and
 * `ArrayIndexOutOfBoundsException`. Store the per-carrier-thread cache directly on
 * the JS `RuntimeThread` (`Q.__mwScopedCache`).
 */
const CHEERPJ_SCOPED_VALUE_JT_TARGET =
  'p={r:null,e:null};try{p.r=(0,eval)(r)}catch(e){p.e=e};if(p.e!==null){p=null;}else p=p.r;lH(a,n,p);}}';
const CHEERPJ_SCOPED_VALUE_JT_PATCHED =
  'var _jtn=aT(j),_jtd=aT(h),_jtc=typeof __mwClassName==="function"?__mwClassName(l|0):"java/lang/Thread";' +
  'if(_jtc==="java/lang/Thread"&&_jtn==="scopedValueCache"&&_jtd==="()[Ljava/lang/Object;"){p=function(){var _sc=Q.__mwScopedCache;return _sc!==undefined?_sc:null;};}' +
  'else if(_jtc==="java/lang/Thread"&&_jtn==="setScopedValueCache"&&_jtd==="([Ljava/lang/Object;)V"){p=function(a0){Q.__mwScopedCache=a0;};}' +
  'else{p={r:null,e:null};try{p.r=(0,eval)(r)}catch(e){p.e=e};if(p.e!==null){p=null;}else p=p.r;}' +
  'lH(a,n,p);}}';

const CHEERPJ_NSME_DETAIL_TARGET =
  'if((a|0)===-2){f=Q.a2;f=kt(f,(aB(f.a29|0,1062168|0)|0)|0);T.a16=f;aZ(l);a=0|0;}';
const CHEERPJ_NSME_DETAIL_PATCHED =
  'if((a|0)===-2){f=Q.a2;var _nsRt=f;f=kt(f,(aB(f.a29|0,1062168|0)|0)|0);' +
  'var _nsp=ay(),_nst=-64+_nsp|0,_ncfOpen=0;P(_nst);' +
  'try{var _ncf=48+_nst|0;cx(_ncf,p|0);_ncfOpen=1;var _nfp=HEAP32[_ncf>>2]|0;' +
  'if(_nfp!==0){var _ncp=HEAP32[12+_nfp>>2]>>2|0,_nrb=HEAP32[_nfp>>2]|0,_nep=_nrb+(HEAP32[_ncp+(n-1|0)|0]|0)|0;' +
  'var _nci=(HEAP8[1+_nep>>0]<<8)|HEAP8[2+_nep>>0],_nni=(HEAP8[3+_nep>>0]<<8)|HEAP8[4+_nep>>0];' +
  'var _nce=_nrb+(HEAP32[_ncp+(_nci-1|0)|0]|0)|0,_nne=_nrb+(HEAP32[_ncp+(_nni-1|0)|0]|0)|0;' +
  'var _ns1=40+_nst|0,_ns2=32+_nst|0,_ns3=24+_nst|0;' +
  'bq(_ns1,_nfp,(HEAP8[1+_nce>>0]<<8)|HEAP8[2+_nce>>0]);' +
  'bq(_ns2,_nfp,(HEAP8[1+_nne>>0]<<8)|HEAP8[2+_nne>>0]);' +
  'bq(_ns3,_nfp,(HEAP8[3+_nne>>0]<<8)|HEAP8[4+_nne>>0]);' +
  'var _nmsg=aT(_ns1)+"."+aT(_ns2)+aT(_ns3);cA(_ncf);_ncfOpen=0;' +
  'var _nvec=8+_nst|0,_nsr=_nst|0;eB(_nvec,_nmsg);bJ(_nsr,_nvec);var _njm=gj(_nsRt,_nsr);aY(_nvec);' +
  'if(_nsRt.a28[12])_nsRt.a28[12].detailMessage(f,_njm);console.error("[MineWeb] NoSuchMethodError:",_nmsg);}}' +
  'catch(_ne){}finally{if(_ncfOpen)cA(48+_nst|0);P(_nsp);}T.a16=f;aZ(l);a=0|0;}';

/**
 * Fix CheerpJ 5.0 multi-threaded class-loading & <clinit> waiter deadlocks:
 * 1) `pH(tid)` (and inline waiter-wakeup loops in `EE`, `uj`, `nm`, `hR`) walk `T.a2`
 *    without a `null` check, crashing if a waiter thread already exited.
 * 2) `mu()` calls Wasm `Bj()`, which stores only the first waiting thread ID (`entry+20`)
 *    and returns that ID without chaining 3rd+ concurrent loaders onto its `a6` list,
 *    leaving threads 3..N permanently parked (`i27 = 3`) when 3+ threads (e.g. ModMenu
 *    VirtualThreads + Render thread) load the same bootstrap class concurrently.
 * 3) `l7()` `case 3` (<clinit> throw), `case 23` (ClassLoader.loadClass throw), and
 *    missing `case 10` (bootstrap async fetch throw) fail to wake threads parked on
 *    `Klass+148` / CP cache waiter slots / `Bj` pending table, deadlocking waiters forever.
 */
const CHEERPJ_PH_WAKE_TARGET =
  'function pH(c){var f=null,a=null;f=T.a2;while(1){a=f.a1;if(a!==null)while(1){if((a.i3|0)===(c|0)){while(1){a.i27=a.i27&65280;f=a.a6;a.a6=null;if(f!==null){a=f;continue;}break;}return;}else{a=a.a5;if(a!==null)continue;}break;}f=f.a2;continue;}}';
const CHEERPJ_PH_WAKE_PATCHED =
  'function pH(c){var f=null,a=null;if((c|0)===0)return;f=T.a2;while(f!==null){a=f.a1;while(a!==null){if((a.i3|0)===(c|0)){while(a!==null){a.i27=a.i27&65280;f=a.a6;a.a6=null;a=f;}return;}a=a.a5;}f=f.a2;}}';

const CHEERPJ_MU_BJ_TARGET =
  'h=Bj(h,f,Q.i3|0)|0;if((h|0)!==0){a=Q;aZ(l);a.i27=a.i27&65280|3;a=undefined;aY(c);P(n);return a;}';
const CHEERPJ_MU_BJ_PATCHED =
  'h=Bj(h,f,Q.i3|0)|0;if((h|0)!==0){a=Q;if((h|0)!==(a.i3|0)){var _mg=T.a2,_mf=null;while(_mg!==null){var _mt=_mg.a1;while(_mt!==null){if((_mt.i3|0)===(h|0)){_mf=_mt;break;}_mt=_mt.a5;}if(_mf!==null)break;_mg=_mg.a2;}if(_mf!==null){a.a6=_mf.a6;_mf.a6=a;aZ(l);a.i27=a.i27&65280|3;}else{aZ(l);a.i27=a.i27&65280;}}else{aZ(l);a.i27=a.i27&65280|3;}a=undefined;aY(c);P(n);return a;}';

const CHEERPJ_L7_CASE3_TARGET =
  'case 3:h=l.a29|0;f=c.o;HEAP16[142+f>>1]=2;HEAP32[144+f>>2]=0;';
const CHEERPJ_L7_CASE3_PATCHED =
  'case 3:h=l.a29|0;f=c.o;HEAP16[142+f>>1]=2;HEAP32[144+f>>2]=0;{var _w3=HEAP32[148+f>>2]|0;if((_w3|0)!==0){HEAP32[148+f>>2]=0;pH(_w3);}}';

const CHEERPJ_L7_CASE23_TARGET =
  'case 23:h=c.o;h=h;t=dc(h,c.pc)|0;f=l.a29|0;c=c.a;';
const CHEERPJ_L7_CASE23_PATCHED =
  'case 23:h=c.o;h=h;t=dc(h,c.pc)|0;{if((HEAP32[4+t>>2]|0)===3){var _w23=HEAP32[t>>2]|0;if((_w23|0)!==0){HEAP32[t>>2]=0;pH(_w23);}}}f=l.a29|0;c=c.a;';

const CHEERPJ_L7_CASE11_TARGET = 'case 11:h=l.a29|0;c=l.a28[12];';
const CHEERPJ_L7_CASE11_PATCHED =
  'case 10:{var _h10=l.a29|0,_s10=c.a;if(typeof _s10==="string"){eB(B,_s10);bJ(R,B);var _w10=Ae(_h10,R)|0;aY(B);if((_w10|0)!==0)pH(_w10);}}break b;case 11:h=l.a29|0;c=l.a28[12];';

const CHEERPJ_EE_WAKE_TARGET =
  'a:if((f|0)!==0){j=T.a2;while(1){a=j.a1;if(a!==null)while(1){if((a.i3|0)===(f|0))while(1){a.i27=a.i27&65280;j=a.a6;a.a6=null;if(j===null)break a;a=j;continue;}else{a=a.a5;if(a!==null)continue;}break;}j=j.a2;continue;}}';
const CHEERPJ_EE_WAKE_PATCHED = 'if((f|0)!==0)pH(f);';

const CHEERPJ_UJ_WAKE_TARGET =
  'a:if((r|0)!==0){h=T.a2;while(1){a=h.a1;if(a!==null)while(1){if((a.i3|0)===(r|0))while(1){a.i27=a.i27&65280;h=a.a6;a.a6=null;if(h===null)break a;a=h;continue;}else{a=a.a5;if(a!==null)continue;}break;}h=h.a2;continue;}}';
const CHEERPJ_UJ_WAKE_PATCHED = 'if((r|0)!==0)pH(r);';

const CHEERPJ_NM_WAKE_TARGET =
  'a:if((n|0)!==0){j=T.a2;while(1){a=j.a1;if(a!==null)while(1){if((a.i3|0)===(n|0))while(1){a.i27=a.i27&65280;j=a.a6;a.a6=null;if(j===null)break a;a=j;continue;}else{a=a.a5;if(a!==null)continue;}break;}j=j.a2;continue;}}';
const CHEERPJ_NM_WAKE_PATCHED = 'if((n|0)!==0)pH(n);';

const CHEERPJ_HR_WAKE_TARGET =
  'l=h.pop()|0;h=T.a2;while(1){a=h.a1;if(a!==null)while(1){if((a.i3|0)===(l|0)){a.i27=a.i27&65280;break a;}a=a.a5;if(a!==null)continue;break;}h=h.a2;continue;}';
const CHEERPJ_HR_WAKE_PATCHED =
  'l=h.pop()|0;h=T.a2;while(h!==null){a=h.a1;while(a!==null){if((a.i3|0)===(l|0)){a.i27=a.i27&65280;break a;}a=a.a5;}h=h.a2;}';

/**
 * Guard CheerpJ monitor/header WeakMap (`a44`) lookups against `undefined` or primitive
 * operands: `if(x===null)null.a;` misses `undefined`, causing `WeakMap.set` to throw an
 * uncaught JS `TypeError: Invalid value used as weak map key` instead of converting into
 * a Java `NullPointerException` via `gt()`.
 */
const CHEERPJ_MONITOR_WEAKMAP_RE =
  /a44\.get\(([a-zA-Z0-9_$]+)\);if\(([a-zA-Z0-9_$]+)===undefined\)\{if\(\1===null\)null\.a;/g;

/**
 * Fix CheerpJ 5.0 Java 25 `java.lang.ref.Reference` pending-list & `Cleaner` reclamation:
 * 1) `aG0` (`cj3WaitForReferencePendingList`) permanently parks `ReferenceHandler` (`i27 = 3`)
 *    without storing a wakeup handle, while `JVM_HasReferencePendingList` /
 *    `JVM_GetAndClearReferencePendingList` are missing from `T.a26`.
 * 2) `awW` (the V8 `FinalizationRegistry` callback) still writes to Java 8's removed static
 *    `Reference.pending` (`a.f1`, corrupting Java 25's `processPendingActive`) and notifies
 *    `a.f0` instead of linking onto a pending list and waking `ReferenceHandler`.
 * Because `ReferenceHandler` never wakes, zero `DirectByteBuffer` `Cleaner`s or `Inflater` /
 * `Deflater` / `ZipFile` `java.lang.ref.Cleaner` actions ever run, leaking `cj3n25.wasm`'s
 * 512 MB JNI heap until `Unsafe.allocateMemory0` loops forever printing `JNI Memory exhausted: N`.
 * 3) Also harden `aiu` (`cjSReferenceRefersTo`) for `SoftReference` (strong referent, not a
 *    `WeakRef`) and remove its stray `debugger;` statement on cleared references.
 */
const CHEERPJ_REF_AWW_HEAD_TARGET = 'function awW(j,h){';
const CHEERPJ_REF_AWW_HEAD_PATCHED =
  'function __mwResolveRefFields(rt){' +
  'var rf=rt.__mwRefFields;if(rf!==undefined)return rf;' +
  'var df,qf,rk=aB(rt.a29|0,1069496|0)|0;' +
  'if(rk!==0){' +
  'var sp=ay(),st=(-32+sp)|0;P(st);' +
  'var it=(16+st)|0,ed=(8+st)|0;' +
  'd4(it|0,(32+rk)|0);dQ(ed|0,0);' +
  'var cur=HEAP32[it>>2]|0,stop=HEAP32[ed>>2]|0;' +
  'while(cur!==stop){' +
  'var fld=(8+cur)|0,fn=aT(fld|0);' +
  'if(fn==="discovered")df="f"+(HEAP16[(16+fld)>>1]&65535);' +
  'else if(fn==="queue")qf="f"+(HEAP16[(16+fld)>>1]&65535);' +
  'gT(it)|0;cur=HEAP32[it>>2]|0;}' +
  'P(sp);}' +
  'rf={d:df||"f3",q:qf||"f1"};' +
  'rt.__mwRefFields=rf;return rf;}' +
  'function __mwRefWakeWaiters(rt){' +
  'var ws=rt.__mwRefWaiters;' +
  'if(ws!==undefined&&ws.length>0){' +
  'for(var wi=0;wi<ws.length;wi++){var wt=ws[wi];if((wt.i27&255)===3)wt.i27=wt.i27&65280;}' +
  'ws.length=0;' +
  'var ti=T.i0|0;if((ti&131072)===0&&T.a3!==null){T.i0=ti|131072;T.a3.postMessage(null);}}}' +
  'function __mwRefWaitPending(p){' +
  'var rt=Q.a2;' +
  'self.__mwRefRt=rt;' +
  'if(rt.__mwRefPendingHead!==undefined&&rt.__mwRefPendingHead!==null)return;' +
  'var ws=rt.__mwRefWaiters;if(ws===undefined){ws=[];rt.__mwRefWaiters=ws;}' +
  'if(ws.indexOf(Q)<0)ws.push(Q);' +
  'Q.a9=undefined;aZ(p);Q.i27=Q.i27&65280|3;throw "CheerpJContinue";}' +
  'function __mwRefHasPending(){' +
  'var rt=Q.a2;return (rt.__mwRefPendingHead!==undefined&&rt.__mwRefPendingHead!==null)?1:0;}' +
  'function __mwRefGetAndClearPending(){' +
  'var rt=Q.a2,head=rt.__mwRefPendingHead||null;' +
  'rt.__mwRefPendingHead=null;' +
  'if(head!==null){' +
  'var df=__mwResolveRefFields(rt).d,cur=head;' +
  'while(cur!==null&&cur!==undefined){cur.__mwRefPending=0;cur=cur[df];}' +
  'self.__mwRefDrained=(self.__mwRefDrained||0)+1;}' +
  'return head;}' +
  'function awW(j,h){';
const CHEERPJ_REF_AWW_TAIL_TARGET =
  'f=HEAP32[180+(aB(a.a29|0,1069496|0)|0)>>2]|0;a=a.a3;a=a[0+f|0];c=a.f0;an0(T,c).o;h.i3=a.f1;a.f1=h;am_(T,c);}';
const CHEERPJ_REF_AWW_TAIL_PATCHED =
  'if((T.i0&255)>8){' +
  'self.__mwRefRt=a;' +
  'if(h!==null&&h!==undefined&&h.__mwRefPending!==1){' +
  'var _rf=__mwResolveRefFields(a);' +
  'if(h[_rf.q]!==null&&h[_rf.q]!==undefined){' +
  'h.__mwRefPending=1;' +
  'h[_rf.d]=a.__mwRefPendingHead||null;' +
  'a.__mwRefPendingHead=h;' +
  'self.__mwRefFinalized=(self.__mwRefFinalized||0)+1;' +
  '__mwRefWakeWaiters(a);}}' +
  'return;}' +
  'f=HEAP32[180+(aB(a.a29|0,1069496|0)|0)>>2]|0;a=a.a3;a=a[0+f|0];c=a.f0;an0(T,c).o;h.i3=a.f1;a.f1=h;am_(T,c);}';
const CHEERPJ_REF_ALE_TAIL_TARGET =
  'f.a33.register(h, j, j);a=new WeakRef(h);}else{a=null;}j.i0=a;}}';
const CHEERPJ_REF_ALE_TAIL_PATCHED =
  'f.a33.register(h, j, j);a=new WeakRef(h);}else{a=null;}j.__mwRefPending=0;j.i0=a;}}';
const CHEERPJ_REF_AIU_TAIL_TARGET =
  'a=a.i0;if(a!==null)return (a.deref()===c?1:0)|0;debugger;return (c===null?1:0)|0;}';
const CHEERPJ_REF_AIU_TAIL_PATCHED =
  'a=a.i0;if(a!==null)return ((typeof a.deref==="function"?a.deref():a)===c?1:0)|0;return (c===null?1:0)|0;}';
const CHEERPJ_REF_EXPORTS_TARGET =
  'Java_java_lang_ref_Reference_referent_set:Java_java_lang_ref_Reference_referent_set,';
const CHEERPJ_REF_EXPORTS_PATCHED =
  'Java_java_lang_ref_Reference_referent_set:Java_java_lang_ref_Reference_referent_set,' +
  'Java_java_lang_ref_Reference_waitForReferencePendingList:__mwRefWaitPending,' +
  'Java_java_lang_ref_Reference_hasReferencePendingList:__mwRefHasPending,' +
  'Java_java_lang_ref_Reference_getAndClearReferencePendingList:__mwRefGetAndClearPending,';

const CHEERPJ_EXT_FETCH_TARGET =
  'c=aly;a=fetch(f,{method:r,body:p,headers:a}).then(c);return a;}';
const CHEERPJ_EXT_FETCH_PATCHED =
  'if(typeof globalThis.__mwFetchJavaHttp==="function"){c=aly;a=globalThis.__mwFetchJavaHttp(f,{method:r,body:p,headers:a}).then(c);return a;}' +
  'if(typeof f==="string"&&f.startsWith("http://textures.minecraft.net/"))f="https://"+f.slice(7);' +
  'var _ef=(typeof f==="string"&&(f.startsWith("https://discovery.minecraftservices.com/")||f.startsWith("https://sessionserver.mojang.com/")||f.startsWith("https://api.minecraftservices.com/")||f.startsWith("https://api.mojang.com/"))&&typeof globalThis.__mwExtensionFetch==="function")?globalThis.__mwExtensionFetch:fetch;' +
  'if(_ef!==fetch)self.__mwMojangExtFetched=(self.__mwMojangExtFetched||0)+1;' +
  'c=aly;a=_ef(f,{method:r,body:p,headers:a}).then(c);return a;}';

const CHEERPJ_SYSCALL_MISSING_TARGET =
  'j=T.a26[a];if(j===undefined){console.log("Missing import:",a);Y();;}';
const CHEERPJ_SYSCALL_MISSING_PATCHED =
  'j=T.a26[a];if(j===undefined){if(a.startsWith("__syscall_")){console.warn("MineWeb: stubbing unsupported CheerpJ syscall with -ENOSYS:",a);j=function(){return -38;};}else{console.log("Missing import:",a);Y();;}}';

const CHEERPJ_STACKFRAME_JAVA25_TARGET =
  'l=c.a28;h=l[23];if(h!==null)h=h;else h=aK(c,14);f=l[47];if(f!==null)f=f;else f=aK(c,38);n=l[14];if(n!==null)c=n;else c=aK(c,5);l=l[10];a=f.memberName(a);f=c.clazz(a);h.declaringClassObject(j,f);h.declaringClass(j,l.name(f));h.methodName(j,c.name(a));';
const CHEERPJ_STACKFRAME_JAVA25_PATCHED =
  'l=c.a28;h=l[23];if(h!==null)h=h;else h=aK(c,14);f=l[47];if(f!==null)f=f;else f=aK(c,38);if(typeof f.memberName==="function"){n=l[14];if(n!==null)c=n;else c=aK(c,5);l=l[10];a=f.memberName(a);f=c.clazz(a);h.declaringClassObject(j,f);h.declaringClass(j,l.name(f));h.methodName(j,c.name(a));}else{var _c48=l[48];if(_c48===null)_c48=aK(c,39);var _c49=l[49];if(_c49===null)_c49=aK(c,40);var _clsA=l[10];var _cm=_c48.classOrMemberName(a);var _decl=_cm&&typeof _c49.vmholder==="function"&&_cm.vmtarget!==undefined?_c49.vmholder(_cm):_cm;var _mname=typeof f.name==="function"?f.name(a):null;if(_mname===null&&_cm&&_cm.vmtarget!==undefined){var _sp=ay();var _buf=-16+_sp|0;P(_buf);cN(_buf|0);de(_buf,_cm.vmtarget|0);_mname=cn(T,c,HEAP16,HEAP32[_buf>>2]>>1|0,dd(_buf)|0);cp(_buf);P(_sp);}if(_decl){h.declaringClassObject(j,_decl);h.declaringClass(j,_clsA.name(_decl));}if(_mname!==null)h.methodName(j,_mname);}';

const CHEERPJ_WORKER_IMPORTSCRIPTS_TARGET = 'importScripts((ce+a));';
const CHEERPJ_WORKER_IMPORTSCRIPTS_PATCHED =
  '(typeof globalThis.__mwLoadCheerpOS==="function"?globalThis.__mwLoadCheerpOS(ce+a):importScripts((ce+a)));';
const CHEERPJ_DOCUMENT_HIDDEN_TARGET = 'document.hidden';
const CHEERPJ_DOCUMENT_HIDDEN_PATCHED =
  '(typeof document!=="undefined"?document.hidden:Boolean(globalThis.__mwPageHidden))';

interface CheerpJPatchReport {
  code: string;
  ifaceDefault: boolean;
  unparkNull: boolean;
  parkClamp: boolean;
  gtLog: boolean;
  ytGuard: boolean;
  wasmMem1GB: boolean;
  zkKeys: boolean;
  irCache: boolean;
  mhFast: boolean;
  aMPFast: boolean;
  vhCount: number;
  g9Cache: boolean;
  unsafeArrFast: boolean;
  jgFast: boolean;
  jitOpt: boolean;
  ifaceVtableJit: boolean;
  mathIntrinsics: boolean;
  bgPreempt: boolean;
  rdtFast: boolean;
  renderPrio: boolean;
  schedNoRaf: boolean;
  weakRefO1: boolean;
  rtGuard: boolean;
  fastNative: boolean;
  cheerpOSHook: boolean;
  unsafeSubwordCas: boolean;
  unsafeCompareAndExchangeInt: boolean;
  callSiteTarget: boolean;
  ldcConstResolve: boolean;
  condyBsmArgs: boolean;
  scopedValueCache: boolean;
  nsmeDetail: boolean;
  classLoadWaiters: boolean;
  monitorWeakMapGuard: number;
  refPendingJava25: boolean;
  mojangExtFetch: boolean;
  syscallEnosys: boolean;
  stackFrameJava25: boolean;
  workerImportScripts: boolean;
  workerDocHidden: boolean;
  fastCopyMem: boolean;
  fastArrayCopy: boolean;
  profiler: boolean;
}

/**
 * Raises cj3.wasm's `i.memory` import maximum from 4096 pages (256 MB) to 16383 pages (~1 GB)
 * in-place (identical 2-byte unsigned LEB128 width, keeping section and binary offsets unchanged).
 */
function patchCheerpJWasmMemoryLimit(wasmBytes: Uint8Array): boolean {
  if (
    wasmBytes.byteLength < 8 ||
    wasmBytes[0] !== 0x00 ||
    wasmBytes[1] !== 0x61 ||
    wasmBytes[2] !== 0x73 ||
    wasmBytes[3] !== 0x6d
  ) {
    return false;
  }

  let p = 8;
  const readUleb = (): number => {
    let v = 0;
    let shift = 0;
    while (p < wasmBytes.length) {
      const b = wasmBytes[p++];
      v |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return v >>> 0;
      shift += 7;
    }
    return -1;
  };

  while (p < wasmBytes.length) {
    const id = wasmBytes[p++];
    const size = readUleb();
    if (size < 0) return false;
    const sectionEnd = p + size;
    if (sectionEnd > wasmBytes.length) return false;

    if (id === 2) {
      const count = readUleb();
      if (count < 0) return false;
      const decoder = new TextDecoder();
      for (let i = 0; i < count && p < sectionEnd; i++) {
        const modLen = readUleb();
        if (modLen < 0 || p + modLen > sectionEnd) return false;
        const mod = decoder.decode(wasmBytes.subarray(p, p + modLen));
        p += modLen;

        const nameLen = readUleb();
        if (nameLen < 0 || p + nameLen > sectionEnd) return false;
        const name = decoder.decode(wasmBytes.subarray(p, p + nameLen));
        p += nameLen;

        const kind = wasmBytes[p++];
        if (kind === 0) {
          if (readUleb() < 0) return false;
        } else if (kind === 1) {
          p++;
          const flags = wasmBytes[p++];
          if (readUleb() < 0) return false;
          if ((flags & 1) !== 0 && readUleb() < 0) return false;
        } else if (kind === 2) {
          const flags = wasmBytes[p++];
          if (readUleb() < 0) return false;
          if ((flags & 1) !== 0) {
            const maxStart = p;
            const maxPages = readUleb();
            const maxEnd = p;
            if (
              mod === 'i' &&
              name === 'memory' &&
              maxPages === 4096 &&
              maxEnd - maxStart === 2
            ) {
              wasmBytes[maxStart] = 0xff;
              wasmBytes[maxStart + 1] = 0x7f;
              return true;
            }
          }
        } else if (kind === 3) {
          p += 2;
        } else {
          return false;
        }
      }
      return false;
    }
    p = sectionEnd;
  }
  return false;
}

/**
 * Patch CheerpJ 5.0 correctness & performance hotspots in cj3.js before loading:
 * 1) ap7 interface dispatch: skip abstract interface methods (codePtr === 0).
 * 2) Unsafe.unpark (aLo/aNm): guard against uN(thread) returning null.
 * 3) ir() MemberName lookup cache (avoids repeated WASM descriptor/symbol table scans).
 * 4) MethodHandle / VarHandle fast dispatch (eliminates array splice + WASM lookup per call).
 * 5) g9() full non-array instanceof/interface cache before WASM calls.
 * 6) JIT / OSR / one-shot stub re-JIT + catch-all fast dispatch in n8() + yT() C++ OOM guard.
 * 7) ifaceVtableJit: record & update ALL interface vtable slots (incl. default/multi-iface) on lH()/yi().
 * 8) Be() pure-JS Math/StrictMath/FdLibm intrinsics + cooperative ForkJoin/worldgen preemption.
 * 9) apo() render-thread priority scheduling + immediate wakeup + skip AWT rAF yield when T.a51 === null.
 * 10) O(1) WeakReference a34 slot management with free list + 1 GB WASM linear memory ceiling.
 */
export function patchCheerpJRuntimeSource(
  source: string,
  enableWasmMem1GB = false,
): CheerpJPatchReport {
  let code = source;
  const ifaceDefault = code.includes(CHEERPJ_IFACE_DISPATCH_TARGET);
  if (ifaceDefault) {
    code = code.replace(CHEERPJ_IFACE_DISPATCH_TARGET, CHEERPJ_IFACE_DISPATCH_PATCHED);
  }
  const unparkNull = code.includes(CHEERPJ_UNPARK_TARGET);
  if (unparkNull) {
    code = code.replaceAll(CHEERPJ_UNPARK_TARGET, CHEERPJ_UNPARK_PATCHED);
  }
  const parkClamp = code.includes(CHEERPJ_ASN_TARGET);
  if (parkClamp) {
    code = code.replace(CHEERPJ_ASN_TARGET, CHEERPJ_ASN_PATCHED);
  }
  const gtLog = code.includes(CHEERPJ_GT_TARGET);
  if (gtLog) {
    code = code.replace(CHEERPJ_GT_TARGET, CHEERPJ_GT_PATCHED);
  }

  const zkKeys = code.includes(CHEERPJ_ZK_KEY_TARGET);
  if (zkKeys) {
    code = code.replace(CHEERPJ_ZK_KEY_TARGET, CHEERPJ_ZK_KEY_PATCHED);
  }

  let irCache = false;
  if (code.includes(CHEERPJ_IR_HEAD_TARGET) && code.includes(CHEERPJ_IR_TAIL_TARGET)) {
    code = code
      .replace(CHEERPJ_IR_HEAD_TARGET, CHEERPJ_IR_HEAD_PATCHED)
      .replace(CHEERPJ_IR_TAIL_TARGET, CHEERPJ_IR_TAIL_PATCHED);
    irCache = true;
  }

  let vhCount = 0;
  let mhFast = false;
  let aMPFast = false;
  if (
    code.includes(CHEERPJ_LD_TARGET) &&
    code.includes(CHEERPJ_AMR_TARGET) &&
    code.includes(CHEERPJ_AMS_TARGET) &&
    code.includes(CHEERPJ_AMT_Y_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_LD_TARGET, CHEERPJ_LD_PATCHED)
      .replace(CHEERPJ_AMR_TARGET, makeFastMhLinkBody('aMR'))
      .replace(CHEERPJ_AMS_TARGET, makeFastMhLinkBody('aMS'))
      .replace(CHEERPJ_AMT_Y_TARGET, CHEERPJ_AMT_Y_PATCHED);
    if (code.includes(CHEERPJ_AMP_TARGET)) {
      code = code.replace(CHEERPJ_AMP_TARGET, CHEERPJ_AMP_PATCHED);
      aMPFast = true;
    }

    code = code.replace(
      CHEERPJ_VARHANDLE_RE,
      (_match, fnName: string, offsetStr: string, hasBool: string | undefined) => {
        vhCount++;
        const isBool = Boolean(hasBool);
        const retExpr = isBool ? '((_r!==null?1:0)|0)' : '_r';
        const avCall = isBool
          ? '(aV(_h,_res)!==null?1:0)|0'
          : 'aV(_h,_res)';
        return (
          `function ${fnName}(){` +
          `var _n=arguments.length,_j=arguments[0],_vc=${fnName}._vc;` +
          `if(_j!==null&&_j!==undefined){var _vt=_j.__mwVh;if(_vt!==undefined){var _mh=_vt[${offsetStr}];if(_mh!==undefined){var _a=new Array(_n),_i=1;_a[0]=_mh;for(;_i<_n;_i++)_a[_i]=arguments[_i];var _r=lD(Q.a2,_a);return ${retExpr};}}}` +
          `var _c=Q.a2,_mo;` +
          `if(_vc===undefined){var _a2=_c.a29|0,_sl=bi((aB(_a2,1058680|0)|0)|0,1058664|0,1058588|0)|0,_mc=aB(_a2,1058548|0)|0,_fl=e$(_mc,${offsetStr}|0)|0,_ci=HEAP32[180+_mc>>2]|0;_vc={vs:'v'+(HEAP16[36+_sl>>1]|0),mo:_c.a3[0+_ci|0]['f'+_fl]};${fnName}._vc=_vc;}` +
          `var _vs=_vc.vs;_mo=_vc.mo;` +
          `var _f=new Array(_n),_k=1;_f[0]=null;for(;_k<_n-1;_k++)_f[_k]=arguments[_k];var _cont=arguments[_n-1];_f[_n-1]=null;` +
          `var _h={p:_cont,f:29,pc:0,a:_f,o:0};` +
          `var _res=_j.vt[_vs](_j,_mo,_h);` +
          `if(_res!==null&&_res!==undefined&&_j!==null){(_j.__mwVh||(_j.__mwVh=Object.create(null)))[${offsetStr}]=_res;}` +
          `return ${avCall};` +
          `}`
        );
      },
    );
    mhFast = vhCount === 15;
  }

  const g9Cache = code.includes(CHEERPJ_G9_TARGET);
  if (g9Cache) {
    code = code.replace(CHEERPJ_G9_TARGET, CHEERPJ_G9_PATCHED);
  }

  let unsafeArrFast = false;
  if (code.includes(CHEERPJ_ID_TARGET) && code.includes(CHEERPJ_JI_TARGET)) {
    code = code
      .replace(CHEERPJ_ID_TARGET, CHEERPJ_ID_PATCHED)
      .replace(CHEERPJ_JI_TARGET, CHEERPJ_JI_PATCHED);
    unsafeArrFast = true;
  }

  const jgFast = unsafeArrFast && code.includes(CHEERPJ_JG_TARGET);
  if (jgFast) {
    code = code.replace(CHEERPJ_JG_TARGET, CHEERPJ_JG_PATCHED);
  }

  let jitOpt = false;
  const aaaStart = code.indexOf('function aAA(');
  const aaaEnd = aaaStart !== -1 ? code.indexOf('function ', aaaStart + 10) : -1;
  if (
    code.includes(CHEERPJ_N8_JIT_TARGET) &&
    code.includes(CHEERPJ_APC_TARGET) &&
    aaaStart !== -1 &&
    aaaEnd > aaaStart
  ) {
    code = code
      .replace(CHEERPJ_N8_JIT_TARGET, CHEERPJ_N8_JIT_PATCHED)
      .replace(CHEERPJ_APC_TARGET, CHEERPJ_APC_PATCHED);

    const aaaNewStart = code.indexOf('function aAA(');
    const aaaNewEnd = code.indexOf('function ', aaaNewStart + 10);
    let aaaSlice = code.slice(aaaNewStart, aaaNewEnd);
    let osrSites = 0;
    aaaSlice = aaaSlice.replace(
      /if\(\(([a-zA-Z0-9_$]+)&65535\)<70\)HEAP16\[l>>1\]=\1\+1\|0;/g,
      (_m, v: string) => {
        osrSites++;
        return `if((${v}&65535)<70){var _ob=(${v}&65535)+3;HEAP16[l>>1]=_ob>70?70:_ob;}`;
      },
    );
    const invokeLoopTarget = 'if((p&65535)>=70)break f;}HEAP16[l>>1]=p+1|0;}';
    if (aaaSlice.includes(invokeLoopTarget)) {
      aaaSlice = aaaSlice.replace(
        invokeLoopTarget,
        'if((p&65535)>=70)break f;}{var _ob=(p&65535)+3;HEAP16[l>>1]=_ob>70?70:_ob;}}',
      );
      osrSites++;
    }
    if (osrSites >= 10) {
      code = code.slice(0, aaaNewStart) + aaaSlice + code.slice(aaaNewEnd);
      jitOpt = true;
    }
  }

  let ifaceVtableJit = false;
  if (
    code.includes(CHEERPJ_AP7_HEAD_TARGET) &&
    code.includes(CHEERPJ_AP7_MULTI_I_TARGET) &&
    code.includes(CHEERPJ_AP7_DEF_I_TARGET) &&
    code.includes(CHEERPJ_AZO_TARGET) &&
    code.includes(CHEERPJ_LH_TARGET) &&
    code.includes(CHEERPJ_YI_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_AP7_HEAD_TARGET, CHEERPJ_AP7_HEAD_PATCHED)
      .replace(CHEERPJ_AP7_MULTI_I_TARGET, CHEERPJ_AP7_MULTI_I_PATCHED)
      .replace(CHEERPJ_AP7_DEF_I_TARGET, CHEERPJ_AP7_DEF_I_PATCHED)
      .replace(CHEERPJ_AZO_TARGET, CHEERPJ_AZO_PATCHED)
      .replace(CHEERPJ_LH_TARGET, CHEERPJ_LH_PATCHED)
      .replace(CHEERPJ_YI_TARGET, CHEERPJ_YI_PATCHED);
    ifaceVtableJit = true;
  }

  const mathIntrinsics = code.includes(CHEERPJ_BE_HEAD_TARGET);
  if (mathIntrinsics) {
    // SectionCopy owns a snapshot. Never attach unpacked data to the mutable
    // PalettedContainer path, which uses the same scalar lookup helper.
    const sections = (globalThis as { __mwSections?: unknown }).__mwSections;
    const head = sections ? CHEERPJ_BE_HEAD_PATCHED.replace(
      'var dat=sec[__mwSecCopyF.d],res=__mwResolvePCData(dat,idx);',
      'var dat=sec[__mwSecCopyF.d];' +
      'var misses=a0.__mwMisses=((a0.__mwMisses|0)+1);' +
      // A single 16x16 neighbor face doesn't justify unpacking an entire section.
      // Leave 127 scalar lookups for the worker, then check once without waiting.
      'if(misses===257&&dat&&dat.__mwFast)a0.__mwJob=self.__mwSections.submit(dat.__mwFast,__mwGetFieldMap);' +
      'if(misses===384&&a0.__mwJob&&flat&&self.__mwSections.consume(a0.__mwJob,dat.__mwFast,flat)){' +
      'var cached=flat[idx];if(cached!==undefined)return cached;}' +
      'var res=__mwResolvePCData(dat,idx);',
    ) : CHEERPJ_BE_HEAD_PATCHED;
    code = code.replace(CHEERPJ_BE_HEAD_TARGET, head);
  }

  let apnFast = false;
  if (jitOpt && code.includes(CHEERPJ_APA_TARGET) && code.includes(CHEERPJ_APN_TARGET)) {
    code = code
      .replace(CHEERPJ_APA_TARGET, CHEERPJ_APA_PATCHED)
      .replace(CHEERPJ_APN_TARGET, CHEERPJ_APN_PATCHED);
    apnFast = true;
  }

  let bgPreempt = false;
  if (mathIntrinsics && code.includes(CHEERPJ_BE_EVAL_RET_TARGET)) {
    code = code.replace(CHEERPJ_BE_EVAL_RET_TARGET, CHEERPJ_BE_EVAL_RET_PATCHED);
    bgPreempt = true;
  }
  const rdtFast = jitOpt && apnFast && bgPreempt;

  let renderPrio = false;
  const apoStart = code.indexOf(CHEERPJ_APO_HEAD_TARGET);
  const apoEnd = apoStart !== -1 ? code.indexOf('function ', apoStart + 12) : -1;
  if (apoStart !== -1 && apoEnd > apoStart && code.includes(CHEERPJ_APO_WAKEUP_TARGET)) {
    let apoSlice = code.slice(apoStart, apoEnd);
    let prioSites = 0;
    apoSlice = apoSlice.replaceAll(CHEERPJ_APO_PRIO_TARGET, () => {
      prioSites++;
      return CHEERPJ_APO_PRIO_PATCHED;
    });
    if (prioSites === 2 && apoSlice.includes(CHEERPJ_APO_WAKEUP_TARGET)) {
      apoSlice = apoSlice
        .replace(CHEERPJ_APO_HEAD_TARGET, CHEERPJ_APO_HEAD_PATCHED)
        .replace(CHEERPJ_APO_WAKEUP_TARGET, CHEERPJ_APO_WAKEUP_PATCHED);
      code = code.slice(0, apoStart) + apoSlice + code.slice(apoEnd);
      renderPrio = true;
    }
  }

  const schedNoRaf = code.includes(CHEERPJ_APO_RAF_TARGET);
  if (schedNoRaf) {
    code = code.replace(CHEERPJ_APO_RAF_TARGET, CHEERPJ_APO_RAF_PATCHED);
  }

  let weakRefO1 = false;
  if (
    code.includes(CHEERPJ_WEAKREF_CLEAR_TARGET) &&
    code.includes(CHEERPJ_WEAKREF_ALE_REM_TARGET) &&
    code.includes(CHEERPJ_WEAKREF_ALE_INS_TARGET) &&
    code.includes(CHEERPJ_WEAKREF_AWW_REM_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_WEAKREF_CLEAR_TARGET, CHEERPJ_WEAKREF_CLEAR_PATCHED)
      .replace(CHEERPJ_WEAKREF_ALE_REM_TARGET, CHEERPJ_WEAKREF_ALE_REM_PATCHED)
      .replace(CHEERPJ_WEAKREF_ALE_INS_TARGET, CHEERPJ_WEAKREF_ALE_INS_PATCHED)
      .replace(CHEERPJ_WEAKREF_AWW_REM_TARGET, CHEERPJ_WEAKREF_AWW_REM_PATCHED);
    weakRefO1 = true;
  }

  const rtGuard = code.includes(CHEERPJ_RT_GUARD_TARGET);
  if (rtGuard) {
    code = code.replace(CHEERPJ_RT_GUARD_TARGET, CHEERPJ_RT_GUARD_PATCHED);
  }

  let fastNative = false;
  if (
    code.includes(CHEERPJ_TY_CACHE_TARGET) &&
    code.includes(CHEERPJ_APR_DIRECT_TARGET) &&
    code.includes(CHEERPJ_AP7_DIRECT_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_TY_CACHE_TARGET, CHEERPJ_TY_CACHE_PATCHED)
      .replace(CHEERPJ_APR_DIRECT_TARGET, CHEERPJ_APR_DIRECT_PATCHED)
      .replace(CHEERPJ_AP7_DIRECT_TARGET, CHEERPJ_AP7_DIRECT_PATCHED);
    fastNative = true;
  }

  const ytGuard = code.includes(CHEERPJ_YT_HEAD_TARGET);
  if (ytGuard) {
    code = code.replace(CHEERPJ_YT_HEAD_TARGET, CHEERPJ_YT_HEAD_PATCHED);
  }

  const profiler =
    ytGuard &&
    code.includes(CHEERPJ_N8_PROF_TARGET) &&
    code.includes(CHEERPJ_AAA_PROF_TARGET) &&
    code.includes(CHEERPJ_AZY_PROF_TARGET);
  if (profiler) {
    code = code
      .replace(CHEERPJ_N8_PROF_TARGET, CHEERPJ_N8_PROF_PATCHED)
      .replace(CHEERPJ_AAA_PROF_TARGET, CHEERPJ_AAA_PROF_PATCHED)
      .replace(CHEERPJ_AZY_PROF_TARGET, CHEERPJ_AZY_PROF_PATCHED);
  }

  const wasmMem1GB = enableWasmMem1GB && code.includes(CHEERPJ_MEM_DECL_TARGET);
  if (wasmMem1GB) {
    code = code.replace(CHEERPJ_MEM_DECL_TARGET, CHEERPJ_MEM_DECL_PATCHED);
  }

  const cheerpOSHook = code.includes(CHEERPJ_CHEERPOS_URL_TARGET);
  if (cheerpOSHook) {
    code = code.replace(CHEERPJ_CHEERPOS_URL_TARGET, CHEERPJ_CHEERPOS_URL_PATCHED);
  }

  const unsafeSubwordCas =
    code.includes(CHEERPJ_CF_DECL_TARGET) && code.includes(CHEERPJ_AP7_CF_TARGET);
  if (unsafeSubwordCas) {
    code = code
      .replace(CHEERPJ_CF_DECL_TARGET, `${CHEERPJ_UNSAFE_SUBWORD_HELPER}${CHEERPJ_CF_DECL_TARGET}`)
      .replace(CHEERPJ_AP7_CF_TARGET, CHEERPJ_AP7_CF_PATCHED);
  }

  const unsafeCompareAndExchangeInt = code.includes(CHEERPJ_UNSAFE_EXPORTS_TARGET);
  if (unsafeCompareAndExchangeInt) {
    code = code.replace(CHEERPJ_UNSAFE_EXPORTS_TARGET, CHEERPJ_UNSAFE_EXPORTS_PATCHED);
  }

  const callSiteTarget =
    code.includes(CHEERPJ_CALLSITE_AMV_TARGET) && code.includes(CHEERPJ_CALLSITE_EXPORTS_TARGET);
  if (callSiteTarget) {
    code = code
      .replace(CHEERPJ_CALLSITE_AMV_TARGET, CHEERPJ_CALLSITE_AMV_PATCHED)
      .replace(CHEERPJ_CALLSITE_EXPORTS_TARGET, CHEERPJ_CALLSITE_EXPORTS_PATCHED);
  }

  const ldcConstResolve =
    code.includes(CHEERPJ_LDC_AV_TARGET) &&
    code.includes(CHEERPJ_LDC_SV_HEAD_TARGET) &&
    code.includes(CHEERPJ_LDC_SV_TAIL_TARGET);
  if (ldcConstResolve) {
    code = code
      .replace(CHEERPJ_LDC_AV_TARGET, CHEERPJ_LDC_AV_PATCHED)
      .replace(CHEERPJ_LDC_SV_HEAD_TARGET, CHEERPJ_LDC_SV_HEAD_PATCHED)
      .replace(CHEERPJ_LDC_SV_TAIL_TARGET, CHEERPJ_LDC_SV_TAIL_PATCHED);
  }

  const condyBsmArgs =
    code.includes(CHEERPJ_CONDY_WS_TAIL_TARGET) && code.includes(CHEERPJ_CONDY_WS_CLS_TARGET);
  if (condyBsmArgs) {
    code = code
      .replace(CHEERPJ_CONDY_WS_TAIL_TARGET, CHEERPJ_CONDY_WS_TAIL_PATCHED)
      .replace(CHEERPJ_CONDY_WS_CLS_TARGET, CHEERPJ_CONDY_WS_CLS_PATCHED);
  }

  const scopedValueCache = code.includes(CHEERPJ_SCOPED_VALUE_JT_TARGET);
  if (scopedValueCache) {
    code = code.replace(CHEERPJ_SCOPED_VALUE_JT_TARGET, CHEERPJ_SCOPED_VALUE_JT_PATCHED);
  }

  const nsmeDetail = code.includes(CHEERPJ_NSME_DETAIL_TARGET);
  if (nsmeDetail) {
    code = code.replace(CHEERPJ_NSME_DETAIL_TARGET, CHEERPJ_NSME_DETAIL_PATCHED);
  }

  let classLoadWaiters = false;
  if (
    code.includes(CHEERPJ_PH_WAKE_TARGET) &&
    code.includes(CHEERPJ_MU_BJ_TARGET) &&
    code.includes(CHEERPJ_L7_CASE3_TARGET) &&
    code.includes(CHEERPJ_L7_CASE23_TARGET) &&
    code.includes(CHEERPJ_L7_CASE11_TARGET) &&
    code.includes(CHEERPJ_EE_WAKE_TARGET) &&
    code.includes(CHEERPJ_UJ_WAKE_TARGET) &&
    code.includes(CHEERPJ_NM_WAKE_TARGET) &&
    code.includes(CHEERPJ_HR_WAKE_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_PH_WAKE_TARGET, CHEERPJ_PH_WAKE_PATCHED)
      .replace(CHEERPJ_MU_BJ_TARGET, CHEERPJ_MU_BJ_PATCHED)
      .replace(CHEERPJ_L7_CASE3_TARGET, CHEERPJ_L7_CASE3_PATCHED)
      .replace(CHEERPJ_L7_CASE23_TARGET, CHEERPJ_L7_CASE23_PATCHED)
      .replace(CHEERPJ_L7_CASE11_TARGET, CHEERPJ_L7_CASE11_PATCHED)
      .replace(CHEERPJ_EE_WAKE_TARGET, CHEERPJ_EE_WAKE_PATCHED)
      .replace(CHEERPJ_UJ_WAKE_TARGET, CHEERPJ_UJ_WAKE_PATCHED)
      .replace(CHEERPJ_NM_WAKE_TARGET, CHEERPJ_NM_WAKE_PATCHED)
      .replace(CHEERPJ_HR_WAKE_TARGET, CHEERPJ_HR_WAKE_PATCHED);
    classLoadWaiters = true;
  }

  let monitorWeakMapGuard = 0;
  code = code.replace(CHEERPJ_MONITOR_WEAKMAP_RE, (_m, keyVar: string, valVar: string) => {
    monitorWeakMapGuard++;
    return `a44.get(${keyVar});if(${valVar}===undefined){if(${keyVar}===null||(typeof ${keyVar}!=="object"&&typeof ${keyVar}!=="function"))null.a;`;
  });

  let refPendingJava25 = false;
  if (
    code.includes(CHEERPJ_REF_AWW_HEAD_TARGET) &&
    code.includes(CHEERPJ_REF_AWW_TAIL_TARGET) &&
    code.includes(CHEERPJ_REF_ALE_TAIL_TARGET) &&
    code.includes(CHEERPJ_REF_AIU_TAIL_TARGET) &&
    code.includes(CHEERPJ_REF_EXPORTS_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_REF_AWW_HEAD_TARGET, CHEERPJ_REF_AWW_HEAD_PATCHED)
      .replace(CHEERPJ_REF_AWW_TAIL_TARGET, CHEERPJ_REF_AWW_TAIL_PATCHED)
      .replace(CHEERPJ_REF_ALE_TAIL_TARGET, CHEERPJ_REF_ALE_TAIL_PATCHED)
      .replace(CHEERPJ_REF_AIU_TAIL_TARGET, CHEERPJ_REF_AIU_TAIL_PATCHED)
      .replace(CHEERPJ_REF_EXPORTS_TARGET, CHEERPJ_REF_EXPORTS_PATCHED);
    refPendingJava25 = true;
  }

  const mojangExtFetch = code.includes(CHEERPJ_EXT_FETCH_TARGET);
  if (mojangExtFetch) {
    code = code.replace(CHEERPJ_EXT_FETCH_TARGET, CHEERPJ_EXT_FETCH_PATCHED);
  }

  const syscallEnosys = code.includes(CHEERPJ_SYSCALL_MISSING_TARGET);
  if (syscallEnosys) {
    code = code.replace(CHEERPJ_SYSCALL_MISSING_TARGET, CHEERPJ_SYSCALL_MISSING_PATCHED);
  }

  const stackFrameJava25 = code.includes(CHEERPJ_STACKFRAME_JAVA25_TARGET);
  if (stackFrameJava25) {
    code = code.replace(CHEERPJ_STACKFRAME_JAVA25_TARGET, CHEERPJ_STACKFRAME_JAVA25_PATCHED);
  }

  const workerImportScripts = code.includes(CHEERPJ_WORKER_IMPORTSCRIPTS_TARGET);
  if (workerImportScripts) {
    code = code.replace(CHEERPJ_WORKER_IMPORTSCRIPTS_TARGET, CHEERPJ_WORKER_IMPORTSCRIPTS_PATCHED);
  }

  const workerDocHidden = code.includes(CHEERPJ_DOCUMENT_HIDDEN_TARGET);
  if (workerDocHidden) {
    code = code.replaceAll(CHEERPJ_DOCUMENT_HIDDEN_TARGET, CHEERPJ_DOCUMENT_HIDDEN_PATCHED);
  }

  const fastCopyMem = code.includes(CHEERPJ_YD_JS_TARGET);
  if (fastCopyMem) {
    code = code.replace(CHEERPJ_YD_JS_TARGET, CHEERPJ_YD_JS_PATCHED);
  }

  const fastArrayCopy = code.includes(CHEERPJ_AGV_TYPED_TARGET);
  if (fastArrayCopy) {
    code = code.replace(CHEERPJ_AGV_TYPED_TARGET, CHEERPJ_AGV_TYPED_PATCHED);
  }

  return {
    code,
    ifaceDefault,
    unparkNull,
    parkClamp,
    gtLog,
    ytGuard,
    wasmMem1GB,
    zkKeys,
    irCache,
    mhFast,
    aMPFast,
    vhCount,
    g9Cache,
    unsafeArrFast,
    jgFast,
    jitOpt,
    ifaceVtableJit,
    mathIntrinsics,
    bgPreempt,
    rdtFast,
    renderPrio,
    schedNoRaf,
    weakRefO1,
    rtGuard,
    fastNative,
    cheerpOSHook,
    unsafeSubwordCas,
    unsafeCompareAndExchangeInt,
    callSiteTarget,
    ldcConstResolve,
    condyBsmArgs,
    scopedValueCache,
    nsmeDetail,
    classLoadWaiters,
    monitorWeakMapGuard,
    refPendingJava25,
    mojangExtFetch,
    syscallEnosys,
    stackFrameJava25,
    workerImportScripts,
    workerDocHidden,
    fastCopyMem,
    fastArrayCopy,
    profiler,
  };
}

function exposeCheerpJGlobals(m: CheerpJRuntimeModule): void {
  globalThis.cheerpjRunMain = m.cheerpjRunMain;
  globalThis.cheerpjRunJar = m.cheerpjRunJar;
  globalThis.cheerpjRunLibrary = m.cheerpjRunLibrary;
  globalThis.cheerpjCreateDisplay = m.cheerpjCreateDisplay;
  globalThis.cjFileBlob = m.cjFileBlob;
  globalThis.cjGetRuntimeResources = m.cjGetRuntimeResources;
  globalThis.cjGetProguardConfiguration = m.cjGetProguardConfiguration;
  globalThis.dumpMethod = m.dumpMethod;
  globalThis.dumpClass = m.dumpClass;
  globalThis.dumpVT = m.dumpVT;
  globalThis.dumpWasmGCObj = m.dumpWasmGCObj;
  globalThis.dumpAllThreads = m.dumpAllThreads;
}

function loadLegacyCheerpJScript(): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('CheerpJ legacy loader requires DOM document'));
  }
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${CHEERPJ_LOADER_URL}"]`,
    );
    if (existing) {
      if (typeof globalThis.cheerpjInit === 'function') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          cheerpjScriptPromise = null;
          reject(
            new Error(
              L(
                `CheerpJ 5.0 ローダーの読み込みに失敗しました: ${CHEERPJ_LOADER_URL}`,
                `Failed to load CheerpJ 5.0 loader: ${CHEERPJ_LOADER_URL}`,
              ),
            ),
          );
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = CHEERPJ_LOADER_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (typeof globalThis.cheerpjInit === 'function') {
        resolve();
      } else {
        cheerpjScriptPromise = null;
        reject(
          new Error(
            L(
              'CheerpJ loader.js が読み込まれましたが cheerpjInit が見つかりません。',
              'CheerpJ loader.js loaded, but cheerpjInit was not found.',
            ),
          ),
        );
      }
    };
    script.onerror = () => {
      cheerpjScriptPromise = null;
      reject(
        new Error(
          L(
            `CheerpJ 5.0 ローダーの取得に失敗しました: ${CHEERPJ_LOADER_URL}`,
            `Failed to fetch CheerpJ 5.0 loader: ${CHEERPJ_LOADER_URL}`,
          ),
        ),
      );
    };
    document.head.appendChild(script);
  });
}

export function ensureCheerpJLoader(onLog?: (entry: LogEntry) => void): Promise<void> {
  if (typeof globalThis.cheerpjInit === 'function') {
    return Promise.resolve();
  }
  if (cheerpjScriptPromise) {
    return cheerpjScriptPromise;
  }

  const cj3Url = `${CHEERPJ_BASE_URL}/cj3.js`;
  const wasmUrl = `${CHEERPJ_BASE_URL}/cj3.wasm`;
  const cheerpOsUrl = `${CHEERPJ_BASE_URL}/cheerpOS.js`;

  onLog?.({
    timestamp: Date.now(),
    level: 'info',
    source: 'launcher',
    message: L(
      `CheerpJ 5.0 ローダーを読み込み中: ${cj3Url}`,
      `Loading CheerpJ 5.0 loader: ${cj3Url}`,
    ),
  });

  cheerpjScriptPromise = (async () => {
    let cheerpOsBlobUrl: string | null = null;
    try {
      const [resp, wasmResp, cheerpOsResp] = await Promise.all([
        fetch(cj3Url),
        fetch(wasmUrl).catch(() => null),
        fetch(cheerpOsUrl).catch(() => null),
      ]);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} while fetching ${cj3Url}`);
      }
      const rawSource = await resp.text();

      let patchedWasmBuffer: ArrayBuffer | null = null;
      let canPatchWasmMem = false;
      if (wasmResp?.ok) {
        const wasmBytes = new Uint8Array(await wasmResp.arrayBuffer());
        if (patchCheerpJWasmMemoryLimit(wasmBytes)) {
          patchedWasmBuffer = wasmBytes.buffer;
          canPatchWasmMem = true;
        }
      }

      let cheerpOsPatchDesc = 'off';
      if (cheerpOsResp?.ok) {
        const cheerpOsSource = await cheerpOsResp.text();
        const patchedOs = patchCheerpOSSource(cheerpOsSource);
        if (typeof document === 'undefined') {
          const code = patchedOs.code;
          (globalThis as unknown as { __mwLoadCheerpOS?: () => void }).__mwLoadCheerpOS = () => {
            (0, eval)(code);
          };
        } else {
          cheerpOsBlobUrl = URL.createObjectURL(
            new Blob([patchedOs.code], { type: 'text/javascript' }),
          );
          (globalThis as unknown as { __mwCheerpOSUrl?: string }).__mwCheerpOSUrl = cheerpOsBlobUrl;
        }
        cheerpOsPatchDesc = `dns=${patchedOs.patchedDns},wake=${patchedOs.patchedInternalWake}`;
      }

      const report = patchCheerpJRuntimeSource(rawSource, canPatchWasmMem);

      const blob = new Blob([report.code], { type: 'text/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      let ns: CheerpJCj3Namespace;
      try {
        ns = (await import(/* @vite-ignore */ blobUrl)) as CheerpJCj3Namespace;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }

      if (typeof ns.default !== 'function') {
        throw new Error('CheerpJ cj3.js default export not found');
      }

      const patchMsg =
        L('CheerpJ 5.0 ランタイムパッチ適用', 'Applied CheerpJ 5.0 runtime patches') +
        ` (ifaceDefault=${report.ifaceDefault}, unparkNull=${report.unparkNull}, ` +
        `parkClamp=${report.parkClamp}, gtLog=${report.gtLog}, ytGuard=${report.ytGuard}, wasmMem1GB=${report.wasmMem1GB}, ` +
        `zkKeys=${report.zkKeys}, irCache=${report.irCache}, mhFast=${report.mhFast}[vh=${report.vhCount}], aMPFast=${report.aMPFast}, g9Cache=${report.g9Cache}, unsafeArrFast=${report.unsafeArrFast}, jgFast=${report.jgFast}, jitOpt=${report.jitOpt}, ` +
        `ifaceVtableJit=${report.ifaceVtableJit}, mathIntrinsics=${report.mathIntrinsics}, ` +
        `bgPreempt=${report.bgPreempt}, rdtFast=${report.rdtFast}, renderPrio=${report.renderPrio}, schedNoRaf=${report.schedNoRaf}, ` +
        `weakRefO1=${report.weakRefO1}, rtGuard=${report.rtGuard}, fastNative=${report.fastNative}, fastCopy=${report.fastCopyMem}/${report.fastArrayCopy}, profiler=${report.profiler}, cheerpOSHook=${report.cheerpOSHook}[${cheerpOsPatchDesc}], unsafeSubwordCas=${report.unsafeSubwordCas}, unsafeCmpExInt=${report.unsafeCompareAndExchangeInt}, callSiteTarget=${report.callSiteTarget}, ldcConst=${report.ldcConstResolve}, condyBsm=${report.condyBsmArgs}, scopedCache=${report.scopedValueCache}, nsmeDetail=${report.nsmeDetail}, classLoadWaiters=${report.classLoadWaiters}, monWmGuard=${report.monitorWeakMapGuard}, refPending25=${report.refPendingJava25}, mojangExtFetch=${report.mojangExtFetch}, syscallEnosys=${report.syscallEnosys}, stackFrameJava25=${report.stackFrameJava25}, worker=${report.workerImportScripts}/${report.workerDocHidden})`;
      console.info(patchMsg);
      onLog?.({
        timestamp: Date.now(),
        level: 'info',
        source: 'launcher',
        message: patchMsg,
      });

      let initializedModule: CheerpJRuntimeModule | null = null;
      globalThis.cheerpjInit = async (options: CheerpJInitOptions) => {
        if (initializedModule) {
          throw new Error('CheerpJ: Already initialized');
        }
        const m = await ns.default(
          patchedWasmBuffer && report.wasmMem1GB
            ? { buffer: patchedWasmBuffer }
            : { absPath: wasmUrl },
        );
        patchedWasmBuffer = null;
        initializedModule = m;
        exposeCheerpJGlobals(m);
        try {
          await m.cj3Init(options, CHEERPJ_BASE_URL, m);
        } finally {
          if (cheerpOsBlobUrl) {
            URL.revokeObjectURL(cheerpOsBlobUrl);
            cheerpOsBlobUrl = null;
          }
        }
      };
    } catch (err) {
      if (typeof document === 'undefined') {
        throw err instanceof Error ? err : new Error(String(err));
      }
      const warnMsg = L(
        `CheerpJ 5.0 パッチ済みローダー読み込みに失敗したため標準 loader.js にフォールバックします: ${err instanceof Error ? err.message : String(err)}`,
        `Failed to load patched CheerpJ 5.0 loader; falling back to standard loader.js: ${err instanceof Error ? err.message : String(err)}`,
      );
      console.warn(warnMsg);
      onLog?.({
        timestamp: Date.now(),
        level: 'warn',
        source: 'launcher',
        message: warnMsg,
      });
      await loadLegacyCheerpJScript();
    }
  })();

  return cheerpjScriptPromise;
}

async function fetchPublicJar(url: string, name: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(
      L(
        `public/${name} の取得に失敗しました (HTTP ${res.status})。"pnpm run build:shim" で JAR をビルドしてください。`,
        `Failed to fetch public/${name} (HTTP ${res.status}). Run "pnpm run build:shim" to build the JAR.`,
      ),
    );
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      L(
        `${name} が有効な JAR/ZIP アーカイブではありません。"pnpm run build:shim" の出力を確認してください。`,
        `${name} is not a valid JAR/ZIP archive. Check the output of "pnpm run build:shim".`,
      ),
    );
  }
  return bytes;
}

/**
 * CheerpJ 5.0's built-in CheerpJDataFolder ("/str/") only supports flat files directly
 * under "/str/<name>". Upgrading its mountOps & inodeOps in place preserves `instanceof
 * CheerpJDataFolder` while enabling full nested paths like `/str/jars/client.jar` and
 * `/str/assets/objects/<hh>/<hash>`.
 */
const LAZY_RAM_CACHE_LIMIT_BYTES = 256 * 1024;

function upgradeStrMountForDirectories(): StrMountHandle {
  const mounts = globalThis.cheerpjFSMounts;
  const FileDataCtor = globalThis.CheerpJFileData;
  const strMount = mounts?.find((m) => m.mountPoint === '/str/');

  if (!strMount || !FileDataCtor) {
    if (typeof globalThis.cheerpOSAddStringFile !== 'function') {
      throw new Error(L('CheerpOS VFS (/str/) が初期化されていません。', 'CheerpOS VFS (/str/) is not initialized.'));
    }
    const mountFile = (fullPath: string, data: Uint8Array): void => {
      globalThis.cheerpOSAddStringFile!(fullPath, data);
    };
    return {
      mountFile,
      mountLazyFile(fullPath, lazy) {
        void getCachedFile(lazy.sha1).then(async (cached) => {
          const bytes =
            cached && (!lazy.size || cached.bytes.byteLength === lazy.size)
              ? new Uint8Array(cached.bytes)
              : await fetchAndCacheResourceObject(lazy.sha1, lazy.size || undefined);
          mountFile(fullPath, bytes);
        });
      },
      ensureDir() {},
    };
  }

  const inflightLazyReads = new Map<string, Promise<Uint8Array | null>>();
  const loadLazyFileBytes = (path: string, lazy: LazyStrFileMeta): Promise<Uint8Array | null> => {
    const existing = inflightLazyReads.get(path);
    if (existing) return existing;

    const promise = (async (): Promise<Uint8Array | null> => {
      try {
        const cached = await getCachedFile(lazy.sha1);
        if (cached && (!lazy.size || cached.bytes.byteLength === lazy.size)) {
          return new Uint8Array(cached.bytes);
        }
        return await fetchAndCacheResourceObject(lazy.sha1, lazy.size || undefined);
      } catch {
        return null;
      } finally {
        inflightLazyReads.delete(path);
      }
    })();

    inflightLazyReads.set(path, promise);
    return promise;
  };

  if (!strMount.__minewebDirTree) {
    const dirTree = new Map<string, { inodeId: number; children: Set<string> }>();
    dirTree.set('', { inodeId: 1, children: new Set<string>() });

    // Preserve any existing flat entries in /str/
    for (const key of Object.keys(strMount.files)) {
      if (key.startsWith('/') && key.indexOf('/', 1) === -1) {
        dirTree.get('')!.children.add(key.slice(1));
      }
    }

    strMount.__minewebDirTree = dirTree;

    strMount.mountOps = {
      statAsync(mp, path, fileRef, cb) {
        const dir = dirTree.get(path);
        if (dir) {
          fileRef.permType = FileDataCtor.S_IFDIR | 0o555;
          fileRef.inodeId = dir.inodeId;
          cb();
          return;
        }
        if (Object.prototype.hasOwnProperty.call(mp.files, path)) {
          const file = mp.files[path];
          fileRef.fileLength = file.data ? file.data.length : file.lazy ? file.lazy.size : 0;
          fileRef.permType = FileDataCtor.S_IFREG | 0o444;
          fileRef.inodeId = file.inodeId;
        } else {
          fileRef.permType = 0;
        }
        cb();
      },
      listAsync(mp, path, fileRef, cb) {
        const dir = dirTree.get(path);
        if (!dir) {
          cb();
          return;
        }
        for (const child of dir.children) {
          fileRef.push(child);
        }
        // Also include any flat files added externally via cheerpOSAddStringFile("/str/x")
        if (path === '') {
          for (const key of Object.keys(mp.files)) {
            if (key.startsWith('/') && key.indexOf('/', 1) === -1) {
              const name = key.slice(1);
              if (!dir.children.has(name)) {
                fileRef.push(name);
              }
            }
          }
        }
        cb();
      },
      makeFileData(mp, path, _mode, _uid, _gid, cb) {
        const dir = dirTree.get(path);
        if (dir) {
          const fd = new FileDataCtor(
            mp,
            path,
            0,
            dir.inodeId | 0,
            FileDataCtor.S_IFDIR | 0o777,
            0,
            0,
            0,
          );
          fd.mount = mp.inodeOps;
          cb(fd);
          return;
        }
        if (!Object.prototype.hasOwnProperty.call(mp.files, path)) {
          cb(null);
          return;
        }
        const entry = mp.files[path];
        if (entry.data) {
          const fd = new FileDataCtor(
            mp,
            path,
            entry.data.length | 0,
            entry.inodeId | 0,
            FileDataCtor.S_IFREG | 0o444,
            0,
            0,
            0,
          );
          fd.mount = mp.inodeOps;
          fd.data = entry.data;
          cb(fd);
          return;
        }
        const lazy = entry.lazy;
        if (!lazy) {
          cb(null);
          return;
        }
        void loadLazyFileBytes(path, lazy).then(
          (bytes) => {
            if (!bytes) {
              cb(null);
              return;
            }
            if (bytes.byteLength <= LAZY_RAM_CACHE_LIMIT_BYTES) {
              entry.data = bytes;
            }
            const fd = new FileDataCtor(
              mp,
              path,
              bytes.length | 0,
              entry.inodeId | 0,
              FileDataCtor.S_IFREG | 0o444,
              0,
              0,
              0,
            );
            fd.mount = mp.inodeOps;
            fd.data = bytes;
            cb(fd);
          },
          () => {
            cb(null);
          },
        );
      },
      createDirAsync: null,
      renameAsync: null,
      linkAsync: null,
      unlinkAsync: null,
    };

    strMount.inodeOps = {
      readAsync(fileData, fileOffset, buf, off, len, _flags, cb) {
        const src = fileData.data;
        if (!src) {
          cb(0);
          return;
        }
        const remaining = src.length - fileOffset;
        const toRead = Math.min(len, Math.max(0, remaining));
        if (toRead === 0) {
          cb(0);
          return;
        }
        if (buf instanceof Uint8Array || ArrayBuffer.isView(buf)) {
          const target = buf as Uint8Array;
          target.set(src.subarray(fileOffset, fileOffset + toRead), off >>> 0);
        } else {
          for (let i = 0; i < toRead; i++) {
            buf[(off + i) >>> 0] = src[(fileOffset + i) | 0];
          }
        }
        cb(toRead);
      },
      writeAsync: null,
      close: null,
    };
  }

  const dirTree = strMount.__minewebDirTree;

  const ensureParentDirs = (relPath: string): void => {
    const parts = relPath.split('/').filter(Boolean);
    if (parts.length === 0) return;

    let currentDir = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      dirTree.get(currentDir)!.children.add(seg);
      const nextDir = `${currentDir}/${seg}`;
      if (!dirTree.has(nextDir)) {
        const dirInode = strMount.lastInode | 0;
        strMount.lastInode = (strMount.lastInode + 1) | 0;
        dirTree.set(nextDir, { inodeId: dirInode, children: new Set<string>() });
      }
      currentDir = nextDir;
    }
    dirTree.get(currentDir)!.children.add(parts[parts.length - 1]);
  };

  const registerStrEntry = (
    fullPath: string,
    record: { data?: Uint8Array; lazy?: LazyStrFileMeta },
  ): void => {
    if (!fullPath.startsWith('/str/')) {
      throw new Error(`Unsupported VFS path (expected /str/...): ${fullPath}`);
    }
    const relPath = fullPath.slice('/str'.length); // starts with '/'
    ensureParentDirs(relPath);
    const inodeId = strMount.lastInode | 0;
    strMount.lastInode = (strMount.lastInode + 1) | 0;
    strMount.files[relPath] = { inodeId, ...record };
    strMount.clearCached(relPath);
  };

  return {
    mountFile(fullPath: string, data: Uint8Array): void {
      registerStrEntry(fullPath, { data });
    },
    mountLazyFile(fullPath: string, lazy: LazyStrFileMeta): void {
      registerStrEntry(fullPath, { lazy });
    },
    ensureDir(fullPath: string): void {
      if (!fullPath.startsWith('/str/')) {
        throw new Error(`Unsupported VFS path (expected /str/...): ${fullPath}`);
      }
      const relPath = fullPath.slice('/str'.length);
      const parts = relPath.split('/').filter(Boolean);
      let currentDir = '';
      for (const seg of parts) {
        dirTree.get(currentDir)!.children.add(seg);
        const nextDir = `${currentDir}/${seg}`;
        if (!dirTree.has(nextDir)) {
          const dirInode = strMount.lastInode | 0;
          strMount.lastInode = (strMount.lastInode + 1) | 0;
          dirTree.set(nextDir, { inodeId: dirInode, children: new Set<string>() });
        }
        currentDir = nextDir;
      }
    },
  };
}

async function tryEnsureWasmComputeKernels(
  computePool: ComputePool | undefined,
  log: (level: 'info' | 'warn' | 'error', message: string) => void,
): Promise<void> {
  try {
    if (!globalThis.__mwKernels) {
      const k = installGlobalComputeKernels(computePool);
      const st = k.getStats();
      log(
        'info',
        `[ComputeKernels] Installed globalThis.__mwKernels (backend=${st.backend}, simd=${st.simdEnabled}, sab=${st.sabParallelEnabled})`,
      );
    } else if (computePool) {
      attachComputePoolToKernels(computePool);
    }
  } catch (err) {
    log(
      'warn',
      `[ComputeKernels] Skipped optional Wasm SIMD128 kernel init (JS fallback active): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function tryUpgradeFilesMountToOpfs(
  log: (level: 'info' | 'warn' | 'error', message: string) => void,
): Promise<void> {
  if (typeof document !== 'undefined') {
    globalThis.__mwOpfsVfsEnabled = false;
    return;
  }
  try {
    const res = await upgradeFilesMountToOpfs({ onLog: log });
    globalThis.__mwOpfsVfsEnabled = Boolean(res.enabled);
    if (res.enabled) {
      log(
        'info',
        `[OPFS VFS] Upgraded CheerpOS /files/ mount to OPFS SyncAccessHandle (migratedFiles=${res.migratedFiles})`,
      );
    } else {
      log(
        'info',
        `[OPFS VFS] Using default CheerpOS IndexedDB /files/ mount (${res.reason ?? 'OPFS unavailable'})`,
      );
    }
  } catch (err) {
    globalThis.__mwOpfsVfsEnabled = false;
    log(
      'warn',
      `[OPFS VFS] Failed to upgrade /files/ mount (falling back to IndexedDB): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function yieldToBrowser(): Promise<void> {
  return new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, 0);
  });
}

/**
 * Execute CheerpJ 5.0 + Minecraft 26.4 runtime on the calling thread (either Main Thread
 * fallback or Dedicated Game Worker with OffscreenCanvas).
 */
export async function runMinecraftRuntime(
  options: RuntimeLaunchOptions,
): Promise<{ exitCode: number }> {
  if (cheerpjInitialized) {
    throw new Error(
      L(
        'CheerpJ 5.0 JVM はページセッションにつき 1 回のみ初期化できます。再起動するにはページをリロードしてください。',
        'CheerpJ 5.0 JVM can only be initialized once per page session. Reload the page to launch again.',
      ),
    );
  }

  const { bundle, auth, canvas, launchWidth, launchHeight, inputBridge, audioBridge, computePool, callbacks } = options;
  if (typeof window !== 'undefined') {
    (globalThis as unknown as { __mwExtensionFetch?: typeof extensionFetch }).__mwExtensionFetch =
      extensionFetch;
  }

  const log = (level: 'info' | 'warn' | 'error', message: string): void => {
    callbacks?.onLog?.({
      timestamp: Date.now(),
      level,
      source: 'launcher',
      message,
    });
  };

  const setStage = (stage: BootStage, detail: string): void => {
    callbacks?.onStage?.(stage, detail);
    log('info', `[${stage}] ${detail}`);
  };

  const graphicsPref = options.graphicsBackend ?? getStoredGraphicsBackend();
  let activeCanvas: HTMLCanvasElement | OffscreenCanvas = canvas;
  let webGpuSession: WebGpuSession | null = null;
  let webGpuWorker: WebGpuWorkerHandle | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let resolvedGraphics: ResolvedGraphicsBackend = 'webgl2';

  const hostCallbacks: MineWebCanvasHost = {
    canvas: activeCanvas,
    getGl: () => gl,
    getWebGpu: () => webGpuSession,
    inputBridge,
    audioBridge,
    computePool,
    onStats: callbacks?.onStats,
    onLog: (level, msg) => {
      callbacks?.onLog?.({
        timestamp: Date.now(),
        level,
        source: 'native',
        message: msg,
      });
    },
    onWindowTitle: callbacks?.onWindowTitle,
    onPointerLockChange: callbacks?.onPointerLockChange,
    onRelativeMouseModeChange: callbacks?.onRelativeMouseModeChange,
    onTextInputChange: callbacks?.onTextInputChange,
    onInputEmitterReady: callbacks?.onInputEmitterReady,
    onFrameSwapped: callbacks?.onFrameSwapped,
    onDiagnostics: callbacks?.onDiagnostics,
    onOpenFileManager: callbacks?.onOpenFileManager,
    onVfsBridgeReady: callbacks?.onVfsBridgeReady,
    onGamepadChange: callbacks?.onGamepadChange,
  };

  // Kick off CheerpJ loader, shim JARs, and shader cache preload in parallel with WebGPU worker init
  const isFabric = options.loader === 'fabric' && Boolean(options.fabric);
  const preloadRuntimePromise = Promise.all([
    ensureCheerpJLoader(callbacks?.onLog),
    fetchPublicJar(LWJGL_SHIM_JAR_URL, 'lwjgl-web-shim.jar'),
    isFabric ? fetchPublicJar(GAME_SHIM_JAR_URL, 'mineweb-game-shim.jar') : Promise.resolve(null),
    isFabric ? fetchPublicJar(COMPAT_FABRIC_JAR_URL, 'mineweb-compat-fabric.jar') : Promise.resolve(null),
    !isFabric ? fetchPublicJar(COMPAT_VANILLA_JAR_URL, 'mineweb-compat-vanilla.jar') : Promise.resolve(null),
    graphicsPref !== 'webgl2'
      ? fetchPublicJar(
          isFabric ? WEBGPU_FABRIC_JAR_URL : WEBGPU_SHIM_JAR_URL,
          isFabric ? 'mineweb-webgpu-fabric.jar' : 'mineweb-webgpu-shim.jar',
        ).catch(() => null)
      : Promise.resolve(null),
    isFabric && computePool?.sections?.visibility
      ? fetchPublicJar('/mineweb-visibility-fabric.jar', 'mineweb-visibility-fabric.jar')
      : Promise.resolve(null),
    preloadShaderCache(),
  ]);

  let canvasNeedsReplacement = false;
  const ensureCleanCanvas = async (): Promise<boolean> => {
    if (!canvasNeedsReplacement) return true;
    if (
      typeof HTMLCanvasElement !== 'undefined' &&
      activeCanvas instanceof HTMLCanvasElement
    ) {
      const fresh = activeCanvas.cloneNode(false) as HTMLCanvasElement;
      fresh.width = activeCanvas.width || launchWidth;
      fresh.height = activeCanvas.height || launchHeight;
      activeCanvas.replaceWith(fresh);
      activeCanvas = fresh;
      hostCallbacks.canvas = activeCanvas;
      canvasNeedsReplacement = false;
      return true;
    }
    if (options.requestFreshCanvas) {
      const fresh = await options.requestFreshCanvas(launchWidth, launchHeight);
      if (fresh) {
        activeCanvas = fresh;
        hostCallbacks.canvas = activeCanvas;
        canvasNeedsReplacement = false;
        return true;
      }
    }
    return false;
  };

  const allowFallbackAdapter = graphicsPref === 'webgpu';
  if (graphicsPref === 'auto' || graphicsPref === 'webgpu') {
    if (
      typeof document === 'undefined' &&
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      activeCanvas instanceof OffscreenCanvas
    ) {
      const workerInit = await initWebGpuRenderWorker(activeCanvas, hostCallbacks, {
        allowFallbackAdapter,
      });
      webGpuWorker = workerInit.handle;
      if (webGpuWorker) {
        resolvedGraphics = 'webgpu';
        // Avoid reading/mutating transferred OffscreenCanvas dimensions in sdl.ts
        let virtualW = launchWidth;
        let virtualH = launchHeight;
        activeCanvas = {
          get width() {
            return inputBridge?.getMetrics().bufferWidth || virtualW;
          },
          set width(v: number) {
            virtualW = v | 0;
            inputBridge?.setCanvasBufferSize(virtualW, virtualH);
          },
          get height() {
            return inputBridge?.getMetrics().bufferHeight || virtualH;
          },
          set height(v: number) {
            virtualH = v | 0;
            inputBridge?.setCanvasBufferSize(virtualW, virtualH);
          },
        } as unknown as OffscreenCanvas;
        hostCallbacks.canvas = activeCanvas;
        hostCallbacks.webGpuOverrideNatives = webGpuWorker.natives;
        log('info', `[WebGPU] Dedicated Render Worker active (${webGpuWorker.caps.adapterName})`);
      } else {
        if (workerInit.returnedCanvas) {
          activeCanvas = workerInit.returnedCanvas;
          hostCallbacks.canvas = activeCanvas;
        }
        if (workerInit.canvasNeedsReplacement) {
          canvasNeedsReplacement = true;
        }
        if (workerInit.error) {
          log('warn', `[WebGPU] Render Worker init skipped/failed: ${workerInit.error}`);
        }
      }
    }
    if (!webGpuWorker) {
      const canvasReadyForDirectGpu = await ensureCleanCanvas();
      if (canvasReadyForDirectGpu) {
        let directTouched = false;
        webGpuSession = await initWebGpuSession(activeCanvas, {
          allowFallbackAdapter,
          onCanvasTouched: () => {
            directTouched = true;
          },
        });
        if (!webGpuSession && directTouched) {
          canvasNeedsReplacement = true;
        }
      }
      if (webGpuSession) {
        resolvedGraphics = 'webgpu';
      } else if (graphicsPref === 'webgpu') {
        throw new Error(
          L(
            'WebGPU コンテキストを初期化できませんでした。WebGPU 対応ブラウザで起動するか、描画APIを「Auto」または「WebGL2」に変更してください。',
            'Failed to initialize WebGPU context. Use a WebGPU-capable browser or switch Graphics API to "Auto" or "WebGL2".',
          ),
        );
      } else {
        log('info', L('WebGPU が利用できないため WebGL2 へフォールバックします。', 'WebGPU unavailable; falling back to WebGL2.'));
      }
    }
  }

  if (resolvedGraphics === 'webgl2') {
    const glOptTiers: Array<WebGLContextAttributes | undefined> = [
      {
        alpha: false,
        depth: true,
        stencil: true,
        antialias: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      },
      {
        depth: true,
        stencil: true,
        antialias: false,
        preserveDrawingBuffer: false,
      },
      undefined,
    ];
    const tryAcquireWebGl2 = (target: HTMLCanvasElement | OffscreenCanvas): WebGL2RenderingContext | null => {
      for (const opts of glOptTiers) {
        try {
          const ctx = (
            opts ? target.getContext('webgl2', opts) : target.getContext('webgl2')
          ) as WebGL2RenderingContext | null;
          if (ctx) return ctx;
        } catch {
          // Neutered or context-locked canvas; caller will request a fresh canvas.
          return null;
        }
      }
      return null;
    };

    await ensureCleanCanvas();
    gl = tryAcquireWebGl2(activeCanvas);
    if (!gl && graphicsPref === 'auto') {
      canvasNeedsReplacement = true;
      if (await ensureCleanCanvas()) {
        gl = tryAcquireWebGl2(activeCanvas);
      }
    }
    if (!gl) {
      throw new Error(
        L(
          'WebGL2 コンテキストを初期化できませんでした。ブラウザのハードウェアアクセラレーションが有効か確認するか、設定で実行モードを「Main Thread」に変更して再試行してください。',
          'Failed to initialize WebGL2 context. Ensure hardware acceleration is enabled in your browser, or switch Execution Mode to "Main Thread" in Settings and retry.',
        ),
      );
    }
  }

  setStage('loading-runtime', L('CheerpJ 5.0 と lwjgl-web-shim.jar を準備中...', 'Preparing CheerpJ 5.0 and lwjgl-web-shim.jar...'));
  const [, shimBytes, gameShimBytes, compatFabricBytes, compatVanillaBytes, eagerWebgpuJarBytes, visibilityBytes] =
    await preloadRuntimePromise;
  const webgpuJarBytes =
    resolvedGraphics === 'webgpu'
      ? eagerWebgpuJarBytes ??
        (await fetchPublicJar(
          isFabric ? WEBGPU_FABRIC_JAR_URL : WEBGPU_SHIM_JAR_URL,
          isFabric ? 'mineweb-webgpu-fabric.jar' : 'mineweb-webgpu-shim.jar',
        ))
      : null;

  setStage(
    'fetching-shim',
    L(
      `lwjgl-web-shim.jar 取得完了 (${shimBytes.byteLength.toLocaleString()} bytes)`,
      `Fetched lwjgl-web-shim.jar (${shimBytes.byteLength.toLocaleString()} bytes)`,
    ),
  );

  hostCallbacks.canvas = activeCanvas;
  const natives = createAllWebNatives(hostCallbacks);

  setStage('init-jvm', L('CheerpJ 5.0 (Java 25) JVM を初期化中...', 'Initializing CheerpJ 5.0 (Java 25) JVM...'));
  installCheerpJJitOverflowGuard(
    (name, len) => {
      const msg = L(
        `CheerpJ JIT uint8 register overflow 検出 (${name}, ${len.toLocaleString()} bytes) -> インタプリタ実行へフォールバック`,
        `CheerpJ JIT uint8 register overflow detected (${name}, ${len.toLocaleString()} bytes) -> falling back to interpreter`,
      );
      console.info(msg);
      log('info', msg);
    },
    (count) => {
      if (count <= 3 || count % 5 === 0) {
        const msg = L(
          `CheerpJ JIT inlined try/catch SyntaxError 自動修復累計: ${count}`,
          `CheerpJ JIT inlined try/catch SyntaxError auto-repaired total: ${count}`,
        );
        console.info(msg);
        log('info', msg);
      }
    },
  );
  const fabricBundle = isFabric ? options.fabric! : null;
  const modJars = isFabric ? (options.mods ?? []) : [];
  const targetMainClass = fabricBundle?.mainClass || bundle.mainClass || 'net.minecraft.client.main.Main';

  const shimVfsPath = '/str/jars/lwjgl-web-shim.jar';
  const mojangLwjglVfsPaths = bundle.libraries
    .filter((lib) => lib.name.startsWith('org.lwjgl:'))
    .map((lib) => `/str/jars/${lib.vfsName}`);
  const fabricSystemLibraries = [shimVfsPath, ...mojangLwjglVfsPaths];

  // CRITICAL: Do NOT set org.lwjgl.system.SharedLibraryExtractPath, jna.tmpdir, or io.netty.native.workdir.
  // Leaving them unset ensures NativeLibrariesBootstrap.createAndCheckDirectory skips FileChannel.tryLock.
  const javaProperties = [
    'java.awt.headless=true',
    'io.netty.noUnsafe=true',
    'io.netty.noNative=true',
    'minecraft.launcher.brand=mineweb',
    'minecraft.launcher.version=26.4',
    'log4j.configurationFile=/str/log4j2-mineweb.xml',
    'log4j2.disableJmx=true',
    'oshi.properties.file=/str/os/oshi.properties',
    'oshi.os.linux.allowudev=false',
    'java.nio.file.spi.DefaultFileSystemProvider=org.lwjgl.system.MineWebFileSystemProvider',
    'java.nio.channels.spi.SelectorProvider=org.lwjgl.system.MineWebSelectorProvider',
    'max.bg.threads=2',
    `mineweb.mainClass=${targetMainClass}`,
    `mineweb.graphicsBackend=${resolvedGraphics}`,
  ];

  if (fabricBundle) {
    javaProperties.push(
      `fabric.systemLibraries=${fabricSystemLibraries.join(':')}`,
      'fabric.modsFolder=/str/mods',
      'fabric.noGui=true',
      'fabric.gameJarPath.client=/str/jars/client.jar',
      `fabric.gameVersion=${bundle.versionId}`,
      ...fabricBundle.jvmProperties,
    );
    if (resolvedGraphics === 'webgpu') {
      javaProperties.push('fabric.addMods=/str/jars/mineweb-webgpu-fabric.jar');
    }
  }

  const quickPlay = options.network?.serverAddress
    ? resolveQuickPlayTarget(options.network.serverAddress)
    : null;

  configureMineWebNet({
    proxyMode: options.network?.proxyMode ?? 'direct',
    proxyUrl: options.network?.proxyUrl ?? '',
    proxyToken: options.network?.proxyToken,
    quickPlayServer: options.network?.serverAddress,
    authMode: auth.mode,
    onLog: (level, msg) => log(level, msg),
  });
  (globalThis as unknown as { __mwFetchJavaHttp?: typeof fetchJavaHttp }).__mwFetchJavaHttp =
    fetchJavaHttp;
  (globalThis as unknown as { __mwCreateAes128Cfb8?: typeof createAes128Cfb8 }).__mwCreateAes128Cfb8 =
    createAes128Cfb8;

  await globalThis.cheerpjInit!({
    version: 25,
    javaProperties,
    natives,
  });
  cheerpjInitialized = true;

  if (typeof globalThis.cheerpjRunMain !== 'function') {
    throw new Error(
      L(
        'CheerpJ 初期化後に cheerpjRunMain が見つかりませんでした。',
        'cheerpjRunMain was not found after CheerpJ initialization.',
      ),
    );
  }

  setStage(
    'mounting-vfs',
    L(
      'CheerpOS 仮想ファイルシステム (/str/) に JAR とアセットをマウント中...',
      'Mounting JARs and assets to CheerpOS VFS (/str/)...',
    ),
  );
  const { mountFile, mountLazyFile, ensureDir } = upgradeStrMountForDirectories();
  hostCallbacks.mountVfsFile = mountFile;

  await tryUpgradeFilesMountToOpfs(log);
  await tryEnsureWasmComputeKernels(computePool, log);

  mountFile('/str/log4j2-mineweb.xml', new TextEncoder().encode(MINEWEB_LOG4J2_XML));

  // Virtual Linux procfs/sysfs/etc for OSHI so SystemReport & F3 display real browser hardware info cleanly.
  {
    const enc = new TextEncoder();
    const mountText = (p: string, s: string) => mountFile(p, enc.encode(s));
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const cpuCount = Math.max(1, Math.min(64, Number(nav?.hardwareConcurrency) || 4));
    const memGiB = Math.max(
      2,
      Math.min(64, Number((nav as { deviceMemory?: number } | undefined)?.deviceMemory) || 4),
    );
    const memKB = Math.round(memGiB * 1024 * 1024);
    const ua = nav?.userAgent ?? '';
    const platTag = /Mac OS X|Macintosh/i.test(ua)
      ? 'macOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /CrOS/i.test(ua)
          ? 'ChromeOS'
          : /Android/i.test(ua)
            ? 'Android'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'Browser';
    const cpuModel = `WebAssembly CPU (${platTag})`;
    const rangeStr = cpuCount > 1 ? `0-${cpuCount - 1}` : '0';

    mountText(
      '/str/os/oshi.properties',
      [
        'oshi.util.proc.path=/str/os/proc',
        'oshi.util.sys.path=/str/os/sys',
        'oshi.os.linux.allowudev=false',
        'oshi.os.linux.allowsystemd=false',
        'oshi.os.linux.procfs.logwarning=false',
      ].join('\n') + '\n',
    );

    const cpuInfoParts: string[] = [];
    const statLines: string[] = ['cpu  100 0 50 1000 0 0 0 0 0 0'];
    for (let i = 0; i < cpuCount; i++) {
      cpuInfoParts.push(
        [
          `processor\t: ${i}`,
          'vendor_id\t: Browser',
          'cpu family\t: 6',
          'model\t\t: 1',
          `model name\t: ${cpuModel}`,
          'stepping\t: 0',
          'cpu MHz\t\t: 2400.000',
          'cache size\t: 4096 KB',
          'physical id\t: 0',
          `siblings\t: ${cpuCount}`,
          `core id\t\t: ${i}`,
          `cpu cores\t: ${cpuCount}`,
        ].join('\n'),
      );
      statLines.push(`cpu${i} 10 0 5 100 0 0 0 0 0 0`);
      mountText(`/str/os/sys/devices/system/cpu/cpu${i}/topology/physical_package_id`, '0\n');
      mountText(`/str/os/sys/devices/system/cpu/cpu${i}/topology/core_id`, `${i}\n`);
      mountText(`/str/os/sys/devices/system/cpu/cpu${i}/topology/thread_siblings_list`, `${i}\n`);
      mountText(`/str/os/sys/devices/system/cpu/cpu${i}/cpufreq/cpuinfo_max_freq`, '2400000\n');
    }
    const bootEpochSec = Math.floor(Date.now() / 1000) - 60;
    statLines.push(`btime ${bootEpochSec}`, 'processes 1', 'procs_running 1', 'procs_blocked 0');

    mountText('/str/os/proc/cpuinfo', cpuInfoParts.join('\n\n') + '\n');
    mountText('/str/os/proc/stat', statLines.join('\n') + '\n');
    mountText(
      '/str/os/proc/meminfo',
      [
        `MemTotal:       ${memKB} kB`,
        `MemFree:        ${Math.floor(memKB / 2)} kB`,
        `MemAvailable:   ${Math.floor(memKB / 2)} kB`,
        'Buffers:               0 kB',
        'Cached:                0 kB',
        'SwapTotal:             0 kB',
        'SwapFree:              0 kB',
      ].join('\n') + '\n',
    );
    mountText('/str/os/proc/version', `Linux version 6.0.0-mineweb (${platTag}) (WebAssembly CheerpJ 5.0) #1 SMP\n`);
    mountText('/str/os/proc/uptime', '60.00 60.00\n');
    mountText('/str/os/proc/self/stat', '1 (minecraft) R 0 1 1 0 -1 4194304 0 0 0 0 10 5 0 0 20 0 1 0 1 2147483648 262144 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0\n');
    mountText('/str/os/proc/self/status', 'Name:\tminecraft\nState:\tR (running)\nPid:\t1\nPPid:\t0\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\t1000\t1000\t1000\nVmSize:\t2097152 kB\nVmRSS:\t1048576 kB\nThreads:\t4\n');
    mountText('/str/os/proc/self/cmdline', 'minecraft\0');
    mountText('/str/os/proc/self/cgroup', '0::/\n');
    mountText('/str/os/sys/devices/system/cpu/present', `${rangeStr}\n`);
    mountText('/str/os/sys/devices/system/cpu/online', `${rangeStr}\n`);
    mountText('/str/os/sys/devices/system/cpu/possible', `${rangeStr}\n`);
    mountText(
      '/str/os/etc/os-release',
      `NAME="MonaLauncher Web"\nVERSION="26.4 (${platTag})"\nID=mineweb\nVERSION_ID="26.4"\nPRETTY_NAME="MonaLauncher Web (${platTag})"\n`,
    );
    mountText(
      '/str/os/etc/lsb-release',
      `DISTRIB_ID=MonaLauncher\nDISTRIB_RELEASE=26.4\nDISTRIB_DESCRIPTION="MonaLauncher Web (${platTag})"\n`,
    );
  }

  const classPathEntries: string[] = [];

  // 1. lwjgl-web-shim.jar MUST come FIRST on the classpath
  mountFile(shimVfsPath, shimBytes);
  classPathEntries.push(shimVfsPath);

  // 2. Fabric Loader + ASM + Mixin jars (before client.jar and Mojang libs so Fabric ASM wins)
  if (fabricBundle) {
    for (const lib of fabricBundle.libraries) {
      const libVfsPath = `/str/jars/${lib.vfsName}`;
      mountFile(libVfsPath, lib.bytes);
      classPathEntries.push(libVfsPath);
    }
  }

  // 2a. Vanilla browser compat overrides (MUST come before client.jar)
  if (!fabricBundle && compatVanillaBytes) {
    const compatVanillaVfsPath = '/str/jars/mineweb-compat-vanilla.jar';
    mountFile(compatVanillaVfsPath, compatVanillaBytes);
    classPathEntries.push(compatVanillaVfsPath);
  }

  // 2b. Vanilla WebGPU VulkanBackend override (MUST come before client.jar)
  if (!fabricBundle && resolvedGraphics === 'webgpu' && webgpuJarBytes) {
    const webgpuVfsPath = '/str/jars/mineweb-webgpu-shim.jar';
    mountFile(webgpuVfsPath, webgpuJarBytes);
    classPathEntries.push(webgpuVfsPath);
  }

  // 3. Mojang client.jar
  const clientVfsPath = '/str/jars/client.jar';
  mountFile(clientVfsPath, bundle.clientJar.bytes);
  classPathEntries.push(clientVfsPath);

  // 3b. Game-layer browser shims (e.g. oshi.util.ExecutingCommand) for Fabric KnotClassLoader
  if (fabricBundle && gameShimBytes) {
    const gameShimVfsPath = '/str/jars/mineweb-game-shim.jar';
    mountFile(gameShimVfsPath, gameShimBytes);
    classPathEntries.push(gameShimVfsPath);
  }

  // 4. Pure-Java libraries + fallback LWJGL jars
  for (const lib of bundle.libraries) {
    const libVfsPath = `/str/jars/${lib.vfsName}`;
    mountFile(libVfsPath, lib.bytes);
    classPathEntries.push(libVfsPath);
  }

  // 5. Fabric /str/mods directory, compat/WebGPU mixin mod JARs, and enabled Mod JARs
  if (fabricBundle) {
    ensureDir('/str/mods');
    if (compatFabricBytes) {
      mountFile('/str/mods/mineweb-compat-fabric.jar', compatFabricBytes);
    }
    if (resolvedGraphics === 'webgpu' && webgpuJarBytes) {
      mountFile('/str/jars/mineweb-webgpu-fabric.jar', webgpuJarBytes);
    }
    if (visibilityBytes) {
      mountFile('/str/mods/mineweb-visibility-fabric.jar', visibilityBytes);
    }
    const usedNames = new Set<string>([
      'mineweb-compat-fabric.jar',
      'mineweb-visibility-fabric.jar',
    ]);
    for (let i = 0; i < modJars.length; i++) {
      const mod = modJars[i];
      let fileName = mod.fileName.endsWith('.jar') ? mod.fileName : `${mod.fileName}.jar`;
      if (usedNames.has(fileName)) {
        fileName = `${fileName.slice(0, -4)}-${i}.jar`;
      }
      usedNames.add(fileName);
      mountFile(`/str/mods/${fileName}`, mod.bytes);
    }
    if (modJars.length > 0) {
      log(
        'info',
        L(
          `Fabric Mod をマウントしました (${modJars.length} 件): ${modJars.map((m) => m.name).join(', ')}`,
          `Mounted ${modJars.length} Fabric mod${modJars.length === 1 ? '' : 's'}: ${modJars.map((m) => m.name).join(', ')}`,
        ),
      );
    }
  }

  // 4. Asset index JSON (34.json)
  const indexVfsPath = `/str/assets/indexes/${bundle.assetIndexId}.json`;
  mountFile(indexVfsPath, bundle.assetIndexBytes);

  // 5. Asset objects (/str/assets/objects/<hh>/<hash>)
  let lazyAssets = 0;
  let eagerAssets = 0;
  for (let i = 0; i < bundle.assets.length; i++) {
    const asset = bundle.assets[i];
    const hh = asset.hash.slice(0, 2);
    const vfsPath = `/str/assets/objects/${hh}/${asset.hash}`;
    if (asset.bytes && !asset.lazyInCache) {
      mountFile(vfsPath, asset.bytes);
      eagerAssets++;
    } else {
      mountLazyFile(vfsPath, {
        sha1: asset.hash,
        size: asset.size,
        key: `assets/objects/${hh}/${asset.hash}`,
      });
      lazyAssets++;
    }
    if ((i + 1) % 1000 === 0) {
      setStage(
        'mounting-vfs',
        L(
          `アセットを VFS にマウント中 (${i + 1} / ${bundle.assets.length})...`,
          `Mounting assets to VFS (${i + 1} / ${bundle.assets.length})...`,
        ),
      );
      await yieldToBrowser();
    }
  }

  const classPath = classPathEntries.join(':');
  const entryClass = 'org.lwjgl.system.MineWebLauncher';

  const args: string[] = [
    '--username',
    auth.username,
    '--version',
    bundle.versionId,
    '--gameDir',
    '/files/.minecraft',
    '--assetsDir',
    '/str/assets',
    '--assetIndex',
    bundle.assetIndexId,
    '--uuid',
    auth.uuid,
    '--accessToken',
    auth.accessToken,
    '--versionType',
    bundle.versionType || 'release',
    '--width',
    String(launchWidth),
    '--height',
    String(launchHeight),
    '--graphicsBackend',
    resolvedGraphics === 'webgpu' ? 'vulkan' : 'opengl',
  ];

  if (auth.mode === 'demo') {
    args.push('--demo');
  } else if (auth.mode === 'offline') {
    args.push('--offlineDeveloperMode');
  }
  if (auth.xuid) {
    args.push('--xuid', auth.xuid);
  }
  const serverAddr = quickPlay?.mcArg || options.network?.serverAddress?.trim();
  if (serverAddr && auth.mode !== 'demo') {
    args.push('--quickPlayMultiplayer', serverAddr);
  }

  const redactedArgs = args.map((val, idx) =>
    idx > 0 && args[idx - 1] === '--accessToken' ? '***' : val,
  );
  const computeStats = computePool?.getStats();
  log(
    'info',
    `Execution: ${inputBridge ? 'worker' : 'main'}, crossOriginIsolated=${Boolean((globalThis as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated)}, Storage: ${getActiveCacheBackend()}, ComputePool: workers=${computeStats?.workerCount ?? 0}, sab=${computeStats?.sabReady ?? false}`,
  );
  log(
    'info',
    `Graphics backend: ${resolvedGraphics} (requested: ${graphicsPref}${webGpuWorker ? `, adapter: ${webGpuWorker.caps.adapterName} [renderWorker]` : webGpuSession ? `, adapter: ${webGpuSession.adapterName}` : ''})`,
  );
  log(
    'info',
    fabricBundle
      ? `Loader: fabric (${fabricBundle.loaderVersion}), Mods mounted: ${modJars.length}`
      : 'Loader: vanilla',
  );
  log(
    'info',
    `Classpath JARs: ${classPathEntries.length} (lwjgl-web-shim.jar FIRST), Assets mounted: ${bundle.assets.length} (lazy: ${lazyAssets}, eager: ${eagerAssets})`,
  );
  log('info', `Main: ${targetMainClass} ${redactedArgs.join(' ')}`);

  setStage('starting-main', L(`${targetMainClass} を起動中...`, `Starting ${targetMainClass}...`));
  try {
    const exitCode = await globalThis.cheerpjRunMain(entryClass, classPath, ...args);

    setStage(
      'exited',
      L(
        `JVM プロセスが終了しました (exit code: ${exitCode})`,
        `JVM process exited (exit code: ${exitCode})`,
      ),
    );
    return { exitCode };
  } finally {
    webGpuWorker?.terminate();
  }
}
