import {
  applyEdits,
  BINDING,
  getCachedWgsl,
  hash64,
  LOCATION,
  matching,
  PUSH_CONSTANT,
  SAMPLED_IMAGE,
  setCachedWgsl,
  SHADER_CACHE_VERSION,
  STAGE_INPUT,
  STAGE_OUTPUT,
  SUBPASS_INPUT,
  tokenize,
  UNIFORM_BUFFER,
  type Edit,
  type Resource,
  type ShaderIr,
  type Stage,
} from './shader';

export interface WgslBindingDesc {
  slot: number;
  kind: 'uniform' | 'push_constant' | 'texture' | 'texel_buffer' | 'sampler';
  binding: number;
  name: string;
}

export interface WgslTranslationResult {
  wgsl: string;
  bindings: WgslBindingDesc[];
  stage: Stage;
  usesFragDepth: boolean;
  colorOutputCount: number;
}

export interface WgslTranslateOptions {
  flipClipY?: boolean;
  uniformBindingMap?: Map<string, number>;
}

const WGSL_TRANSLATION_VERSION = 'wgsl-v8';
const wgslMemCache = new Map<string, WgslTranslationResult>();

const REL_OP_MAP: Record<string, string> = {
  equal: '==',
  notEqual: '!=',
  lessThan: '<',
  lessThanEqual: '<=',
  greaterThan: '>',
  greaterThanEqual: '>=',
};
const FLOAT_ONLY_BUILTINS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'pow', 'exp', 'log',
  'exp2', 'log2', 'sqrt', 'floor', 'trunc', 'round', 'ceil', 'fract', 'mix', 'step',
  'smoothstep', 'normalize', 'faceforward', 'reflect', 'refract', 'dot', 'cross', 'length',
  'distance', 'fwidth',
]);
const COMMON_BUILTINS = new Set(['min', 'max', 'clamp', 'abs', 'sign']);
const SPLAT_BUILTINS = new Set(['min', 'max', 'clamp', 'step', 'smoothstep', 'pow']);

const IDENTIFIER_RE = /^[A-Za-z_]\w*$/;
const INT_LITERAL_RE = /^(?:0[xX][0-9a-fA-F]+|\d+)[uU]?$/;
const FLOAT_LITERAL_RE = /^(?:\d+\.\d*|\.\d+|\d+[eE][+-]?\d+|\d+\.?\d*[fF]|\.\d+[fF]|\d+[eE][+-]?\d+[fF])$/;
const SAMPLER_TYPE_RE = /^[iu]?(?:sampler(?:2D(?:Array|Shadow|ArrayShadow)?|3D|Cube(?:Shadow)?|Buffer)|subpassInput)$/;
const GLSL_SCALAR_VEC_MAT_RE = /^(?:void|bool|int|uint|float|[biu]?vec[234]|mat[234](?:x[234])?)$/;
const FLOATING_TYPE_RE = /^(?:float|vec[234]|mat[234](?:x[234])?)$/;
const INTEGER_TYPE_RE = /^(?:int|uint|[iu]vec[234])$/;
const ASSIGN_OP_RE = /^(?:=|[+\-*/%&|^]=|<<=|>>=)$/;
const DECL_QUALIFIERS = new Set([
  'const', 'in', 'out', 'inout', 'invariant', 'uniform', 'highp', 'mediump', 'lowp',
  'flat', 'smooth', 'centroid', 'noperspective', 'precision', 'sample', 'precise',
  'coherent', 'volatile', 'restrict', 'readonly', 'writeonly',
]);

// WGSL keywords/reserved words that cannot appear as ordinary identifiers
const WGSL_RESERVED_IDENTIFIERS = new Set([
  'alias', 'break', 'case', 'const', 'const_assert', 'continue', 'continuing', 'default',
  'diagnostic', 'discard', 'else', 'enable', 'false', 'fn', 'for', 'if', 'let', 'loop',
  'override', 'requires', 'return', 'struct', 'switch', 'true', 'var', 'while',
  'abstract', 'active', 'alignof', 'as', 'asm', 'asm_fragment', 'async', 'attribute',
  'auto', 'await', 'become', 'cast', 'catch', 'class', 'co_await', 'co_return', 'co_yield',
  'coherent', 'column_major', 'common', 'compile', 'compile_fragment', 'concept',
  'const_cast', 'consteval', 'constexpr', 'constinit', 'crate', 'debugger', 'decltype',
  'delete', 'demote', 'demote_to_helper', 'do', 'dynamic_cast', 'enum', 'explicit',
  'export', 'extends', 'extern', 'external', 'fallthrough', 'filter', 'final', 'finally',
  'friend', 'from', 'fxgroup', 'get', 'goto', 'groupshared', 'highp', 'impl', 'implements',
  'import', 'inline', 'instanceof', 'interface', 'layout', 'lowp', 'macro', 'macro_rules',
  'match', 'mediump', 'meta', 'mod', 'module', 'move', 'mut', 'mutable', 'namespace',
  'new', 'nil', 'noexcept', 'noinline', 'nointerpolation', 'non_coherent', 'noncoherent',
  'noperspective', 'null', 'nullptr', 'of', 'operator', 'package', 'packoffset', 'partition',
  'pass', 'patch', 'pixelfragment', 'precise', 'precision', 'premerge', 'priv', 'protected',
  'pub', 'public', 'readonly', 'ref', 'register', 'reinterpret_cast', 'require', 'resource',
  'restrict', 'self', 'set', 'shared', 'sizeof', 'smooth', 'snorm', 'static',
  'static_assert', 'static_cast', 'std', 'subroutine', 'super', 'target', 'template',
  'this', 'thread_local', 'throw', 'trait', 'try', 'type', 'typedef', 'typeid', 'typename',
  'typeof', 'union', 'unless', 'unorm', 'unsafe', 'unsized', 'use', 'using', 'varying',
  'virtual', 'volatile', 'wgsl', 'where', 'with', 'writeonly', 'yield',
  // WGSL predeclared type names can confuse parser if shadowed by local var names in some drivers
  'i32', 'u32', 'f32', 'f16', 'bool', 'vec2', 'vec3', 'vec4', 'mat2x2', 'mat2x3', 'mat2x4',
  'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3', 'mat4x4', 'array', 'ptr', 'sampler',
]);

function safeWgslIdent(name: string): string {
  if (!name) return name;
  return WGSL_RESERVED_IDENTIFIERS.has(name) ? `_kw_${name}` : name;
}

function glslScalarTypeToWgsl(t: string): string {
  switch (t) {
    case 'bool': return 'bool';
    case 'int': return 'i32';
    case 'uint': return 'u32';
    case 'float': return 'f32';
    case 'vec2': return 'vec2<f32>';
    case 'vec3': return 'vec3<f32>';
    case 'vec4': return 'vec4<f32>';
    case 'ivec2': return 'vec2<i32>';
    case 'ivec3': return 'vec3<i32>';
    case 'ivec4': return 'vec4<i32>';
    case 'uvec2': return 'vec2<u32>';
    case 'uvec3': return 'vec3<u32>';
    case 'uvec4': return 'vec4<u32>';
    case 'bvec2': return 'vec2<bool>';
    case 'bvec3': return 'vec3<bool>';
    case 'bvec4': return 'vec4<bool>';
    case 'mat2': case 'mat2x2': return 'mat2x2<f32>';
    case 'mat2x3': return 'mat2x3<f32>';
    case 'mat2x4': return 'mat2x4<f32>';
    case 'mat3x2': return 'mat3x2<f32>';
    case 'mat3': case 'mat3x3': return 'mat3x3<f32>';
    case 'mat3x4': return 'mat3x4<f32>';
    case 'mat4x2': return 'mat4x2<f32>';
    case 'mat4x3': return 'mat4x3<f32>';
    case 'mat4': case 'mat4x4': return 'mat4x4<f32>';
    default: return t;
  }
}

function wgslTypeOfGlsl(glslType: string, arrays: (number | string)[] = []): string {
  const base = GLSL_SCALAR_VEC_MAT_RE.test(glslType)
    ? glslScalarTypeToWgsl(glslType)
    : safeWgslIdent(glslType);
  let out = base;
  for (let i = arrays.length - 1; i >= 0; i--) {
    out = `array<${out}, ${arrays[i]}>`;
  }
  return out;
}

function isTextureOnlySamplerType(glslType: string): boolean {
  return glslType.endsWith('Buffer') || glslType.endsWith('subpassInput');
}

function samplerToWgslTexType(samplerGlsl: string): { texType: string; isBuffer: boolean; isCube: boolean; isSubpassInput: boolean } {
  const prefix = samplerGlsl[0];
  const scalar = prefix === 'i' ? 'i32' : prefix === 'u' ? 'u32' : 'f32';
  if (samplerGlsl.endsWith('subpassInput')) {
    return { texType: `texture_2d<${scalar}>`, isBuffer: false, isCube: false, isSubpassInput: true };
  }
  if (samplerGlsl.endsWith('Buffer')) {
    return { texType: `texture_2d<${scalar}>`, isBuffer: true, isCube: false, isSubpassInput: false };
  }
  if (samplerGlsl.includes('Cube')) {
    return { texType: `texture_cube<${scalar}>`, isBuffer: false, isCube: true, isSubpassInput: false };
  }
  if (samplerGlsl.includes('2DArray')) {
    return { texType: `texture_2d_array<${scalar}>`, isBuffer: false, isCube: false, isSubpassInput: false };
  }
  if (samplerGlsl.includes('3D')) {
    return { texType: `texture_3d<${scalar}>`, isBuffer: false, isCube: false, isSubpassInput: false };
  }
  return { texType: `texture_2d<${scalar}>`, isBuffer: false, isCube: false, isSubpassInput: false };
}

function isFlatType(glslType: string): boolean {
  return /^(?:int|uint|bool|[biu]vec[234])$/.test(glslType);
}

function sizeUnsizedConstArrays(source: string): string {
  const stream = tokenize(source);
  const edits: Edit[] = [];
  for (let i = 0; i + 9 < stream.length; i++) {
    if (stream[i].text !== 'const') continue;
    const type = stream[i + 1];
    const bracket = stream[i + 2];
    const close = stream[i + 3];
    const name = stream[i + 4];
    const eq = stream[i + 5];
    const constructor = stream[i + 6];
    const ctorBracket = stream[i + 7];
    const ctorClose = stream[i + 8];
    const paren = stream[i + 9];
    if (
      bracket.text !== '[' ||
      close.text !== ']' ||
      eq.text !== '=' ||
      constructor.text !== type.text ||
      ctorBracket.text !== '[' ||
      ctorClose.text !== ']' ||
      paren.text !== '('
    ) {
      continue;
    }
    const end = matching(stream, i + 9, '(', ')');
    if (end < 0) continue;
    let nesting = 0;
    let count = 1;
    for (let j = i + 10; j < end; j++) {
      if (stream[j].text === '(' || stream[j].text === '[') nesting++;
      else if (stream[j].text === ')' || stream[j].text === ']') nesting--;
      else if (stream[j].text === ',' && nesting === 0) count++;
    }
    edits.push({ start: bracket.start, end: name.end, text: ` ${name.text}[${count}]` });
    edits.push({ start: ctorBracket.end, end: ctorClose.start, text: String(count) });
  }
  return applyEdits(source, edits);
}

interface UboMemberInfo {
  slot: number;
  type: string;
}

interface SamplerVarInfo {
  name: string;
  glslType: string;
  slot: number;
  isBuffer: boolean;
  isCube: boolean;
}

interface StageVarInfo {
  name: string;
  privName: string;
  glslType: string;
  arrays: number[];
  location: number;
  flat: boolean;
}

interface FnSignature {
  glslName: string;
  wgslName: string;
  returnType: string;
  params: { name: string; glslType: string; arrays: string[]; isSampler: boolean; hasSamplerObj: boolean; writable: boolean }[];
}

interface HelperFlags {
  needsModF32: boolean;
  needsModVec2: boolean;
  needsModVec3: boolean;
  needsModVec4: boolean;
  needsSmoothstepF32: boolean;
  needsSmoothstepVec2: boolean;
  needsSmoothstepVec3: boolean;
  needsSmoothstepVec4: boolean;
  needsMatEq: Set<string>;
  needsMat2Diag: boolean;
  needsMat3Diag: boolean;
  needsMat4Diag: boolean;
  needsMat4FromMat2: boolean;
  needsMat3FromMat4: boolean;
  needsInverseMat2: boolean;
  needsInverseMat3: boolean;
  needsInverseMat4: boolean;
}

function glslComponentType(type?: string, member?: string): string | undefined {
  if (!type) return undefined;
  if (type.endsWith('[]')) return type.slice(0, -2);
  const vec = /^([biu]?)vec[234]$/.exec(type);
  if (vec) {
    if (member && member.length > 1) return vec[1] + 'vec' + member.length;
    return ({ b: 'bool', i: 'int', u: 'uint' } as Record<string, string>)[vec[1]] ?? 'float';
  }
  const mat = /^mat([234])(?:x([234]))?$/.exec(type);
  return mat ? 'vec' + (mat[2] ?? mat[1]) : undefined;
}

function floatTypeOf(t: string): string {
  return /^[iu]vec/.test(t) ? t.slice(1) : 'float';
}

function laneCount(t?: string): number {
  const m = /vec([234])$/.exec(t ?? '');
  return m ? Number(m[1]) : 1;
}

function formatFloatLiteral(tok: string): string {
  let clean = tok.replace(/[fF]$/, '');
  if (!clean.includes('.') && !/[eE]/.test(clean)) {
    clean += '.0';
  }
  return clean;
}

function formatIntLiteral(tok: string): string {
  return tok.replace(/[uU]$/, (u) => (u ? 'u' : ''));
}

const PRECEDENCE: Record<string, number> = {
  '||': 3,
  '^^': 4,
  '&&': 5,
  '|': 6,
  '^': 7,
  '&': 8,
  '==': 9,
  '!=': 9,
  '<': 10,
  '<=': 10,
  '>': 10,
  '>=': 10,
  '<<': 11,
  '>>': 11,
  '+': 12,
  '-': 12,
  '*': 13,
  '/': 13,
  '%': 13,
};

function coerceExprText(text: string, fromType: string | undefined, toType: string | undefined): { code: string; type: string | undefined } {
  if (!toType || !fromType || fromType === toType) return { code: text, type: toType ?? fromType };
  if (FLOATING_TYPE_RE.test(toType) && INTEGER_TYPE_RE.test(fromType) && laneCount(toType) === laneCount(fromType)) {
    if (/^-?(?:0|[1-9]\d*)$/.test(text.trim())) {
      return { code: `${text.trim()}.0`, type: toType };
    }
    const wgslT = glslScalarTypeToWgsl(toType);
    return { code: `${wgslT}(${text})`, type: toType };
  }
  if (toType === 'int' && fromType === 'uint') {
    return { code: `i32(${text})`, type: 'int' };
  }
  if (toType === 'uint' && fromType === 'int') {
    return { code: `u32(${text})`, type: 'uint' };
  }
  return { code: text, type: fromType };
}

function translateBody(
  ir: ShaderIr,
  options?: WgslTranslateOptions,
): WgslTranslationResult {
  const stage = ir.stage;
  const flipClipY = options?.flipClipY !== false;
  const bindingOverrides = options?.uniformBindingMap;

  // 1. Blank out top-level resource declarations (already parsed into ir.resources) and directives
  let clean = ir.preprocessedSource.replace(/^[ \t]*#\s*(?:version|extension|line|pragma)\b[^\n]*/gm, (line) =>
    ' '.repeat(line.length),
  );
  const blanks: Edit[] = ir.resources.map((r) => ({
    start: r.start,
    end: r.end,
    text: ' '.repeat(Math.max(0, r.end - r.start)),
  }));
  clean = applyEdits(clean, blanks);
  clean = sizeUnsizedConstArrays(clean);

  // 2. Categorize resources and assign deterministic bindings
  const bindings: WgslBindingDesc[] = [];
  const uboDecls: string[] = [];
  const texDecls: string[] = [];
  const uboMembers = new Map<string, UboMemberInfo>();
  const samplers = new Map<string, SamplerVarInfo>();
  const stageInputs: StageVarInfo[] = [];
  const stageOutputs: StageVarInfo[] = [];
  const privStageDecls: string[] = [];
  const privStageVarTypes = new Map<string, string>();
  const privStageVarExprs = new Map<string, string>();

  const helpers: HelperFlags = {
    needsModF32: false,
    needsModVec2: false,
    needsModVec3: false,
    needsModVec4: false,
    needsSmoothstepF32: false,
    needsSmoothstepVec2: false,
    needsSmoothstepVec3: false,
    needsSmoothstepVec4: false,
    needsMatEq: new Set<string>(),
    needsMat2Diag: false,
    needsMat3Diag: false,
    needsMat4Diag: false,
    needsMat4FromMat2: false,
    needsMat3FromMat4: false,
    needsInverseMat2: false,
    needsInverseMat3: false,
    needsInverseMat4: false,
  };

  let nextAutoSlot = 0;
  const usedBindingNumbers = new Set<number>();
  const seenUbos = new Set<string>();
  const seenSamplers = new Set<string>();
  const seenInputs = new Set<string>();
  const seenOutputs = new Set<string>();
  const uboInstances: { instance: string; structName: string; uboVar: string; fields: Map<string, string> }[] = [];

  function allocateSlot(res: Resource): number {
    if (bindingOverrides?.has(res.name)) {
      return bindingOverrides.get(res.name)!;
    }
    if (res.instance && bindingOverrides?.has(res.instance)) {
      return bindingOverrides.get(res.instance)!;
    }
    const raw = res.decoration[BINDING];
    if (raw !== undefined && !usedBindingNumbers.has(raw)) {
      usedBindingNumbers.add(raw);
      if (raw >= nextAutoSlot) nextAutoSlot = raw + 1;
      return raw;
    }
    while (usedBindingNumbers.has(nextAutoSlot)) nextAutoSlot++;
    const s = nextAutoSlot++;
    usedBindingNumbers.add(s);
    return s;
  }

  for (const res of ir.resources) {
    if (res.kind === UNIFORM_BUFFER || res.kind === PUSH_CONSTANT) {
      if (seenUbos.has(res.name)) continue;
      seenUbos.add(res.name);
      const isPushConst = res.kind === PUSH_CONSTANT;
      const slot = isPushConst ? 15 : allocateSlot(res);
      const uboVar = `_ubo_${slot}`;
      const structName = `_UboStruct_${slot}`;
      const fieldsOut: string[] = [];
      const structFieldsMap = new Map<string, string>();
      for (const rawField of (res.fields ?? '').split(';')) {
        const trimmed = rawField.trim();
        if (!trimmed) continue;
        const m = /^(?:layout\s*\([^)]*\)\s*)?(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([\s\S]+)$/.exec(trimmed);
        if (!m) throw new Error(`Unsupported UBO field in WGSL: ${trimmed}`);
        const fieldType = m[1];
        for (const decl of m[2].split(',')) {
          const dm = /^\s*(\w+)((?:\s*\[\s*\d+\s*\])*)\s*$/.exec(decl);
          if (!dm) throw new Error(`Unsupported UBO declarator in WGSL: ${decl}`);
          const fname = dm[1];
          const dims = Array.from(dm[2].matchAll(/\[(\d+)\]/g), (x) => Number(x[1]));
          const wType = wgslTypeOfGlsl(fieldType, dims);
          const safeFname = safeWgslIdent(fname);
          fieldsOut.push(`  ${safeFname}: ${wType},`);
          const arrSuffix = '[]'.repeat(dims.length);
          structFieldsMap.set(fname, fieldType + arrSuffix);
          if (!res.instance) {
            uboMembers.set(fname, { slot, type: fieldType + arrSuffix });
          }
        }
      }
      if (res.instance) {
        uboInstances.push({ instance: res.instance, structName, uboVar, fields: structFieldsMap });
      }
      uboDecls.push(`struct ${structName} {\n${fieldsOut.join('\n')}\n};`);
      uboDecls.push(`@group(0) @binding(${slot * 2}) var<uniform> ${uboVar}: ${structName};`);
      bindings.push({ slot, kind: isPushConst ? 'push_constant' : 'uniform', binding: slot * 2, name: res.name });
    } else if (res.kind === SAMPLED_IMAGE || res.kind === SUBPASS_INPUT) {
      if (seenSamplers.has(res.name)) continue;
      seenSamplers.add(res.name);
      const slot = allocateSlot(res);
      const safeName = safeWgslIdent(res.name);
      const info = samplerToWgslTexType(res.type);
      samplers.set(res.name, {
        name: safeName,
        glslType: res.type,
        slot,
        isBuffer: info.isBuffer,
        isCube: info.isCube,
      });
      texDecls.push(`@group(0) @binding(${slot * 2}) var ${safeName}: ${info.texType};`);
      if (info.isBuffer) {
        bindings.push({ slot, kind: 'texel_buffer', binding: slot * 2, name: res.name });
      } else if (info.isSubpassInput || res.kind === SUBPASS_INPUT) {
        bindings.push({ slot, kind: 'texture', binding: slot * 2, name: res.name });
      } else {
        texDecls.push(`@group(0) @binding(${slot * 2 + 1}) var ${safeName}_s: sampler;`);
        bindings.push({ slot, kind: 'texture', binding: slot * 2, name: res.name });
        bindings.push({ slot, kind: 'sampler', binding: slot * 2 + 1, name: `${res.name}_s` });
      }
    } else if (res.kind === STAGE_INPUT) {
      if (seenInputs.has(res.name)) continue;
      seenInputs.add(res.name);
      const loc = res.decoration[LOCATION] ?? 0;
      const flat = /\bflat\b/.test(res.qualifiers) || isFlatType(res.type);
      const privName = `_in_${safeWgslIdent(res.name)}`;
      const arrSuffix = '[]'.repeat(res.array.length);
      stageInputs.push({
        name: res.name,
        privName,
        glslType: res.type,
        arrays: res.array,
        location: loc,
        flat,
      });
      privStageDecls.push(`var<private> ${privName}: ${wgslTypeOfGlsl(res.type, res.array)};`);
      privStageVarTypes.set(res.name, res.type + arrSuffix);
      privStageVarExprs.set(res.name, privName);
    } else if (res.kind === STAGE_OUTPUT) {
      if (seenOutputs.has(res.name)) continue;
      seenOutputs.add(res.name);
      const loc = res.decoration[LOCATION] ?? 0;
      const flat = /\bflat\b/.test(res.qualifiers) || isFlatType(res.type);
      const privName = `_out_${safeWgslIdent(res.name)}`;
      const arrSuffix = '[]'.repeat(res.array.length);
      stageOutputs.push({
        name: res.name,
        privName,
        glslType: res.type,
        arrays: res.array,
        location: loc,
        flat,
      });
      privStageDecls.push(`var<private> ${privName}: ${wgslTypeOfGlsl(res.type, res.array)};`);
      privStageVarTypes.set(res.name, res.type + arrSuffix);
      privStageVarExprs.set(res.name, privName);
    }
  }

  // Track builtins referenced in clean source
  const stream = tokenize(clean);
  const usedBuiltins = new Set<string>();
  for (const tok of stream) {
    if (
      tok.text === 'gl_VertexIndex' ||
      tok.text === 'gl_VertexID' ||
      tok.text === 'gl_InstanceIndex' ||
      tok.text === 'gl_InstanceID' ||
      tok.text === 'gl_Position' ||
      tok.text === 'gl_PointSize' ||
      tok.text === 'gl_FragCoord' ||
      tok.text === 'subpassLoad' ||
      tok.text === 'gl_FrontFacing' ||
      tok.text === 'gl_FragDepth'
    ) {
      usedBuiltins.add(tok.text);
    }
  }

  const usesVertexIndex = usedBuiltins.has('gl_VertexIndex') || usedBuiltins.has('gl_VertexID');
  const usesInstanceIndex = usedBuiltins.has('gl_InstanceIndex') || usedBuiltins.has('gl_InstanceID');
  const usesFragCoord = usedBuiltins.has('gl_FragCoord') || usedBuiltins.has('subpassLoad');
  const usesFrontFacing = usedBuiltins.has('gl_FrontFacing');
  const usesFragDepth = stage === 1 && usedBuiltins.has('gl_FragDepth');
  const usesPointSize = stage === 0 && usedBuiltins.has('gl_PointSize');

  if (stage === 0) {
    privStageDecls.push('var<private> _priv_gl_Position: vec4<f32> = vec4<f32>(0.0, 0.0, 0.0, 1.0);');
    if (usesPointSize) privStageDecls.push('var<private> _priv_gl_PointSize: f32 = 1.0;');
    if (usesVertexIndex) privStageDecls.push('var<private> _priv_gl_VertexIndex: i32 = 0;');
    if (usesInstanceIndex) privStageDecls.push('var<private> _priv_gl_InstanceIndex: i32 = 0;');
  } else {
    if (usesFragCoord) privStageDecls.push('var<private> _priv_gl_FragCoord: vec4<f32> = vec4<f32>(0.0);');
    if (usesFrontFacing) privStageDecls.push('var<private> _priv_gl_FrontFacing: bool = true;');
    if (usesFragDepth) privStageDecls.push('var<private> _priv_gl_FragDepth: f32 = 0.0;');
  }

  // 3. Parse top-level structs, consts, and function declarations from clean token stream
  let idx = 0;
  const peek = (ahead = 0) => stream[idx + ahead]?.text ?? '';
  const consume = (t: string): boolean => {
    if (peek() !== t) return false;
    idx++;
    return true;
  };

  interface ScopeEntry {
    glslType: string;
    wgslExpr: string;
    isSampler: boolean;
    samplerParamName?: string;
    paramMutableWrap?: boolean;
    isCompileTimeConst?: boolean;
    arrayDims?: string[];
  }

  const globalScope = new Map<string, ScopeEntry>();
  for (const [k, t] of privStageVarTypes) {
    if (!k.includes('.')) {
      globalScope.set(k, {
        glslType: t,
        wgslExpr: privStageVarExprs.get(k)!,
        isSampler: false,
      });
    }
  }
  for (const [uname, uinfo] of uboMembers) {
    if (!globalScope.has(uname)) {
      globalScope.set(uname, {
        glslType: uinfo.type,
        wgslExpr: `_ubo_${uinfo.slot}.${safeWgslIdent(uname)}`,
        isSampler: false,
      });
    }
  }
  for (const [sname, sinfo] of samplers) {
    globalScope.set(sname, {
      glslType: sinfo.glslType,
      wgslExpr: sinfo.name,
      isSampler: true,
    });
  }
  // Register builtins in globalScope
  globalScope.set('gl_Position', { glslType: 'vec4', wgslExpr: '_priv_gl_Position', isSampler: false });
  globalScope.set('gl_PointSize', { glslType: 'float', wgslExpr: '_priv_gl_PointSize', isSampler: false });
  globalScope.set('gl_VertexIndex', { glslType: 'int', wgslExpr: '_priv_gl_VertexIndex', isSampler: false });
  globalScope.set('gl_VertexID', { glslType: 'int', wgslExpr: '_priv_gl_VertexIndex', isSampler: false });
  globalScope.set('gl_InstanceIndex', { glslType: 'int', wgslExpr: '_priv_gl_InstanceIndex', isSampler: false });
  globalScope.set('gl_InstanceID', { glslType: 'int', wgslExpr: '_priv_gl_InstanceIndex', isSampler: false });
  globalScope.set('gl_FragCoord', { glslType: 'vec4', wgslExpr: '_priv_gl_FragCoord', isSampler: false });
  globalScope.set('gl_FrontFacing', { glslType: 'bool', wgslExpr: '_priv_gl_FrontFacing', isSampler: false });
  globalScope.set('gl_FragDepth', { glslType: 'float', wgslExpr: '_priv_gl_FragDepth', isSampler: false });

  const scopes: Map<string, ScopeEntry>[] = [globalScope];
  const structs = new Map<string, Map<string, string>>();
  const structFieldArrays = new Map<string, Map<string, string[]>>();
  let anonStructCounter = 0;
  let tempCounter = 0;
  const topLevelDecls: string[] = [];
  const globalRuntimeInits: string[] = [];
  for (const inst of uboInstances) {
    structs.set(inst.structName, inst.fields);
    globalScope.set(inst.instance, {
      glslType: inst.structName,
      wgslExpr: inst.uboVar,
      isSampler: false,
    });
  }
  const fnOverloads = new Map<string, FnSignature[]>();
  const definedFnNames = new Set<string>();

  const isTypeTok = (tok: string) =>
    GLSL_SCALAR_VEC_MAT_RE.test(tok) || SAMPLER_TYPE_RE.test(tok) || structs.has(tok);

  const lookupVar = (name: string): ScopeEntry | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const hit = scopes[i].get(name);
      if (hit) return hit;
    }
    return undefined;
  };

  function skipQualifiers(): { isConst: boolean; writable: boolean } {
    let isConst = false;
    let writable = false;
    for (;;) {
      if (peek() === 'layout' && peek(1) === '(') {
        idx++;
        const close = matching(stream, idx, '(', ')');
        if (close >= 0) idx = close + 1;
      } else if (DECL_QUALIFIERS.has(peek())) {
        if (peek() === 'const') isConst = true;
        if (peek() === 'out' || peek() === 'inout') writable = true;
        idx++;
      } else {
        break;
      }
    }
    return { isConst, writable };
  }

  interface ParsedExpr {
    code: string;
    type: string | undefined;
    rawIdent?: string;
    isAssign?: boolean;
    assignLhs?: string;
    swizzleBase?: string;
    swizzleComps?: string;
    postIncOp?: '++' | '--';
    binOp?: string;
    isConstExpr?: boolean;
    arrayLen?: number;
    arrayDims?: string[];
    preStmts?: string[];
  }

  function mergePre(...exprs: (ParsedExpr | undefined)[]): string[] | undefined {
    let out: string[] | undefined;
    for (const e of exprs) {
      if (e?.preStmts && e.preStmts.length > 0) {
        if (!out) out = [];
        out.push(...e.preStmts);
      }
    }
    return out;
  }

  function indentLines(stmts: string[] | undefined, indent: string): string[] {
    if (!stmts || stmts.length === 0) return [];
    const out: string[] = [];
    for (const s of stmts) {
      for (const line of s.split('\n')) {
        out.push(`${indent}${line}`);
      }
    }
    return out;
  }

  function formatIncrementStmt(targetExpr: ParsedExpr, op: '++' | '--'): string {
    if (FLOATING_TYPE_RE.test(targetExpr.type ?? '')) {
      return `${targetExpr.code} ${op === '++' ? '+=' : '-='} 1.0`;
    }
    return `${targetExpr.code} ${op}`;
  }

  function materializeExpr(e: ParsedExpr): ParsedExpr {
    if (e.isAssign) {
      const pre = [...(e.preStmts ?? []), `${e.code};`];
      return {
        code: e.assignLhs ?? e.code,
        type: e.type,
        arrayDims: e.arrayDims,
        preStmts: pre,
        isConstExpr: false,
      };
    }
    if (e.postIncOp) {
      const tmp = `_mw_tmp_${tempCounter++}`;
      const pre = [
        ...(e.preStmts ?? []),
        `let ${tmp} = ${e.code};`,
        `${formatIncrementStmt(e, e.postIncOp)};`,
      ];
      return {
        code: tmp,
        type: e.type,
        arrayDims: e.arrayDims,
        preStmts: pre,
        isConstExpr: false,
      };
    }
    return e;
  }

  function exprToStmtLines(e: ParsedExpr, indent: string): string[] {
    const out = indentLines(e.preStmts, indent);
    if (e.postIncOp) {
      out.push(`${indent}${formatIncrementStmt(e, e.postIncOp)};`);
    } else if (e.isAssign) {
      out.push(`${indent}${e.code};`);
    } else if (e.type && e.type !== 'void') {
      out.push(`${indent}_ = ${e.code};`);
    } else if (e.code) {
      out.push(`${indent}${e.code};`);
    }
    return out;
  }

  function parseArrayDims(): string[] {
    const dims: string[] = [];
    while (consume('[')) {
      if (peek() === ']') {
        dims.push('');
        consume(']');
      } else {
        const e = parseExpr();
        dims.push(e.code);
        consume(']');
      }
    }
    return dims;
  }

  function tryParseDeclHeader(): { typeTok: string; typeDims: string[]; name: string } | null {
    const saved = idx;
    if (peek() === 'struct' && structs.has(peek(1)) && peek(2) !== '{') {
      idx++;
    }
    if (!isTypeTok(peek())) {
      idx = saved;
      return null;
    }
    const typeTok = stream[idx++].text;
    const typeDims = parseArrayDims();
    if (!IDENTIFIER_RE.test(peek()) || peek() === 'true' || peek() === 'false') {
      idx = saved;
      return null;
    }
    const name = stream[idx++].text;
    return { typeTok, typeDims, name };
  }

  function resolveFunctionCall(
    fnName: string,
    rawArgs: ParsedExpr[],
  ): ParsedExpr {
    const args = rawArgs.map(materializeExpr);
    const argPre = mergePre(...args);
    const withPre = (res: ParsedExpr): ParsedExpr => (argPre ? { ...res, preStmts: [...argPre, ...(res.preStmts ?? [])] } : res);
    // 1. User-defined functions (resolve overload!)
    const candidates = fnOverloads.get(fnName);
    if (candidates && candidates.length > 0) {
      let best: FnSignature | undefined;
      let bestCost = Infinity;
      for (const cand of candidates) {
        if (cand.params.length !== args.length) continue;
        let cost = 0;
        for (let i = 0; i < args.length; i++) {
          const act = args[i].type;
          const exp = cand.params[i].glslType;
          if (act === exp) continue;
          if (act && INTEGER_TYPE_RE.test(act) && floatTypeOf(act) === exp && !cand.params[i].writable) {
            cost++;
          } else if (act === undefined) {
            cost += 0.5;
          } else {
            cost = Infinity;
          }
        }
        if (cost < bestCost) {
          best = cand;
          bestCost = cost;
        }
      }
      if (!best) best = candidates.find((c) => c.params.length === args.length) ?? candidates[0];
      const formattedArgs: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const param = best.params[i];
        const arg = args[i];
        if (param?.isSampler) {
          const sBase = arg.code;
          if (param.hasSamplerObj) {
            formattedArgs.push(sBase, `${sBase}_s`);
          } else {
            formattedArgs.push(sBase);
          }
        } else {
          const c = param ? coerceExprText(arg.code, arg.type, param.glslType) : arg;
          formattedArgs.push(c.code);
        }
      }
      return withPre({
        code: `${best.wgslName}(${formattedArgs.join(', ')})`,
        type: best.returnType,
      });
    }

    // 2. Texture builtins
    if (fnName === 'texture' && args.length >= 2) {
      const samp = args[0];
      const uv = coerceExprText(args[1].code, args[1].type, samp.type?.includes('Cube') || samp.type?.includes('3D') || samp.type?.includes('Array') ? 'vec3' : 'vec2');
      const sName = samp.code;
      const outType = samp.type?.startsWith('isampler') ? 'ivec4' : samp.type?.startsWith('usampler') ? 'uvec4' : 'vec4';
      if (args.length === 3) {
        const bias = coerceExprText(args[2].code, args[2].type, 'float');
        if (stage === 0) {
          return withPre({ code: `textureSampleLevel(${sName}, ${sName}_s, ${uv.code}, ${bias.code})`, type: outType });
        }
        return withPre({ code: `textureSampleBias(${sName}, ${sName}_s, ${uv.code}, ${bias.code})`, type: outType });
      }
      if (stage === 0) {
        return withPre({ code: `textureSampleLevel(${sName}, ${sName}_s, ${uv.code}, 0.0)`, type: outType });
      }
      return withPre({ code: `textureSample(${sName}, ${sName}_s, ${uv.code})`, type: outType });
    }
    if (fnName === 'textureLod' && args.length === 3) {
      const sName = args[0].code;
      const outType = args[0].type?.startsWith('isampler') ? 'ivec4' : args[0].type?.startsWith('usampler') ? 'uvec4' : 'vec4';
      const lod = coerceExprText(args[2].code, args[2].type, 'float');
      return withPre({ code: `textureSampleLevel(${sName}, ${sName}_s, ${args[1].code}, ${lod.code})`, type: outType });
    }
    if (fnName === 'textureGrad' && args.length === 4) {
      const sName = args[0].code;
      const outType = args[0].type?.startsWith('isampler') ? 'ivec4' : args[0].type?.startsWith('usampler') ? 'uvec4' : 'vec4';
      return withPre({ code: `textureSampleGrad(${sName}, ${sName}_s, ${args[1].code}, ${args[2].code}, ${args[3].code})`, type: outType });
    }
    if (fnName === 'textureProj' && args.length === 2) {
      const sName = args[0].code;
      const coord = args[1].code;
      const divUv = args[1].type === 'vec3'
        ? `((${coord}).xy / (${coord}).z)`
        : `((${coord}).xy / (${coord}).w)`;
      const outType = args[0].type?.startsWith('isampler') ? 'ivec4' : args[0].type?.startsWith('usampler') ? 'uvec4' : 'vec4';
      if (stage === 0) {
        return withPre({ code: `textureSampleLevel(${sName}, ${sName}_s, ${divUv}, 0.0)`, type: outType });
      }
      return withPre({ code: `textureSample(${sName}, ${sName}_s, ${divUv})`, type: outType });
    }
    if (fnName === 'subpassLoad' && args.length >= 1) {
      const sName = args[0].code;
      const outType = args[0].type?.startsWith('isubpass') ? 'ivec4' : args[0].type?.startsWith('usubpass') ? 'uvec4' : 'vec4';
      return withPre({
        code: `textureLoad(${sName}, vec2<i32>(_priv_gl_FragCoord.xy), 0)`,
        type: outType,
      });
    }
    if (fnName === 'texelFetch' && args.length >= 2) {
      const sName = args[0].code;
      const isBuf = args[0].type?.endsWith('Buffer');
      const outType = args[0].type?.startsWith('isampler') ? 'ivec4' : args[0].type?.startsWith('usampler') ? 'uvec4' : 'vec4';
      if (isBuf) {
        const p = args[1].code;
        return withPre({
          code: `textureLoad(${sName}, vec2<i32>((${p}) & 1023, (${p}) >> 10u), 0)`,
          type: outType,
        });
      }
      const lod = args[2]?.code ?? '0';
      return withPre({ code: `textureLoad(${sName}, ${args[1].code}, ${lod})`, type: outType });
    }
    if (fnName === 'textureSize' && args.length >= 1) {
      const sName = args[0].code;
      const isBuf = args[0].type?.endsWith('Buffer');
      if (isBuf) return withPre({ code: `vec2<i32>(textureDimensions(${sName}, 0))`, type: 'ivec2' });
      const lod = args[1]?.code ?? '0';
      return withPre({ code: `vec2<i32>(textureDimensions(${sName}, ${lod}))`, type: 'ivec2' });
    }

    // 3. GLSL builtin translations
    const allArgsConst = args.every((a) => a.isConstExpr === true) && !argPre;
    if (fnName === 'dFdx') {
      const a = coerceExprText(args[0].code, args[0].type, args[0].type && INTEGER_TYPE_RE.test(args[0].type) ? floatTypeOf(args[0].type) : args[0].type);
      return withPre({ code: `dpdx(${a.code})`, type: a.type });
    }
    if (fnName === 'dFdy') {
      const a = coerceExprText(args[0].code, args[0].type, args[0].type && INTEGER_TYPE_RE.test(args[0].type) ? floatTypeOf(args[0].type) : args[0].type);
      return withPre({ code: `dpdy(${a.code})`, type: a.type });
    }
    if (fnName === 'atan' && args.length === 2) {
      const y = coerceExprText(args[0].code, args[0].type, args[0].type && INTEGER_TYPE_RE.test(args[0].type) ? floatTypeOf(args[0].type) : args[0].type);
      const x = coerceExprText(args[1].code, args[1].type, y.type);
      return withPre({ code: `atan2(${y.code}, ${x.code})`, type: y.type, isConstExpr: allArgsConst });
    }
    if (fnName === 'radians' && args.length === 1) {
      const a = coerceExprText(args[0].code, args[0].type, args[0].type && INTEGER_TYPE_RE.test(args[0].type) ? floatTypeOf(args[0].type) : args[0].type);
      return withPre({ code: `((${a.code}) * 0.017453292519943295)`, type: a.type, isConstExpr: allArgsConst });
    }
    if (fnName === 'degrees' && args.length === 1) {
      const a = coerceExprText(args[0].code, args[0].type, args[0].type && INTEGER_TYPE_RE.test(args[0].type) ? floatTypeOf(args[0].type) : args[0].type);
      return withPre({ code: `((${a.code}) * 57.29577951308232)`, type: a.type, isConstExpr: allArgsConst });
    }
    if (fnName === 'mod' && args.length === 2) {
      const vecArg = args.find((a) => /vec[234]/.test(a.type ?? ''));
      const t = vecArg
        ? (FLOATING_TYPE_RE.test(vecArg.type!) ? vecArg.type! : floatTypeOf(vecArg.type!))
        : (args[0].type && FLOATING_TYPE_RE.test(args[0].type) ? args[0].type : floatTypeOf(args[0].type ?? 'float'));
      const a0 = coerceExprText(args[0].code, args[0].type, FLOATING_TYPE_RE.test(args[0].type ?? '') ? args[0].type : floatTypeOf(args[0].type ?? 'float'));
      const a1 = coerceExprText(args[1].code, args[1].type, FLOATING_TYPE_RE.test(args[1].type ?? '') ? args[1].type : floatTypeOf(args[1].type ?? 'float'));
      const ac = /vec[234]/.test(t) && laneCount(a0.type) === 1 ? `${glslScalarTypeToWgsl(t)}(${a0.code})` : a0.code;
      const bc = /vec[234]/.test(t) && laneCount(a1.type) === 1 ? `${glslScalarTypeToWgsl(t)}(${a1.code})` : a1.code;
      if (t === 'vec2') { helpers.needsModVec2 = true; return withPre({ code: `_mw_mod_v2f(${ac}, ${bc})`, type: t }); }
      if (t === 'vec3') { helpers.needsModVec3 = true; return withPre({ code: `_mw_mod_v3f(${ac}, ${bc})`, type: t }); }
      if (t === 'vec4') { helpers.needsModVec4 = true; return withPre({ code: `_mw_mod_v4f(${ac}, ${bc})`, type: t }); }
      helpers.needsModF32 = true;
      return withPre({ code: `_mw_mod_f32(${ac}, ${bc})`, type: 'float' });
    }
    if (fnName === 'smoothstep' && args.length === 3) {
      const vecArg = args.find((a) => /vec[234]/.test(a.type ?? ''));
      const t = vecArg
        ? (FLOATING_TYPE_RE.test(vecArg.type!) ? vecArg.type! : floatTypeOf(vecArg.type!))
        : 'float';
      const convArgs = args.map((a) => {
        const want = a.type && INTEGER_TYPE_RE.test(a.type) ? floatTypeOf(a.type) : (a.type ?? 'float');
        const c = coerceExprText(a.code, a.type, want);
        if (/vec[234]/.test(t) && laneCount(c.type) === 1) {
          return `${glslScalarTypeToWgsl(t)}(${c.code})`;
        }
        return c.code;
      });
      if (t === 'vec2') { helpers.needsSmoothstepVec2 = true; return withPre({ code: `_mw_smoothstep_v2f(${convArgs.join(', ')})`, type: 'vec2' }); }
      if (t === 'vec3') { helpers.needsSmoothstepVec3 = true; return withPre({ code: `_mw_smoothstep_v3f(${convArgs.join(', ')})`, type: 'vec3' }); }
      if (t === 'vec4') { helpers.needsSmoothstepVec4 = true; return withPre({ code: `_mw_smoothstep_v4f(${convArgs.join(', ')})`, type: 'vec4' }); }
      helpers.needsSmoothstepF32 = true;
      return withPre({ code: `_mw_smoothstep_f32(${convArgs.join(', ')})`, type: 'float' });
    }
    if (fnName === 'inversesqrt') {
      const a = coerceExprText(args[0].code, args[0].type, floatTypeOf(args[0].type ?? 'float'));
      return withPre({ code: `inverseSqrt(${a.code})`, type: a.type, isConstExpr: allArgsConst });
    }
    if (fnName === 'roundEven') {
      return withPre({ code: `round(${args[0].code})`, type: args[0].type, isConstExpr: allArgsConst });
    }
    if (fnName === 'floatBitsToInt') {
      const n = laneCount(args[0]?.type);
      const retT = n > 1 ? `ivec${n}` : 'int';
      return withPre({ code: `bitcast<${glslScalarTypeToWgsl(retT)}>(${args[0].code})`, type: retT, isConstExpr: allArgsConst });
    }
    if (fnName === 'floatBitsToUint') {
      const n = laneCount(args[0]?.type);
      const retT = n > 1 ? `uvec${n}` : 'uint';
      return withPre({ code: `bitcast<${glslScalarTypeToWgsl(retT)}>(${args[0].code})`, type: retT, isConstExpr: allArgsConst });
    }
    if (fnName === 'intBitsToFloat' || fnName === 'uintBitsToFloat') {
      const n = laneCount(args[0]?.type);
      const retT = n > 1 ? `vec${n}` : 'float';
      return withPre({ code: `bitcast<${glslScalarTypeToWgsl(retT)}>(${args[0].code})`, type: retT, isConstExpr: allArgsConst });
    }
    if (fnName === 'transpose' && args.length === 1) {
      const argT = args[0].type ?? 'mat4';
      const m = /^mat([234])x([234])$/.exec(argT);
      const retT = m ? `mat${m[2]}x${m[1]}` : argT;
      return withPre({ code: `transpose(${args[0].code})`, type: retT, isConstExpr: allArgsConst });
    }
    if (fnName === 'inverse' && args.length === 1) {
      const argT = args[0].type ?? 'mat4';
      if (argT === 'mat2' || argT === 'mat2x2') {
        helpers.needsInverseMat2 = true;
        return withPre({ code: `_mw_inverse_mat2(${args[0].code})`, type: 'mat2' });
      }
      if (argT === 'mat3' || argT === 'mat3x3') {
        helpers.needsInverseMat3 = true;
        return withPre({ code: `_mw_inverse_mat3(${args[0].code})`, type: 'mat3' });
      }
      helpers.needsInverseMat4 = true;
      return withPre({ code: `_mw_inverse_mat4(${args[0].code})`, type: 'mat4' });
    }

    if (fnName in REL_OP_MAP && args.length === 2) {
      const a0 = args[0];
      const a1 = args[1];
      let c0 = a0.code;
      let c1 = a1.code;
      if (FLOATING_TYPE_RE.test(a0.type ?? '') && INTEGER_TYPE_RE.test(a1.type ?? '')) {
        c1 = coerceExprText(c1, a1.type, floatTypeOf(a1.type!)).code;
      } else if (FLOATING_TYPE_RE.test(a1.type ?? '') && INTEGER_TYPE_RE.test(a0.type ?? '')) {
        c0 = coerceExprText(c0, a0.type, floatTypeOf(a0.type!)).code;
      }
      const lanes = Math.max(laneCount(a0.type), laneCount(a1.type));
      return withPre({
        code: `(${c0} ${REL_OP_MAP[fnName]} ${c1})`,
        type: lanes > 1 ? `bvec${lanes}` : 'bool',
        isConstExpr: allArgsConst,
      });
    }
    if (fnName === 'not' && args.length === 1) {
      return withPre({
        code: `!(${args[0].code})`,
        type: args[0].type ?? 'bool',
        isConstExpr: allArgsConst,
      });
    }
    if ((fnName === 'all' || fnName === 'any') && args.length === 1) {
      return withPre({
        code: `${fnName}(${args[0].code})`,
        type: 'bool',
        isConstExpr: allArgsConst,
      });
    }
    if (fnName === 'mix' && args.length === 3 && /^(?:bool|bvec[234])$/.test(args[2].type ?? '')) {
      return withPre({
        code: `select(${args[0].code}, ${args[1].code}, ${args[2].code})`,
        type: args[0].type ?? args[1].type,
        isConstExpr: allArgsConst,
      });
    }
    if (fnName === 'bitCount' && args.length === 1) {
      return withPre({ code: `countOneBits(${args[0].code})`, type: args[0].type, isConstExpr: allArgsConst });
    }
    if (fnName === 'findLSB' && args.length === 1) {
      return withPre({ code: `firstTrailingBit(${args[0].code})`, type: args[0].type, isConstExpr: allArgsConst });
    }
    if (fnName === 'findMSB' && args.length === 1) {
      return withPre({ code: `firstLeadingBit(${args[0].code})`, type: args[0].type, isConstExpr: allArgsConst });
    }
    if (fnName === 'bitfieldExtract' && args.length === 3) {
      const off = coerceExprText(args[1].code, args[1].type, 'uint').code;
      const cnt = coerceExprText(args[2].code, args[2].type, 'uint').code;
      return withPre({ code: `extractBits(${args[0].code}, ${off}, ${cnt})`, type: args[0].type, isConstExpr: allArgsConst });
    }
    if (fnName === 'bitfieldInsert' && args.length === 4) {
      const off = coerceExprText(args[2].code, args[2].type, 'uint').code;
      const cnt = coerceExprText(args[3].code, args[3].type, 'uint').code;
      return withPre({ code: `insertBits(${args[0].code}, ${args[1].code}, ${off}, ${cnt})`, type: args[0].type, isConstExpr: allArgsConst });
    }

    const isScalarRet = fnName === 'dot' || fnName === 'length' || fnName === 'distance';

    if (FLOAT_ONLY_BUILTINS.has(fnName) || (COMMON_BUILTINS.has(fnName) && args.some((a) => FLOATING_TYPE_RE.test(a.type ?? '')))) {
      const vecArg = args.find((a) => /vec[234]/.test(a.type ?? ''));
      const targetFloatVec = vecArg
        ? (FLOATING_TYPE_RE.test(vecArg.type!) ? vecArg.type! : floatTypeOf(vecArg.type!))
        : 'float';
      const convArgs = args.map((a) => {
        const want = a.type && INTEGER_TYPE_RE.test(a.type) ? floatTypeOf(a.type) : a.type;
        const c = coerceExprText(a.code, a.type, want);
        if (vecArg && SPLAT_BUILTINS.has(fnName) && laneCount(c.type) === 1) {
          return { code: `${glslScalarTypeToWgsl(targetFloatVec)}(${c.code})`, type: targetFloatVec };
        }
        return c;
      });
      const retType = isScalarRet ? 'float' : (convArgs.find((a) => /vec[234]/.test(a.type ?? ''))?.type ?? targetFloatVec);
      return withPre({ code: `${fnName}(${convArgs.map((a) => a.code).join(', ')})`, type: retType, isConstExpr: allArgsConst && fnName !== 'fwidth' });
    }

    if (COMMON_BUILTINS.has(fnName)) {
      const vecArg = args.find((a) => /vec[234]/.test(a.type ?? ''));
      const convArgs = vecArg && SPLAT_BUILTINS.has(fnName)
        ? args.map((a) => (laneCount(a.type) === 1 ? { code: `${glslScalarTypeToWgsl(vecArg.type!)}(${a.code})`, type: vecArg.type } : a))
        : args;
      return withPre({ code: `${fnName}(${convArgs.map((a) => a.code).join(', ')})`, type: vecArg?.type ?? args[0]?.type, isConstExpr: allArgsConst });
    }

    return withPre({
      code: `${safeWgslIdent(fnName)}(${args.map((a) => a.code).join(', ')})`,
      type: undefined,
    });
  }

  function resolveTypeConstructor(typeTok: string, rawArgs: ParsedExpr[], arrayDims: string[]): ParsedExpr {
    const args = rawArgs.map(materializeExpr);
    const argPre = mergePre(...args);
    const allArgsConst = args.every((a) => a.isConstExpr === true) && !argPre;
    if (arrayDims.length > 0) {
      const resolvedDims = arrayDims.map((d) => d || String(args.length || 1));
      const wgslT = wgslTypeOfGlsl(typeTok, resolvedDims);
      const conv = args.map((a) => coerceExprText(a.code, a.type, typeTok).code);
      return {
        code: `${wgslT}(${conv.join(', ')})`,
        type: typeTok + '[]'.repeat(arrayDims.length),
        isConstExpr: allArgsConst,
        arrayLen: args.length,
        arrayDims: resolvedDims,
        preStmts: argPre,
      };
    }
    if (/^mat([234])(?:x([234]))?$/.test(typeTok)) {
      if (args.length === 1) {
        const argT = args[0].type ?? 'float';
        if (argT === 'float' || argT === 'int' || argT === 'uint') {
          const fArg = coerceExprText(args[0].code, argT, 'float').code;
          if (typeTok === 'mat2' || typeTok === 'mat2x2') { helpers.needsMat2Diag = true; return { code: `_mw_mat2_diag(${fArg})`, type: typeTok, preStmts: argPre }; }
          if (typeTok === 'mat3' || typeTok === 'mat3x3') { helpers.needsMat3Diag = true; return { code: `_mw_mat3_diag(${fArg})`, type: typeTok, preStmts: argPre }; }
          helpers.needsMat4Diag = true;
          return { code: `_mw_mat4_diag(${fArg})`, type: typeTok, preStmts: argPre };
        }
        if ((typeTok === 'mat4' || typeTok === 'mat4x4') && (argT === 'mat2' || argT === 'mat2x2')) {
          helpers.needsMat4FromMat2 = true;
          return { code: `_mw_mat4_from_mat2(${args[0].code})`, type: 'mat4', preStmts: argPre };
        }
        if ((typeTok === 'mat3' || typeTok === 'mat3x3') && (argT === 'mat4' || argT === 'mat4x4')) {
          helpers.needsMat3FromMat4 = true;
          return { code: `_mw_mat3_from_mat4(${args[0].code})`, type: 'mat3', preStmts: argPre };
        }
      }
      const wgslT = glslScalarTypeToWgsl(typeTok);
      const conv = args.map((a) => (a.type && INTEGER_TYPE_RE.test(a.type) ? coerceExprText(a.code, a.type, floatTypeOf(a.type)).code : a.code));
      return { code: `${wgslT}(${conv.join(', ')})`, type: typeTok, isConstExpr: allArgsConst, preStmts: argPre };
    }

    const wgslT = isTypeTok(typeTok) && !structs.has(typeTok) ? glslScalarTypeToWgsl(typeTok) : safeWgslIdent(typeTok);
    const elemWant = /^vec[234]$/.test(typeTok)
      ? 'float'
      : /^ivec[234]$/.test(typeTok)
        ? 'int'
        : /^uvec[234]$/.test(typeTok)
          ? 'uint'
          : typeTok === 'float' || typeTok === 'int' || typeTok === 'uint' || typeTok === 'bool'
            ? typeTok
            : undefined;
    const conv = args.map((a) => {
      if (!elemWant) return a.code;
      if (elemWant === 'float' && a.type && INTEGER_TYPE_RE.test(a.type)) {
        if (typeTok === 'float') return a.code;
        const scalarOrVec = a.type === 'int' || a.type === 'uint' ? 'float' : floatTypeOf(a.type);
        return coerceExprText(a.code, a.type, scalarOrVec).code;
      }
      if (elemWant === 'int' && (a.type === 'float' || a.type === 'uint')) {
        return typeTok === 'int' ? a.code : `i32(${a.code})`;
      }
      if (elemWant === 'uint' && (a.type === 'float' || a.type === 'int')) {
        return typeTok === 'uint' ? a.code : `u32(${a.code})`;
      }
      if (elemWant === 'int' && (a.type === 'vec2' || a.type === 'uvec2')) return `vec2<i32>(${a.code})`;
      if (elemWant === 'int' && (a.type === 'vec3' || a.type === 'uvec3')) return `vec3<i32>(${a.code})`;
      if (elemWant === 'int' && (a.type === 'vec4' || a.type === 'uvec4')) return `vec4<i32>(${a.code})`;
      if (elemWant === 'uint' && (a.type === 'vec2' || a.type === 'ivec2')) return `vec2<u32>(${a.code})`;
      if (elemWant === 'uint' && (a.type === 'vec3' || a.type === 'ivec3')) return `vec3<u32>(${a.code})`;
      if (elemWant === 'uint' && (a.type === 'vec4' || a.type === 'ivec4')) return `vec4<u32>(${a.code})`;
      return a.code;
    });
    // GLSL §5.4.2 allows narrowing vector/scalar constructors (e.g. vec4(vec3, vec3) -> arg1.x, vec3(vec4) -> arg0.xyz, float(vec3) -> arg0.x)
    const targetVecMatch = /^[biu]?vec([234])$/.exec(typeTok);
    if (targetVecMatch) {
      const need = Number(targetVecMatch[1]);
      if (args.length === 1) {
        const srcLanes = laneCount(args[0].type);
        if (srcLanes > need) {
          const swiz = 'xyzw'.slice(0, need);
          return {
            code: `${wgslT}((${conv[0]}).${swiz})`,
            type: typeTok,
            isConstExpr: allArgsConst,
            preStmts: argPre,
          };
        }
      } else if (args.length > 1) {
        let remaining = need;
        const trimmed: string[] = [];
        for (let i = 0; i < args.length && remaining > 0; i++) {
          const srcLanes = laneCount(args[i].type);
          if (srcLanes > remaining) {
            const swiz = 'xyzw'.slice(0, remaining);
            trimmed.push(`(${conv[i]}).${swiz}`);
            remaining = 0;
          } else {
            trimmed.push(conv[i]);
            remaining -= srcLanes;
          }
        }
        return {
          code: `${wgslT}(${trimmed.join(', ')})`,
          type: typeTok,
          isConstExpr: allArgsConst,
          preStmts: argPre,
        };
      }
    } else if (
      (typeTok === 'float' || typeTok === 'int' || typeTok === 'uint' || typeTok === 'bool') &&
      args.length === 1 &&
      laneCount(args[0].type) > 1
    ) {
      return {
        code: `${wgslT}((${conv[0]}).x)`,
        type: typeTok,
        isConstExpr: allArgsConst,
        preStmts: argPre,
      };
    }

    return {
      code: `${wgslT}(${conv.join(', ')})`,
      type: typeTok,
      isConstExpr: allArgsConst,
      preStmts: argPre,
    };
  }

  function parsePrimary(): ParsedExpr {
    const t = peek();
    if (consume('(')) {
      const inner = parseExprWithComma();
      consume(')');
      if (inner.isAssign || inner.postIncOp) {
        const mat = materializeExpr(inner);
        return {
          code: `(${mat.code})`,
          type: mat.type,
          isConstExpr: mat.isConstExpr,
          arrayDims: mat.arrayDims,
          preStmts: mat.preStmts,
        };
      }
      return {
        code: `(${inner.code})`,
        type: inner.type,
        isConstExpr: inner.isConstExpr,
        arrayDims: inner.arrayDims,
        preStmts: inner.preStmts,
      };
    }
    if (t === '+' || t === '-' || t === '!' || t === '~') {
      idx++;
      const sub = materializeExpr(parseUnary());
      if (t === '+') return sub;
      if (t === '!') return { code: `!(${sub.code})`, type: 'bool', isConstExpr: sub.isConstExpr, preStmts: sub.preStmts };
      const needsParen =
        Boolean(sub.binOp) ||
        (t === '-' && sub.code.startsWith('-')) ||
        (t === '~' && (sub.code.startsWith('-') || sub.code.startsWith('~')));
      return {
        code: needsParen ? `${t}(${sub.code})` : `${t}${sub.code}`,
        type: sub.type,
        isConstExpr: sub.isConstExpr,
        preStmts: sub.preStmts,
      };
    }
    if (t === '++' || t === '--') {
      idx++;
      const sub = materializeExpr(parseUnary());
      const incStmt = `${formatIncrementStmt(sub, t)};`;
      return {
        code: sub.code,
        type: sub.type,
        preStmts: [...(sub.preStmts ?? []), incStmt],
        isConstExpr: false,
      };
    }
    if (INT_LITERAL_RE.test(t)) {
      idx++;
      const isU = /[uU]$/.test(t);
      return { code: formatIntLiteral(t), type: isU ? 'uint' : 'int', isConstExpr: true };
    }
    if (FLOAT_LITERAL_RE.test(t) || /^\d/.test(t) || /^\.\d/.test(t)) {
      idx++;
      return { code: formatFloatLiteral(t), type: 'float', isConstExpr: true };
    }
    if (t === 'true' || t === 'false') {
      idx++;
      return { code: t, type: 'bool', isConstExpr: true };
    }
    if (IDENTIFIER_RE.test(t)) {
      idx++;
      // Check array constructor like vec3[](...) or vec3[6](...)
      if (isTypeTok(t)) {
        const dims: string[] = [];
        while (peek() === '[') {
          idx++;
          if (peek() === ']') {
            dims.push('');
            idx++;
          } else {
            const d = parseExpr();
            dims.push(d.code);
            consume(']');
          }
        }
        if (consume('(')) {
          const args: ParsedExpr[] = [];
          if (peek() !== ')') {
            do {
              if (peek() === ')') break;
              args.push(parseExpr());
            } while (consume(','));
          }
          consume(')');
          return resolveTypeConstructor(t, args, dims);
        }
        return { code: safeWgslIdent(t), type: t };
      }

      if (consume('(')) {
        const args: ParsedExpr[] = [];
        if (peek() !== ')') {
          do {
            if (peek() === ')') break;
            args.push(parseExpr());
          } while (consume(','));
        }
        consume(')');
        return resolveFunctionCall(t, args);
      }

      const found = lookupVar(t);
      if (found) {
        return {
          code: found.wgslExpr,
          type: found.glslType,
          rawIdent: t,
          isConstExpr: found.isCompileTimeConst === true,
          arrayDims: found.arrayDims,
        };
      }
      return { code: safeWgslIdent(t), type: undefined, rawIdent: t };
    }
    idx++;
    return { code: t, type: undefined };
  }

  function parsePostfix(): ParsedExpr {
    let expr = parsePrimary();
    for (;;) {
      if (consume('[')) {
        const base = materializeExpr(expr);
        const indexExpr = materializeExpr(parseExpr());
        consume(']');
        const remDims = base.arrayDims && base.arrayDims.length > 1 ? base.arrayDims.slice(1) : undefined;
        expr = {
          code: `${base.code}[${indexExpr.code}]`,
          type: glslComponentType(base.type),
          isConstExpr: Boolean(base.isConstExpr && indexExpr.isConstExpr),
          arrayDims: remDims,
          preStmts: mergePre(base, indexExpr),
        };
      } else if (consume('.')) {
        const base = materializeExpr(expr);
        const mem = peek();
        if (mem) idx++;
        if (mem === 'length' && consume('(')) {
          consume(')');
          if (base.arrayDims && base.arrayDims.length > 0 && base.arrayDims[0]) {
            expr = {
              code: `i32(${base.arrayDims[0]})`,
              type: 'int',
              isConstExpr: true,
              preStmts: base.preStmts,
            };
          } else {
            expr = { code: `i32(arrayLength(&${base.code}))`, type: 'int', preStmts: base.preStmts };
          }
        } else {
          // Handle UBO / struct field lookup if applicable
          const structMap = base.type ? structs.get(base.type) : undefined;
          const memType = structMap?.get(mem) ?? glslComponentType(base.type, mem);
          const memArrDims = base.type ? structFieldArrays.get(base.type)?.get(mem) : undefined;
          let wgslMem = mem;
          if (structMap) {
            wgslMem = safeWgslIdent(mem);
          } else if (base.type && /^[biu]?vec[234]$/.test(base.type) && /^[stpq]{1,4}$/.test(mem)) {
            wgslMem = mem.replace(/[stpq]/g, (c) => (c === 's' ? 'x' : c === 't' ? 'y' : c === 'p' ? 'z' : 'w'));
          }
          let swizzleBase: string | undefined;
          let swizzleComps: string | undefined;
          if (!structMap && (!base.type || /^[biu]?vec[234]$/.test(base.type)) && /^[xyzwrgba]{2,4}$/.test(wgslMem)) {
            if (base.swizzleBase && base.swizzleComps) {
              swizzleBase = base.swizzleBase;
              swizzleComps = [...wgslMem]
                .map((c) => {
                  const ci = c === 'x' || c === 'r' ? 0 : c === 'y' || c === 'g' ? 1 : c === 'z' || c === 'b' ? 2 : 3;
                  return base.swizzleComps![ci] ?? c;
                })
                .join('');
            } else {
              swizzleBase = base.code;
              swizzleComps = wgslMem;
            }
          }
          expr = {
            code: `${base.code}.${wgslMem}`,
            type: memType,
            swizzleBase,
            swizzleComps,
            isConstExpr: base.isConstExpr,
            arrayDims: memArrDims,
            preStmts: base.preStmts,
          };
        }
      } else if (peek() === '++' || peek() === '--') {
        const op = peek() as '++' | '--';
        idx++;
        const base = materializeExpr(expr);
        expr = {
          code: base.code,
          type: base.type,
          postIncOp: op,
          preStmts: base.preStmts,
          isConstExpr: false,
        };
      } else {
        break;
      }
    }
    return expr;
  }

  function parseUnary(): ParsedExpr {
    return parsePostfix();
  }

  function parseBinary(minPrec: number): ParsedExpr {
    let left = parseUnary();
    for (;;) {
      const op = peek();
      if (op === '?') {
        if (minPrec > 2) break;
        idx++;
        left = materializeExpr(left);
        const yes = materializeExpr(parseExpr());
        consume(':');
        const no = materializeExpr(parseBinary(2));
        let resType = laneCount(no.type) > laneCount(yes.type) ? no.type : (yes.type ?? no.type);
        let yCode = yes.code;
        let nCode = no.code;
        if (FLOATING_TYPE_RE.test(yes.type ?? '') && INTEGER_TYPE_RE.test(no.type ?? '')) {
          nCode = coerceExprText(nCode, no.type, floatTypeOf(no.type!)).code;
          resType = laneCount(no.type) > laneCount(yes.type) ? floatTypeOf(no.type!) : yes.type;
        } else if (FLOATING_TYPE_RE.test(no.type ?? '') && INTEGER_TYPE_RE.test(yes.type ?? '')) {
          yCode = coerceExprText(yCode, yes.type, floatTypeOf(yes.type!)).code;
          resType = laneCount(yes.type) > laneCount(no.type) ? floatTypeOf(yes.type!) : no.type;
        }
        if ((yes.preStmts && yes.preStmts.length > 0) || (no.preStmts && no.preStmts.length > 0)) {
          const tmp = `_mw_sel_${tempCounter++}`;
          const wgslResT = wgslTypeOfGlsl(resType ?? 'float');
          const yBody = [...indentLines(yes.preStmts, '  '), `  ${tmp} = ${yCode};`].join('\n');
          const nBody = [...indentLines(no.preStmts, '  '), `  ${tmp} = ${nCode};`].join('\n');
          const pre = [
            ...(left.preStmts ?? []),
            `var ${tmp}: ${wgslResT};`,
            `if (${left.code}) {\n${yBody}\n} else {\n${nBody}\n}`,
          ];
          left = { code: tmp, type: resType, preStmts: pre, isConstExpr: false };
        } else {
          left = {
            code: `select(${nCode}, ${yCode}, ${left.code})`,
            type: resType,
            isConstExpr: Boolean(left.isConstExpr && yes.isConstExpr && no.isConstExpr && !left.preStmts),
            preStmts: left.preStmts,
          };
        }
        continue;
      }
      if (ASSIGN_OP_RE.test(op)) {
        if (minPrec > 1) break;
        idx++;
        if (left.isAssign || left.postIncOp) {
          left = materializeExpr(left);
        }
        const right = materializeExpr(parseBinary(1));
        let rCode: string;
        if (op === '<<=' || op === '>>=') {
          const lLanes = laneCount(left.type);
          const rLanes = laneCount(right.type);
          if (lLanes > 1) {
            rCode = right.type === `uvec${lLanes}`
              ? right.code
              : rLanes === lLanes
                ? `vec${lLanes}<u32>(${right.code})`
                : `vec${lLanes}<u32>(u32(${right.code}))`;
          } else if (right.type === 'int' || !right.type) {
            rCode = /^(?:0|[1-9]\d*)$/.test(right.code.trim()) ? `${right.code.trim()}u` : `u32(${right.code})`;
          } else {
            rCode = right.code;
          }
        } else {
          rCode = coerceExprText(right.code, right.type, left.type).code;
        }
        if (left.swizzleBase && left.swizzleComps && left.swizzleComps.length > 1) {
          // WGSL strictly forbids swizzle assignments (enforced by Firefox Naga);
          // evaluate RHS once into a temporary and assign each component individually.
          const comps = left.swizzleComps;
          const pre = mergePre(left, right) ?? [];
          const tmp = `_mw_swz_${tempCounter++}`;
          const rIsScalar = op !== '=' && op !== '<<=' && op !== '>>=' && Boolean(right.type && laneCount(right.type) === 1);
          const scalarTarget = rIsScalar ? glslComponentType(left.type) : undefined;
          const scalarRCode = scalarTarget
            ? coerceExprText(right.code, right.type, scalarTarget).code
            : rCode;
          pre.push(`let ${tmp} = ${rIsScalar ? scalarRCode : rCode};`);
          const lanes = 'xyzw';
          for (let ci = 0; ci < comps.length - 1; ci++) {
            const rhsLane = rIsScalar ? tmp : `${tmp}.${lanes[ci]}`;
            pre.push(`${left.swizzleBase}.${comps[ci]} ${op} ${rhsLane};`);
          }
          const lastIdx = comps.length - 1;
          const lastRhs = rIsScalar ? tmp : `${tmp}.${lanes[lastIdx]}`;
          left = {
            code: `${left.swizzleBase}.${comps[lastIdx]} ${op} ${lastRhs}`,
            type: left.type,
            isAssign: true,
            assignLhs: left.code,
            preStmts: pre,
            isConstExpr: false,
          };
          continue;
        }
        left = {
          code: `${left.code} ${op} ${rCode}`,
          type: left.type,
          isAssign: true,
          assignLhs: left.code,
          preStmts: mergePre(left, right),
          isConstExpr: false,
        };
        continue;
      }
      const prec = PRECEDENCE[op];
      if (!prec || prec < minPrec) break;
      idx++;
      left = materializeExpr(left);
      const right = materializeExpr(parseBinary(prec + 1));

      // Preserve GLSL short-circuiting when RHS of && / || has hoisted side-effecting statements
      if ((op === '&&' || op === '||') && right.preStmts && right.preStmts.length > 0) {
        const tmp = `_mw_sc_${tempCounter++}`;
        const rBody = [...indentLines(right.preStmts, '  '), `  ${tmp} = ${right.code};`].join('\n');
        const guard = op === '&&' ? tmp : `!(${tmp})`;
        const pre = [
          ...(left.preStmts ?? []),
          `var ${tmp}: bool = ${left.code};`,
          `if (${guard}) {\n${rBody}\n}`,
        ];
        left = { code: tmp, type: 'bool', preStmts: pre, isConstExpr: false };
        continue;
      }

      const combinedPre = mergePre(left, right);
      let lCode = left.code;
      let rCode = right.code;
      let resType = left.type;

      if (op === '*' && left.type?.startsWith('mat') && right.type?.startsWith('vec')) {
        resType = glslComponentType(left.type);
      } else if (op === '*' && left.type?.startsWith('vec') && right.type?.startsWith('mat')) {
        resType = 'vec' + right.type[3];
      } else if (op === '==' || op === '!=' || op === '<' || op === '<=' || op === '>' || op === '>=') {
        if ((op === '==' || op === '!=') && (left.type?.startsWith('mat') || right.type?.startsWith('mat'))) {
          const matT = left.type?.startsWith('mat') ? left.type : right.type!;
          const m = /^mat([234])(?:x([234]))?$/.exec(matT);
          const cols = m ? m[1] : '4';
          const rows = m ? (m[2] ?? m[1]) : '4';
          const key = `${cols}x${rows}`;
          helpers.needsMatEq.add(key);
          const eqCall = `_mw_mat_eq_${key}(${lCode}, ${rCode})`;
          left = {
            code: op === '==' ? eqCall : `!(${eqCall})`,
            type: 'bool',
            isConstExpr: false,
            preStmts: combinedPre,
          };
          continue;
        }
        if (FLOATING_TYPE_RE.test(left.type ?? '') && INTEGER_TYPE_RE.test(right.type ?? '')) {
          rCode = coerceExprText(rCode, right.type, floatTypeOf(right.type!)).code;
        } else if (FLOATING_TYPE_RE.test(right.type ?? '') && INTEGER_TYPE_RE.test(left.type ?? '')) {
          lCode = coerceExprText(lCode, left.type, floatTypeOf(left.type!)).code;
        } else if (left.type === 'uint' && right.type === 'int') {
          rCode = coerceExprText(rCode, 'int', 'uint').code;
        } else if (right.type === 'uint' && left.type === 'int') {
          lCode = coerceExprText(lCode, 'int', 'uint').code;
        }
        const lanes = Math.max(laneCount(left.type), laneCount(right.type));
        if ((op === '==' || op === '!=') && lanes > 1) {
          // GLSL `vec == vec` / `vec != vec` returns scalar bool, whereas WGSL returns vecN<bool>
          const fn = op === '==' ? 'all' : 'any';
          left = {
            code: `${fn}(${lCode} ${op} ${rCode})`,
            type: 'bool',
            isConstExpr: Boolean(left.isConstExpr && right.isConstExpr && !combinedPre),
            preStmts: combinedPre,
          };
          continue;
        }
        resType = lanes > 1 ? 'bvec' + lanes : 'bool';
      } else if (op === '&&' || op === '||' || op === '^^') {
        resType = 'bool';
        if (op === '^^') {
          left = {
            code: `(bool(${lCode}) != bool(${rCode}))`,
            type: 'bool',
            isConstExpr: Boolean(left.isConstExpr && right.isConstExpr && !combinedPre),
            preStmts: combinedPre,
          };
          continue;
        }
      } else if (op === '+' || op === '-' || op === '*' || op === '/') {
        if (FLOATING_TYPE_RE.test(left.type ?? '') && INTEGER_TYPE_RE.test(right.type ?? '')) {
          rCode = coerceExprText(rCode, right.type, floatTypeOf(right.type!)).code;
          resType = laneCount(right.type) > laneCount(left.type) ? floatTypeOf(right.type!) : left.type;
        } else if (FLOATING_TYPE_RE.test(right.type ?? '') && INTEGER_TYPE_RE.test(left.type ?? '')) {
          lCode = coerceExprText(lCode, left.type, floatTypeOf(left.type!)).code;
          resType = laneCount(left.type) > laneCount(right.type) ? floatTypeOf(left.type!) : right.type;
        } else if (left.type === 'uint' && right.type === 'int') {
          rCode = coerceExprText(rCode, 'int', 'uint').code;
          resType = 'uint';
        } else if (right.type === 'uint' && left.type === 'int') {
          lCode = coerceExprText(lCode, 'int', 'uint').code;
          resType = 'uint';
        } else {
          resType = laneCount(right.type) > laneCount(left.type) ? right.type : (left.type ?? right.type);
        }
      } else if (op === '<<' || op === '>>' || op === '&' || op === '|' || op === '^' || op === '%') {
        // WGSL shift right-hand side must be u32 (or vecN<u32> for vector shifts)
        if (op === '<<' || op === '>>') {
          const lLanes = laneCount(left.type);
          const rLanes = laneCount(right.type);
          if (lLanes > 1) {
            if (right.type !== `uvec${lLanes}`) {
              rCode = rLanes === lLanes
                ? `vec${lLanes}<u32>(${rCode})`
                : `vec${lLanes}<u32>(u32(${rCode}))`;
            }
          } else if (right.type === 'int' || !right.type) {
            rCode = /^(?:0|[1-9]\d*)$/.test(rCode.trim()) ? `${rCode.trim()}u` : `u32(${rCode})`;
          }
        } else if (left.type === 'uint' && right.type === 'int') {
          rCode = coerceExprText(rCode, 'int', 'uint').code;
          resType = 'uint';
        } else if (right.type === 'uint' && left.type === 'int') {
          lCode = coerceExprText(lCode, 'int', 'uint').code;
          resType = 'uint';
        }
      }

      // WGSL strictly forbids mixing shift/bitwise/logical/comparison operators without explicit parentheses
      // (e.g. `color >> 16u & 0xFF`, `a + b >> 1u`, `a & b | c`, `a && b || c`).
      const isBitOrShift = op === '<<' || op === '>>' || op === '&' || op === '|' || op === '^';
      const isStrictOp =
        isBitOrShift ||
        op === '&&' ||
        op === '||' ||
        op === '==' ||
        op === '!=' ||
        op === '<' ||
        op === '<=' ||
        op === '>' ||
        op === '>=';
      if (isBitOrShift || op === '&&' || op === '||') {
        if (left.binOp) lCode = `(${lCode})`;
        if (right.binOp) rCode = `(${rCode})`;
      }
      left = {
        code: isStrictOp ? `(${lCode} ${op} ${rCode})` : `${lCode} ${op} ${rCode}`,
        type: resType,
        binOp: isStrictOp ? undefined : op,
        isConstExpr: Boolean(left.isConstExpr && right.isConstExpr && !combinedPre),
        preStmts: combinedPre,
      };
    }
    return left;
  }

  function parseExpr(): ParsedExpr {
    return parseBinary(1);
  }

  function parseExprWithComma(): ParsedExpr {
    let expr = parseBinary(1);
    while (consume(',')) {
      const prevStmts = exprToStmtLines(expr, '');
      const next = parseBinary(1);
      expr = {
        ...next,
        preStmts: [...prevStmts, ...(next.preStmts ?? [])],
        isConstExpr: false,
      };
    }
    return expr;
  }

  function parseInitializer(expectedBaseType: string, expectedDims: string[]): ParsedExpr {
    if (consume('{')) {
      const items: ParsedExpr[] = [];
      const structMap = expectedDims.length === 0 ? structs.get(expectedBaseType) : undefined;
      const structFieldList = structMap ? Array.from(structMap.entries()) : undefined;
      const structArrMap = structMap ? structFieldArrays.get(expectedBaseType) : undefined;
      let fieldIdx = 0;
      if (peek() !== '}') {
        do {
          if (peek() === '}') break;
          if (expectedDims.length > 0) {
            items.push(materializeExpr(parseInitializer(expectedBaseType, expectedDims.slice(1))));
          } else if (structFieldList && fieldIdx < structFieldList.length) {
            const [fName, fFullType] = structFieldList[fieldIdx];
            const fBase = fFullType.replace(/(\[\])+$/, '');
            const fDims = structArrMap?.get(fName) ?? [];
            items.push(materializeExpr(parseInitializer(fBase, fDims)));
          } else {
            items.push(materializeExpr(parseExpr()));
          }
          fieldIdx++;
        } while (consume(','));
      }
      consume('}');
      const itemPre = mergePre(...items);
      const allConst = items.every((it) => it.isConstExpr === true) && !itemPre;
      if (expectedDims.length > 0) {
        const resolvedDims = expectedDims.map((d, i) => (i === 0 ? (d || String(items.length || 1)) : (d || '1')));
        const wgslT = wgslTypeOfGlsl(expectedBaseType, resolvedDims);
        const elemGlslT = expectedBaseType + '[]'.repeat(expectedDims.length - 1);
        const conv = items.map((it) => coerceExprText(it.code, it.type, elemGlslT).code);
        return {
          code: `${wgslT}(${conv.join(', ')})`,
          type: expectedBaseType + '[]'.repeat(expectedDims.length),
          isConstExpr: allConst,
          arrayLen: items.length,
          arrayDims: resolvedDims,
          preStmts: itemPre,
        };
      }
      if (structMap) {
        const wgslT = safeWgslIdent(expectedBaseType);
        const conv = items.map((it, i) => {
          const fType = structFieldList?.[i]?.[1];
          return coerceExprText(it.code, it.type, fType).code;
        });
        return {
          code: `${wgslT}(${conv.join(', ')})`,
          type: expectedBaseType,
          isConstExpr: allConst,
          preStmts: itemPre,
        };
      }
      return resolveTypeConstructor(expectedBaseType, items, []);
    }
    return parseExpr();
  }

  function parseForUpdateStmts(): string[] {
    if (peek() === ')') return [];
    const stmts: string[] = [];
    do {
      if (peek() === ')') break;
      const e = parseBinary(1);
      stmts.push(...exprToStmtLines(e, ''));
    } while (consume(','));
    return stmts;
  }

  function parseVarDeclsStatement(
    isConst: boolean,
    typeTok: string,
    firstVarName: string,
    indent: string,
    typeDims: string[] = [],
  ): string[] {
    const out: string[] = [];
    let curName = firstVarName;
    for (;;) {
      const nameDims = parseArrayDims();
      const rawDims = [...typeDims, ...nameDims];
      const fullGlslType = typeTok + '[]'.repeat(rawDims.length);
      const safeName = safeWgslIdent(curName);
      scopes.at(-1)!.set(curName, { glslType: fullGlslType, wgslExpr: safeName, isSampler: false, arrayDims: rawDims });

      if (consume('=')) {
        const init = materializeExpr(parseInitializer(typeTok, rawDims));
        const resolvedDims = rawDims.map((d, i) => (i === 0 ? (d || String(init.arrayLen || 1)) : (d || '1')));
        const wgslT = wgslTypeOfGlsl(typeTok, resolvedDims);
        const conv = coerceExprText(init.code, init.type, fullGlslType);
        const isPureConst = init.isConstExpr === true && !(init.preStmts && init.preStmts.length > 0);
        const canBeWgslConst = isConst && resolvedDims.length === 0 && !structs.has(typeTok) && isPureConst;
        scopes.at(-1)!.set(curName, {
          glslType: fullGlslType,
          wgslExpr: safeName,
          isSampler: false,
          isCompileTimeConst: canBeWgslConst,
          arrayDims: resolvedDims,
        });
        if (init.preStmts && init.preStmts.length > 0) {
          out.push(...indentLines(init.preStmts, indent));
        }
        const declKw = canBeWgslConst
          ? 'const'
          : isConst && resolvedDims.length === 0 && !structs.has(typeTok)
            ? 'let'
            : 'var';
        out.push(`${indent}${declKw} ${safeName}: ${wgslT} = ${conv.code};`);
      } else {
        const resolvedDims = rawDims.map((d) => d || '1');
        const wgslT = wgslTypeOfGlsl(typeTok, resolvedDims);
        scopes.at(-1)!.set(curName, {
          glslType: fullGlslType,
          wgslExpr: safeName,
          isSampler: false,
          arrayDims: resolvedDims,
        });
        out.push(`${indent}var ${safeName}: ${wgslT};`);
      }

      if (!consume(',') || !IDENTIFIER_RE.test(peek())) break;
      curName = stream[idx++].text;
    }
    consume(';');
    return out;
  }

  function emitGlobalVarDeclarators(
    isConst: boolean,
    typeTok: string,
    typeDims: string[],
    firstVarName: string,
  ): void {
    let curName = firstVarName;
    for (;;) {
      const nameDims = parseArrayDims();
      const rawDims = [...typeDims, ...nameDims];
      const fullGlslType = typeTok + '[]'.repeat(rawDims.length);
      const safeName = safeWgslIdent(curName);
      globalScope.set(curName, { glslType: fullGlslType, wgslExpr: safeName, isSampler: false, arrayDims: rawDims });

      if (consume('=')) {
        const init = materializeExpr(parseInitializer(typeTok, rawDims));
        const resolvedDims = rawDims.map((d, i) => (i === 0 ? (d || String(init.arrayLen || 1)) : (d || '1')));
        const wgslT = wgslTypeOfGlsl(typeTok, resolvedDims);
        const conv = coerceExprText(init.code, init.type, fullGlslType);
        const isPureConst = init.isConstExpr === true && !(init.preStmts && init.preStmts.length > 0);
        const canBeWgslConst = isConst && resolvedDims.length === 0 && !structs.has(typeTok) && isPureConst;
        globalScope.set(curName, {
          glslType: fullGlslType,
          wgslExpr: safeName,
          isSampler: false,
          isCompileTimeConst: canBeWgslConst,
          arrayDims: resolvedDims,
        });
        if (canBeWgslConst) {
          topLevelDecls.push(`const ${safeName}: ${wgslT} = ${conv.code};`);
        } else if (isPureConst) {
          // Dynamic indexing into module-scope arrays or structs in WGSL requires var<private>
          topLevelDecls.push(`var<private> ${safeName}: ${wgslT} = ${conv.code};`);
        } else {
          // Non-const module-scope initializer (e.g. referencing gl_VertexID, UBO, or another var<private>)
          // must be initialized at the start of the entry point in WGSL.
          topLevelDecls.push(`var<private> ${safeName}: ${wgslT};`);
          if (init.preStmts && init.preStmts.length > 0) {
            globalRuntimeInits.push(...indentLines(init.preStmts, '  '));
          }
          globalRuntimeInits.push(`  ${safeName} = ${conv.code};`);
        }
      } else {
        const resolvedDims = rawDims.map((d) => d || '1');
        const wgslT = wgslTypeOfGlsl(typeTok, resolvedDims);
        globalScope.set(curName, {
          glslType: fullGlslType,
          wgslExpr: safeName,
          isSampler: false,
          isCompileTimeConst: false,
          arrayDims: resolvedDims,
        });
        topLevelDecls.push(`var<private> ${safeName}: ${wgslT};`);
      }

      if (!consume(',') || !IDENTIFIER_RE.test(peek())) break;
      curName = stream[idx++].text;
    }
    consume(';');
  }

  function parseStructDefinition(isConst: boolean, isTopLevel: boolean, indent: string): string[] {
    let sName: string;
    if (peek() === '{') {
      sName = `_AnonStruct_${anonStructCounter++}`;
    } else if (IDENTIFIER_RE.test(peek()) && peek(1) === '{') {
      sName = stream[idx++].text;
    } else {
      // C-style `struct Name var;` reference to an already-defined struct — not a definition
      return [];
    }
    consume('{');
    const sFields = new Map<string, string>();
    const sFieldArrs = new Map<string, string[]>();
    const outFields: string[] = [];
    while (idx < stream.length && peek() !== '}') {
      if (peek() === ';') {
        idx++;
        continue;
      }
      skipQualifiers();
      const ft = stream[idx++]?.text ?? '';
      const fTypeDims = parseArrayDims();
      for (;;) {
        if (!IDENTIFIER_RE.test(peek())) break;
        const fn = stream[idx++].text;
        const fNameDims = parseArrayDims();
        const dims = [...fTypeDims, ...fNameDims];
        const arrSuffix = '[]'.repeat(dims.length);
        sFields.set(fn, ft + arrSuffix);
        if (dims.length > 0) sFieldArrs.set(fn, dims);
        outFields.push(`  ${safeWgslIdent(fn)}: ${wgslTypeOfGlsl(ft, dims.map((d) => d || 1))},`);
        if (!consume(',')) break;
      }
      consume(';');
    }
    consume('}');
    structs.set(sName, sFields);
    if (sFieldArrs.size > 0) structFieldArrays.set(sName, sFieldArrs);
    topLevelDecls.push(`struct ${safeWgslIdent(sName)} {\n${outFields.join('\n')}\n};`);

    if (!consume(';')) {
      const inlineTypeDims = parseArrayDims();
      if (IDENTIFIER_RE.test(peek())) {
        const firstName = stream[idx++].text;
        if (isTopLevel) {
          emitGlobalVarDeclarators(isConst, sName, inlineTypeDims, firstName);
          return [];
        }
        return parseVarDeclsStatement(isConst, sName, firstName, indent, inlineTypeDims);
      }
      consume(';');
    }
    return [];
  }

  let currentReturnType: string | undefined;

  function parseBlock(indent: string, preStmts: string[] = []): string[] {
    consume('{');
    scopes.push(new Map());
    const lines: string[] = [`${indent}{`, ...preStmts];
    while (idx < stream.length && peek() !== '}') {
      lines.push(...parseStatement(`${indent}  `));
    }
    consume('}');
    scopes.pop();
    lines.push(`${indent}}`);
    return lines;
  }

  function parseStatement(indent: string): string[] {
    if (peek() === ';') {
      idx++;
      return [];
    }
    if (peek() === '{') {
      return parseBlock(indent);
    }
    if (consume('return')) {
      if (consume(';')) return [`${indent}return;`];
      const e = materializeExpr(parseExprWithComma());
      consume(';');
      const conv = coerceExprText(e.code, e.type, currentReturnType);
      return [...indentLines(e.preStmts, indent), `${indent}return ${conv.code};`];
    }
    if (consume('discard')) {
      consume(';');
      return [`${indent}discard;`];
    }
    if (consume('break')) {
      consume(';');
      return [`${indent}break;`];
    }
    if (consume('continue')) {
      consume(';');
      return [`${indent}continue;`];
    }
    if (consume('if')) {
      consume('(');
      const cond = materializeExpr(parseExprWithComma());
      consume(')');
      const body = peek() === '{' ? parseBlock(indent) : [`${indent}{`, ...parseStatement(`${indent}  `), `${indent}}`];
      const lines = [...indentLines(cond.preStmts, indent), `${indent}if (${cond.code})`, ...body];
      if (consume('else')) {
        if (peek() === 'if') {
          const elifLines = parseStatement(indent);
          if (elifLines.length > 0 && elifLines[0].trimStart().startsWith('if (')) {
            elifLines[0] = `${indent}else ${elifLines[0].trimStart()}`;
            lines.push(...elifLines);
          } else {
            lines.push(`${indent}else`, `${indent}{`, ...elifLines.map((l) => `  ${l}`), `${indent}}`);
          }
        } else {
          const elseBody = peek() === '{' ? parseBlock(indent) : [`${indent}{`, ...parseStatement(`${indent}  `), `${indent}}`];
          lines.push(`${indent}else`, ...elseBody);
        }
      }
      return lines;
    }
    if (consume('for')) {
      scopes.push(new Map());
      consume('(');
      let initStmts: string[] = [];
      if (!consume(';')) {
        const saved = idx;
        const { isConst } = skipQualifiers();
        const hdr = tryParseDeclHeader();
        if (hdr) {
          initStmts = parseVarDeclsStatement(isConst, hdr.typeTok, hdr.name, '', hdr.typeDims);
        } else {
          idx = saved;
          const initExpr = parseExprWithComma();
          consume(';');
          initStmts = exprToStmtLines(initExpr, '');
        }
      }
      let condExpr: ParsedExpr | null = null;
      if (!consume(';')) {
        condExpr = materializeExpr(parseExprWithComma());
        consume(';');
      }
      const updStmts = parseForUpdateStmts();
      consume(')');
      const body = peek() === '{' ? parseBlock(indent) : [`${indent}{`, ...parseStatement(`${indent}  `), `${indent}}`];
      scopes.pop();

      const hasCondPre = Boolean(condExpr?.preStmts && condExpr.preStmts.length > 0);
      const isSimpleFor =
        initStmts.length <= 1 &&
        !hasCondPre &&
        updStmts.length <= 1 &&
        !initStmts.some((s) => s.includes('\n')) &&
        !updStmts.some((s) => s.includes('\n'));

      if (isSimpleFor) {
        const initStr = (initStmts[0] ?? '').replace(/;\s*$/, '');
        const condStr = condExpr ? condExpr.code : '';
        const updStr = (updStmts[0] ?? '').replace(/;\s*$/, '');
        return [`${indent}for (${initStr}; ${condStr}; ${updStr})`, ...body];
      }

      const loopIndent = `${indent}  `;
      const innerIndent = `${indent}    `;
      const innerBody = body.slice(1, -1).map((l) => `  ${l}`);
      const loopLines: string[] = [
        `${indent}{`,
        ...indentLines(initStmts, loopIndent),
        `${loopIndent}loop {`,
        ...(condExpr ? indentLines(condExpr.preStmts, innerIndent) : []),
        ...(condExpr ? [`${innerIndent}if (!(${condExpr.code})) { break; }`] : []),
        ...innerBody,
        ...(updStmts.length > 0
          ? [`${innerIndent}continuing {`, ...indentLines(updStmts, `${innerIndent}  `), `${innerIndent}}`]
          : []),
        `${loopIndent}}`,
        `${indent}}`,
      ];
      return loopLines;
    }
    if (consume('while')) {
      consume('(');
      const cond = materializeExpr(parseExprWithComma());
      consume(')');
      const body = peek() === '{' ? parseBlock(indent) : [`${indent}{`, ...parseStatement(`${indent}  `), `${indent}}`];
      if (cond.preStmts && cond.preStmts.length > 0) {
        const innerIndent = `${indent}  `;
        return [
          `${indent}loop {`,
          ...indentLines(cond.preStmts, innerIndent),
          `${innerIndent}if (!(${cond.code})) { break; }`,
          ...body.slice(1, -1),
          `${indent}}`,
        ];
      }
      return [`${indent}while (${cond.code})`, ...body];
    }
    if (consume('do')) {
      const body = peek() === '{' ? parseBlock(`${indent}  `) : parseStatement(`${indent}  `);
      consume('while');
      consume('(');
      const cond = materializeExpr(parseExprWithComma());
      consume(')');
      consume(';');
      return [
        `${indent}loop {`,
        ...body,
        `${indent}  continuing {`,
        ...indentLines(cond.preStmts, `${indent}    `),
        `${indent}    break if (!(${cond.code}));`,
        `${indent}  }`,
        `${indent}}`,
      ];
    }
    if (consume('switch')) {
      consume('(');
      const selector = materializeExpr(parseExprWithComma());
      consume(')');
      consume('{');

      const coerceCaseSelector = (caseExpr: ParsedExpr): string => {
        const raw = caseExpr.code.trim();
        if (selector.type === 'int') {
          if (/^0[xX][0-9a-fA-F]+$/.test(raw)) {
            const val = Number.parseInt(raw, 16);
            if (val > 0x7fffffff && val <= 0xffffffff) {
              return String(val | 0);
            }
            return raw;
          }
          if (/^0[xX][0-9a-fA-F]+u$/.test(raw)) {
            const val = Number.parseInt(raw.slice(0, -1), 16);
            return String(val | 0);
          }
          if (caseExpr.type === 'uint') {
            return `i32(${raw})`;
          }
          return raw;
        }
        if (selector.type === 'uint') {
          if (/^-?(?:0[xX][0-9a-fA-F]+|\d+)$/.test(raw)) {
            const val = /^-?0[xX]/.test(raw)
              ? Number.parseInt(raw, 16)
              : Number.parseInt(raw, 10);
            return `${val >>> 0}u`;
          }
          if (caseExpr.type === 'int') {
            return `u32(${raw})`;
          }
          return raw;
        }
        return raw;
      };

      const clauseIndent = `${indent}    `;
      const isTerminatorLine = (trimmed: string): boolean =>
        trimmed === 'break;' ||
        trimmed === 'continue;' ||
        trimmed === 'discard;' ||
        trimmed === 'return;' ||
        trimmed.startsWith('return ');

      const blockEndsWithTerminator = (stmts: string[]): boolean => {
        const innerIndent = `${clauseIndent}  `;
        for (let k = stmts.length - 1; k >= 0; k--) {
          const line = stmts[k];
          if (!line.trim()) continue;
          if (line === `${clauseIndent}}`) continue;
          if (line.startsWith(innerIndent) && !line.startsWith(`${innerIndent} `)) {
            return isTerminatorLine(line.slice(innerIndent.length));
          }
          return false;
        }
        return false;
      };

      interface SwitchClause {
        selectors: string[];
        isDefault: boolean;
        stmts: string[];
        terminates: boolean;
      }
      const clauses: SwitchClause[] = [];
      let currentClause: SwitchClause | null = null;
      let hasActiveClauseScope = false;

      const closeClauseScope = () => {
        if (hasActiveClauseScope) {
          scopes.pop();
          hasActiveClauseScope = false;
        }
      };

      while (idx < stream.length && peek() !== '}') {
        if (consume('case')) {
          const caseExpr = parseExpr();
          consume(':');
          const caseCode = coerceCaseSelector(caseExpr);
          if (currentClause && currentClause.stmts.length === 0) {
            currentClause.selectors.push(caseCode);
          } else {
            closeClauseScope();
            currentClause = { selectors: [caseCode], isDefault: false, stmts: [], terminates: false };
            clauses.push(currentClause);
          }
          continue;
        }
        if (consume('default')) {
          consume(':');
          if (currentClause && currentClause.stmts.length === 0) {
            currentClause.isDefault = true;
          } else {
            closeClauseScope();
            currentClause = { selectors: [], isDefault: true, stmts: [], terminates: false };
            clauses.push(currentClause);
          }
          continue;
        }
        if (!hasActiveClauseScope) {
          scopes.push(new Map());
          hasActiveClauseScope = true;
        }
        const stmtStartTok = peek();
        const stmts = parseStatement(clauseIndent);
        if (currentClause && stmts.length > 0) {
          currentClause.stmts.push(...stmts);
          if (
            stmtStartTok === 'break' ||
            stmtStartTok === 'continue' ||
            stmtStartTok === 'return' ||
            stmtStartTok === 'discard'
          ) {
            currentClause.terminates = true;
          } else if (stmtStartTok === '{') {
            currentClause.terminates = blockEndsWithTerminator(stmts);
          } else {
            currentClause.terminates = false;
          }
        }
      }
      consume('}');
      closeClauseScope();

      const lines: string[] = [...indentLines(selector.preStmts, indent), `${indent}switch (${selector.code}) {`];
      let emittedDefault = false;
      for (let i = 0; i < clauses.length; i++) {
        const c = clauses[i];
        if (c.isDefault) emittedDefault = true;
        // Emulate GLSL non-empty fallthrough by copying following clauses until a terminator
        const bodyStmts = [...c.stmts];
        if (bodyStmts.length > 0 && !c.terminates) {
          for (let j = i + 1; j < clauses.length; j++) {
            bodyStmts.push(...clauses[j].stmts);
            if (clauses[j].terminates) break;
          }
        }
        let header: string;
        if (c.selectors.length > 0 && c.isDefault) {
          header = `${indent}  case ${c.selectors.join(', ')}, default:`;
        } else if (c.selectors.length > 0) {
          header = `${indent}  case ${c.selectors.join(', ')}:`;
        } else {
          header = `${indent}  default:`;
        }
        if (bodyStmts.length === 0) {
          lines.push(`${header} {}`);
        } else {
          lines.push(`${header} {`, ...bodyStmts, `${indent}  }`);
        }
      }
      if (!emittedDefault) {
        lines.push(`${indent}  default: {}`);
      }
      lines.push(`${indent}}`);
      return lines;
    }

    // Check local struct or variable declaration
    const saved = idx;
    const { isConst } = skipQualifiers();
    if (peek() === 'struct' && (peek(1) === '{' || (IDENTIFIER_RE.test(peek(1)) && peek(2) === '{'))) {
      idx++;
      return parseStructDefinition(isConst, false, indent);
    }
    const localHdr = tryParseDeclHeader();
    if (localHdr) {
      return parseVarDeclsStatement(isConst, localHdr.typeTok, localHdr.name, indent, localHdr.typeDims);
    }
    idx = saved;

    const expr = parseExprWithComma();
    consume(';');
    return exprToStmtLines(expr, indent);
  }

  let userMainExists = false;
  const usedFnNames = new Map<string, number>();

  while (idx < stream.length) {
    if (peek() === ';') {
      idx++;
      continue;
    }
    const { isConst } = skipQualifiers();

    // struct definition (named or anonymous, with optional inline variable declarators)
    if (peek() === 'struct' && (peek(1) === '{' || (IDENTIFIER_RE.test(peek(1)) && peek(2) === '{'))) {
      idx++;
      parseStructDefinition(isConst, true, '');
      continue;
    }

    const topHdr = tryParseDeclHeader();
    if (!topHdr) {
      // Unknown top-level token; skip safely
      idx++;
      continue;
    }

    const { typeTok, typeDims, name: declName } = topHdr;

    if (consume('(')) {
      // Function declaration or definition
      const params: FnSignature['params'] = [];
      if (peek() === 'void' && peek(1) === ')') {
        idx++;
      } else if (peek() !== ')') {
        do {
          const { writable } = skipQualifiers();
          if (peek() === 'struct' && structs.has(peek(1))) idx++;
          const pt = stream[idx++]?.text ?? '';
          const pTypeDims = parseArrayDims();
          const pName = IDENTIFIER_RE.test(peek()) ? stream[idx++].text : `arg_${params.length}`;
          const pNameDims = parseArrayDims();
          const pDims = [...pTypeDims, ...pNameDims];
          const isSamp = SAMPLER_TYPE_RE.test(pt);
          params.push({
            name: pName,
            glslType: pt + '[]'.repeat(pDims.length),
            arrays: pDims,
            isSampler: isSamp,
            hasSamplerObj: isSamp && !isTextureOnlySamplerType(pt),
            writable,
          });
        } while (consume(','));
      }
      consume(')');

      const isUserMain = declName === ir.entryPoint;
      const existingList = fnOverloads.get(declName) ?? [];
      const matchingForward = existingList.find(
        (cand) =>
          !definedFnNames.has(cand.wgslName) &&
          cand.params.length === params.length &&
          cand.params.every((cp, pi) => cp.glslType === params[pi].glslType),
      );
      let wgslFnName: string;
      if (matchingForward) {
        wgslFnName = matchingForward.wgslName;
      } else {
        const count = (usedFnNames.get(declName) ?? 0) + 1;
        usedFnNames.set(declName, count);
        wgslFnName = isUserMain
          ? '_mw_user_main'
          : count === 1
            ? `_mw_fn_${safeWgslIdent(declName)}`
            : `_mw_fn_${safeWgslIdent(declName)}_${count}`;
        const sig: FnSignature = {
          glslName: declName,
          wgslName: wgslFnName,
          returnType: typeTok + '[]'.repeat(typeDims.length),
          params,
        };
        existingList.push(sig);
        fnOverloads.set(declName, existingList);
      }

      if (consume(';')) {
        // Forward declaration only
        continue;
      }

      definedFnNames.add(wgslFnName);
      if (isUserMain) userMainExists = true;

      // Check which params are reassigned inside the body (scan matching { ... } before emitting)
      const bodyStartIdx = idx;
      const bodyEndIdx = matching(stream, bodyStartIdx, '{', '}');
      const mutatedParams = new Set<string>();
      for (const p of params) {
        if (p.isSampler) continue;
        for (let k = bodyStartIdx + 1; k < bodyEndIdx; k++) {
          if (stream[k].text === p.name) {
            let look = k + 1;
            while (stream[look]?.text === '.' || stream[look]?.text === '[') {
              if (stream[look].text === '[') {
                const closeBr = matching(stream, look, '[', ']');
                if (closeBr < 0) break;
                look = closeBr + 1;
              } else {
                look += 2;
              }
            }
            if (ASSIGN_OP_RE.test(stream[look]?.text ?? '') || stream[look]?.text === '++' || stream[look]?.text === '--') {
              mutatedParams.add(p.name);
              break;
            }
            if (stream[k - 1]?.text === '++' || stream[k - 1]?.text === '--') {
              mutatedParams.add(p.name);
              break;
            }
          }
        }
      }

      const fnScope = new Map<string, ScopeEntry>();
      const wgslParams: string[] = [];
      const preBodyStmts: string[] = [];
      for (const p of params) {
        const sName = safeWgslIdent(p.name);
        if (p.isSampler) {
          const { texType } = samplerToWgslTexType(p.glslType);
          if (p.hasSamplerObj) {
            wgslParams.push(`${sName}: ${texType}`, `${sName}_s: sampler`);
          } else {
            wgslParams.push(`${sName}: ${texType}`);
          }
          fnScope.set(p.name, { glslType: p.glslType, wgslExpr: sName, isSampler: true });
        } else {
          const baseType = p.glslType.replace(/(\[\])+$/, '');
          const wgslParamT = wgslTypeOfGlsl(baseType, p.arrays.map((d) => d || 1));
          if (mutatedParams.has(p.name)) {
            const pArg = `_p_${sName}`;
            wgslParams.push(`${pArg}: ${wgslParamT}`);
            preBodyStmts.push(`  var ${sName}: ${wgslParamT} = ${pArg};`);
          } else {
            wgslParams.push(`${sName}: ${wgslParamT}`);
          }
          fnScope.set(p.name, { glslType: p.glslType, wgslExpr: sName, isSampler: false, arrayDims: p.arrays });
        }
      }

      scopes.push(fnScope);
      currentReturnType = typeTok === 'void' ? undefined : typeTok + '[]'.repeat(typeDims.length);
      const retSuffix = typeTok === 'void' ? '' : ` -> ${wgslTypeOfGlsl(typeTok, typeDims.map((d) => d || 1))}`;
      const bodyLines = parseBlock('', preBodyStmts);
      scopes.pop();
      currentReturnType = undefined;

      topLevelDecls.push(`fn ${wgslFnName}(${wgslParams.join(', ')})${retSuffix}\n${bodyLines.join('\n')}`);
    } else {
      // Module-level const or global variable
      emitGlobalVarDeclarators(isConst, typeTok, typeDims, declName);
    }
  }

  // 4. Emit entry point structs and wrapper `main`
  const helperDefs: string[] = [];
  if (helpers.needsModF32) helperDefs.push('fn _mw_mod_f32(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }');
  if (helpers.needsModVec2) helperDefs.push('fn _mw_mod_v2f(x: vec2<f32>, y: vec2<f32>) -> vec2<f32> { return x - y * floor(x / y); }');
  if (helpers.needsModVec3) helperDefs.push('fn _mw_mod_v3f(x: vec3<f32>, y: vec3<f32>) -> vec3<f32> { return x - y * floor(x / y); }');
  if (helpers.needsModVec4) helperDefs.push('fn _mw_mod_v4f(x: vec4<f32>, y: vec4<f32>) -> vec4<f32> { return x - y * floor(x / y); }');
  if (helpers.needsSmoothstepF32) {
    helperDefs.push(
      'fn _mw_smoothstep_f32(e0: f32, e1: f32, x: f32) -> f32 {\n' +
      '  let d = e1 - e0;\n' +
      '  let t = clamp((x - e0) / select(d, 1.0, d == 0.0), 0.0, 1.0);\n' +
      '  return t * t * (3.0 - 2.0 * t);\n' +
      '}',
    );
  }
  if (helpers.needsSmoothstepVec2) {
    helperDefs.push(
      'fn _mw_smoothstep_v2f(e0: vec2<f32>, e1: vec2<f32>, x: vec2<f32>) -> vec2<f32> {\n' +
      '  let d = e1 - e0;\n' +
      '  let t = clamp((x - e0) / select(d, vec2<f32>(1.0), d == vec2<f32>(0.0)), vec2<f32>(0.0), vec2<f32>(1.0));\n' +
      '  return t * t * (3.0 - 2.0 * t);\n' +
      '}',
    );
  }
  if (helpers.needsSmoothstepVec3) {
    helperDefs.push(
      'fn _mw_smoothstep_v3f(e0: vec3<f32>, e1: vec3<f32>, x: vec3<f32>) -> vec3<f32> {\n' +
      '  let d = e1 - e0;\n' +
      '  let t = clamp((x - e0) / select(d, vec3<f32>(1.0), d == vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(1.0));\n' +
      '  return t * t * (3.0 - 2.0 * t);\n' +
      '}',
    );
  }
  if (helpers.needsSmoothstepVec4) {
    helperDefs.push(
      'fn _mw_smoothstep_v4f(e0: vec4<f32>, e1: vec4<f32>, x: vec4<f32>) -> vec4<f32> {\n' +
      '  let d = e1 - e0;\n' +
      '  let t = clamp((x - e0) / select(d, vec4<f32>(1.0), d == vec4<f32>(0.0)), vec4<f32>(0.0), vec4<f32>(1.0));\n' +
      '  return t * t * (3.0 - 2.0 * t);\n' +
      '}',
    );
  }
  for (const key of helpers.needsMatEq) {
    const cols = Number(key[0]);
    const wgslMat = `mat${key}<f32>`;
    const checks: string[] = [];
    for (let c = 0; c < cols; c++) checks.push(`all(a[${c}] == b[${c}])`);
    helperDefs.push(`fn _mw_mat_eq_${key}(a: ${wgslMat}, b: ${wgslMat}) -> bool { return ${checks.join(' && ')}; }`);
  }
  if (helpers.needsMat2Diag) helperDefs.push('fn _mw_mat2_diag(s: f32) -> mat2x2<f32> { return mat2x2<f32>(vec2<f32>(s, 0.0), vec2<f32>(0.0, s)); }');
  if (helpers.needsMat3Diag) helperDefs.push('fn _mw_mat3_diag(s: f32) -> mat3x3<f32> { return mat3x3<f32>(vec3<f32>(s, 0.0, 0.0), vec3<f32>(0.0, s, 0.0), vec3<f32>(0.0, 0.0, s)); }');
  if (helpers.needsMat4Diag) helperDefs.push('fn _mw_mat4_diag(s: f32) -> mat4x4<f32> { return mat4x4<f32>(vec4<f32>(s, 0.0, 0.0, 0.0), vec4<f32>(0.0, s, 0.0, 0.0), vec4<f32>(0.0, 0.0, s, 0.0), vec4<f32>(0.0, 0.0, 0.0, s)); }');
  if (helpers.needsMat4FromMat2) helperDefs.push('fn _mw_mat4_from_mat2(m: mat2x2<f32>) -> mat4x4<f32> { return mat4x4<f32>(vec4<f32>(m[0], 0.0, 0.0), vec4<f32>(m[1], 0.0, 0.0), vec4<f32>(0.0, 0.0, 1.0, 0.0), vec4<f32>(0.0, 0.0, 0.0, 1.0)); }');
  if (helpers.needsMat3FromMat4) helperDefs.push('fn _mw_mat3_from_mat4(m: mat4x4<f32>) -> mat3x3<f32> { return mat3x3<f32>(m[0].xyz, m[1].xyz, m[2].xyz); }');
  if (helpers.needsInverseMat2) {
    helperDefs.push(
      'fn _mw_inverse_mat2(m: mat2x2<f32>) -> mat2x2<f32> {\n' +
      '  let invDet = 1.0 / (m[0][0] * m[1][1] - m[1][0] * m[0][1]);\n' +
      '  return mat2x2<f32>(vec2<f32>(m[1][1], -m[0][1]) * invDet, vec2<f32>(-m[1][0], m[0][0]) * invDet);\n' +
      '}',
    );
  }
  if (helpers.needsInverseMat3) {
    helperDefs.push(
      'fn _mw_inverse_mat3(m: mat3x3<f32>) -> mat3x3<f32> {\n' +
      '  let c0 = cross(m[1], m[2]);\n' +
      '  let c1 = cross(m[2], m[0]);\n' +
      '  let c2 = cross(m[0], m[1]);\n' +
      '  let invDet = 1.0 / dot(m[0], c0);\n' +
      '  return transpose(mat3x3<f32>(c0 * invDet, c1 * invDet, c2 * invDet));\n' +
      '}',
    );
  }
  if (helpers.needsInverseMat4) {
    helperDefs.push(
      'fn _mw_inverse_mat4(m: mat4x4<f32>) -> mat4x4<f32> {\n' +
      '  let c00 = m[2][2] * m[3][3] - m[3][2] * m[2][3];\n' +
      '  let c02 = m[1][2] * m[3][3] - m[3][2] * m[1][3];\n' +
      '  let c03 = m[1][2] * m[2][3] - m[2][2] * m[1][3];\n' +
      '  let c04 = m[2][1] * m[3][3] - m[3][1] * m[2][3];\n' +
      '  let c06 = m[1][1] * m[3][3] - m[3][1] * m[1][3];\n' +
      '  let c07 = m[1][1] * m[2][3] - m[2][1] * m[1][3];\n' +
      '  let c08 = m[2][1] * m[3][2] - m[3][1] * m[2][2];\n' +
      '  let c10 = m[1][1] * m[3][2] - m[3][1] * m[1][2];\n' +
      '  let c11 = m[1][1] * m[2][2] - m[2][1] * m[1][2];\n' +
      '  let c12 = m[2][0] * m[3][3] - m[3][0] * m[2][3];\n' +
      '  let c14 = m[1][0] * m[3][3] - m[3][0] * m[1][3];\n' +
      '  let c15 = m[1][0] * m[2][3] - m[2][0] * m[1][3];\n' +
      '  let c16 = m[2][0] * m[3][2] - m[3][0] * m[2][2];\n' +
      '  let c18 = m[1][0] * m[3][2] - m[3][0] * m[1][2];\n' +
      '  let c19 = m[1][0] * m[2][2] - m[2][0] * m[1][2];\n' +
      '  let c20 = m[2][0] * m[3][1] - m[3][0] * m[2][1];\n' +
      '  let c22 = m[1][0] * m[3][1] - m[3][0] * m[1][1];\n' +
      '  let c23 = m[1][0] * m[2][1] - m[2][0] * m[1][1];\n' +
      '  let fac0 = vec4<f32>(c00, c00, c02, c03);\n' +
      '  let fac1 = vec4<f32>(c04, c04, c06, c07);\n' +
      '  let fac2 = vec4<f32>(c08, c08, c10, c11);\n' +
      '  let fac3 = vec4<f32>(c12, c12, c14, c15);\n' +
      '  let fac4 = vec4<f32>(c16, c16, c18, c19);\n' +
      '  let fac5 = vec4<f32>(c20, c20, c22, c23);\n' +
      '  let vec0 = vec4<f32>(m[1][0], m[0][0], m[0][0], m[0][0]);\n' +
      '  let vec1 = vec4<f32>(m[1][1], m[0][1], m[0][1], m[0][1]);\n' +
      '  let vec2 = vec4<f32>(m[1][2], m[0][2], m[0][2], m[0][2]);\n' +
      '  let vec3 = vec4<f32>(m[1][3], m[0][3], m[0][3], m[0][3]);\n' +
      '  let inv0 = vec1 * fac0 - vec2 * fac1 + vec3 * fac2;\n' +
      '  let inv1 = vec0 * fac0 - vec2 * fac3 + vec3 * fac4;\n' +
      '  let inv2 = vec0 * fac1 - vec1 * fac3 + vec3 * fac5;\n' +
      '  let inv3 = vec0 * fac2 - vec1 * fac4 + vec2 * fac5;\n' +
      '  let signA = vec4<f32>(1.0, -1.0, 1.0, -1.0);\n' +
      '  let signB = vec4<f32>(-1.0, 1.0, -1.0, 1.0);\n' +
      '  let inv = mat4x4<f32>(inv0 * signA, inv1 * signB, inv2 * signA, inv3 * signB);\n' +
      '  let row0 = vec4<f32>(inv[0][0], inv[1][0], inv[2][0], inv[3][0]);\n' +
      '  let det = dot(m[0], row0);\n' +
      '  return inv * (1.0 / det);\n' +
      '}',
    );
  }

  const entrySections: string[] = [];
  let colorOutputCount = 0;

  if (stage === 0) {
    const inFields: string[] = [];
    const inAssigns: string[] = [];
    for (const inp of stageInputs) {
      const fName = `in_${inp.location}_${safeWgslIdent(inp.name)}`;
      inFields.push(`  @location(${inp.location}) ${fName}: ${wgslTypeOfGlsl(inp.glslType)},`);
      inAssigns.push(`  ${inp.privName} = _in.${fName};`);
    }
    if (usesVertexIndex) {
      inFields.push('  @builtin(vertex_index) _bi_vertex_index: u32,');
      inAssigns.push('  _priv_gl_VertexIndex = i32(_in._bi_vertex_index);');
    }
    if (usesInstanceIndex) {
      inFields.push('  @builtin(instance_index) _bi_instance_index: u32,');
      inAssigns.push('  _priv_gl_InstanceIndex = i32(_in._bi_instance_index);');
    }

    const outFields: string[] = ['  @builtin(position) _bi_position: vec4<f32>,'];
    const outAssigns: string[] = [];
    for (const outp of stageOutputs) {
      const flatAttr = outp.flat ? ' @interpolate(flat)' : '';
      const fName = `out_${outp.location}_${safeWgslIdent(outp.name)}`;
      outFields.push(`  @location(${outp.location})${flatAttr} ${fName}: ${wgslTypeOfGlsl(outp.glslType)},`);
      outAssigns.push(`  _out.${fName} = ${outp.privName};`);
    }

    const hasIn = inFields.length > 0;
    if (hasIn) entrySections.push(`struct _MwVsIn {\n${inFields.join('\n')}\n};`);
    entrySections.push(`struct _MwVsOut {\n${outFields.join('\n')}\n};`);

    const yFlipLine = flipClipY ? '  _out._bi_position.y = -_out._bi_position.y;\n' : '';
    entrySections.push(
      `@vertex\nfn main(${hasIn ? '_in: _MwVsIn' : ''}) -> _MwVsOut {\n` +
        (inAssigns.length ? inAssigns.join('\n') + '\n' : '') +
        (globalRuntimeInits.length ? globalRuntimeInits.join('\n') + '\n' : '') +
        (userMainExists ? '  _mw_user_main();\n' : '') +
        '  var _out: _MwVsOut;\n' +
        '  _out._bi_position = _priv_gl_Position;\n' +
        yFlipLine +
        (outAssigns.length ? outAssigns.join('\n') + '\n' : '') +
        '  return _out;\n}',
    );
  } else {
    const inFields: string[] = [];
    const inAssigns: string[] = [];
    for (const inp of stageInputs) {
      const flatAttr = inp.flat ? ' @interpolate(flat)' : '';
      const fName = `in_${inp.location}_${safeWgslIdent(inp.name)}`;
      inFields.push(`  @location(${inp.location})${flatAttr} ${fName}: ${wgslTypeOfGlsl(inp.glslType)},`);
      inAssigns.push(`  ${inp.privName} = _in.${fName};`);
    }
    if (usesFragCoord) {
      inFields.push('  @builtin(position) _bi_frag_coord: vec4<f32>,');
      inAssigns.push('  _priv_gl_FragCoord = _in._bi_frag_coord;');
    }
    if (usesFrontFacing) {
      inFields.push('  @builtin(front_facing) _bi_front_facing: bool,');
      inAssigns.push('  _priv_gl_FrontFacing = _in._bi_front_facing;');
    }

    const outFields: string[] = [];
    const outAssigns: string[] = [];
    for (const outp of stageOutputs) {
      if (outp.arrays.length === 1) {
        const len = outp.arrays[0];
        for (let k = 0; k < len; k++) {
          const loc = outp.location + k;
          const fName = `out_${loc}_${safeWgslIdent(outp.name)}_${k}`;
          outFields.push(`  @location(${loc}) ${fName}: ${wgslTypeOfGlsl(outp.glslType)},`);
          outAssigns.push(`  _out.${fName} = ${outp.privName}[${k}];`);
          colorOutputCount++;
        }
      } else {
        const fName = `out_${outp.location}_${safeWgslIdent(outp.name)}`;
        outFields.push(`  @location(${outp.location}) ${fName}: ${wgslTypeOfGlsl(outp.glslType)},`);
        outAssigns.push(`  _out.${fName} = ${outp.privName};`);
        colorOutputCount++;
      }
    }
    if (usesFragDepth) {
      outFields.push('  @builtin(frag_depth) _bi_frag_depth: f32,');
      outAssigns.push('  _out._bi_frag_depth = _priv_gl_FragDepth;');
    }

    const hasIn = inFields.length > 0;
    const hasOut = outFields.length > 0;
    if (hasIn) entrySections.push(`struct _MwFsIn {\n${inFields.join('\n')}\n};`);
    if (hasOut) entrySections.push(`struct _MwFsOut {\n${outFields.join('\n')}\n};`);

    entrySections.push(
      `@fragment\nfn main(${hasIn ? '_in: _MwFsIn' : ''})${hasOut ? ' -> _MwFsOut' : ''} {\n` +
        (inAssigns.length ? inAssigns.join('\n') + '\n' : '') +
        (globalRuntimeInits.length ? globalRuntimeInits.join('\n') + '\n' : '') +
        (userMainExists ? '  _mw_user_main();\n' : '') +
        (hasOut
          ? '  var _out: _MwFsOut;\n' + outAssigns.join('\n') + '\n  return _out;\n'
          : '') +
        '}',
    );
  }

  const wgslHeader = stage === 1 ? ['diagnostic(off, derivative_uniformity);'] : [];

  const wgsl = [
    ...wgslHeader,
    ...uboDecls,
    ...texDecls,
    ...privStageDecls,
    ...helperDefs,
    ...topLevelDecls,
    ...entrySections,
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    wgsl,
    bindings,
    stage,
    usesFragDepth,
    colorOutputCount,
  };
}

/**
 * Translate a MineWeb ShaderIr (preprocessed GLSL + reflected resources) into valid WebGPU WGSL.
 */
export function translateIrToWgsl(
  ir: ShaderIr,
  options?: WgslTranslateOptions,
): WgslTranslationResult {
  const flipKey = options?.flipClipY === false ? '0' : '1';
  const mapSig = options?.uniformBindingMap
    ? Array.from(options.uniformBindingMap.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, v]) => `${k}=${v}`)
        .join(',')
    : '';
  const decSig = ir.resources
    .map((r) => `${r.name}:${r.decoration[BINDING] ?? ''}:${r.decoration[LOCATION] ?? ''}`)
    .join(';');
  const cacheKey = `${SHADER_CACHE_VERSION}|${WGSL_TRANSLATION_VERSION}|${ir.stage}|${ir.entryPoint}|${flipKey}|${mapSig}|${hash64(ir.preprocessedSource + '|' + decSig)}`;

  const memHit = wgslMemCache.get(cacheKey);
  if (memHit) return memHit;

  const idbHit = getCachedWgsl(cacheKey);
  if (idbHit) {
    try {
      const parsed = JSON.parse(idbHit) as WgslTranslationResult;
      wgslMemCache.set(cacheKey, parsed);
      return parsed;
    } catch {
      // Ignore corrupt cache entry and regenerate
    }
  }

  const result = translateBody(ir, options);
  wgslMemCache.set(cacheKey, result);
  setCachedWgsl(cacheKey, JSON.stringify(result));
  return result;
}
