package org.lwjgl.util.shaderc;

import java.nio.ByteBuffer;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.StringJoiner;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.SharedLibrary;

public final class Shaderc {
    private Shaderc() {}

    public static final int shaderc_target_env_vulkan = 0;
    public static final int shaderc_target_env_opengl = 1;
    public static final int shaderc_target_env_opengl_compat = 2;
    public static final int shaderc_target_env_webgpu = 3;
    public static final int shaderc_target_env_default = 0;
    public static final int shaderc_env_version_vulkan_1_0 = 4194304;
    public static final int shaderc_env_version_vulkan_1_1 = 4198400;
    public static final int shaderc_env_version_vulkan_1_2 = 4202496;
    public static final int shaderc_env_version_vulkan_1_3 = 4206592;
    public static final int shaderc_env_version_vulkan_1_4 = 4210688;
    public static final int shaderc_env_version_opengl_4_5 = 450;
    public static final int shaderc_env_version_webgpu = 451;
    public static final int shaderc_compilation_status_success = 0;
    public static final int shaderc_compilation_status_invalid_stage = 1;
    public static final int shaderc_compilation_status_compilation_error = 2;
    public static final int shaderc_compilation_status_internal_error = 3;
    public static final int shaderc_compilation_status_null_result_object = 4;
    public static final int shaderc_compilation_status_invalid_assembly = 5;
    public static final int shaderc_compilation_status_validation_error = 6;
    public static final int shaderc_compilation_status_transformation_error = 7;
    public static final int shaderc_compilation_status_configuration_error = 8;
    public static final int shaderc_vertex_shader = 0;
    public static final int shaderc_fragment_shader = 1;
    public static final int shaderc_compute_shader = 2;
    public static final int shaderc_geometry_shader = 3;
    public static final int shaderc_tess_control_shader = 4;
    public static final int shaderc_tess_evaluation_shader = 5;
    public static final int shaderc_glsl_vertex_shader = 0;
    public static final int shaderc_glsl_fragment_shader = 1;
    public static final int shaderc_glsl_compute_shader = 2;
    public static final int shaderc_glsl_geometry_shader = 3;
    public static final int shaderc_glsl_tess_control_shader = 4;
    public static final int shaderc_glsl_tess_evaluation_shader = 5;
    public static final int shaderc_optimization_level_zero = 0;
    public static final int shaderc_optimization_level_size = 1;
    public static final int shaderc_optimization_level_performance = 2;
    public static final int shaderc_include_type_relative = 0;
    public static final int shaderc_include_type_standard = 1;

    private static final SharedLibrary LIBRARY = SharedLibrary.browser("shaderc");
    private static final AtomicLong HANDLES = new AtomicLong(1);
    private static final Map<Long, Options> OPTIONS = new ConcurrentHashMap<>();
    private static final Map<Long, ByteBuffer> RESULT_BYTES = new ConcurrentHashMap<>();
    private static final int MAX_INCLUDE_DEPTH = 64;
    private static final Pattern INCLUDE_OR_COMMENT = Pattern.compile(
        "^\\h*#\\h*include\\h*(?:<([^>\\r\\n]+)>|\"([^\"\\r\\n]+)\")|//[^\\r\\n]*|/\\*(?s:.*?)\\*/",
        Pattern.MULTILINE);

    private static final class Options {
        final Map<String, String> macros = new LinkedHashMap<>();
        ShadercIncludeResolveI resolver;
        ShadercIncludeResultReleaseI releaser;
        long userData;
    }

    public static SharedLibrary getLibrary() { return LIBRARY; }
    public static long shaderc_compiler_initialize() { return HANDLES.getAndIncrement(); }
    public static void shaderc_compiler_release(long compiler) {}
    public static long shaderc_compile_options_initialize() {
        long handle = HANDLES.getAndIncrement();
        OPTIONS.put(handle, new Options());
        return handle;
    }
    public static void shaderc_compile_options_release(long options) { OPTIONS.remove(options); }
    public static void shaderc_compile_options_add_macro_definition(long opts, CharSequence name, CharSequence value) {
        OPTIONS.get(opts).macros.put(name.toString(), value == null ? null : value.toString());
    }
    public static void shaderc_compile_options_set_auto_bind_uniforms(long opts, boolean enabled) {}
    public static void shaderc_compile_options_set_generate_debug_info(long opts) {}
    public static void shaderc_compile_options_set_optimization_level(long opts, int level) {}
    public static void shaderc_compile_options_set_preserve_bindings(long opts, boolean enabled) {}
    public static void shaderc_compile_options_set_target_env(long opts, int target, int version) {}
    public static void shaderc_compile_options_set_include_callbacks(long opts, ShadercIncludeResolveI resolver,
                                                                     ShadercIncludeResultReleaseI release,
                                                                     long userData) {
        Options options = OPTIONS.get(opts);
        options.resolver = resolver;
        options.releaser = release;
        options.userData = userData;
    }

    public static long shaderc_compile_into_spv(long compiler, ByteBuffer source, int stage, ByteBuffer filename,
                                                ByteBuffer entryPoint, long opts) {
        Options options = opts == 0 ? new Options() : OPTIONS.get(opts);
        String name = cstring(filename);
        String expanded = expandIncludes(MemoryUtil.memUTF8(source), name, options, 0);
        StringJoiner macros = new StringJoiner("\0");
        options.macros.forEach((key, value) -> macros.add(value == null ? key : key + "=" + value));
        return ShadercBridge.compileToIr(expanded, stage, name, cstring(entryPoint), macros.toString());
    }

    private static String cstring(ByteBuffer bytes) {
        String text = MemoryUtil.memUTF8(bytes);
        int end = text.indexOf('\0');
        return end < 0 ? text : text.substring(0, end);
    }

    private static String expandIncludes(String source, String name, Options options, int depth) {
        Matcher matches = INCLUDE_OR_COMMENT.matcher(source);
        StringBuilder expanded = new StringBuilder(source.length());
        int from = 0;
        while (matches.find()) {
            boolean relative = matches.group(1) == null;
            String request = matches.group(relative ? 2 : 1);
            if (request == null) continue;
            expanded.append(source, from, matches.start());
            expanded.append(resolveInclude(request, name, relative, options, depth + 1)).append('\n');
            from = matches.end();
        }
        return expanded.append(source, from, source.length()).toString();
    }

    private static String resolveInclude(String request, String requestingSource, boolean relative,
                                         Options options, int depth) {
        if (options.resolver == null) return includeError(requestingSource, request, "no resolver");
        if (depth > MAX_INCLUDE_DEPTH) return includeError(requestingSource, request, "nesting limit reached");
        String sourceName;
        String content;
        try (MemoryStack stack = MemoryStack.stackPush()) {
            long requested = MemoryUtil.memAddress(stack.UTF8(request));
            long requesting = MemoryUtil.memAddress(stack.UTF8(requestingSource));
            int type = relative ? shaderc_include_type_relative : shaderc_include_type_standard;
            long address = options.resolver.invoke(options.userData, requested, type, requesting, depth);
            if (address == 0) return includeError(requestingSource, request, "could not resolve include");
            try {
                ShadercIncludeResult result = ShadercIncludeResult.create(address);
                sourceName = result.sourceName();
                content = result.sourceContent();
            } finally {
                if (options.releaser != null) options.releaser.invoke(options.userData, address);
            }
        }
        if (sourceName.isEmpty()) return includeError(requestingSource, request, content);
        return expandIncludes(content, sourceName, options, depth);
    }

    private static String includeError(String file, String request, String message) {
        // Let GLSL preprocessing handle the error only if the include's conditional branch is active.
        return "#error " + file + ": " + request + ": " + message.replace('\n', ' ').replace('\r', ' ');
    }

    public static int shaderc_result_get_compilation_status(long result) {
        return ShadercBridge.getStatus(result);
    }
    public static String shaderc_result_get_error_message(long result) {
        return ShadercBridge.getErrorMessage(result);
    }
    public static ByteBuffer shaderc_result_get_bytes(long result) {
        if (result <= 0) return null;
        ByteBuffer data = RESULT_BYTES.computeIfAbsent(result, handle -> {
            byte[] ir = ShadercBridge.getIrBytes(handle);
            if (ir == null) return null;
            int size = Math.addExact(ir.length, 3) & -Integer.BYTES;
            ByteBuffer bytes = MemoryUtil.memAlloc(size).put(ir);
            while (bytes.hasRemaining()) bytes.put((byte) ' ');
            return bytes.flip();
        });
        return data == null ? null : data.duplicate().order(data.order());
    }
    public static void shaderc_result_release(long result) {
        if (result > 0) {
            MemoryUtil.memFree(RESULT_BYTES.remove(result));
            ShadercBridge.releaseResult(result);
        }
    }
}
