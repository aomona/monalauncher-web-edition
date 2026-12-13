// Run with: node --test scripts/cheerpj-preempt.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

// Mirrors the real CheerpJ 5.0 apo() scheduler structure (two p=+f.d17; scan loops,
// wakeup branch, and n - +c.d7 > 16 JS event-loop exit threshold).
const CHEERPJ_STUB = [
  "function asN(n,l,j,h){var f=0,p=-0.,c=0,a=-0.;f=n.i27|0;if((f&4096)!==0)n.i27=f&61439;else{c=f|3072;n.i27=c;a=+Number(j);if(a===0){c=f&62208|3075;}else{if(!(l)){p=+Date.now();c=n.i27|0;a=a/1.0E+6+p;}n.d18=a;c=c&65280|4;}n.i27=c;aZ({p:h,f:7,pc:86,a:null,o:0});throw 'CheerpJContinue';}}",
  'function Be(H,K,M){var p=null,R=0,y=0,z=0,B=null,a=null,n=0,h=0,c=0,E=0,f=null,l=null,j=null,v=null,t=null,r=null;p=ay();a=-16+p|0;P(a);R=HEAP8[29+M>>0]|0;y=HEAP8[28+M>>0]|0;a=fa(j);if(a!==null){lH(M|0,H,a);P(p);return a;}a=ay();P(a|0);c3(1059052|0);P(a);i8(M|0);P(p);return null;}',
  'function apo(){' +
    'var p=0,n=0,l=0,f=null,a=null,j=0,r=0;' +
    'var _prio=function(th,now){f=th;n=now;p=+f.d17;return p;};' +
    'var _scan=function(threads,now){' +
      'n=now;a=null;j=0;var scores=[];' +
      'for(var _i=0;_i<threads.length;_i++){' +
        'f=threads[_i];l=f.i27|0;' +
        'if((l&255)!==0){if((l&255)!==4)continue;if(!(+f.d18<=n))continue;f.i27=l&62208;}' +
        'p=+f.d17;' +
        'scores.push({tid:f.i3,score:p});' +
        'if(a===null||p<j){a=f;j=p;}' +
      '}' +
      'return {picked:a,scores:scores};' +
    '};' +
    'var _afterSlice=function(cur,threads){' +
      'a=cur;var rescanned=false;var picked=cur;var scores=[];' +
      'Q=null;n=+Date.now();l=a.i27|0;if((l&255)!==0){' +
        'rescanned=true;var res=_scan(threads,n);picked=res.picked;scores=res.scores;' +
      '}' +
      'var exited=(picked!==null)&&(n-+T.d7>16);' +
      'return {rescanned:rescanned,picked:picked,scores:scores,exited:exited};' +
    '};' +
    'return {_prio:_prio,_scan:_scan,_afterSlice:_afterSlice};' +
  '}',
  'function tailMarker(){}',
].join('\n');

let viteServer;
let patchCheerpJRuntimeSource;

test.before(async () => {
  viteServer = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  ({ patchCheerpJRuntimeSource } = await viteServer.ssrLoadModule('/src/launcher/boot.ts'));
});

test.after(async () => {
  await viteServer?.close();
});

function createHarness() {
  const report = patchCheerpJRuntimeSource(CHEERPJ_STUB);
  assert.equal(report.parkClamp, true);
  assert.equal(report.mathIntrinsics, true);
  assert.equal(report.bgPreempt, true);
  assert.equal(report.renderPrio, true);

  const buf = new ArrayBuffer(65536);
  const HEAP8 = new Int8Array(buf);
  const HEAP16 = new Int16Array(buf);
  const HEAP32 = new Int32Array(buf);
  let heapPos = 64;
  const strings = new Map();

  function writeClass(name) {
    const k = (heapPos + 7) & ~7;
    heapPos = k + 256;
    const kp = heapPos;
    for (let i = 0; i < name.length; i++) HEAP8[kp + i] = name.charCodeAt(i);
    heapPos = (kp + name.length + 7) & ~7;
    HEAP32[(4 + k) >> 2] = name.length;
    HEAP32[(8 + k) >> 2] = kp;
    HEAP32[(132 + k) >> 2] = 0;
    HEAP16[(140 + k) >> 1] = 0;
    return k;
  }

  function writeMethod(name, desc, flags = 0) {
    const m = (heapPos + 7) & ~7;
    heapPos = m + 64;
    HEAP8[28 + m] = flags;
    strings.set(m, name);
    strings.set(m + 8, desc);
    return m;
  }

  const aT = (ptr) => strings.get(ptr | 0) ?? '';
  const frames = [];
  const aZ = (frame) => { frames.push(frame); };
  const rt = { i3: 2, i27: 0, d17: 1000, d18: 0 };
  const st = { i3: 16, i27: 0, d17: 1000, d18: 0 };
  const bg = { i3: 13, i27: 0, d17: 1000, d18: 0 };
  const T = {
    d7: 1000,
    __mwRenderThread: rt,
    __mwRenderTid: rt.i3,
    __mwServerThread: st,
    __mwServerTid: st.i3,
    __mwWantRender: 1,
    __mwLastRenderEnd: 1000,
    __mwInWorld: 1,
    __mwWorldLoading: 0,
  };
  const mockSelf = {};

  const factory = new Function(
    'HEAP8', 'HEAP16', 'HEAP32', 'aT', 'aZ', 'T', 'self',
    'var Q = null;\n' +
    report.code +
    '\nvar _apo = apo();' +
    '\nreturn {' +
    '  setQ: function(q){ Q = q; },' +
    '  getQ: function(){ return Q; },' +
    '  asN: asN,' +
    '  maybeWrap: __mwMaybeWrapBgPreempt,' +
    '  prio: _apo._prio,' +
    '  scan: _apo._scan,' +
    '  afterSlice: _apo._afterSlice,' +
    '};',
  );
  const env = factory(HEAP8, HEAP16, HEAP32, aT, aZ, T, mockSelf);
  return { env, T, rt, st, bg, frames, self: mockSelf, writeClass, writeMethod };
}

function withMockNow(initialNow, fn) {
  const realNow = Date.now;
  let now = initialNow;
  Date.now = () => now;
  try {
    return fn({
      get: () => now,
      set: (v) => { now = v; },
    });
  } finally {
    Date.now = realNow;
  }
}

test('ModelBlockRenderer.putQuadWithTint avoids no-op yields <=16ms and yields cleanly when apo() can exit or switch', () => {
  withMockNow(1010, (clock) => {
    const h = createHarness();
    const kMbr = h.writeClass('net/minecraft/client/renderer/block/ModelBlockRenderer');
    const mPutQuad = h.writeMethod('putQuadWithTint', '()V', 0);
    const mSyncQuad = h.writeMethod('putQuadWithTint', '()V', 32);

    const calls = [];
    const orig = (...args) => { calls.push(args); return 'ok'; };
    const wrapped = h.env.maybeWrap(kMbr, mPutQuad, orig);
    assert.notEqual(wrapped, orig);
    assert.equal(h.env.maybeWrap(kMbr, mSyncQuad, orig), orig, 'synchronized method must not be wrapped');

    const cont = { f: 99, pc: 12 };
    h.env.setQ(h.bg);
    h.T.d7 = 1000;
    h.T.__mwWantRender = 0;
    h.rt.i27 = 7; // awaiting async present
    h.st.i27 = 4;
    h.st.d18 = 1050; // server sleeping

    // Within apo()'s 16ms JS event-loop budget (d7 + 10ms, d7 + 16ms) with neither render nor server ready,
    // background threads must NOT thrash no-op CheerpJContinue throws that immediately resume the same thread.
    for (let i = 0; i < 256; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    clock.set(1016);
    for (let i = 0; i < 128; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    assert.equal(h.frames.length, 0, 'no-op yields at <=16ms must not occur');

    // Past 16ms (d7 + 17ms), call 128 yields at method entry so apo() exits to the JS event loop on the first throw.
    clock.set(1017);
    for (let i = 0; i < 127; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    const callsBeforeYield = calls.length;
    assert.throws(() => wrapped('selfObj', 127, cont), (err) => err === 'CheerpJContinue');
    assert.equal(calls.length, callsBeforeYield, 'must yield before invoking original method');
    assert.equal(h.bg.__mwJustYielded, mPutQuad);
    assert.equal(h.self.__mwPreemptYields, 1);
    assert.deepEqual(h.frames, [{ p: cont, f: mPutQuad | 1, pc: 0, a: ['selfObj', 127], o: 0, __mwFresh: 1 }]);
    const step = h.env.afterSlice(h.bg, [h.st, h.rt, h.bg]);
    assert.equal(step.exited, true, 'apo() exits immediately after >16ms background yield');

    // Immediate resume runs original once and clears __mwJustYielded without re-yielding.
    h.env.setQ(h.bg);
    assert.equal(wrapped('selfObj', 127, cont), 'ok');
    assert.equal(h.bg.__mwJustYielded, 0);
    assert.equal(calls.length, callsBeforeYield + 1);

    // Expired server timed park immediately preempts bg even well inside the 16ms apo() slice,
    // and apo() rescans to pick st.
    h.T.d7 = 1017;
    h.st.i27 = 4;
    h.st.d18 = 1020;
    clock.set(1019);
    for (let i = 0; i < 128; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    assert.equal(h.frames.length, 1);
    clock.set(1020);
    for (let i = 0; i < 127; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    assert.throws(() => wrapped('selfObj', 127, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.frames.length, 2);
    const wakeSrv = h.env.afterSlice(h.bg, [h.st, h.rt, h.bg]);
    assert.equal(wakeSrv.rescanned, true);
    assert.equal(wakeSrv.picked, h.st);
    assert.equal(h.st.i27 & 255, 0);
    h.env.setQ(h.bg);
    assert.equal(wrapped('selfObj', 127, cont), 'ok');

    // Render and server threads never yield in putQuadWithTint (allowServer = false).
    h.T.__mwWantRender = 1;
    h.rt.i27 = 0;
    clock.set(1050);
    for (const thread of [h.rt, h.st]) {
      h.env.setQ(thread);
      for (let i = 0; i < 256; i++) {
        assert.equal(wrapped('selfObj', i, cont), 'ok');
      }
    }
    assert.equal(h.frames.length, 2);

    // Invalid continuation argument (missing .f) or empty args falls through safely without throwing.
    h.env.setQ(h.bg);
    for (let i = 0; i < 256; i++) {
      assert.equal(wrapped('selfObj', i, { notACont: true }), 'ok');
    }
    for (let i = 0; i < 256; i++) {
      assert.equal(wrapped(), 'ok');
    }
    assert.equal(h.frames.length, 2);

    // Null continuation (top-level frame) is valid and yields cleanly with p: null.
    h.T.d7 = 1000;
    clock.set(1050);
    for (let i = 0; i < 127; i++) {
      assert.equal(wrapped('selfObj', i, null), 'ok');
    }
    assert.throws(() => wrapped('selfObj', 127, null), (err) => err === 'CheerpJContinue');
    assert.equal(h.frames.at(-1).p, null);
    assert.equal(wrapped('selfObj', 127, null), 'ok');

    // During world loading, _wantR is ignored and background budget rises to 60ms.
    h.T.__mwWorldLoading = 1;
    h.st.i27 = 4;
    h.st.d18 = 2000;
    h.T.d7 = 1000;
    clock.set(1059);
    for (let i = 0; i < 128; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    assert.equal(h.frames.length, 3);
    clock.set(1060);
    for (let i = 0; i < 127; i++) {
      assert.equal(wrapped('selfObj', i, cont), 'ok');
    }
    assert.throws(() => wrapped('selfObj', 127, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.frames.length, 4);
  });
});

test('render thread parks preserve __mwWantRender and expired timed parks beat server regardless of list order', () => {
  withMockNow(2000, (clock) => {
    const h = createHarness();
    const cont = { f: 11 };

    // Null/undefined render thread before first present does not throw.
    const savedRt = h.T.__mwRenderThread;
    h.T.__mwRenderThread = null;
    assert.equal(h.env.prio(h.st, 2000), h.st.d17 - 150);
    assert.equal(h.env.afterSlice(h.st, [h.st, h.bg]).rescanned, false);
    h.T.__mwRenderThread = savedRt;

    // Consuming an existing unpark permit (bit 4096) clears the bit without parking.
    h.rt.i27 = 4096;
    assert.equal(h.env.asN(h.rt, 0, 0n, cont), undefined);
    assert.equal(h.rt.i27, 0);

    // Sub-millisecond parks clamp to 1ms (render) and 2ms (server).
    assert.throws(() => h.env.asN(h.rt, 0, 100_000n, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.rt.d18, 2001);
    assert.throws(() => h.env.asN(h.st, 0, 100_000n, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.st.d18, 2002);
    h.rt.i27 = 0;
    h.st.i27 = 0;

    // Absolute deadline park preserves __mwWantRender and stores deadline verbatim.
    h.T.__mwWantRender = 1;
    assert.throws(() => h.env.asN(h.rt, 1, 2500n, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.rt.i27 & 255, 4);
    assert.equal(h.rt.d18, 2500);
    assert.equal(h.T.__mwWantRender, 1);
    h.rt.i27 = 0;

    // Mid-frame indefinite park (a === 0) sets rt.i27=3075 (state 3) without clearing __mwWantRender.
    h.T.__mwWantRender = 1;
    h.T.__mwLastRenderEnd = 2000;
    assert.throws(() => h.env.asN(h.rt, 0, 0n, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.rt.i27 & 255, 3);
    assert.equal(h.T.__mwWantRender, 1);

    // While rt is parked (state 3), server keeps -150 priority and wakeup does not preempt server for rt.
    clock.set(2010);
    assert.equal(h.env.prio(h.st, 2010), h.st.d17 - 150);
    assert.equal(h.env.prio(h.rt, 2010), h.rt.d17);
    assert.equal(h.env.afterSlice(h.st, [h.st, h.rt]).rescanned, false);

    // Unpark transitions rt.i27 -> 0; frame priority restores immediately without waiting for presentSurface().
    h.rt.i27 = 0;
    assert.equal(h.env.prio(h.rt, 2010), h.rt.d17 - 200);
    assert.equal(h.env.prio(h.st, 2010), h.st.d17 - 100);
    const unparked = h.env.afterSlice(h.st, [h.st, h.rt]);
    assert.equal(unparked.rescanned, true);
    assert.equal(unparked.picked, h.rt);

    // Timed park >= 2ms (5ms) sets rt.i27 state 4 and d18 = now + 5 without clearing __mwWantRender.
    h.rt.i27 = 0;
    clock.set(3000);
    h.T.__mwLastRenderEnd = 2990;
    assert.throws(() => h.env.asN(h.rt, 0, 5_000_000n, cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.rt.i27 & 255, 4);
    assert.equal(h.rt.d18, 3005);
    assert.equal(h.T.__mwWantRender, 1);

    // Before expiry, server keeps -150 priority and wakeup stays false.
    clock.set(3004);
    h.st.d17 = 2940; // server slept 60ms ago (more than 50ms older than rt.d17=3000)
    h.rt.d17 = 3000;
    h.bg.d17 = 2990;
    assert.equal(h.env.prio(h.st, 3004), 2940 - 150);
    assert.equal(h.env.afterSlice(h.st, [h.st, h.rt]).rescanned, false);

    // At expiry (now >= d18), even when st precedes rt in apo()'s thread list (so rt.i27 is still 4
    // when st is scored), st must see _mwFrameDue=true (-100, NOT -150) so rt beats st (2800 < 2840).
    clock.set(3005);
    assert.equal(h.env.prio(h.st, 3005), 2940 - 100, 'server must get -100 (not -150) on expired render park');
    const expired = h.env.afterSlice(h.st, [h.st, h.rt, h.bg]);
    assert.equal(expired.rescanned, true);
    assert.equal(expired.picked, h.rt, 'render thread must beat server thread despite st preceding rt in list');
    assert.equal(h.rt.i27 & 255, 0);

    // presentSurface() entry/exit via __mwSetWantRender toggles __mwWantRender and stamps __mwLastRenderEnd.
    h.rt.i27 = 0;
    clock.set(3020);
    h.self.__mwSetWantRender(false);
    assert.equal(h.T.__mwWantRender, 0);
    assert.equal(h.T.__mwLastRenderEnd, 3020);
    assert.equal(h.env.afterSlice(h.st, [h.st, h.rt]).rescanned, false);
    clock.set(3024);
    h.self.__mwSetWantRender(true);
    assert.equal(h.T.__mwWantRender, 1);
    assert.equal(h.env.afterSlice(h.st, [h.st, h.rt]).rescanned, false, '5ms cooldown after present still applies');
    clock.set(3025);
    assert.equal(h.env.afterSlice(h.st, [h.st, h.rt]).rescanned, true);
  });
});

test('server thread yields to the JS event loop only when render thread awaits async present past 16ms', () => {
  withMockNow(5000, (clock) => {
    const h = createHarness();
    const kSrv = h.writeClass('net/minecraft/server/level/ServerChunkCache');
    const mTickChunks = h.writeMethod('tickChunks', '()V', 0);
    let ran = 0;
    const orig = () => { ran++; return 'tick'; };
    const wrapped = h.env.maybeWrap(kSrv, mTickChunks, orig);
    assert.notEqual(wrapped, orig);

    const cont = { f: 42 };
    h.env.setQ(h.st);
    h.T.d7 = 5000;
    h.T.__mwLastRenderEnd = 5000;
    h.T.__mwWantRender = 0;
    h.rt.i27 = 7; // suspended in async presentSurface()

    // At d7 + 16 (not > 16), server continues.
    clock.set(5016);
    assert.equal(wrapped(cont), 'tick');
    assert.equal(ran, 1);

    // At d7 + 17, but < 6ms after __mwLastRenderEnd, server continues.
    h.T.__mwLastRenderEnd = 5012;
    clock.set(5017);
    assert.equal(wrapped(cont), 'tick');
    assert.equal(ran, 2);

    // During world loading or out-of-world, server does not yield for rSt===7.
    h.T.__mwLastRenderEnd = 5000;
    h.T.__mwWorldLoading = 1;
    assert.equal(wrapped(cont), 'tick');
    h.T.__mwWorldLoading = 0;
    h.T.__mwInWorld = 0;
    assert.equal(wrapped(cont), 'tick');
    h.T.__mwInWorld = 1;

    // While rt is indefinitely parked (state 3), server does not yield past 16ms.
    h.rt.i27 = 3;
    assert.equal(wrapped(cont), 'tick');
    assert.equal(h.frames.length, 0);

    // In-world, rSt===7, >=6ms since last render end, and d7 > 16ms -> server yields so apo() exits to JS.
    h.rt.i27 = 7;
    assert.throws(() => wrapped(cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.self.__mwServerPreemptYields, 1);
    assert.equal(h.st.__mwJustYielded, mTickChunks);
    const srvExit = h.env.afterSlice(h.st, [h.st, h.rt, h.bg]);
    assert.equal(srvExit.rescanned, false);
    assert.equal(srvExit.exited, true);
    h.env.setQ(h.st);
    assert.equal(wrapped(cont), 'tick');
    assert.equal(h.st.__mwJustYielded, 0);

    // Expired timed park on rt (state 4, d18 <= now) with __mwWantRender=1 also preempts server.
    h.T.__mwWantRender = 1;
    h.T.d7 = 5015; // only 2ms into apo slice
    h.rt.i27 = 4;
    h.rt.d18 = 5018;
    h.rt.d17 = 5010;
    h.st.d17 = 4990;
    h.bg.d17 = 5000;
    clock.set(5017);
    assert.equal(wrapped(cont), 'tick');
    clock.set(5018);
    assert.throws(() => wrapped(cont), (err) => err === 'CheerpJContinue');
    assert.equal(h.self.__mwServerPreemptYields, 2);
    const rtWake = h.env.afterSlice(h.st, [h.st, h.rt, h.bg]);
    assert.equal(rtWake.rescanned, true);
    assert.equal(rtWake.picked, h.rt);
  });
});
