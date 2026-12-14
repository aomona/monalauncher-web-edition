import { asLongNumber, decodeUtf8Slice, encodeUtf8Int8, type NativeRegistry } from './contracts';

const IR_MAGIC = 0x4d575350;
export const LOCATION = 30;
export const BINDING = 33;
export const DESCRIPTOR_SET = 34;
export const INPUT_ATTACHMENT_INDEX = 43;
export const UNIFORM_BUFFER = 1;
export const STAGE_INPUT = 3;
export const STAGE_OUTPUT = 4;
export const SUBPASS_INPUT = 5;
export const SAMPLED_IMAGE = 7;
export const PUSH_CONSTANT = 9;

const SHADER_CACHE_DB = 'mineweb-shader-cache-v1';
const SHADER_CACHE_STORE = 'entries';
export const SHADER_CACHE_VERSION = 'v2';
const MAX_SHADER_CACHE_ENTRIES = 600;

interface ShaderCacheRecord {
  key: string;
  kind: 'ir' | 'glsl' | 'wgsl';
  ir?: ArrayBuffer;
  glsl?: string;
  wgsl?: string;
}

interface ShaderCacheStats {
  preloaded: number;
  irHits: number;
  irMisses: number;
  glslHits: number;
  glslMisses: number;
  wgslHits: number;
  wgslMisses: number;
}

const irCache = new Map<string, Int8Array>();
const glslCache = new Map<string, string>();
const wgslCache = new Map<string, string>();
const pendingWrites = new Map<string, ShaderCacheRecord>();
const shaderCacheStats: ShaderCacheStats = {
  preloaded: 0,
  irHits: 0,
  irMisses: 0,
  glslHits: 0,
  glslMisses: 0,
  wgslHits: 0,
  wgslMisses: 0,
};
(globalThis as unknown as { __mwShaderCacheStats?: ShaderCacheStats }).__mwShaderCacheStats = shaderCacheStats;

let preloadPromise: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let cacheDbPromise: Promise<IDBDatabase | null> | null = null;

export function hash64(str: string): string {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 13;
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function openShaderCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (cacheDbPromise) return cacheDbPromise;

  cacheDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(SHADER_CACHE_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SHADER_CACHE_STORE)) {
          db.createObjectStore(SHADER_CACHE_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cacheDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cacheDbPromise = null;
        resolve(null);
      };
    } catch {
      cacheDbPromise = null;
      resolve(null);
    }
  });

  return cacheDbPromise;
}

async function flushPendingWrites(): Promise<void> {
  flushTimer = null;
  if (pendingWrites.size === 0) return;
  const batch = Array.from(pendingWrites.values());
  pendingWrites.clear();

  const db = await openShaderCacheDb();
  if (!db) return;

  try {
    const tx = db.transaction(SHADER_CACHE_STORE, 'readwrite');
    const store = tx.objectStore(SHADER_CACHE_STORE);
    for (const rec of batch) {
      store.put(rec);
    }
  } catch {
    // Cache writes are best-effort; ignore storage/quota errors.
  }
}

function scheduleWrite(rec: ShaderCacheRecord): void {
  if (typeof indexedDB === 'undefined') return;
  pendingWrites.set(rec.key, rec);
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      void flushPendingWrites();
    }, 400);
  }
}

/** Preloads persisted shader IR and GLSL translations from IndexedDB in a single read transaction. */
export async function preloadShaderCache(): Promise<void> {
  if (preloadPromise) return preloadPromise;
  if (typeof indexedDB === 'undefined') return;

  preloadPromise = (async () => {
    const db = await openShaderCacheDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(SHADER_CACHE_STORE, 'readonly');
        const req = tx.objectStore(SHADER_CACHE_STORE).getAll();
        req.onsuccess = () => {
          const rows = (req.result as ShaderCacheRecord[] | undefined) ?? [];
          for (const rec of rows) {
            if (!rec || typeof rec.key !== 'string' || !rec.key.startsWith(`${SHADER_CACHE_VERSION}|`)) {
              continue;
            }
            if (rec.kind === 'ir' && rec.ir instanceof ArrayBuffer && irCache.size < MAX_SHADER_CACHE_ENTRIES) {
              irCache.set(rec.key, new Int8Array(rec.ir));
            } else if (rec.kind === 'glsl' && typeof rec.glsl === 'string' && glslCache.size < MAX_SHADER_CACHE_ENTRIES) {
              glslCache.set(rec.key, rec.glsl);
            } else if (rec.kind === 'wgsl' && typeof rec.wgsl === 'string' && wgslCache.size < MAX_SHADER_CACHE_ENTRIES) {
              wgslCache.set(rec.key, rec.wgsl);
            }
          }
          shaderCacheStats.preloaded = irCache.size + glslCache.size + wgslCache.size;
          resolve();
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  })();

  return preloadPromise;
}

/** Look up a cached WGSL translation in memory / IndexedDB cache. */
export function getCachedWgsl(key: string): string | undefined {
  const hit = wgslCache.get(key);
  if (hit !== undefined) {
    shaderCacheStats.wgslHits++;
    return hit;
  }
  shaderCacheStats.wgslMisses++;
  return undefined;
}

/** Store a WGSL translation in memory and schedule persistence to IndexedDB. */
export function setCachedWgsl(key: string, wgsl: string): void {
  if (wgslCache.size >= MAX_SHADER_CACHE_ENTRIES) return;
  wgslCache.set(key, wgsl);
  scheduleWrite({ key, kind: 'wgsl', wgsl });
}

export type Long = bigint | number;
export type Stage = 0 | 1;

export interface Token {
  text: string;
  start: number;
  end: number;
}

interface Macro {
  params?: string[];
  replacement: string[];
}

export interface Resource {
  id: number;
  baseTypeId: number;
  typeId: number;
  kind: number;
  name: string;
  type: string;
  array: number[];
  start: number;
  end: number;
  qualifiers: string;
  layout: string;
  instance?: string;
  fields?: string;
  structSize?: number;
  decoration: Record<number, number>;
  slots: Record<number, number>;
}

export interface ShaderIr {
  stage: Stage;
  entryPoint: string;
  resources: Resource[];
  preprocessedSource: string;
}

interface Compiler extends ShaderIr {
  names: Map<number, string>;
}

interface CompilationResult {
  status: number;
  message: string;
  ir: Int8Array;
}

interface Context {
  error: number;
  compilers: Set<number>;
}

const identifier = /^[A-Za-z_]\w*$/;
const integer = /^(?:0[xX][0-9a-fA-F]+|\d+)[uU]?$/;
const tokenPattern = /[A-Za-z_]\w*|0[xX][0-9a-fA-F]+[uU]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fFuU]?|<<=|>>=|[+\-*/%&|^]=|&&|\|\||\^\^|==|!=|<=|>=|<<|>>|\+\+|--|##|[^\s]/g;

export function tokenize(source: string): Token[] {
  return Array.from(source.matchAll(tokenPattern), match => ({
    text: match[0], start: match.index, end: match.index + match[0].length,
  }));
}

function tokens(source: string): string[] {
  return tokenize(source).map(token => token.text);
}

function stripComments(source: string): string {
  return source.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    text => text.startsWith('/') ? text.replace(/[^\r\n]/g, ' ') : text);
}

function macroArguments(input: string[], start: number): { parts: string[][]; end: number } {
  const parts: string[][] = [[]];
  let depth = 0;
  for (let i = start + 1; i < input.length; i++) {
    const token = input[i];
    if (token === ')' && depth === 0) return { parts, end: i };
    if (token === ',' && depth === 0) parts.push([]);
    else parts.at(-1)!.push(token);
    if (token === '(') depth++;
    if (token === ')') depth--;
  }
  throw new Error('Unterminated macro invocation');
}

function expand(
  input: string[],
  macros: Map<string, Macro>,
  disabled = new Set<string>(),
  replace?: (start: number, end: number, expanded: string[]) => void,
): string[] {
  const output: string[] = [];
  for (let i = 0; i < input.length; i++) {
    const start = i;
    const name = input[i];
    const macro = macros.get(name);
    if (!macro || disabled.has(name) || (macro.params && input[i + 1] !== '(')) {
      output.push(name);
      continue;
    }
    if (disabled.size >= 128) throw new Error('Macro expansion nested too deeply');
    let replacement = macro.replacement;
    if (macro.params) {
      const { parts, end } = macroArguments(input, i + 1);
      const args = macro.params.length === 0 && parts.length === 1 && parts[0].length === 0 ? [] : parts;
      if (args.length !== macro.params.length) throw new Error('Wrong number of arguments for macro ' + name);
      const raw = new Map(macro.params.map((param, index) => [param, args[index]]));
      replacement = replacement.flatMap((token, index) => {
        const arg = raw.get(token);
        if (!arg) return [token];
        return replacement[index - 1] === '##' || replacement[index + 1] === '##' ? arg : expand(arg, macros, disabled);
      });
      const pasted: string[] = [];
      for (let j = 0; j < replacement.length; j++) {
        if (replacement[j] === '##') pasted.push((pasted.pop() ?? '') + (replacement[++j] ?? ''));
        else pasted.push(replacement[j]);
      }
      replacement = pasted;
      i = end;
    }
    const hide = new Set(disabled).add(name);
    let expanded = expand(replacement, macros, hide);
    // Rescan when an object-like alias expands to a function-like macro.
    if (input[i + 1] === '(' && macros.get(expanded.at(-1) ?? '')?.params && !hide.has(expanded.at(-1)!)) {
      const { end } = macroArguments(input, i + 1);
      expanded = expand([...expanded, ...input.slice(i + 1, end + 1)], macros, hide);
      i = end;
    }
    output.push(...expanded);
    replace?.(start, i, expanded);
  }
  return output;
}

const integerOperators = new Map<string, [number, (a: number, b: number) => number]>([
  ['||', [1, (a, b) => Number(Boolean(a || b))]],
  ['^^', [2, (a, b) => Number(Boolean(a) !== Boolean(b))]],
  ['&&', [3, (a, b) => Number(Boolean(a && b))]],
  ['|', [4, (a, b) => a | b]],
  ['^', [5, (a, b) => a ^ b]],
  ['&', [6, (a, b) => a & b]],
  ['==', [7, (a, b) => Number(a === b)]],
  ['!=', [7, (a, b) => Number(a !== b)]],
  ['<', [8, (a, b) => Number(a < b)]],
  ['<=', [8, (a, b) => Number(a <= b)]],
  ['>', [8, (a, b) => Number(a > b)]],
  ['>=', [8, (a, b) => Number(a >= b)]],
  ['<<', [9, (a, b) => a << b]],
  ['>>', [9, (a, b) => a >> b]],
  ['+', [10, (a, b) => a + b]],
  ['-', [10, (a, b) => a - b]],
  ['*', [11, (a, b) => a * b]],
  ['/', [11, (a, b) => Math.trunc(a / b)]],
  ['%', [11, (a, b) => a % b]],
]);

function integerValue(token: string): number {
  const value = token.replace(/[uU]$/, '');
  return /^0[0-7]+$/.test(value) ? parseInt(value, 8) : Number(value);
}

function evaluateInteger(input: string[], constants?: Map<string, number>): number {
  let index = 0;
  function expression(precedence: number, evaluate: boolean): number {
    const token = input[index++];
    let value: number;
    if (token === '(') {
      value = expression(0, evaluate);
      if (input[index++] !== ')') throw new Error('Missing closing parenthesis');
    } else if (token === '!' || token === '~' || token === '-' || token === '+') {
      const right = expression(12, evaluate);
      value = token === '!' ? Number(!right) : token === '~' ? ~right : token === '-' ? -right : right;
    } else if (integer.test(token ?? '')) {
      value = integerValue(token);
    } else if (identifier.test(token ?? '')) {
      value = constants?.get(token) ?? 0;
    } else {
      throw new Error('Expected an integer expression in "' + input.join(' ') + '"');
    }

    for (;;) {
      const operator = input[index];
      const spec = integerOperators.get(operator);
      if (!spec || spec[0] < precedence) break;
      index++;
      const evaluateRight = evaluate && !(operator === '&&' && !value) && !(operator === '||' && value !== 0);
      const right = expression(spec[0] + 1, evaluateRight);
      if (evaluate) value = spec[1](value, right);
    }
    if (precedence === 0 && input[index] === '?') {
      index++;
      const yes = expression(0, evaluate && value !== 0);
      if (input[index++] !== ':') throw new Error('Missing colon in conditional expression');
      const no = expression(0, evaluate && value === 0);
      value = value ? yes : no;
    }
    if (evaluate && !Number.isSafeInteger(value)) throw new Error('Invalid integer expression');
    return value;
  }

  const result = expression(0, true);
  if (index !== input.length) throw new Error('Unexpected token in integer expression: ' + input[index]);
  return result;
}

export function preprocess(source: string, macroPairs: string): string {
  const macros = new Map<string, Macro>([['__VERSION__', { replacement: ['330'] }]]);
  for (const pair of macroPairs.split('\0')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const name = (eq === -1 ? pair : pair.slice(0, eq)).trim();
    const value = eq === -1 ? '1' : pair.slice(eq + 1);
    if (!identifier.test(name)) throw new Error('Invalid macro name: ' + name);
    macros.set(name, { replacement: tokens(value) });
  }

  const conditions: { parent: boolean; taken: boolean; elseSeen: boolean }[] = [];
  let active = true;
  const output: string[] = [];
  let pending: string[] = [];
  const flush = () => {
    if (!pending.length) return;
    const sourceChunk = pending.join('\n');
    const stream = tokenize(sourceChunk);
    const edits: Edit[] = [];
    expand(stream.map(token => token.text), macros, undefined, (start, end, expanded) => {
      edits.push({ start: stream[start].start, end: stream[end].end, text: ' ' + expanded.join(' ') + ' ' });
    });
    output.push(applyEdits(sourceChunk, edits));
    pending = [];
  };
  const test = (expr: string) => {
    const defined = expr.replace(/\bdefined\s*(?:\(\s*([A-Za-z_]\w*)\s*\)|([A-Za-z_]\w*))/g,
      (_, parens: string | undefined, bare: string | undefined) => macros.has(parens ?? bare!) ? '1' : '0');
    return evaluateInteger(expand(tokens(defined), macros)) !== 0;
  };

  const lines = stripComments(source.replace(/\\\r?\n/g, '')).split(/\r?\n/);
  for (const line of lines) {
    const directive = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
    if (!directive) {
      pending.push(active ? line : '');
      continue;
    }
    flush();
    const [, command, argument] = directive;
    const branch = conditions.at(-1);
    switch (command) {
      case 'ifdef':
      case 'ifndef':
      case 'if': {
        const matches: boolean = active && (command === 'if' ? test(argument) : macros.has(argument.trim()) === (command === 'ifdef'));
        conditions.push({ parent: active, taken: matches, elseSeen: false });
        active = matches;
        break;
      }
      case 'elif':
      case 'else':
        if (!branch || branch.elseSeen) throw new Error('Unexpected #' + command);
        branch.elseSeen = command === 'else';
        active = branch.parent && !branch.taken && (branch.elseSeen || test(argument));
        branch.taken ||= active;
        break;
      case 'endif':
        if (!branch) throw new Error('Unexpected #endif');
        active = branch.parent;
        conditions.pop();
        break;
      default:
        if (!active) break;
        if (command === 'define') {
          const definition = /^([A-Za-z_]\w*)(?:\(([^)]*)\))?\s*(.*)$/.exec(argument);
          if (!definition) throw new Error('Invalid #define: ' + argument);
          const [, name, args, value] = definition;
          const params = args === undefined ? undefined : args.trim() ? args.split(',').map(arg => arg.trim()) : [];
          if (params?.some(param => !identifier.test(param)) || (params && new Set(params).size !== params.length)) {
            throw new Error('Invalid parameters for macro ' + name);
          }
          macros.set(name, { params, replacement: tokens(value) });
        } else if (command === 'undef') {
          macros.delete(argument.trim());
        } else if (command === 'version') {
          const version = tokens(argument)[0];
          if (version && integer.test(version)) macros.set('__VERSION__', { replacement: [version] });
          output.push(line);
        } else if (command === 'error') {
          throw new Error(argument);
        } else if (command === 'include') {
          throw new Error('Unresolved shader include: ' + argument);
        } else {
          output.push(line);
        }
    }
  }
  flush();
  if (conditions.length) throw new Error('Missing #endif');
  return output.join('\n');
}

const qualifiersPattern = String.raw`(?:(?:flat|smooth|noperspective|centroid|sample|invariant|highp|mediump|lowp)\s+)*`;
const layoutPattern = String.raw`(?:layout\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*)?`;
const arrayPattern = String.raw`((?:\s*\[[^\]]*\])*)`;
const uniformBlockPattern = new RegExp(layoutPattern + String.raw`uniform\s+(\w+)\s*\{([^{}]*)\}\s*(\w+)?` + arrayPattern + String.raw`\s*;`, 'y');
const interfacePattern = new RegExp(layoutPattern + '(' + qualifiersPattern + String.raw`)(in|out|uniform)\s+(` + qualifiersPattern
  + String.raw`)(\w+)\s+(\w+)` + arrayPattern + String.raw`\s*;`, 'y');
const samplerType = /^[iu]?sampler(?:2D(?:Array|Shadow|ArrayShadow)?|3D|Cube(?:Shadow)?|Buffer)$/;
const subpassType = /^[iu]?subpassInput$/;

function dimensions(source: string, constants: Map<string, number>): number[] {
  return Array.from(source.matchAll(/\[([^\]]*)\]/g), match => evaluateInteger(tokens(match[1]), constants));
}

function layoutValue(layout: string, name: string, constants: Map<string, number>): number | undefined {
  const match = new RegExp('\\b' + name + '\\s*=\\s*([^,]+)').exec(layout);
  return match ? evaluateInteger(tokens(match[1]), constants) : undefined;
}

const align = (size: number, alignment: number) => Math.ceil(size / alignment) * alignment;

interface SizedType {
  size: number;
  alignment: number;
}

export interface ParsedUniformBlockField {
  layout: string;
  precision: string;
  type: string;
  declarators: string;
}

export function parseUniformBlockField(field: string): ParsedUniformBlockField | null {
  let rest = field.trim();
  if (!rest) return null;
  const layouts: string[] = [];
  let precision = '';
  for (;;) {
    const layoutMatch = /^layout\s*\(([^)]*)\)\s*/.exec(rest);
    if (layoutMatch) {
      layouts.push(layoutMatch[1]);
      rest = rest.slice(layoutMatch[0].length);
      continue;
    }
    const qualMatch = /^(uniform|highp|mediump|lowp)\b\s*/.exec(rest);
    if (qualMatch) {
      if (qualMatch[1] !== 'uniform') precision = qualMatch[1];
      rest = rest.slice(qualMatch[0].length);
      continue;
    }
    break;
  }
  const typeMatch = /^(\w+)\s+([\s\S]+)$/.exec(rest);
  if (!typeMatch) return null;
  return {
    layout: layouts.join(', '),
    precision,
    type: typeMatch[1],
    declarators: typeMatch[2],
  };
}

export function sanitizeUniformBlockFields(fields: string): string {
  return fields
    .split(';')
    .map(field => {
      if (!field.trim()) return field;
      const parsed = parseUniformBlockField(field);
      if (!parsed) return field;
      const prefix = (parsed.layout ? `layout(${parsed.layout}) ` : '') + (parsed.precision ? `${parsed.precision} ` : '');
      return `\n  ${prefix}${parsed.type} ${parsed.declarators}`;
    })
    .join(';');
}

function std140(fields: string, rowMajor: boolean, structs: Map<string, string>, constants: Map<string, number>): SizedType {
  let position = 0;
  let alignment = 16;
  for (const field of fields.split(';')) {
    if (!field.trim()) continue;
    const parsed = parseUniformBlockField(field);
    if (!parsed) throw new Error('Invalid uniform block field: ' + field.trim());
    const { layout, type, declarators } = parsed;
    const matrix = /^(d?)mat([234])(?:x([234]))?$/.exec(type);
    const vector = /^([biud]?)vec([234])$/.exec(type);
    let member: SizedType;
    if (matrix) {
      const width = Number(matrix[2]);
      const height = Number(matrix[3] ?? matrix[2]);
      const transposed = /\brow_major\b/.test(layout) || (rowMajor && !/\bcolumn_major\b/.test(layout));
      const scalar = matrix[1] ? 8 : 4;
      const lanes = transposed ? width : height;
      const stride = Math.max(16, scalar * (lanes === 3 ? 4 : lanes));
      member = { size: stride * (transposed ? height : width), alignment: stride };
    } else if (vector) {
      const scalar = vector[1] === 'd' ? 8 : 4;
      const lanes = Number(vector[2]);
      member = { size: lanes * scalar, alignment: (lanes === 3 ? 4 : lanes) * scalar };
    } else if (/^(?:bool|int|uint|float|double)$/.test(type)) {
      const size = type === 'double' ? 8 : 4;
      member = { size, alignment: size };
    } else {
      const struct = structs.get(type);
      if (!struct) throw new Error('Unknown uniform block type: ' + type);
      member = std140(struct, rowMajor, structs, constants);
    }

    for (const declarator of declarators.split(',')) {
      let { size, alignment: memberAlignment } = member;
      for (const count of dimensions(declarator, constants).reverse()) {
        if (count <= 0) throw new Error('Uniform block arrays require a positive length');
        memberAlignment = Math.max(memberAlignment, 16);
        size = align(size, memberAlignment) * count;
      }
      memberAlignment = Math.max(memberAlignment, layoutValue(layout, 'align', constants) ?? 1);
      alignment = Math.max(alignment, memberAlignment);
      position = (layoutValue(layout, 'offset', constants) ?? align(position, memberAlignment)) + size;
    }
  }
  return { size: align(position, alignment), alignment };
}

export function reflect(source: string): Resource[] {
  // Blank preprocessor lines while preserving offsets into the original source.
  const declarations = source.replace(/^\s*#[^\n]*/gm, text => text.replace(/[^\n]/g, ' '));
  const constants = new Map<string, number>();
  for (const [, name, value] of declarations.matchAll(/\bconst\s+(?:int|uint)\s+(\w+)\s*=\s*([^;]+);/g)) {
    try {
      const valueTokens = tokens(value);
      if (valueTokens.every(token => !identifier.test(token) || constants.has(token))) {
        constants.set(name, evaluateInteger(valueTokens, constants));
      }
    } catch {
      // Runtime expressions never provide array sizes or layout decorations.
    }
  }
  const structs = new Map(Array.from(declarations.matchAll(/\bstruct\s+(\w+)\s*\{([^{}]*)\}\s*;/g),
    match => [match[1], match[2]]));
  const resources: Resource[] = [];
  let braces = 0;
  let parens = 0;
  let through = 0;

  function add(resource: Omit<Resource, 'id' | 'baseTypeId' | 'typeId' | 'slots'>): void {
    const id = resources.length + 1;
    const block = resource.fields !== undefined;
    resources.push({ ...resource, id, typeId: id, baseTypeId: block ? 1000 + id : id, slots: {} });
    through = resource.end;
  }

  for (const { text, start } of tokenize(declarations)) {
    if (start < through) continue;
    if (braces === 0 && parens === 0) {
      uniformBlockPattern.lastIndex = start;
      const block = uniformBlockPattern.exec(declarations);
      if (block) {
        const [, layout = '', name, fields, instance, array] = block;
        const push = /\bpush_constant\b/.test(layout);
        add({
          start, end: uniformBlockPattern.lastIndex, kind: push ? PUSH_CONSTANT : UNIFORM_BUFFER,
          name, instance, fields, array: dimensions(array, constants), type: 'struct', layout, qualifiers: '',
          structSize: std140(fields, /\brow_major\b/.test(layout), structs, constants).size,
          decoration: push ? {} : {
            [BINDING]: layoutValue(layout, 'binding', constants) ?? 0,
            [DESCRIPTOR_SET]: layoutValue(layout, 'set', constants) ?? 0,
          },
        });
        continue;
      }

      interfacePattern.lastIndex = start;
      const variable = interfacePattern.exec(declarations);
      if (variable) {
        const [, layout = '', before, storage, after, type, name, array] = variable;
        const kind = storage === 'in'
          ? STAGE_INPUT
          : storage === 'out'
            ? STAGE_OUTPUT
            : subpassType.test(type)
              ? SUBPASS_INPUT
              : SAMPLED_IMAGE;
        if (kind === SAMPLED_IMAGE && !samplerType.test(type)) continue;
        const location = layoutValue(layout, 'location', constants);
        add({
          start, end: interfacePattern.lastIndex, kind, name, type, qualifiers: (before + after).trim(), layout,
          array: dimensions(array, constants),
          decoration: kind === SUBPASS_INPUT ? {
            [BINDING]: layoutValue(layout, 'binding', constants) ?? 0,
            [DESCRIPTOR_SET]: layoutValue(layout, 'set', constants) ?? 0,
            [INPUT_ATTACHMENT_INDEX]: layoutValue(layout, 'input_attachment_index', constants) ?? 0,
          } : kind === SAMPLED_IMAGE ? {
            [BINDING]: layoutValue(layout, 'binding', constants) ?? 0,
            [DESCRIPTOR_SET]: layoutValue(layout, 'set', constants) ?? 0,
          } : location === undefined ? {} : { [LOCATION]: location },
        });
        continue;
      }
    }
    if (text === '{') braces++;
    if (text === '}') braces--;
    if (text === '(') parens++;
    if (text === ')') parens--;
  }

  for (const kind of [STAGE_INPUT, STAGE_OUTPUT]) {
    const stageVariables = resources.filter(resource => resource.kind === kind);
    const occupied = new Set<number>();
    const locations = (resource: Resource) => resource.array.reduce((size, dim) => size * dim,
      Number(/mat([234])/.exec(resource.type)?.[1] ?? 1));
    const reserve = (start: number, size: number) => {
      for (let i = 0; i < size; i++) occupied.add(start + i);
    };
    for (const resource of stageVariables) {
      const location = resource.decoration[LOCATION];
      if (location !== undefined) reserve(location, locations(resource));
    }
    for (const resource of stageVariables) {
      if (resource.decoration[LOCATION] !== undefined) continue;
      let location = 0;
      let contiguous = 0;
      const size = locations(resource);
      if (size < 1) throw new Error('Stage arrays require a positive length');
      while (contiguous < size) {
        contiguous = occupied.has(location) ? 0 : contiguous + 1;
        location++;
      }
      resource.decoration[LOCATION] = location - size;
      reserve(location - size, size);
    }
  }
  return resources;
}

export function pack(ir: ShaderIr): Int8Array {
  let headerWords = 2;
  for (const resource of ir.resources) {
    for (const decoration of Object.keys(resource.decoration)) resource.slots[Number(decoration)] = headerWords++;
  }
  const payload = encodeUtf8Int8(JSON.stringify(ir));
  const bytes = new Int8Array(headerWords * 4 + align(payload.length, 4));
  const header = new DataView(bytes.buffer);
  header.setUint32(0, IR_MAGIC, true);
  header.setUint32(4, headerWords, true);
  for (const resource of ir.resources) {
    for (const [decoration, slot] of Object.entries(resource.slots)) {
      header.setInt32(slot * 4, resource.decoration[Number(decoration)], true);
    }
  }
  bytes.set(payload, headerWords * 4);
  return bytes;
}

export function unpackShaderIr(slab: Int8Array, offset: number, length: number): ShaderIr {
  return unpack(slab, offset, length);
}

function unpack(slab: Int8Array, offset: number, length: number): ShaderIr {
  if (offset < 0 || length < 8 || length % 4 || offset + length > slab.byteLength) throw new Error('Invalid MWSP slice');
  const header = new DataView(slab.buffer, slab.byteOffset + offset, length);
  const headerWords = header.getUint32(4, true);
  if (header.getUint32(0, true) !== IR_MAGIC || headerWords < 2 || headerWords * 4 >= length) {
    throw new Error('Invalid MWSP header');
  }
  const ir = JSON.parse(decodeUtf8Slice(slab, offset + headerWords * 4, length - headerWords * 4).replace(/\0+$/, '')) as ShaderIr;
  if ((ir.stage !== 0 && ir.stage !== 1) || typeof ir.preprocessedSource !== 'string' ||
      typeof ir.entryPoint !== 'string' || !Array.isArray(ir.resources)) throw new Error('Invalid MWSP payload');
  for (const resource of ir.resources) {
    for (const [decoration, slot] of Object.entries(resource.slots)) {
      if (!Number.isInteger(slot) || slot < 2 || slot >= headerWords) throw new Error('Invalid MWSP decoration offset');
      resource.decoration[Number(decoration)] = header.getInt32(slot * 4, true);
    }
  }
  return ir;
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

export function applyEdits(source: string, edits: Edit[]): string {
  let out = '';
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    out += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + source.slice(cursor);
}

export function matching(tokens: Token[], start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].text === open) depth++;
    else if (tokens[i].text === close && --depth === 0) return i;
  }
  return -1;
}

function sizeConstArrays(source: string): string {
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
    if (bracket.text !== '[' || close.text !== ']' ||
        eq.text !== '=' || constructor.text !== type.text || ctorBracket.text !== '[' ||
        ctorClose.text !== ']' || paren.text !== '(') continue;
    const end = matching(stream, i + 9, '(', ')');
    if (end < 0) continue;
    let nesting = 0;
    let count = 1;
    for (let j = i + 10; j < end; j++) {
      if (stream[j].text === '(' || stream[j].text === '[') nesting++;
      else if (stream[j].text === ')' || stream[j].text === ']') nesting--;
      else if (stream[j].text === ',' && nesting === 0) count++;
    }
    edits.push({ start: bracket.start, end: name.end, text: ' ' + name.text + '[' + count + ']' });
    edits.push({ start: ctorBracket.end, end: ctorClose.start, text: String(count) });
  }
  return applyEdits(source, edits);
}

type GlslType = string;

interface Expression {
  start: number;
  end: number;
  type?: GlslType;
}

interface FunctionSignature {
  result: GlslType;
  args: { type: GlslType; writable: boolean }[];
}

const scalarTypes = /^(?:void|bool|int|uint|float|[biu]?vec[234]|mat[234](?:x[234])?)$/;
const floatingType = /^(?:float|vec[234]|mat[234](?:x[234])?)$/;
const integerType = /^(?:int|uint|[iu]vec[234])$/;
const floatBuiltin = new Set([
  'radians', 'degrees', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh',
  'asinh', 'acosh', 'atanh', 'pow', 'exp', 'log', 'exp2', 'log2', 'sqrt', 'inversesqrt', 'floor',
  'trunc', 'round', 'roundEven', 'ceil', 'fract', 'mod', 'mix', 'step', 'smoothstep', 'normalize',
  'faceforward', 'reflect', 'refract', 'dot', 'cross', 'length', 'distance', 'dFdx', 'dFdy', 'fwidth',
]);
const commonBuiltin = new Set(['min', 'max', 'clamp', 'abs', 'sign']);
const scalarBuiltin = new Set(['dot', 'length', 'distance']);
const declarationQualifiers = new Set([
  'const', 'in', 'out', 'inout', 'invariant', 'uniform', 'highp', 'mediump', 'lowp', 'flat', 'smooth', 'centroid', 'precision',
]);
const assignments = /^(?:=|[+\-*/%&|^]=|<<=|>>=)$/;
const arithmetic = /^(?:[+*/-]|==|!=|<=?|>=?)$/;
const comparisons = /^(?:==|!=|<=?|>=?|&&|\|\||\^\^)$/;

function floatType(type: GlslType): GlslType {
  return /^[iu]vec/.test(type) ? type.slice(1) : 'float';
}

function lanes(type?: GlslType): number {
  return Number(/vec([234])$/.exec(type ?? '')?.[1] ?? 1);
}

function componentType(type?: GlslType, member?: string): GlslType | undefined {
  if (!type) return undefined;
  if (type.endsWith('[]')) return type.slice(0, -2);
  const vector = /^([biu]?)vec[234]$/.exec(type);
  if (vector) {
    if (member && member.length > 1) return vector[1] + 'vec' + member.length;
    return ({ b: 'bool', i: 'int', u: 'uint' } as Record<string, string>)[vector[1]] ?? 'float';
  }
  const matrix = /^mat([234])(?:x([234]))?$/.exec(type);
  return matrix ? 'vec' + (matrix[2] ?? matrix[1]) : undefined;
}

// Desktop GLSL promotes integer operands in floating point expressions. ESSL requires
// explicit conversions. Resolve local types before inserting casts so integer-only
// expressions (including integer division and bit operations) retain their meaning.
function rewriteExpressions(source: string, renames: Map<string, string>): string {
  const code = source.replace(/^[ \t]*#[^\n]*/gm, text => ' '.repeat(text.length));
  const stream = tokenize(code);
  const edits: Edit[] = [];
  const globals = new Map<string, GlslType>([
    ['gl_VertexID', 'int'], ['gl_InstanceID', 'int'], ['gl_FragCoord', 'vec4'],
    ['gl_Position', 'vec4'], ['gl_FragDepth', 'float'], ['gl_PointSize', 'float'], ['gl_PointCoord', 'vec2'],
  ]);
  const scopes = [globals];
  const functions = new Map<string, FunctionSignature[]>();
  const structures = new Map<string, Map<string, GlslType>>();
  let expectedResult: GlslType | undefined;
  let index = 0;
  const peek = (ahead = 0) => stream[index + ahead]?.text ?? '';
  const atType = (token: string) => scalarTypes.test(token) || samplerType.test(token) || subpassType.test(token) || structures.has(token);
  const consume = (token: string) => {
    if (!token || peek() !== token) return false;
    index++;
    return true;
  };
  const declare = (name: string, type: GlslType) => scopes.at(-1)!.set(name, type);
  const lookup = (name: string) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const type = scopes[i].get(name);
      if (type) return type;
    }
    return undefined;
  };
  const renamed = (position: number, name: string) => {
    const replacement = renames.get(name);
    if (!replacement || name === replacement) return name;
    edits.push({ ...stream[position], text: replacement });
    return replacement;
  };

  function promote(node: Expression): void {
    if (!node.type || !integerType.test(node.type)) return;
    const type = floatType(node.type);
    const first = stream[node.start];
    const last = stream[node.end - 1];
    if (node.end === node.start + 1 && /^(?:0|[1-9]\d*)$/.test(first.text)) {
      edits.push({ start: last.end, end: last.end, text: '.0' });
    } else {
      edits.push({ start: first.start, end: first.start, text: type + '(' });
      edits.push({ start: last.end, end: last.end, text: ')' });
    }
    node.type = type;
  }

  function coerce(node: Expression | undefined, type: GlslType | undefined): void {
    if (node && type && floatingType.test(type) && lanes(type) === lanes(node.type)) promote(node);
  }

  function unify(left: Expression, right: Expression): GlslType | undefined {
    if (floatingType.test(left.type ?? '')) promote(right);
    if (floatingType.test(right.type ?? '')) promote(left);
    return lanes(right.type) > lanes(left.type) ? right.type : left.type ?? right.type;
  }

  function callType(name: string, args: Expression[]): GlslType | undefined {
    const signatures = functions.get(name) ?? [];
    let best: FunctionSignature | undefined;
    let bestCost = Infinity;
    for (const signature of signatures) {
      if (signature.args.length !== args.length) continue;
      let cost = 0;
      for (let i = 0; i < args.length; i++) {
        const actual = args[i].type;
        const parameter = signature.args[i];
        if (actual === parameter.type) continue;
        if (actual && integerType.test(actual) && floatType(actual) === parameter.type && !parameter.writable) cost++;
        else cost = Infinity;
      }
      if (cost < bestCost) {
        best = signature;
        bestCost = cost;
      }
    }
    if (best) {
      best.args.forEach(({ type, writable }, i) => {
        if (!writable) coerce(args[i], type);
      });
      return best.result;
    }

    const first = args[0]?.type;
    if (name === 'textureSize') return /(?:3D|Array)/.test(first ?? '') ? 'ivec3' : 'ivec2';
    if (name === 'subpassLoad') {
      return first?.startsWith('isubpass') || first?.startsWith('isampler') ? 'ivec4'
        : first?.startsWith('usubpass') || first?.startsWith('usampler') ? 'uvec4' : 'vec4';
    }
    if (name === 'uintBitsToFloat' || name === 'intBitsToFloat') {
      return first ? floatType(first) : 'float';
    }
    if (name === 'floatBitsToUint') {
      return first?.startsWith('vec') ? 'u' + first : 'uint';
    }
    if (name === 'floatBitsToInt') {
      return first?.startsWith('vec') ? 'i' + first : 'int';
    }
    if (name === 'inverse') return first;
    if (name === 'transpose') {
      const m = /^mat([234])x([234])$/.exec(first ?? '');
      return m ? 'mat' + m[2] + 'x' + m[1] : first;
    }
    if (/^(?:texture(?:Lod|Grad|Proj|Offset|LodOffset|ProjLod|ProjOffset)?|texelFetch(?:Offset)?)$/.test(name)) {
      if (name === 'textureLod' || name === 'textureLodOffset' || name === 'texture' || name === 'textureProj') coerce(args[2], 'float');
      return first?.includes('Shadow') ? 'float' : first?.startsWith('isampler') ? 'ivec4'
        : first?.startsWith('usampler') ? 'uvec4' : 'vec4';
    }
    if (floatBuiltin.has(name) || (commonBuiltin.has(name) && args.some(arg => floatingType.test(arg.type ?? '')))) {
      for (const arg of args) promote(arg);
      if (scalarBuiltin.has(name)) return 'float';
      if (name === 'step' || name === 'smoothstep') return args.at(-1)?.type;
      return args[0]?.type;
    }
    if (commonBuiltin.has(name)) return first;
    return signatures.length === 1 ? signatures[0].result : undefined;
  }

  function expression(minimum = 1): Expression {
    const start = index;
    const token = peek();
    let type: GlslType | undefined;
    if (consume('(')) {
      type = expression().type;
      consume(')');
    } else if (/^(?:[+!~-]|\+\+|--)$/.test(token)) {
      index++;
      type = expression(14).type;
      if (token === '!') type = 'bool';
    } else if (identifier.test(token) || /^\d|^\.\d/.test(token)) {
      const name = scopes.slice(1).some(scope => scope.has(token)) ? token : renamed(index, token);
      index++;
      type = atType(token) ? token : lookup(name);
      if (integer.test(token)) type = /[uU]$/.test(token) ? 'uint' : 'int';
      else if (/^\d|^\.\d/.test(token)) type = 'float';
      if (token === 'true' || token === 'false') type = 'bool';
      if (atType(token)) {
        while (consume('[')) {
          expression();
          consume(']');
          type += '[]';
        }
      }
      if (consume('(')) {
        const args: Expression[] = [];
        if (peek() !== ')') {
          do { args.push(expression()); } while (consume(','));
        }
        consume(')');
        if (atType(token)) {
          if (type?.endsWith('[]')) {
            const elementType = componentType(type);
            for (const arg of args) coerce(arg, elementType);
          }
        } else {
          type = callType(name, args);
        }
      }
    }

    if (index === start) return { start, end: start };
    for (;;) {
      if (consume('[')) {
        expression();
        consume(']');
        type = componentType(type);
      } else if (consume('.')) {
        const member = peek();
        if (member) index++;
        if (member === 'length' && consume('(')) {
          consume(')');
          type = 'int';
        } else {
          type = type && (structures.get(type)?.get(member) ?? componentType(type, member));
        }
      } else if (!consume('++') && !consume('--')) {
        break;
      }
    }

    let left: Expression = { start, end: index, type };
    for (;;) {
      const operator = peek();
      const assignment = assignments.test(operator);
      const precedence = assignment ? 1 : operator === '?' ? 2 : (integerOperators.get(operator)?.[0] ?? -2) + 2;
      if (precedence < minimum) break;
      index++;
      if (operator === '?') {
        const yes = expression();
        consume(':');
        const no = expression(precedence);
        left = { start, end: index, type: unify(yes, no) };
      } else {
        const right = expression(assignment ? precedence : precedence + 1);
        let result = left.type;
        if (assignment) coerce(right, left.type);
        else if (arithmetic.test(operator)) result = unify(left, right);
        if (comparisons.test(operator)) result = 'bool';
        if (operator === '*' && left.type?.startsWith('mat') && right.type?.startsWith('vec')) {
          result = componentType(left.type);
        } else if (operator === '*' && left.type?.startsWith('vec') && right.type?.startsWith('mat')) {
          result = 'vec' + right.type[3];
        }
        left = { start, end: index, type: result };
      }
    }
    return left;
  }

  function qualifiers(): boolean {
    let writable = false;
    for (;;) {
      if (consume('layout') && consume('(')) {
        const close = matching(stream, index - 1, '(', ')');
        if (close >= 0) index = close + 1;
      } else if (declarationQualifiers.has(peek())) {
        writable ||= peek() === 'out' || peek() === 'inout';
        index++;
      } else {
        return writable;
      }
    }
  }

  function arrayType(type: GlslType): GlslType {
    while (consume('[')) {
      expression();
      consume(']');
      type += '[]';
    }
    return type;
  }

  function declaration(): boolean {
    const start = index;
    qualifiers();
    const isStruct = consume('struct');
    if (identifier.test(peek()) && peek(1) === '{') {
      const name = peek();
      index += 2;
      const fields = new Map<string, GlslType>();
      scopes.push(fields);
      statements('}');
      scopes.pop();
      structures.set(name, fields);
      if (identifier.test(peek())) {
        const instance = peek();
        index++;
        declare(instance, arrayType(name));
      } else if (!isStruct) {
        for (const [field, type] of fields) declare(field, type);
      }
      consume(';');
      return true;
    }
    if (!atType(peek()) || !identifier.test(peek(1))) {
      index = start;
      return false;
    }

    const type = peek();
    let name = peek(1);
    index += 2;
    if (consume('(')) {
      name = renamed(index - 2, name);
      const args: FunctionSignature['args'] = [];
      const locals = new Map<string, GlslType>();
      if (peek() === 'void' && peek(1) === ')') index++;
      else if (peek() !== ')') {
        do {
          const writable = qualifiers();
          let param = peek();
          if (!atType(param)) break;
          index++;
          const variable = identifier.test(peek()) ? stream[index++].text : '';
          param = arrayType(param);
          if (variable) locals.set(variable, param);
          args.push({ type: param, writable });
        } while (consume(','));
      }
      consume(')');
      const overloads = functions.get(name) ?? [];
      overloads.push({ result: type, args });
      functions.set(name, overloads);
      if (consume('{')) {
        const savedResult = expectedResult;
        expectedResult = type;
        scopes.push(locals);
        statements('}');
        scopes.pop();
        expectedResult = savedResult;
      } else {
        consume(';');
      }
    } else {
      for (;;) {
        const variableType = arrayType(type);
        declare(name, variableType);
        if (consume('=')) coerce(expression(), variableType);
        if (!consume(',') || !identifier.test(peek())) break;
        name = stream[index++].text;
      }
      consume(';');
    }
    return true;
  }

  function sequence(end: string): void {
    while (peek() && peek() !== end) {
      const before = index;
      expression();
      if (index === before) index++;
      if (!consume(',') && peek() !== end) break;
    }
    consume(end);
  }

  function statement(): void {
    if (consume('{')) {
      scopes.push(new Map());
      statements('}');
      scopes.pop();
    } else if (consume('for')) {
      scopes.push(new Map());
      consume('(');
      if (!declaration()) sequence(';');
      sequence(';');
      sequence(')');
      statement();
      scopes.pop();
    } else if (consume('if') || consume('while') || consume('switch')) {
      consume('(');
      sequence(')');
      statement();
      if (consume('else')) statement();
    } else if (consume('do')) {
      statement();
      if (consume('while') && consume('(')) sequence(')');
      consume(';');
    } else if (consume('return')) {
      coerce(expression(), expectedResult);
      consume(';');
    } else if (consume('case') || consume('default')) {
      expression();
      consume(':');
    } else if (!declaration()) {
      sequence(';');
    }
  }

  function statements(end: string): void {
    while (peek() && !consume(end)) {
      const before = index;
      statement();
      if (before === index) index++;
    }
  }

  statements('');
  return applyEdits(source, edits);
}


function rewriteTextureBufferFetches(source: string, buffers: Set<string>): string {
  // Rewrite [iu]?samplerBuffer function parameters to [iu]?sampler2D and track their names
  const paramStream = tokenize(source);
  const paramEdits: Edit[] = [];
  for (let i = 0; i < paramStream.length; i++) {
    const tok = paramStream[i];
    if (/^[iu]?samplerBuffer$/.test(tok.text)) {
      paramEdits.push({ start: tok.start, end: tok.end, text: tok.text.replace('Buffer', '2D') });
      const nextTok = paramStream[i + 1];
      if (nextTok && identifier.test(nextTok.text)) {
        buffers.add(nextTok.text);
      }
    }
  }
  const normalized = paramEdits.length ? applyEdits(source, paramEdits) : source;
  const stream = tokenize(normalized);
  const edits: Edit[] = [];
  let needsHelper = false;
  for (let i = 0; i + 5 < stream.length; i++) {
    if (stream[i].text !== 'texelFetch' || stream[i + 1].text !== '(' ||
        !buffers.has(stream[i + 2].text) || stream[i + 3].text !== ',') continue;
    const close = matching(stream, i + 1, '(', ')');
    if (close <= i + 4) continue;
    const indexTokens = stream.slice(i + 4, close);
    const start = indexTokens[0].start;
    const end = indexTokens.at(-1)!.end;
    const index = normalized.slice(start, end);
    // Evaluate indices with a call or side effect only once.
    const needsSingleEvaluation = indexTokens.some((token, j) => /^(?:\+\+|--)$/.test(token.text) ||
      assignments.test(token.text) || (identifier.test(token.text) && indexTokens[j + 1]?.text === '('));
    needsHelper ||= needsSingleEvaluation;
    const coordinate = needsSingleEvaluation ? '_mineweb_tbo_coord(' + index + ')' :
      'ivec2((' + index + ') & 1023, (' + index + ') >> 10)';
    edits.push({ start, end, text: coordinate + ', 0' });
    i = close;
  }
  const rewritten = applyEdits(normalized, edits);
  return needsHelper
    ? 'ivec2 _mineweb_tbo_coord(int index) { return ivec2(index & 1023, index >> 10); }\n' + rewritten
    : rewritten;
}

function rewriteSubpassLoads(source: string): string {
  const stream = tokenize(source);
  const edits: Edit[] = [];
  for (let i = 0; i + 3 < stream.length; i++) {
    if (stream[i].text !== 'subpassLoad' || stream[i + 1].text !== '(') continue;
    const close = matching(stream, i + 1, '(', ')');
    if (close <= i + 2) continue;
    const argText = source.slice(stream[i + 2].start, stream[close - 1].end);
    edits.push({
      start: stream[i].start,
      end: stream[close].end,
      text: 'texelFetch(' + argText + ', ivec2(gl_FragCoord.xy), 0)',
    });
    i = close;
  }
  return edits.length ? applyEdits(source, edits) : source;
}

function translate(compiler: Compiler): string {
  const source = compiler.preprocessedSource;
  const edits: Edit[] = [];
  const renames = new Map<string, string>([
    ['gl_VertexIndex', 'gl_VertexID'],
    ['gl_InstanceIndex', 'gl_InstanceID'],
  ]);
  const buffers = new Set<string>();
  let hasSubpassInput = false;
  const outputCopies: string[] = [];

  for (const resource of compiler.resources) {
    const block = resource.fields !== undefined;
    const descriptor = [resource.decoration[DESCRIPTOR_SET], resource.decoration[BINDING]]
      .map(value => String(value ?? 0).padStart(2, '0')).join('_');
    const explicitBinding = /\bbinding\b/.test(resource.layout) ||
      Boolean(resource.decoration[DESCRIPTOR_SET] || resource.decoration[BINDING]);
    const uniformName = explicitBinding ? '_uniform_' + descriptor : resource.name;
    const name = compiler.names.get(resource.id) ?? (block ? resource.instance : (resource.kind === SAMPLED_IMAGE || resource.kind === SUBPASS_INPUT)
      ? uniformName : resource.name);
    const array = resource.array.map(size => '[' + size + ']').join('');
    let text: string;
    if (block) {
      const blockName = compiler.names.get(resource.baseTypeId) ??
        (resource.kind === PUSH_CONSTANT ? '_push_constants' : uniformName);
      const packing = /\brow_major\b/.test(resource.layout) ? 'std140, row_major' : 'std140';
      text = 'layout(' + packing + ') uniform ' + blockName + ' {' + sanitizeUniformBlockFields(resource.fields!) + '}' +
        (resource.instance ? ' ' + name + array : '') + ';';
      if (resource.instance && name && name !== resource.instance) renames.set(resource.instance, name);
    } else if (resource.kind === SUBPASS_INPUT) {
      const type = resource.type.replace('subpassInput', 'sampler2D');
      text = 'uniform highp ' + type + ' ' + name + array + ';';
      hasSubpassInput = true;
      if (name && name !== resource.name) renames.set(resource.name, name);
    } else if (resource.kind === SAMPLED_IMAGE) {
      const buffer = resource.type.endsWith('Buffer');
      const type = buffer ? resource.type.replace('Buffer', '2D') : resource.type;
      text = 'uniform highp ' + type + ' ' + name + array + ';';
      if (buffer && name) buffers.add(name);
      if (name && name !== resource.name) renames.set(resource.name, name);
    } else {
      const input = resource.kind === STAGE_INPUT;
      const external = input === (compiler.stage === 0);
      const layout = external ? 'layout(location = ' + resource.decoration[LOCATION] + ') ' : '';
      const flags = resource.qualifiers.split(/\s+/).filter(flag => flag && flag !== 'noperspective');
      if (!external && /^(?:[iu]vec|int$|uint$)/.test(resource.type) && !flags.includes('flat')) flags.unshift('flat');
      text = layout + (flags.length ? flags.join(' ') + ' ' : '') + (input ? 'in ' : 'out ') +
        resource.type + ' ' + name + array + ';';
      if (!input && compiler.stage === 1 && resource.array.length === 1) {
        // WebGL requires a constant index for writes to fragment output arrays.
        // Stage writes in an ordinary array and publish them at the entry point.
        const temporary = '_mineweb_output_' + resource.id;
        renames.set(resource.name, temporary);
        text += '\n' + resource.type + ' ' + temporary + array + ';';
        for (let i = 0; i < resource.array[0]; i++) {
          outputCopies.push(name + '[' + i + '] = ' + temporary + '[' + i + '];');
        }
      } else if (name && name !== resource.name) {
        renames.set(resource.name, name);
      }
    }
    edits.push({ start: resource.start, end: resource.end, text });
  }

  if (outputCopies.length) renames.set(compiler.entryPoint, '_mineweb_fragment_main');
  else if (compiler.entryPoint !== 'main') renames.set(compiler.entryPoint, 'main');
  let body = applyEdits(source, edits);
  const extensions: string[] = [];
  body = body.replace(/^[ \t]*#\s*(?:version\b[^\n]*|line\b[^\n]*|extension\b[^\n]*)/gm, line => {
    if (/^\s*#\s*extension\b/.test(line) && !/\bGL_ARB_separate_shader_objects\b/.test(line)) extensions.push(line);
    return '';
  });
  body = sizeConstArrays(body);

  body = rewriteExpressions(body, renames);
  if (hasSubpassInput) body = rewriteSubpassLoads(body);
  if (buffers.size) body = rewriteTextureBufferFetches(body, buffers);
  if (outputCopies.length) {
    body += '\nvoid main() {\n  _mineweb_fragment_main();\n  ' + outputCopies.join('\n  ') + '\n}\n';
  }
  return ['#version 300 es', ...extensions, 'precision highp float;', 'precision highp int;',
    'precision highp sampler2D;', 'precision highp isampler2D;', 'precision highp usampler2D;', body].join('\n');
}

function baseType(resource?: Resource): number {
  if (!resource) return 0;
  const type = resource.type;
  if (type === 'struct') return 15;
  if (subpassType.test(type)) return 16;
  if (samplerType.test(type)) return 17;
  if (/^(?:bool|bvec)/.test(type)) return 2;
  if (/^(?:int|ivec)/.test(type)) return 7;
  if (/^(?:uint|uvec)/.test(type)) return 8;
  if (/^(?:double|dvec|dmat)/.test(type)) return 14;
  return 13;
}

export function createShaderNatives(): NativeRegistry {
  let next = 1;
  const results = new Map<number, CompilationResult>();
  const contexts = new Map<number, Context>();
  const compilers = new Map<number, Compiler>();
  const result = (id: Long) => results.get(asLongNumber(id));
  const compiler = (id: Long) => compilers.get(asLongNumber(id));
  const resource = (id: Long, kind: number, index: number) => compiler(id)?.resources.filter(r => r.kind === kind)[index];
  const byId = (id: Long, resourceId: number) => compiler(id)?.resources.find(r => r.id === resourceId);
  const byType = (id: Long, typeId: number) => compiler(id)?.resources.find(r => r.typeId === typeId || r.baseTypeId === typeId);
  const empty = new Int8Array(0);

  const shaderc: NativeRegistry = {
    compileToIr(_lib, source: string | null, stage: number, filename: string | null, entryPoint: string | null, macros: string | null) {
      const handle = next++;
      try {
        if (stage !== 0 && stage !== 1) {
          results.set(handle, { status: 1, message: 'Unsupported shader stage: ' + stage, ir: empty });
        } else {
          const src = source ?? '';
          const mac = macros ?? '';
          const entry = entryPoint || 'main';
          const cacheKey = `${SHADER_CACHE_VERSION}|ir|${stage}|${entry}|${mac.length}:${hash64(mac)}|${src.length}:${hash64(src)}`;
          const cached = irCache.get(cacheKey);
          if (cached) {
            shaderCacheStats.irHits++;
            results.set(handle, { status: 0, message: '', ir: cached });
            return handle;
          }
          shaderCacheStats.irMisses++;
          const preprocessedSource = preprocess(src, mac);
          if (!identifier.test(entry) || !new RegExp('\\bvoid\\s+' + entry + '\\s*\\(').test(preprocessedSource)) {
            throw new Error('Missing shader entry point: ' + entry);
          }
          const resources = reflect(preprocessedSource);
          const ir = pack({ stage, entryPoint: entry, resources, preprocessedSource });
          if (irCache.size < MAX_SHADER_CACHE_ENTRIES) {
            irCache.set(cacheKey, ir);
            scheduleWrite({ key: cacheKey, kind: 'ir', ir: ir.slice().buffer });
          }
          results.set(handle, { status: 0, message: '', ir });
        }
      } catch (error) {
        results.set(handle, {
          status: 2, message: (filename ?? 'shader') + ': ' + (error instanceof Error ? error.message : String(error)), ir: empty,
        });
      }
      return handle;
    },
    getStatus: (_lib, id: Long) => result(id)?.status ?? 4,
    getErrorMessage: (_lib, id: Long) => result(id)?.message ?? 'Invalid shader compilation result',
    getIrBytes: (_lib, id: Long) => result(id)?.ir ?? empty,
    releaseResult: (_lib, id: Long) => { results.delete(asLongNumber(id)); },
  };

  const spvc: NativeRegistry = {
    contextCreate() {
      const handle = next++;
      contexts.set(handle, { error: 0, compilers: new Set() });
      return handle;
    },
    contextDestroy(_lib, id: Long) {
      const key = asLongNumber(id);
      for (const handle of contexts.get(key)?.compilers ?? []) compilers.delete(handle);
      contexts.delete(key);
    },
    parseAndCreateCompiler(_lib, id: Long, slab: Int8Array, offset: number, length: number) {
      const context = contexts.get(asLongNumber(id));
      if (!context) return 0;
      try {
        const ir = unpack(slab, offset, length);
        const handle = next++;
        compilers.set(handle, { ...ir, names: new Map() });
        context.compilers.add(handle);
        context.error = 0;
        return handle;
      } catch {
        context.error = -1; // SPVC_ERROR_INVALID_SPIRV
        return 0;
      }
    },
    getLastErrorCode: (_lib, id: Long) => contexts.get(asLongNumber(id))?.error ?? -4,
    getResourceCount: (_lib, id: Long, kind: number) => compiler(id)?.resources.filter(r => r.kind === kind).length ?? 0,
    getResourceId: (_lib, id: Long, kind: number, index: number) => resource(id, kind, index)?.id ?? 0,
    getResourceBaseTypeId: (_lib, id: Long, kind: number, index: number) => resource(id, kind, index)?.baseTypeId ?? 0,
    getResourceTypeId: (_lib, id: Long, kind: number, index: number) => resource(id, kind, index)?.typeId ?? 0,
    getResourceName: (_lib, id: Long, kind: number, index: number) => resource(id, kind, index)?.name ?? '',
    getDecoration: (_lib, id: Long, resourceId: number, decoration: number) => byId(id, resourceId)?.decoration[decoration] ?? 0,
    getBinaryOffsetForDecoration: (_lib, id: Long, resourceId: number, decoration: number) =>
      byId(id, resourceId)?.slots[decoration] ?? -1,
    getTypeBaseType: (_lib, id: Long, typeId: number) => baseType(byType(id, typeId)),
    getTypeVectorSize: (_lib, id: Long, typeId: number) => {
      const type = byType(id, typeId)?.type ?? '';
      const shape = /(?:vec|mat)([234])(?:x([234]))?/.exec(type);
      return Number(shape?.[2] ?? shape?.[1] ?? 1);
    },
    getTypeNumArrayDims: (_lib, id: Long, typeId: number) => byType(id, typeId)?.array.length ?? 0,
    getTypeArrayDim: (_lib, id: Long, typeId: number, dim: number) => byType(id, typeId)?.array[dim] ?? 0,
    getTypeImageDim(_lib, id: Long, typeId: number) {
      const type = byType(id, typeId)?.type ?? '';
      if (subpassType.test(type)) return 6;
      if (type.endsWith('Buffer')) return 5;
      if (type.includes('Cube')) return 3;
      return type.endsWith('3D') ? 2 : 1;
    },
    getDeclaredStructSize: (_lib, id: Long, baseTypeId: number) => byType(id, baseTypeId)?.structSize ?? 0,
    getName(_lib, id: Long, nameId: number) {
      const state = compiler(id);
      const reflected = byType(id, nameId);
      return state?.names.get(nameId) ?? (reflected?.id === nameId ? reflected.instance ?? reflected.name : reflected?.name) ?? '';
    },
    setName(_lib, id: Long, nameId: number, name: string | null) {
      if (name && identifier.test(name)) compiler(id)?.names.set(nameId, name);
    },
    // The bridge has a single output target, WebGL 2.0 GLSL ES.
    optionsSetBool() {},
    optionsSetUint() {},
    setEntryPoint(_lib, id: Long, name: string | null, model: number) {
      const state = compiler(id);
      if (state && name && identifier.test(name) && (model === 0 || model === 4)) {
        state.entryPoint = name;
        state.stage = model === 0 ? 0 : 1;
      }
    },
    compileToGlsl: (_lib, id: Long) => {
      const state = compiler(id);
      if (!state) return '';
      let namesSig = '';
      if (state.names.size > 0) {
        namesSig = Array.from(state.names.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([k, v]) => `${k}=${v}`)
          .join(',');
      }
      const cacheKey = `${SHADER_CACHE_VERSION}|glsl|${state.stage}|${state.entryPoint}|${state.preprocessedSource.length}:${hash64(state.preprocessedSource)}|${namesSig}`;
      const cached = glslCache.get(cacheKey);
      if (cached !== undefined) {
        shaderCacheStats.glslHits++;
        return cached;
      }
      shaderCacheStats.glslMisses++;
      const glsl = translate(state);
      if (glslCache.size < MAX_SHADER_CACHE_ENTRIES) {
        glslCache.set(cacheKey, glsl);
        scheduleWrite({ key: cacheKey, kind: 'glsl', glsl });
      }
      return glsl;
    },
  };
  return Object.fromEntries([
    ...Object.entries(shaderc).map(([name, method]) => ['Java_org_lwjgl_util_shaderc_ShadercBridge_' + name, method]),
    ...Object.entries(spvc).map(([name, method]) => ['Java_org_lwjgl_util_spvc_SpvcBridge_' + name, method]),
  ]);
}

