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
