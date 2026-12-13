# CheerpJ 5.0 (Java 25) Verified ABI & Architecture Contracts

Empirically verified against `https://cjrtnc.leaningtech.com/5.0/loader.js` (`version: 25` -> `25.0.5.0.3-internal`, `os.name=Linux`).

## 1. Native Method ABI (`cheerpjInit({ version: 25, natives })`)
- Naming convention: `Java_<pkg_with_underscores>_<Class>_<method>(lib, ...args)` for `static native`, or `(lib, self, ...args)` for instance `native`. Avoid overloading native method names (never overload in `*Bridge` classes) so short names without `__<sig>` are unambiguous.
- Incoming JS argument types:
  - `boolean` -> `boolean`
  - `byte`, `short`, `int`, `float`, `double` -> `number`
  - `long` -> **`bigint`** (`typeof x === "bigint"`). Always convert to `Number(x)` for arena addresses / handles (`<= Number.MAX_SAFE_INTEGER`)!
  - `String` -> `string | null`
  - `byte[]` -> `Int8Array` (pass-by-reference, mutating elements modifies Java `byte[]` in place!)
  - `int[]` -> `Int32Array` (pass-by-reference)
  - `float[]` -> `Float32Array` (pass-by-reference)
- **CRITICAL: Return values from JS natives to Java**:
  - **DO NOT return `bigint` for Java `long`!** Verified bug/quirk in CheerpJ 5.0: returning a JS `bigint` coerces to `0L` in Java!
  - **ALWAYS return a JS `number`** (`<= Number.MAX_SAFE_INTEGER = 9007199254740991`) when returning a Java `long`!
  - Returning `boolean`, `number` (for `int`/`float`/`double`/`long`), `string`, `Int8Array` (for `byte[]`) works directly.
- Async natives (`async function Java_...`):
  - Supported for `SDL_GL_SwapWindow` (`requestAnimationFrame` yield) and any native needing `await`!
  - Prefer synchronous `function Java_...` for high-frequency WebGL (`GL33C`), `MemoryArena`, `STB`, `FreeType`, `OpenAL`, `Shaderc`, and `Spvc` calls to avoid Promise overhead per draw call!

## 2. Virtual Native Memory Arena (`org.lwjgl.system.MemoryArena`)
- Every native allocation (`MemoryUtil.nmemAlloc`, `nmemCalloc`, `MemoryStack`, `STBImage.stbi_load_from_memory`, `SDL_Event`, etc.) resides inside `MemoryArena`.
- Virtual pointer format (`long`, always `<= Number.MAX_SAFE_INTEGER` so it roundtrips cleanly through JS `number`!):
  - Bit layout: `arenaId` in bits `[28..44]` (`1..65535`), `offset` in bits `[0..27]` (`0..268435455`, each slab up to 16 MB or 32 MB).
  - Specifically: `SLAB_SHIFT = 24` (16 MB per slab, `SLAB_SIZE = 1 << 24 = 16777216`).
  - `addr = ((long) slabId << 24) | (long) offset`, with `slabId >= 1`.
  - Decoding in JS or Java:
    - `slabId = Math.floor(Number(addr) / 16777216)` (or `Number(addr >> 24n)` in JS when incoming `addr` is `bigint`!)
    - `offset = Number(addr & 0xFFFFFFn)`
  - JS maintains a registry `Map<number, Int8Array>` of slab `byte[]` arrays registered by Java via `MemoryArena.registerSlab(int slabId, byte[] slab)` (or passed `(byte[] slab, int offset, int len)` directly to JS natives)!
  - Passing `(byte[] slab, int offset, int len)` directly from Java avoids extra JS->Java lookups AND works in zero-copy synchronous natives!
  - For addresses returned by JS natives (like `stbi_load_from_memory`, `spvc_compiler_compile`, `FT_Bitmap.buffer`, `SDL_GetKeyboardState`): JS can call a small Java helper or pre-register a JS-owned slab / call `MemoryArena` allocation helper via `Java_org_lwjgl_system_MemoryArena_...` or allocate from Java before calling JS!
    - **Simplest zero-friction pattern**:
      - Java-allocated buffers pass `(byte[] slab, int offset, int len)` directly to JS.
      - JS-returned byte buffers (decoded PNG pixels, rasterized font glyph bitmap, compiled GLSL string bytes): JS calls `allocInJava` OR returns `Int8Array` to a tiny Java wrapper that copies into `MemoryArena` (`MemoryUtil.memAlloc(arr.length)` -> `buf.put(arr)` -> return `addr`)! That guarantees 100% consistency with `MemoryUtil.memByteBuffer(addr, len)` and `MemoryUtil.memFree(addr)`!

## 3. Classpath & Startup Rules
- Classpath order in `cheerpjRunMain`:
  `/str/jars/lwjgl-web-shim.jar:/str/jars/client.jar:/str/jars/<lib1>.jar:...`
- `lwjgl-web-shim.jar` MUST appear BEFORE Mojang's `lwjgl-*.jar` so our shim overrides `org.lwjgl.system.*`, `org.lwjgl.opengl.*`, `org.lwjgl.sdl.*`, `org.lwjgl.stb.*`, `org.lwjgl.openal.*`, `org.lwjgl.util.shaderc.*`, `org.lwjgl.util.spvc.*`, `org.lwjgl.util.freetype.*`, `org.lwjgl.util.vma.Vma`, and `org.lwjgl.vulkan.VK`.
- Official pure-Java `lwjgl-vulkan-3.4.3.jar` remains AFTER `lwjgl-web-shim.jar` so cold `Vk*` class references verify without `NoClassDefFoundError`, while our `VK.create()` throws `UnsatisfiedLinkError` so `NativeLibrariesBootstrap.tryLoadingVulkan()` sets `vulkanLoaderAvailable = false` and Minecraft selects `GlBackend`!
- Do NOT set `org.lwjgl.system.SharedLibraryExtractPath`, `jna.tmpdir`, or `io.netty.native.workdir` properties (empty causes `NativeLibrariesBootstrap.createAndCheckDirectory` to return immediately without `FileChannel.tryLock`).
- Set `io.netty.noUnsafe=true`, `io.netty.noNative=true`, `java.awt.headless=true`, `minecraft.launcher.brand=mineweb`, `minecraft.launcher.version=26.4`.

## 4. Parallel section reads

The game worker owns the Java heap and all Java thread scheduling. At startup it reads
`SimpleBitStorage.unpack([I)V` from the local client JAR. The restricted compiler in
`src/wasm/javaUnpack.ts` checks the field names, descriptors, loop instructions and
branch targets before emitting a Wasm module. It recognizes the 26.4 packed-word loop
and its partial final word. Existing Java calls to `unpack` keep their original dispatch.

The CheerpJ fast path for `SectionCopy.getBlockState` uses this module to precompute
palette IDs for a 4096-entry snapshot. After 257 cache misses an idle compute worker
receives a copy of the packed words. Each worker has one dedicated shared Wasm page.
The game worker checks the completion flag on miss 384, then resolves IDs against
the local palette. Reusing a page invalidates its previous ticket. A busy pool,
expired ticket, unsupported class or missing shared memory leaves scalar reads active.
Keep this optimization confined to immutable copies. A mutable section can change
between dispatch and consumption.

In the game worker console, `self.__mwSections?.stats` reports submissions, results
consumed, unsuccessful polls and submissions per worker. Some sections never reach
the poll threshold. For a controlled comparison, use the same save and disable
submission before loading the world with `self.__mwSections.submit = () => null`.
Reload to restore normal operation.

Run `node --test scripts/java-unpack.test.mjs` with Node 22.18+ and a JDK.
Set `UNPACK_CLASS` to a local SimpleBitStorage.class path to test a specific version.

## 5. Fabric section visibility (26.4)

This experiment is off by default. Add `sectionVisibility=1` to the launch URL
on Fabric with shared memory support to load `mineweb-visibility-fabric.jar`.
The game worker then snapshots the palette's `solidRender`
flags alongside the packed IDs. After publishing the unpack result, each
compute worker predicts the visible face pairs for that section. Each worker
retains four results in unused space in its shared Wasm page. A reservation
invalidates its previous result before the game worker wakes the compute
worker. An atomic store publishes the new mask only after all outputs are ready.

The Fabric compatibility mixin intercepts `VisGraph.resolve`. It preserves
Minecraft's constant-time paths for fewer than 256 opaque cells or a full
section. For the remaining cases, the native bridge compares the actual
4096-bit opacity map against each published map. A match supplies the result
and the visited cells. On a miss, the game worker traces the actual map
without waiting. Missing compute support or an incompatible Java array
returns -1 and lets Minecraft do the traversal.

`self.__mwSections.stats.visibility` exposes hits, inline traversals and Java
fallbacks for calls to the bridge. The face order is DOWN, UP, NORTH, SOUTH,
WEST, EAST. A component reaching a face makes that face visible to itself.
The 21 bits encode the upper triangle including the diagonal, in row order.

Run `node --test scripts/section-visibility.test.mjs scripts/java-unpack.test.mjs`
to check connectivity, visited cells, stale predictions and actual worker dispatch.
Rebuild the compatibility JAR with `node scripts/build-shim.mjs` when changing
the mixin. Keep the JAR and native registry in the same release.

During development, a temporary Fabric build ran both traversals on the same
input and checked all 36 direction pairs and the final visited cells. All 131
comparisons matched. Median elapsed time inside the Java call fell from
0.135 ms to 0.030 ms. The first optimized call cost 27.345 ms. These timings
exclude speculative compute worker time. In two 20-second Chrome/WebGPU
movement runs per configuration before splitting out the optional JAR, frames
over 50 ms increased from 25 and 20 to 39 and 34. This small sample motivates
keeping the optimization experimental. Re-test frame pacing before enabling it
by default.

## 6. Cooperative scheduling and frame pacing

CheerpJ runs all Java threads cooperatively inside `apo()` on the game worker.
Cooperative scheduler fixes in `src/launcher/boot.ts` keep frame times bounded
without changing visual quality or world-loading behavior:

- `ModelBlockRenderer.putQuadWithTint` is wrapped with
  `__mwMakePreemptWrapper(M|0, fn, 127, false)` inside
  `__mwLookupExtraIntrinsic`. Chunk section builds can emit 5,000–17,000 quads
  in a single slice without hitting the outer `tesselateBlock` hook; polling the
  background budget every 128 quads caps background meshing slices before
  appending the quad to the vertex buffer.
- `asN` (`Unsafe.park`) no longer clears `T.__mwWantRender` when the render
  thread parks mid-frame. All scheduler priority, wakeup, and preemption checks
  (`CHEERPJ_APO_PRIO_PATCHED`, `CHEERPJ_APO_WAKEUP_PATCHED`, and
  `__mwMakePreemptWrapper`) gate on `(rt.i27 & 255) === 0` or an expired timed
  park `(rt.i27 & 255) === 4 && +rt.d18 <= now`, so parked render threads do not
  block the integrated server, while unparking or timer expiry immediately
  restores render priority regardless of thread-list order in `apo()`.
- Server readiness (`_wantS` in `__mwMakePreemptWrapper` and `_mwSRun` in
  `CHEERPJ_APO_WAKEUP_PATCHED`) likewise treats an expired server timed park
  `(st.i27 & 255) === 4 && +st.d18 <= now` as runnable so background threads
  yield promptly on tick boundaries.
- `__mwMakePreemptWrapper` aligns non-loading background time-slice exits with
  `apo()`'s `n - +c.d7 > 16` event-loop exit threshold (60 ms while world
  loading) instead of yielding at 4–8 ms when neither render nor server is
  ready. Yields inside `<= 16 ms` cannot exit `apo()` or rescan threads, so
  matching the `> 16 ms` threshold eliminates thousands of no-op
  `CheerpJContinue` exception throws per second during worldgen and meshing.
- `__mwMakePreemptWrapper` lets the integrated server thread yield once
  `apo()` has held the JS event loop past 16 ms (`_now - +T.d7 > 16`) while
  in-world and the render thread is suspended in an async present promise
  (`(rt.i27 & 255) === 7`) at least 6 ms after `__mwLastRenderEnd`. This lets
  `apo()` exit so pending `frameDone` / `fastYieldMacrotask()` messages wake
  the render thread instead of waiting for the entire server tick to finish.

Run `node --test scripts/cheerpj-preempt.test.mjs` to verify the patched
`putQuadWithTint` wrapper, park/wakeup/priority scan invariants, expired server
timed-park wakeups, no-op yield elimination, and server event-loop yield
boundaries.
