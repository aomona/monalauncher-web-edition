// node --test scripts/mods-manager.test.mjs (Node 22.18+)
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

// Allow Node ESM to resolve Vite-style extensionless .ts and directory index.ts imports
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL && (specifier.startsWith('./') || specifier.startsWith('../'))) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const base = resolve(parentDir, specifier);
      if (existsSync(`${base}.ts`)) {
        return { shortCircuit: true, url: pathToFileURL(`${base}.ts`).href };
      }
      if (existsSync(base) && statSync(base).isDirectory() && existsSync(resolve(base, 'index.ts'))) {
        return { shortCircuit: true, url: pathToFileURL(resolve(base, 'index.ts')).href };
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  collectSkippedOptimizationSlugs,
  isOptimizationModOverriddenByUser,
  mergeFabricMods,
  parseFabricModMetadata,
} = await import('../src/mods/store.ts');
const {
  extractPrimaryVersionFile,
  pickPreferredModrinthVersion,
  resolveModrinthInstallPlan,
  searchModrinthMods,
} = await import('../src/mods/modrinth.ts');
const { patchCheerpJRuntimeSource } = await import('../src/launcher/boot.ts');
const {
  parseUniformBlockField,
  preprocess,
  reflect,
  sanitizeUniformBlockFields,
} = await import('../src/natives/shader.ts');
const { translateIrToWgsl } = await import('../src/natives/wgsl.ts');

/**
 * Builds a minimal uncompressed (STORED, method 0) ZIP/JAR buffer in memory.
 */
function buildStoredZip(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = enc.encode(name);
    const dataBytes = typeof content === 'string' ? enc.encode(content) : content;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // method 0 = STORED
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += lh.length + dataBytes.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const p of cdParts) cdSize += p.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, cdParts.length, true);
  ev.setUint16(10, cdParts.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

const VALID_SHA1_A = 'a'.repeat(40);
const VALID_SHA1_B = 'b'.repeat(40);
const VALID_SHA1_C = 'c'.repeat(40);

test('parseFabricModMetadata extracts id, name, version, description, authors, and PNG icon', async () => {
  // Minimal PNG magic header bytes
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  const jar = buildStoredZip({
    'fabric.mod.json': JSON.stringify({
      id: 'appleskin',
      name: 'AppleSkin',
      version: '3.1.0+mc26.4',
      description: 'Food/hunger-related HUD improvements',
      authors: ['squeek502', { name: 'ContributorA' }],
      icon: 'assets/appleskin/icon.png',
    }),
    'assets/appleskin/icon.png': fakePng,
  });

  const meta = await parseFabricModMetadata('appleskin-3.1.0.jar', jar);
  assert.equal(meta.hasFabricModJson, true);
  assert.equal(meta.modId, 'appleskin');
  assert.equal(meta.name, 'AppleSkin');
  assert.equal(meta.version, '3.1.0+mc26.4');
  assert.equal(meta.description, 'Food/hunger-related HUD improvements');
  assert.deepEqual(meta.authors, ['squeek502', 'ContributorA']);
  assert.ok(meta.iconDataUrl?.startsWith('data:image/png;base64,'));
});

test('parseFabricModMetadata falls back gracefully when fabric.mod.json is missing', async () => {
  const jar = buildStoredZip({
    'META-INF/mods.toml': 'modLoader="javafml"',
  });

  const meta = await parseFabricModMetadata('forge-only-mod.jar', jar);
  assert.equal(meta.hasFabricModJson, false);
  assert.equal(meta.modId, null);
  assert.equal(meta.name, 'forge-only-mod.jar');
  assert.equal(meta.version, null);
  assert.equal(meta.iconDataUrl, null);
});

test('optimization override & skip slug calculation respects aliases and enabled state', () => {
  const userMods = [
    { enabled: true, modId: 'ferritecore', modrinthSlug: null },
    { enabled: false, modId: 'lithium', modrinthSlug: 'lithium' },
  ];

  assert.equal(isOptimizationModOverriddenByUser('ferrite-core', userMods), true);
  assert.equal(isOptimizationModOverriddenByUser('lithium', userMods), false);

  const skipped = collectSkippedOptimizationSlugs(userMods, new Set(['immediatelyfast']));
  assert.equal(skipped.has('ferrite-core'), true);
  assert.equal(skipped.has('immediatelyfast'), true);
  assert.equal(skipped.has('lithium'), false);
});

test('mergeFabricMods deduplicates mods and prioritizes user mods over presets', () => {
  const optMods = [
    {
      id: VALID_SHA1_A,
      fileName: 'ferritecore-preset.jar',
      modId: 'ferrite-core',
      modrinthSlug: 'ferrite-core',
      name: 'FerriteCore (preset)',
      version: '1.0',
      bytes: new Uint8Array([1]),
    },
    {
      id: VALID_SHA1_B,
      fileName: 'lithium-preset.jar',
      modId: 'lithium',
      modrinthSlug: 'lithium',
      name: 'Lithium',
      version: '1.0',
      bytes: new Uint8Array([2]),
    },
  ];
  const userMods = [
    {
      id: VALID_SHA1_C,
      fileName: 'ferritecore-user.jar',
      modId: 'ferritecore',
      modrinthSlug: 'ferrite-core',
      name: 'FerriteCore (user)',
      version: '2.0',
      bytes: new Uint8Array([3]),
    },
  ];

  const merged = mergeFabricMods(optMods, userMods);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((m) => m.name),
    ['Lithium', 'FerriteCore (user)'],
  );
});

test('pickPreferredModrinthVersion prefers stable release over newer beta and validates SHA-1', () => {
  const makeVer = (id, version_type, sha1) => ({
    id,
    project_id: 'P7dR8mSH',
    name: id,
    version_number: id,
    changelog: null,
    date_published: '2026-12-13T00:00:00Z',
    downloads: 100,
    version_type,
    game_versions: ['26.4'],
    loaders: ['fabric'],
    files: [
      {
        url: `https://cdn.modrinth.com/${id}.jar`,
        filename: `${id}.jar`,
        primary: true,
        size: 1024,
        hashes: { sha1 },
      },
    ],
    dependencies: [],
  });

  const versions = [
    makeVer('v-invalid', 'release', 'not-a-sha1'),
    makeVer('v-beta', 'beta', VALID_SHA1_A),
    makeVer('v-release', 'release', VALID_SHA1_B),
  ];

  const picked = pickPreferredModrinthVersion(versions);
  assert.equal(picked?.id, 'v-release');
  assert.equal(extractPrimaryVersionFile(versions[0]), null);
  assert.equal(extractPrimaryVersionFile(picked)?.sha1, VALID_SHA1_B);
});

test('searchModrinthMods sends Fabric 26.4 facets and resolves recursive required dependencies', async () => {
  const origFetch = globalThis.fetch;
  const seenUrls = [];

  globalThis.fetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes('/v2/search')) {
      return new Response(
        JSON.stringify({
          hits: [
            {
              project_id: 'mOgUt4GM',
              slug: 'modmenu',
              title: 'Mod Menu',
              description: 'Adds a mod menu',
              author: 'Prospector',
              categories: ['fabric', 'utility'],
              display_categories: ['utility'],
              versions: ['26.4'],
              downloads: 5000000,
              follows: 12000,
              icon_url: null,
              date_created: '2020-01-01T00:00:00Z',
              date_modified: '2026-12-10T00:00:00Z',
              latest_version: 'v-mm',
              license: 'MIT',
              client_side: 'required',
              server_side: 'unsupported',
            },
          ],
          offset: 0,
          limit: 20,
          total_hits: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/v2/projects?')) {
      return new Response(
        JSON.stringify([
          {
            id: 'P7dR8mSH',
            slug: 'fabric-api',
            title: 'Fabric API',
            description: 'Core Fabric hooks',
            body: '',
            categories: ['library'],
            downloads: 300000000,
            followers: 38000,
            icon_url: null,
            client_side: 'optional',
            server_side: 'optional',
            published: '2021-01-01T00:00:00Z',
            updated: '2026-12-13T00:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/v2/project/P7dR8mSH/version')) {
      return new Response(
        JSON.stringify([
          {
            id: 'v-fapi',
            project_id: 'P7dR8mSH',
            name: 'Fabric API 0.169.4+26.4',
            version_number: '0.169.4+26.4',
            changelog: '',
            date_published: '2026-12-13T00:00:00Z',
            downloads: 20000,
            version_type: 'release',
            game_versions: ['26.4'],
            loaders: ['fabric'],
            files: [
              {
                url: 'https://cdn.modrinth.com/fapi.jar',
                filename: 'fabric-api-0.169.4+26.4.jar',
                primary: true,
                size: 2048,
                hashes: { sha1: VALID_SHA1_A },
              },
            ],
            dependencies: [],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    const searchRes = await searchModrinthMods({
      query: 'modmenu',
      mcVersion: '26.4',
      category: 'utility',
      clientCompatibleOnly: true,
    });
    assert.equal(searchRes.total_hits, 1);
    const searchUrl = new URL(seenUrls[0]);
    const facets = JSON.parse(searchUrl.searchParams.get('facets') ?? '[]');
    assert.deepEqual(facets, [
      ['project_type:mod'],
      ['categories:fabric'],
      ['versions:26.4'],
      ['categories:utility'],
      ['client_side:required', 'client_side:optional'],
    ]);

    const rootVersion = {
      id: 'v-mm',
      project_id: 'mOgUt4GM',
      name: 'Mod Menu 22.0.0',
      version_number: '22.0.0',
      changelog: '',
      date_published: '2026-12-10T00:00:00Z',
      downloads: 50000,
      version_type: 'release',
      game_versions: ['26.4'],
      loaders: ['fabric'],
      files: [
        {
          url: 'https://cdn.modrinth.com/modmenu.jar',
          filename: 'modmenu-22.0.0.jar',
          primary: true,
          size: 4096,
          hashes: { sha1: VALID_SHA1_B },
        },
      ],
      dependencies: [
        { version_id: null, project_id: 'P7dR8mSH', file_name: null, dependency_type: 'required' },
        { version_id: null, project_id: 'DISABLED1', file_name: null, dependency_type: 'required' },
      ],
    };

    const plan = await resolveModrinthInstallPlan({
      project: { project_id: 'mOgUt4GM', slug: 'modmenu', title: 'Mod Menu' },
      version: rootVersion,
      mcVersion: '26.4',
      installedMods: [
        {
          id: VALID_SHA1_C,
          fileName: 'placeholder-api.jar',
          modId: 'placeholder-api',
          name: 'Placeholder API',
          version: '2.0',
          loader: 'fabric',
          size: 1234,
          enabled: false,
          addedAt: 1,
          modrinthProjectId: 'DISABLED1',
        },
      ],
      includeRequiredDeps: true,
    });

    // Required dependency (Fabric API) comes before root mod (Mod Menu)
    assert.deepEqual(
      plan.steps.map((s) => s.projectId),
      ['P7dR8mSH', 'mOgUt4GM'],
    );
    assert.equal(plan.steps[0].isDependency, true);
    assert.equal(plan.steps[1].isDependency, false);
    // Already-installed but disabled dependency is flagged to be re-enabled
    assert.deepEqual(
      plan.disabledExisting.map((m) => m.modrinthProjectId),
      ['DISABLED1'],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('patchCheerpJRuntimeSource implements setCallSiteTargetNormal/Volatile and clearCallSiteContext', () => {
  const sample =
    'function aMV(c,a){} ' +
    'var aS4={Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetNormal:Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetNormal,};';
  const report = patchCheerpJRuntimeSource(sample, false);
  assert.equal(report.callSiteTarget, true);
  assert.ok(report.code.includes('Java_java_lang_invoke_MethodHandleNatives_setCallSiteTargetVolatile:aMV,'));
  assert.ok(report.code.includes('Java_java_lang_invoke_MethodHandleNatives_clearCallSiteContext:function(){},'));

  const m = report.code.match(/var __mwCsTargetKey=null;.*?function aMV\(c,a\)\{[^}]+\}/);
  assert.ok(m);

  const buf = new ArrayBuffer(4096);
  const HEAP32 = new Int32Array(buf);
  const HEAP16 = new Uint16Array(buf);
  let sp = 2048;
  HEAP32[(132 + 256) >> 2] = 512;
  HEAP32[(132 + 512) >> 2] = 0;
  const lists = new Map([
    [32 + 256, [1024]],
    [32 + 512, [1100, 1164]],
  ]);
  const names = new Map([
    [8 + 1024, 'target'], // shadowed field on subclass
    [8 + 1100, 'context'],
    [8 + 1164, 'target'], // CallSite.target on superclass must win
  ]);
  HEAP16[(16 + 8 + 1024) >> 1] = 3;
  HEAP16[(16 + 8 + 1100) >> 1] = 0;
  HEAP16[(16 + 8 + 1164) >> 1] = 1;

  const itState = new Map();
  const runAmv = new Function(
    'ay', 'P', 'd4', 'dQ', 'gT', 'aT', 'HEAP32', 'HEAP16', 'T',
    `${m[0]}\nreturn aMV;`,
  )(
    () => sp,
    (v) => { sp = v; },
    (itPtr, listPtr) => {
      const arr = lists.get(listPtr) ?? [];
      itState.set(itPtr, { arr, idx: 0 });
      HEAP32[itPtr >> 2] = arr.length > 0 ? arr[0] : 0;
    },
    (edPtr) => { HEAP32[edPtr >> 2] = 0; },
    (itPtr) => {
      const st = itState.get(itPtr);
      st.idx++;
      HEAP32[itPtr >> 2] = st.idx < st.arr.length ? st.arr[st.idx] : 0;
      return 0;
    },
    (fldPtr) => names.get(fldPtr) ?? '',
    HEAP32,
    HEAP16,
    { i0: 0 },
  );

  const site = { vt: { C: 256 }, f0: 'ctx', f1: 'old', f3: 'sub' };
  const next = { id: 'updated-target' };
  runAmv(site, next);
  assert.equal(site.f1, next);
  assert.equal(site.f3, 'sub');
  assert.equal(sp, 2048);
});

test('patchCheerpJRuntimeSource resolves ldc CONSTANT_MethodType sync & async and populates NSME detail', () => {
  const sample =
    'function aV(c,a){var f=null;switch((c.f)|0){case 3:f=nm;break;default:debugger;;}return f(c,a);}' +
    'function sv(y,z,B,E,H,K,M,U){var j=0,t=0,a=0,n=0,h=0;if(false){else{a=-1;}}cA(h);}else{a=0;}cA(t);P(j);return a|0;}' +
    'function aAx(r,p,n,l){var f=null,a=-2;if((a|0)===-2){f=Q.a2;f=kt(f,(aB(f.a29|0,1062168|0)|0)|0);T.a16=f;aZ(l);a=0|0;}}';

  const report = patchCheerpJRuntimeSource(sample, false);
  assert.equal(report.ldcConstResolve, true);
  assert.equal(report.nsmeDetail, true);
  assert.ok(report.code.includes('case 4:f=__mwCacheLdcCont;break;'));
  assert.ok(report.code.includes('__mwLdcResolve(y,z,B,E|0,K,M,U,a|0,n|0,h&255)'));
  assert.ok(report.code.includes('[MineWeb] NoSuchMethodError:'));

  // Extract __mwCacheLdcCont, __mwResolveMethodType, and __mwLdcResolve and run behavioral checks
  const helperStart = report.code.indexOf('var __mwLdcMhTmp=new Map();');
  const helperEnd = report.code.indexOf('function sv(y,z,B,E,H,K,M,U){');
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helperSrc = report.code.slice(helperStart, helperEnd);

  const mem = new ArrayBuffer(8192);
  const HEAP8 = new Uint8Array(mem);
  const HEAP16 = new Uint16Array(mem);
  const HEAP32 = new Int32Array(mem);
  let sp = 4096;

  // Place descriptor "()V" at offset 200 and "(I)Ljava/lang/String;" at offset 220
  const writeAscii = (off, str) => {
    for (let i = 0; i < str.length; i++) HEAP8[off + i] = str.charCodeAt(i);
    return { off, len: str.length };
  };
  const dVoid = writeAscii(200, '()V');
  const dIntStr = writeAscii(220, '(I)Ljava/lang/String;');
  const utf8ByIdx = new Map([
    [10, dVoid],
    [11, dIntStr],
  ]);

  // CP entry for tag 16 at offset 300 (descIdx=10) and offset 310 (descIdx=11)
  HEAP8[300] = 16; HEAP8[301] = 0; HEAP8[302] = 10;
  HEAP8[310] = 16; HEAP8[311] = 0; HEAP8[312] = 11;

  // Fake ClassInfo mirrors (188 + clsPtr -> slot in B.a3)
  const CLS_VOID = 1000;
  const CLS_INT = 1200;
  const CLS_STR = 1400;
  const MT_METHOD = 1600;
  HEAP32[(188 + CLS_VOID) >> 2] = 1;
  HEAP32[(188 + CLS_INT) >> 2] = 2;
  HEAP32[(188 + CLS_STR) >> 2] = 3;
  HEAP32[(20 + MT_METHOD) >> 2] = 4;

  const cachedCp = new Map();
  const gwObjects = [];
  let pendingCont = null;
  let forceAsync = false;

  const a3 = [
    null,
    'void.class',
    'int.class',
    'String.class',
    (retMirror, ptypes, trusted, cont) => {
      assert.equal(trusted, 1);
      const mt = { ret: retMirror, params: Array.from(ptypes) };
      if (forceAsync) {
        pendingCont = { cont, result: mt };
        throw 'CheerpJContinue';
      }
      return mt;
    },
  ];
  const B = { a29: 500, a3 };
  const Q = { a2: B };
  const T = { a43: Array.prototype };

  const helpers = new Function(
    'HEAP8', 'HEAP16', 'HEAP32', 'ay', 'P', 'aB', 'bq', 'cQ', 'dE', 'dH', 'gc', 'wO', 'wI', 'gt', 'gw', 'fK', 'Q', 'T',
    `${helperSrc}\nreturn { __mwLdcResolve, __mwCacheLdcCont };`,
  )(
    HEAP8, HEAP16, HEAP32,
    () => sp,
    (v) => { sp = v; },
    () => 99,
    (dst, _cf, idx) => {
      const e = utf8ByIdx.get(idx);
      HEAP32[dst >> 2] = e.off;
      HEAP32[(4 + dst) >> 2] = e.len;
    },
    (descObj, descPtr) => {
      HEAP32[descObj >> 2] = HEAP32[descPtr >> 2];
      HEAP32[(4 + descObj) >> 2] = HEAP32[(4 + descPtr) >> 2];
    },
    (it, descObj) => {
      const base = HEAP32[descObj >> 2];
      const len = HEAP32[(4 + descObj) >> 2];
      HEAP32[it >> 2] = base;
      HEAP32[(4 + it) >> 2] = len;
      HEAP8[18 + it] = 0;
      // Start at index 1 (past '(')
      let pos = 1;
      let isRet = 0;
      if (HEAP8[base + pos] === 41) { pos++; isRet = 1; }
      const tag = HEAP8[base + pos];
      HEAP8[17 + it] = isRet;
      HEAP32[(12 + it) >> 2] = pos;
      HEAP8[16 + it] = tag;
      let endTok = pos;
      if (tag === 76) { while (HEAP8[base + endTok] !== 59) endTok++; }
      HEAP32[(8 + it) >> 2] = endTok + 1;
    },
    (end, descObj) => {
      HEAP32[(8 + end) >> 2] = HEAP32[(4 + descObj) >> 2];
      HEAP8[18 + end] = 1;
    },
    (tok, it) => {
      const base = HEAP32[it >> 2];
      const start = HEAP32[(12 + it) >> 2];
      const next = HEAP32[(8 + it) >> 2];
      HEAP32[tok >> 2] = base + start;
      HEAP32[(4 + tok) >> 2] = next - start;
    },
    (_B, _E, tagCh) => {
      if (tagCh === 86) return CLS_VOID;
      if (tagCh === 73) return CLS_INT;
      if (tagCh === 76) return CLS_STR;
      return 0;
    },
    () => MT_METHOD,
    (e) => { if (e !== 'CheerpJContinue') throw e; },
    (obj) => { gwObjects.push(obj); return gwObjects.length; },
    (E, K, tmp) => {
      cachedCp.set(`${E}:${K}`, { gwIdx: HEAP32[tmp >> 2], type: HEAP32[(4 + tmp) >> 2] });
      return 0;
    },
    Q, T,
  );

  // 1) Synchronous ldc CONSTANT_MethodType "()V"
  const stack = [null, null];
  const frame = { pc: 0, o: 0 };
  const rc1 = helpers.__mwLdcResolve(stack, 1, B, 777, 10, 6, frame, 50, 300, 16);
  assert.equal(rc1, 0);
  assert.deepEqual(stack[1], { ret: 'void.class', params: [] });
  assert.equal(cachedCp.get('777:10')?.type, 8);
  assert.equal(sp, 4096);

  // 2) Asynchronous ldc CONSTANT_MethodType "(I)Ljava/lang/String;" -> suspends then caches via __mwCacheLdcCont
  forceAsync = true;
  const frame2 = { pc: 0, o: 0 };
  const rc2 = helpers.__mwLdcResolve(stack, 0, B, 777, 11, 10, frame2, 50, 310, 16);
  assert.equal(rc2, -65543);
  assert.equal(frame2.pc, (10 << 1) - 1);
  assert.equal(frame2.o, 0);
  assert.equal(sp, 4096);
  assert.ok(pendingCont);
  assert.equal(pendingCont.cont.f, 4);
  assert.equal(pendingCont.cont.p, frame2);
  const contRet = helpers.__mwCacheLdcCont(pendingCont.cont, pendingCont.result);
  assert.equal(contRet, null);
  const cachedEntry = cachedCp.get('777:11');
  assert.equal(cachedEntry?.type, 8);
  assert.deepEqual(gwObjects[cachedEntry.gwIdx - 1], { ret: 'String.class', params: ['int.class'] });
  assert.equal(sp, 4096);
});

test('patchCheerpJRuntimeSource patches ws() for CONSTANT_Dynamic bootstrap args and unloaded L-types', () => {
  const wsSample =
    'function ws(an,ah,ad,aa,X,U,R,M,K,H,E,ak){' +
    'var y=ay(),n=2048,c=0,l=0,a=0,f=0,j=null,r=0,h=0,t=0,v=0;' +
    'if(ak===99){c=76;a:{b:if((c&255)===76){c=16+n|0;he(c,f,1,(HEAP32[4+f>>2]|0)-1|0);h=cE(R|0,c,HEAP32[192+h>>2]|0)|0;}return 1;}P(y);return c|0;}' +
    'r=HEAP32[X>>2]|0;l=HEAP32[r>>2]|0;c=HEAP32[H>>2]|0;a=HEAP8[(l+c|0)>>0]|0;' +
    'if(true){if((a&255)===5){c=-M|0;}else if((a&255)===15){' +
    'c=pC(an,ah,h,t,v,HEAP32[16+aa>>2]|0,HEAP8[1+(l+c|0)>>0]&255,R|0,M,K|0)|0;if((HEAP16[8+K>>1]&65535)===2){HEAP16[8+K>>1]=0;HEAP16[10+K>>1]=(HEAP16[10+K>>1]|0)+65535|0;}}}else{HEAP16[10+K>>1]=65235;c=-M|0;}P(y);return c|0;}';

  const report = patchCheerpJRuntimeSource(wsSample, false);
  assert.equal(report.condyBsmArgs, true);
  assert.ok(report.code.includes('else if((a&255)===3)'));
  assert.ok(report.code.includes('else if((a&255)===4)'));
  assert.ok(report.code.includes('else if((a&255)===6)'));
  assert.ok(report.code.includes('else if((a&255)===7)'));
  assert.ok(report.code.includes('else if((a&255)===8)'));
  assert.ok(report.code.includes('else if((a&255)===16)'));
  assert.ok(report.code.includes('var _ldr65234=HEAP32[192+h>>2]|0;'));

  // Behavioral check across tags 3, 4, 6, 7, 8, 16 and case 65234 class loading
  const buf = new ArrayBuffer(1200000);
  const HEAP8 = new Uint8Array(buf);
  const HEAP16 = new Uint16Array(buf);
  const HEAP32 = new Int32Array(buf);
  const HEAPF32 = new Float32Array(buf);
  const HEAPF64 = new Float64Array(buf);
  const dv = new DataView(buf);

  const X = 64;
  const CF = 128;
  const CP_BASE = 512;
  const H_PTR = 256;
  const K = 320;
  HEAP32[X >> 2] = CF;
  HEAP32[CF >> 2] = CP_BASE;

  // Put CP entries at CP_BASE + offset:
  // offset 0: tag 3 (Integer = -42)
  HEAP8[CP_BASE + 0] = 3;
  dv.setInt32(CP_BASE + 1, -42, false);
  // offset 16: tag 4 (Float = 3.5f)
  HEAP8[CP_BASE + 16] = 4;
  dv.setFloat32(CP_BASE + 17, 3.5, false);
  // offset 32: tag 6 (Double = -123.75)
  HEAP8[CP_BASE + 32] = 6;
  dv.setFloat64(CP_BASE + 33, -123.75, false);
  // offset 48: tag 7 (Class idx = 9)
  HEAP8[CP_BASE + 48] = 7;
  dv.setUint16(CP_BASE + 49, 9, false);
  // offset 64: tag 8 (String idx = 12)
  HEAP8[CP_BASE + 64] = 8;
  dv.setUint16(CP_BASE + 65, 12, false);
  // offset 80: tag 16 (MethodType idx = 15)
  HEAP8[CP_BASE + 80] = 16;
  dv.setUint16(CP_BASE + 81, 15, false);

  const queued = [];
  const bqCalls = [];
  let cEResult = 0;
  let internHit = 0;
  const ah = { a30: 77, a3: [null, 'loaderObj', 'internedStr'] };

  const wsFn = new Function(
    'HEAP8', 'HEAP16', 'HEAP32', 'HEAPF32', 'HEAPF64',
    'ay', 'P', 'kt', 'aB', 'gP', 'bq', 'wE', 'hd', 'gj', 'sl', 'he', 'cE', 'aT', 'aZ', 'pC',
    `${report.code}\nreturn ws;`,
  )(
    HEAP8, HEAP16, HEAP32, HEAPF32, HEAPF64,
    () => 1024,
    () => {},
    (_ah, cls) => ({ cls, n0: 0 }),
    (_R, namePtr) => namePtr,
    (_ah, typeTag, val) => ({ typeTag, d0: val }),
    (dst, _cf, idx) => { bqCalls.push(idx); HEAP32[dst >> 2] = idx; },
    (an, _ah, _tp, _ad, _R, M, Kptr, flag) => {
      assert.equal(flag, 0);
      HEAP16[(8 + Kptr) >> 1] = 1;
      an.a[an.o++] = 'ClassMirror#9';
      return -M | 0;
    },
    () => internHit,
    () => { internHit = 2; },
    (an, _ah, _tp, _R, M, Kptr, _ad, flag) => {
      assert.equal(flag, 0);
      HEAP16[(8 + Kptr) >> 1] = 1;
      an.a[an.o++] = 'MethodType#15';
      return -M | 0;
    },
    () => {},
    () => cEResult,
    () => 'net/fabricmc/Test',
    (cont) => queued.push(cont),
    () => 0,
  );

  // Exercise tags 3, 4, 6, 7, 8, 16
  const an = { a: [], o: 0 };
  const offsets = [0, 16, 32, 48, 64, 80];
  HEAP16[(10 + K) >> 1] = 65534;
  for (let i = 0; i < offsets.length; i++) {
    HEAP32[H_PTR >> 2] = offsets[i];
    const prevState = HEAP16[(10 + K) >> 1];
    const rc = wsFn(an, ah, 100, 200, X, 0, 0, i === 0 ? 0 : 7, K, H_PTR, 1, 0);
    assert.equal(rc, i === 0 ? 0 : -7);
    assert.equal(HEAP16[(10 + K) >> 1], (prevState + 65535) & 65535);
    assert.equal(HEAP16[(8 + K) >> 1], 0);
  }
  assert.deepEqual(an.a[0], { cls: 1062632, n0: -42 });
  assert.deepEqual(an.a[1], { typeTag: 70, d0: 3.5 });
  assert.deepEqual(an.a[2], { typeTag: 68, d0: -123.75 });
  assert.equal(an.a[3], 'ClassMirror#9');
  assert.equal(an.a[4], 'internedStr');
  assert.equal(an.a[5], 'MethodType#15');
  assert.deepEqual(bqCalls, [9, 12, 15]);

  // Exercise case 65234 guard via wsFn(ak=99): unloaded class (cE===0) -> queues f:19, returns -65543
  HEAP32[(192 + 0) >> 2] = 1; // ah.a3[1] === 'loaderObj'
  cEResult = 0;
  assert.equal(wsFn(an, ah, 100, 200, X, 0, 0, 0, K, H_PTR, 1, 99), -65543);
  assert.equal(queued.at(-1).f, 19);
  assert.deepEqual(queued.at(-1).a, ['net/fabricmc/Test', 'loaderObj']);

  // Unlinked class (h !== 0, HEAP16[142+h>>1] === 0) -> queues f:1, returns -65543
  cEResult = 2000;
  HEAP16[(142 + 2000) >> 1] = 0;
  assert.equal(wsFn(an, ah, 100, 200, X, 0, 0, 0, K, H_PTR, 1, 99), -65543);
  assert.equal(queued.at(-1).f, 1);
  assert.equal(queued.at(-1).o, 2000);

  // Linked class -> proceeds cleanly
  HEAP16[(142 + 2000) >> 1] = 2;
  assert.equal(wsFn(an, ah, 100, 200, X, 0, 0, 0, K, H_PTR, 1, 99), 1);
});

test('patchCheerpJRuntimeSource implements Thread.scopedValueCache/setScopedValueCache per-thread in JS', () => {
  const jtSample =
    'function jt(n,l,j,h,f,c){var a=1,r="(function(){return 42;})",p=null;' +
    'if(true){p={r:null,e:null};try{p.r=(0,eval)(r)}catch(e){p.e=e};if(p.e!==null){p=null;}else p=p.r;lH(a,n,p);}}';

  const report = patchCheerpJRuntimeSource(jtSample, false);
  assert.equal(report.scopedValueCache, true);
  assert.ok(report.code.includes('Q.__mwScopedCache'));

  const registered = new Map();
  let currentThread = {};
  const names = new Map([
    [1, 'scopedValueCache'],
    [2, '()[Ljava/lang/Object;'],
    [3, 'setScopedValueCache'],
    [4, '([Ljava/lang/Object;)V'],
    [5, 'otherNative'],
    [6, '()I'],
  ]);
  const clsNames = new Map([
    [100, 'java/lang/Thread'],
    [200, 'com/example/Other'],
  ]);

  const makeRunner = new Function(
    'aT', '__mwClassName', 'lH', 'getQ',
    `var Q; function __setQ(q){Q=q;} ${report.code}\nreturn { jt, __setQ };`,
  );
  const { jt, __setQ } = makeRunner(
    (id) => names.get(id) ?? '',
    (cls) => clsNames.get(cls) ?? '',
    (_a, key, fn) => registered.set(key, fn),
    () => currentThread,
  );

  // Register Thread.scopedValueCache, Thread.setScopedValueCache, and non-Thread / other methods
  jt('get', 100, 1, 2, 0, 0);
  jt('set', 100, 3, 4, 0, 0);
  jt('otherThread', 100, 5, 6, 0, 0);
  jt('otherClass', 200, 1, 2, 0, 0);

  const getCache = registered.get('get');
  const setCache = registered.get('set');
  assert.equal(registered.get('otherThread')(), 42);
  assert.equal(registered.get('otherClass')(), 42);

  // Thread A starts null, stores array, reads it back; Thread B remains isolated
  const threadA = {};
  const threadB = {};
  __setQ(threadA);
  assert.equal(getCache(), null);
  const arrA = new Array(32).fill(null);
  setCache(arrA);
  assert.equal(getCache(), arrA);

  __setQ(threadB);
  assert.equal(getCache(), null);
  const arrB = new Array(32).fill(null);
  setCache(arrB);
  assert.equal(getCache(), arrB);

  __setQ(threadA);
  assert.equal(getCache(), arrA);
  setCache(null);
  assert.equal(getCache(), null);
});

test('shader parser handles optional uniform qualifier inside uniform blocks (XaeroLib pos_tex_alpha_test)', () => {
  assert.deepEqual(parseUniformBlockField('  uniform float DiscardAlpha '), {
    layout: '',
    precision: '',
    type: 'float',
    declarators: 'DiscardAlpha',
  });
  assert.deepEqual(parseUniformBlockField('layout(row_major) uniform highp mat4 M'), {
    layout: 'row_major',
    precision: 'highp',
    type: 'mat4',
    declarators: 'M',
  });
  assert.deepEqual(parseUniformBlockField('uniform layout(offset = 16) lowp vec4 Tint'), {
    layout: 'offset = 16',
    precision: 'lowp',
    type: 'vec4',
    declarators: 'Tint',
  });

  const glsl = `#version 330
#extension GL_ARB_separate_shader_objects : require

layout(std140) uniform DynamicTransforms {
    mat4 ModelViewMat;
    mat4 TextureMat;
    vec4 ColorModulator;
    vec3 ModelOffset;
};

uniform sampler2D Sampler0;

layout(std140) uniform DiscardAlphaBlock {
    uniform float DiscardAlpha;
};

layout(location = 0) in vec2 texCoord0;
layout(location = 0) out vec4 fragColor;

void main() {
    fragColor = texture(Sampler0, texCoord0) * ColorModulator;
    if (fragColor.a <= DiscardAlpha) {
        discard;
    }
}
`;

  const pre = preprocess(glsl, '');
  const resources = reflect(pre);
  const block = resources.find((r) => r.name === 'DiscardAlphaBlock');
  assert.ok(block, 'DiscardAlphaBlock should be reflected');
  assert.equal(block.structSize, 16);

  // WebGL2 / GLSL ES 3.00 emission must strip redundant member `uniform` qualifier
  const sanitized = sanitizeUniformBlockFields(block.fields);
  assert.ok(!/\buniform\b/.test(sanitized), `sanitized fields must not contain uniform: ${sanitized}`);
  assert.match(sanitized, /\bfloat\s+DiscardAlpha\b/);

  // WebGPU WGSL translation must emit DiscardAlpha field and reference it in main
  const { wgsl, bindings } = translateIrToWgsl({
    stage: 1,
    entryPoint: 'main',
    preprocessedSource: pre,
    resources,
  });
  assert.ok(bindings.some((b) => b.name === 'DiscardAlphaBlock' && b.kind === 'uniform'));
  assert.match(wgsl, /\bDiscardAlpha:\s*f32,/);
  assert.match(wgsl, /_ubo_\d+\.DiscardAlpha/);
});

test('patchCheerpJRuntimeSource chains 3+ concurrent mu/Bj waiters and wakes waiters on clinit/loadClass throws', () => {
  const sample =
    'function pH(c){var f=null,a=null;f=T.a2;while(1){a=f.a1;if(a!==null)while(1){if((a.i3|0)===(c|0)){while(1){a.i27=a.i27&65280;f=a.a6;a.a6=null;if(f!==null){a=f;continue;}break;}return;}else{a=a.a5;if(a!==null)continue;}break;}f=f.a2;continue;}}' +
    'function mu(l){var n=0,c=0,h=0,f=0,a=null;h=Bj(h,f,Q.i3|0)|0;if((h|0)!==0){a=Q;aZ(l);a.i27=a.i27&65280|3;a=undefined;aY(c);P(n);return a;}return 1;}' +
    'function EE(f){var j=null,a=null;a:if((f|0)!==0){j=T.a2;while(1){a=j.a1;if(a!==null)while(1){if((a.i3|0)===(f|0))while(1){a.i27=a.i27&65280;j=a.a6;a.a6=null;if(j===null)break a;a=j;continue;}else{a=a.a5;if(a!==null)continue;}break;}j=j.a2;continue;}}}' +
    'function uj(r){var h=null,a=null;a:if((r|0)!==0){h=T.a2;while(1){a=h.a1;if(a!==null)while(1){if((a.i3|0)===(r|0))while(1){a.i27=a.i27&65280;h=a.a6;a.a6=null;if(h===null)break a;a=h;continue;}else{a=a.a5;if(a!==null)continue;}break;}h=h.a2;continue;}}}' +
    'function nm(n){var j=null,a=null;a:if((n|0)!==0){j=T.a2;while(1){a=j.a1;if(a!==null)while(1){if((a.i3|0)===(n|0))while(1){a.i27=a.i27&65280;j=a.a6;a.a6=null;if(j===null)break a;a=j;continue;}else{a=a.a5;if(a!==null)continue;}break;}j=j.a2;continue;}}}' +
    'function hR(h){var l=0,a=null;a:{l=h.pop()|0;h=T.a2;while(1){a=h.a1;if(a!==null)while(1){if((a.i3|0)===(l|0)){a.i27=a.i27&65280;break a;}a=a.a5;if(a!==null)continue;break;}h=h.a2;continue;}}}' +
    'function l7(c,l){var h=0,f=0,t=0,B=0,R=0;b:switch(c.f){case 3:h=l.a29|0;f=c.o;HEAP16[142+f>>1]=2;HEAP32[144+f>>2]=0;break b;case 23:h=c.o;h=h;t=dc(h,c.pc)|0;f=l.a29|0;c=c.a;break b;case 11:h=l.a29|0;c=l.a28[12];break b;}}';

  const report = patchCheerpJRuntimeSource(sample, false);
  assert.equal(report.classLoadWaiters, true);

  const buf = new ArrayBuffer(1024);
  const HEAP16 = new Uint16Array(buf);
  const HEAP32 = new Int32Array(buf);
  const t2 = { i3: 14, i27: 0, a5: null, a6: null };
  const t3 = { i3: 15, i27: 0, a5: t2, a6: null };
  const t4 = { i3: 16, i27: 0, a5: t3, a6: null };
  const T = { a2: { a1: t4, a2: null } };
  let Q = null;
  let pendingWaiter = 0;
  let aeReturn = 0;
  const queued = [];

  const runner = new Function(
    'T', 'HEAP16', 'HEAP32', 'Bj', 'Ae', 'dc', 'eB', 'bJ', 'aY', 'aZ', 'P',
    `var Q=null;function setQ(q){Q=q;}${report.code}\nreturn { pH, mu, EE, uj, nm, hR, l7, setQ };`,
  )(
    T,
    HEAP16,
    HEAP32,
    (_h, _f, tid) => {
      if (pendingWaiter === 0) pendingWaiter = tid;
      return pendingWaiter;
    },
    () => {
      const r = aeReturn;
      aeReturn = 0;
      return r;
    },
    (_o, pc) => pc,
    () => {},
    () => {},
    () => {},
    (fr) => queued.push(fr),
    () => {},
  );

  // 1) 3 concurrent waiters on mu(): t2 (head), t3, t4 all park and chain via a6
  runner.setQ(t2);
  assert.equal(runner.mu({ id: 'f2' }), undefined);
  assert.equal(t2.i27 & 255, 3);
  runner.setQ(t3);
  assert.equal(runner.mu({ id: 'f3' }), undefined);
  assert.equal(t3.i27 & 255, 3);
  runner.setQ(t4);
  assert.equal(runner.mu({ id: 'f4' }), undefined);
  assert.equal(t4.i27 & 255, 3);
  assert.equal(queued.length, 3);

  // uj(pendingWaiter) must wake ALL 3 threads (previously t3 & t4 stayed parked forever!)
  runner.uj(pendingWaiter);
  assert.equal(t2.i27 & 255, 0);
  assert.equal(t3.i27 & 255, 0);
  assert.equal(t4.i27 & 255, 0);
  assert.equal(t2.a6, null);
  assert.equal(t3.a6, null);
  assert.equal(t4.a6, null);

  // 2) pH/EE/uj/nm/hR must not throw when waking an exited/missing thread ID
  assert.doesNotThrow(() => runner.pH(9999));
  assert.doesNotThrow(() => runner.EE(9999));
  assert.doesNotThrow(() => runner.nm(9999));
  assert.doesNotThrow(() => runner.hR([9999]));

  // 3) l7 case 3 (<clinit> failure) must clear Klass+148 and wake parked waiters
  const klassOff = 128;
  t2.i27 = 3;
  t3.i27 = 3;
  t2.a6 = t3;
  HEAP32[(148 + klassOff) >> 2] = t2.i3;
  runner.l7({ f: 3, o: klassOff }, { a29: 0, a28: [] });
  assert.equal(HEAP16[(142 + klassOff) >> 1], 2);
  assert.equal(HEAP32[(148 + klassOff) >> 2], 0);
  assert.equal(t2.i27 & 255, 0);
  assert.equal(t3.i27 & 255, 0);

  // 4) l7 case 23 (ClassLoader.loadClass failure) must wake CP-entry state=3 waiters
  const cpOff = 400;
  t2.i27 = 3;
  HEAP32[cpOff >> 2] = t2.i3;
  HEAP32[(4 + cpOff) >> 2] = 3;
  runner.l7({ f: 23, o: 0, pc: cpOff, a: 'foo/Bar' }, { a29: 0, a28: [] });
  assert.equal(HEAP32[cpOff >> 2], 0);
  assert.equal(t2.i27 & 255, 0);

  // 5) l7 case 10 (bootstrap async fetch throw) must call Ae() and wake parked waiters
  t4.i27 = 3;
  aeReturn = t4.i3;
  runner.l7({ f: 10, a: 'sun/util/logging/Test' }, { a29: 0, a28: [] });
  assert.equal(t4.i27 & 255, 0);
});

test('patchCheerpJRuntimeSource guards monitor WeakMap lookups against undefined/primitive keys', () => {
  const sample =
    'function mL(c){var f=T,a=f.a44.get(c);if(a===undefined){if(c===null)null.a;a={o:0,r:0,m:null,h:0,b:null,w:0};f.a44.set(c,a);}return a;}';
  const report = patchCheerpJRuntimeSource(sample, false);
  assert.equal(report.monitorWeakMapGuard, 1);

  const T = { a44: new WeakMap() };
  const mL = new Function('T', `${report.code}\nreturn mL;`)(T);

  const obj = {};
  const mon = mL(obj);
  assert.equal(mL(obj), mon);

  for (const bad of [null, undefined, 0, 42, 'str', true]) {
    assert.throws(
      () => mL(bad),
      (err) => err instanceof TypeError && err.message.startsWith('Cannot read properties of null'),
      `expected null.a TypeError for key=${String(bad)}`,
    );
  }
});

test('patchCheerpJRuntimeSource fixes Java 25 Reference pending list, ReferenceHandler wakeup, and refersTo', () => {
  const sample =
    'function aiu(j,h,f){var a=h,c=f;a=a.i0;if(a!==null)return (a.deref()===c?1:0)|0;debugger;return (c===null?1:0)|0;}' +
    'function aLE(j,h){var f=Q.a2,a=null;if(h!==null){f.a33.register(h, j, j);a=new WeakRef(h);}else{a=null;}j.i0=a;}}' +
    'function awW(j,h){var a=null,f=0,c=null;a=j.a0;f=a.a34.indexOf(h);c=a.a34;c[0+f|0]=null;f=HEAP32[180+(aB(a.a29|0,1069496|0)|0)>>2]|0;a=a.a3;a=a[0+f|0];c=a.f0;an0(T,c).o;h.i3=a.f1;a.f1=h;am_(T,c);}' +
    'var exportsObj={Java_java_lang_ref_Reference_referent_set:Java_java_lang_ref_Reference_referent_set,};';

  // Note: sample intentionally matches aLE tail syntax (extra closing brace for labeled `a:{...}` block in real cj3.js)
  const validSample = sample.replace('function aLE(j,h){', 'function aLE(j,h){a:{');
  const report = patchCheerpJRuntimeSource(validSample, false);
  assert.equal(report.refPendingJava25, true);
  assert.ok(!report.code.includes('debugger;'), 'stray debugger in aiu should be removed');

  // Set up minimal CheerpJ Java 25 runtime mock
  const buf = new ArrayBuffer(512);
  const HEAP16 = new Uint16Array(buf);
  const HEAP32 = new Int32Array(buf);
  // Field iterator stub: single field "discovered" at slot 3
  const fieldNodeOff = 128;
  HEAP16[(24 + fieldNodeOff) >> 1] = 3; // HEAP16[(16 + (8 + cur)) >> 1] === 3
  let postMessages = 0;
  let java8Notifies = 0;
  const T = {
    i0: 25, // Java 25
    a3: { postMessage() { postMessages++; } },
  };
  const rt = {
    a29: 1,
    a3: [null, { f0: {}, f1: null }],
    a33: { register() {} },
    a34: [],
  };
  const refHandler = { i3: 2, i27: 0, a2: rt, a9: 'sentinel' };
  const parkedFrames = [];
  const selfMock = {};
  let sp = 64;

  const runner = new Function(
    'self', 'T', 'HEAP16', 'HEAP32', 'aB', 'ay', 'P', 'd4', 'dQ', 'gT', 'aT', 'aZ', 'an0', 'am_', 'Java_java_lang_ref_Reference_referent_set',
    `var Q=null;function setQ(q){Q=q;}${report.code}\nreturn { aiu, aLE, awW, exportsObj, setQ };`,
  )(
    selfMock,
    T,
    HEAP16,
    HEAP32,
    () => 64, // rk = 64
    () => sp,
    (v) => { sp = v; },
    (itPtr) => { HEAP32[itPtr >> 2] = fieldNodeOff; },
    (edPtr) => { HEAP32[edPtr >> 2] = 0; },
    (itPtr) => { HEAP32[itPtr >> 2] = 0; return 0; },
    (fldPtr) => (fldPtr === 8 + fieldNodeOff ? 'discovered' : ''),
    (p) => { parkedFrames.push(p); },
    () => ({ o: 0 }),
    () => { java8Notifies++; },
    () => {},
  );

  runner.setQ(refHandler);
  const waitFn = runner.exportsObj.Java_java_lang_ref_Reference_waitForReferencePendingList;
  const hasFn = runner.exportsObj.Java_java_lang_ref_Reference_hasReferencePendingList;
  const drainFn = runner.exportsObj.Java_java_lang_ref_Reference_getAndClearReferencePendingList;
  assert.equal(typeof waitFn, 'function');
  assert.equal(typeof hasFn, 'function');
  assert.equal(typeof drainFn, 'function');

  // 1) Empty pending list: hasReferencePendingList == 0, wait parks ReferenceHandler
  assert.equal(hasFn(), 0);
  const contFrame = { f: 100, pc: 3 };
  assert.throws(() => waitFn(contFrame), (e) => e === 'CheerpJContinue');
  assert.equal(refHandler.i27 & 255, 3);
  assert.equal(parkedFrames.length, 1);
  assert.equal(parkedFrames[0], contFrame);

  // 2) FinalizationRegistry callback (awW) enqueues two Cleaners onto discovered (f3) & wakes ReferenceHandler
  const dummyQueue = { tag: 'ReferenceQueue.NULL' };
  const makeRef = (id, queue = dummyQueue) => {
    const r = { id, i1: queue, i3: null };
    Object.defineProperty(r, 'f1', {
      get() { return this.i1; },
      set(v) { this.i1 = v; },
    });
    Object.defineProperty(r, 'f3', {
      get() { return this.i3; },
      set(v) { this.i3 = v; },
    });
    return r;
  };
  // Uninitialized Reference with null queue must be ignored without waking ReferenceHandler
  const uninitRef = makeRef('incomplete', null);
  runner.awW({ a0: rt }, uninitRef);
  assert.equal(refHandler.i27 & 255, 3, 'ReferenceHandler stays parked when incomplete ref is skipped');
  assert.equal(hasFn(), 0);

  const r1 = makeRef('cleaner1');
  const r2 = makeRef('cleaner2');
  rt.a34.push(r1, r2);
  runner.awW({ a0: rt }, r1);
  assert.equal(refHandler.i27 & 255, 0, 'ReferenceHandler should be woken immediately');
  assert.equal(postMessages, 1, 'scheduler postMessage should fire when idle');
  assert.equal(java8Notifies, 0, 'Java 8 lock notify path must not run on Java 25');
  assert.equal(rt.a3[1].f1, null, 'Java 25 Reference static field f1 must not be corrupted');

  runner.awW({ a0: rt }, r2);
  // Duplicate callback for r2 must not create a discovered cycle
  runner.awW({ a0: rt }, r2);
  assert.equal(hasFn(), 1);
  // waitForReferencePendingList returns immediately without parking when pending list is non-empty
  assert.doesNotThrow(() => waitFn(contFrame));

  // 3) getAndClearReferencePendingList returns r2 -> r1 -> null and resets pending list
  const head = drainFn();
  assert.equal(head, r2);
  assert.equal(head.f3, r1);
  assert.equal(head.f3.f3, null);
  assert.equal(hasFn(), 0);
  assert.equal(drainFn(), null);
  assert.equal(selfMock.__mwRefFinalized, 2);
  assert.equal(selfMock.__mwRefDrained, 1);

  // 4) aiu (cjSReferenceRefersTo) works for WeakRef, SoftReference (strong i0), and cleared (null)
  const targetObj = { tag: 'obj' };
  const otherObj = { tag: 'other' };
  assert.equal(runner.aiu(null, { i0: new WeakRef(targetObj) }, targetObj), 1);
  assert.equal(runner.aiu(null, { i0: new WeakRef(targetObj) }, otherObj), 0);
  assert.equal(runner.aiu(null, { i0: targetObj }, targetObj), 1);
  assert.equal(runner.aiu(null, { i0: targetObj }, otherObj), 0);
  assert.equal(runner.aiu(null, { i0: null }, null), 1);
  assert.equal(runner.aiu(null, { i0: null }, targetObj), 0);
});
