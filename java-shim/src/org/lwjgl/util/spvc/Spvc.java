package org.lwjgl.util.spvc;

import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.HashMap;
import java.util.concurrent.ConcurrentHashMap;
import org.lwjgl.PointerBuffer;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.SharedLibrary;

public final class Spvc {
    private Spvc() {}

    public static final int SPVC_COMPILER_OPTION_GLSL_BIT = 33554432;
    public static final int SPVC_SUCCESS = 0;
    public static final int SPVC_ERROR_INVALID_SPIRV = -1;
    public static final int SPVC_ERROR_UNSUPPORTED_SPIRV = -2;
    public static final int SPVC_ERROR_OUT_OF_MEMORY = -3;
    public static final int SPVC_ERROR_INVALID_ARGUMENT = -4;
    public static final int SPVC_CAPTURE_MODE_COPY = 0;
    public static final int SPVC_CAPTURE_MODE_TAKE_OWNERSHIP = 1;
    public static final int SPVC_BACKEND_NONE = 0;
    public static final int SPVC_BACKEND_GLSL = 1;
    public static final int SPVC_BACKEND_HLSL = 2;
    public static final int SPVC_BACKEND_MSL = 3;
    public static final int SPVC_BACKEND_CPP = 4;
    public static final int SPVC_BACKEND_JSON = 5;
    public static final int SPVC_RESOURCE_TYPE_UNKNOWN = 0;
    public static final int SPVC_RESOURCE_TYPE_UNIFORM_BUFFER = 1;
    public static final int SPVC_RESOURCE_TYPE_STORAGE_BUFFER = 2;
    public static final int SPVC_RESOURCE_TYPE_STAGE_INPUT = 3;
    public static final int SPVC_RESOURCE_TYPE_STAGE_OUTPUT = 4;
    public static final int SPVC_RESOURCE_TYPE_SUBPASS_INPUT = 5;
    public static final int SPVC_RESOURCE_TYPE_STORAGE_IMAGE = 6;
    public static final int SPVC_RESOURCE_TYPE_SAMPLED_IMAGE = 7;
    public static final int SPVC_RESOURCE_TYPE_ATOMIC_COUNTER = 8;
    public static final int SPVC_RESOURCE_TYPE_PUSH_CONSTANT = 9;
    public static final int SPVC_RESOURCE_TYPE_SEPARATE_IMAGE = 10;
    public static final int SPVC_RESOURCE_TYPE_SEPARATE_SAMPLERS = 11;
    public static final int SPVC_RESOURCE_TYPE_ACCELERATION_STRUCTURE = 12;
    public static final int SPVC_RESOURCE_TYPE_RAY_QUERY = 13;
    public static final int SPVC_RESOURCE_TYPE_SHADER_RECORD_BUFFER = 14;
    public static final int SPVC_RESOURCE_TYPE_GL_PLAIN_UNIFORM = 15;
    public static final int SPVC_RESOURCE_TYPE_TENSOR = 16;
    public static final int SPVC_BASETYPE_UNKNOWN = 0;
    public static final int SPVC_BASETYPE_VOID = 1;
    public static final int SPVC_BASETYPE_BOOLEAN = 2;
    public static final int SPVC_BASETYPE_INT8 = 3;
    public static final int SPVC_BASETYPE_UINT8 = 4;
    public static final int SPVC_BASETYPE_INT16 = 5;
    public static final int SPVC_BASETYPE_UINT16 = 6;
    public static final int SPVC_BASETYPE_INT32 = 7;
    public static final int SPVC_BASETYPE_UINT32 = 8;
    public static final int SPVC_BASETYPE_INT64 = 9;
    public static final int SPVC_BASETYPE_UINT64 = 10;
    public static final int SPVC_BASETYPE_ATOMIC_COUNTER = 11;
    public static final int SPVC_BASETYPE_FP16 = 12;
    public static final int SPVC_BASETYPE_FP32 = 13;
    public static final int SPVC_BASETYPE_FP64 = 14;
    public static final int SPVC_BASETYPE_STRUCT = 15;
    public static final int SPVC_BASETYPE_IMAGE = 16;
    public static final int SPVC_BASETYPE_SAMPLED_IMAGE = 17;
    public static final int SPVC_BASETYPE_SAMPLER = 18;
    public static final int SPVC_BASETYPE_ACCELERATION_STRUCTURE = 19;
    public static final int SPVC_COMPILER_OPTION_FIXUP_DEPTH_CONVENTION = 16777219;
    public static final int SPVC_COMPILER_OPTION_FLIP_VERTEX_Y = 16777220;
    public static final int SPVC_COMPILER_OPTION_GLSL_SUPPORT_NONZERO_BASE_INSTANCE = 33554437;
    public static final int SPVC_COMPILER_OPTION_GLSL_SEPARATE_SHADER_OBJECTS = 33554438;
    public static final int SPVC_COMPILER_OPTION_GLSL_ENABLE_420PACK_EXTENSION = 33554439;
    public static final int SPVC_COMPILER_OPTION_GLSL_VERSION = 33554440;
    public static final int SPVC_COMPILER_OPTION_GLSL_ES = 33554441;
    public static final int SPVC_COMPILER_OPTION_GLSL_VULKAN_SEMANTICS = 33554442;
    public static final int SPVC_COMPILER_OPTION_GLSL_ES_DEFAULT_FLOAT_PRECISION_HIGHP = 33554443;
    public static final int SPVC_COMPILER_OPTION_GLSL_ES_DEFAULT_INT_PRECISION_HIGHP = 33554444;
    public static final int SPVC_COMPILER_OPTION_GLSL_EMIT_PUSH_CONSTANT_AS_UNIFORM_BUFFER = 33554465;
    public static final int SPVC_COMPILER_OPTION_GLSL_EMIT_UNIFORM_BUFFER_AS_PLAIN_UNIFORMS = 33554467;
    public static final int SPVC_COMPILER_OPTION_ENABLE_STORAGE_IMAGE_QUALIFIER_DEDUCTION = 16777268;
    public static final int SPVC_COMPILER_OPTION_GLSL_FORCE_FLATTENED_IO_BLOCKS = 33554498;
    public static final int SPVC_COMPILER_OPTION_GLSL_OVR_MULTIVIEW_VIEW_COUNT = 33554509;
    public static final int SPVC_COMPILER_OPTION_GLSL_ENABLE_ROW_MAJOR_LOAD_WORKAROUND = 33554515;

    private static final SharedLibrary LIBRARY = SharedLibrary.browser("spirv-cross");
    private static final Map<Long, Context> CONTEXTS = new ConcurrentHashMap<>();
    private static final Map<Long, Context> COMPILERS = new ConcurrentHashMap<>();

    private static final class Context {
        final List<Long> allocations = new ArrayList<>();
        final Map<ResourceList, Long> resourceLists = new HashMap<>();
        final List<Long> compilers = new ArrayList<>();

        synchronized long alloc(int bytes) {
            long addr = MemoryArena.calloc(bytes);
            allocations.add(addr);
            return addr;
        }
        synchronized long string(String value) {
            ByteBuffer encoded = MemoryUtil.memUTF8(value);
            long addr = MemoryUtil.memAddress(encoded);
            allocations.add(addr);
            return addr;
        }
    }

    private record ResourceList(long compiler, int type) {}

    public static SharedLibrary getLibrary() { return LIBRARY; }
    public static int spvc_context_create(PointerBuffer output) {
        long context = SpvcBridge.contextCreate();
        if (context == 0) return SPVC_ERROR_OUT_OF_MEMORY;
        CONTEXTS.put(context, new Context());
        output.put(output.position(), context);
        return SPVC_SUCCESS;
    }
    public static void spvc_context_destroy(long context) {
        if (context == 0) return;
        Context state = CONTEXTS.remove(context);
        if (state == null) return;
        try {
            SpvcBridge.contextDestroy(context);
        } finally {
            synchronized (state) {
                state.compilers.forEach(COMPILERS::remove);
                state.allocations.forEach(MemoryArena::free);
            }
        }
    }
    public static int spvc_context_parse_spirv(long context, IntBuffer words, long wordCount, PointerBuffer output) {
        Context state = CONTEXTS.get(context);
        if (state == null || wordCount < 2 || wordCount > words.remaining()) return SPVC_ERROR_INVALID_ARGUMENT;
        int count = Math.toIntExact(wordCount);
        int bytes = Math.multiplyExact(count, Integer.BYTES);
        IntBuffer source = words.duplicate().limit(words.position() + count);
        long ir = state.alloc(bytes);
        MemoryUtil.memIntBuffer(ir, count).put(source);
        long compiler = SpvcBridge.parseAndCreateCompiler(context, MemoryArena.slab(ir), MemoryArena.offset(ir), bytes);
        if (compiler == 0) {
            int error = SpvcBridge.getLastErrorCode(context);
            return error == 0 ? SPVC_ERROR_INVALID_SPIRV : error;
        }
        synchronized (state) {
            state.compilers.add(compiler);
            COMPILERS.put(compiler, state);
        }
        output.put(output.position(), compiler);
        return SPVC_SUCCESS;
    }
    public static int spvc_context_create_compiler(long context, int backend, long parsed, int capture,
                                                   PointerBuffer output) {
        Context state = CONTEXTS.get(context);
        if (state == null || state != COMPILERS.get(parsed)) return SPVC_ERROR_INVALID_ARGUMENT;
        if (backend != SPVC_BACKEND_NONE && backend != SPVC_BACKEND_GLSL) return SPVC_ERROR_UNSUPPORTED_SPIRV;
        output.put(output.position(), parsed);
        return SPVC_SUCCESS;
    }

    public static int spvc_compiler_create_shader_resources(long compiler, PointerBuffer output) {
        if (!COMPILERS.containsKey(compiler)) return SPVC_ERROR_INVALID_ARGUMENT;
        output.put(output.position(), compiler);
        return SPVC_SUCCESS;
    }

    public static int spvc_resources_get_resource_list_for_type(long compiler, int type,
                                                                 PointerBuffer resources, PointerBuffer count) {
        Context state = COMPILERS.get(compiler);
        if (state == null) return SPVC_ERROR_INVALID_ARGUMENT;
        int size = SpvcBridge.getResourceCount(compiler, type);
        long address = 0;
        if (size > 0) {
            synchronized (state) {
                address = state.resourceLists.computeIfAbsent(new ResourceList(compiler, type),
                    key -> buildResourceList(state, compiler, type, size));
            }
        }
        resources.put(resources.position(), address);
        count.put(count.position(), size);
        return SPVC_SUCCESS;
    }

    private static long buildResourceList(Context state, long compiler, int type, int size) {
        long start = state.alloc(Math.multiplyExact(size, SpvcReflectedResource.SIZEOF));
        for (int i = 0; i < size; i++) {
            String name = SpvcBridge.getResourceName(compiler, type, i);
            long resource = start + (long) i * SpvcReflectedResource.SIZEOF;
            SpvcReflectedResource.write(resource, SpvcBridge.getResourceId(compiler, type, i),
                SpvcBridge.getResourceBaseTypeId(compiler, type, i), SpvcBridge.getResourceTypeId(compiler, type, i),
                name == null ? 0 : state.string(name));
        }
        return start;
    }

    public static long spvc_compiler_get_type_handle(long compiler, int typeId) {
        return (compiler << 16) | (typeId & 0xFFFFL);
    }
    private static int typeId(long type) { return (int) (type & 0xFFFFL); }
    private static long compiler(long type) { return type >>> 16; }

    public static int spvc_type_get_basetype(long type) { return SpvcBridge.getTypeBaseType(compiler(type), typeId(type)); }
    public static int spvc_type_get_vector_size(long type) {
        return SpvcBridge.getTypeVectorSize(compiler(type), typeId(type));
    }
    public static int spvc_type_get_num_array_dimensions(long type) {
        return SpvcBridge.getTypeNumArrayDims(compiler(type), typeId(type));
    }
    public static int spvc_type_get_array_dimension(long type, int index) {
        return SpvcBridge.getTypeArrayDim(compiler(type), typeId(type), index);
    }
    public static int spvc_type_get_image_dimension(long type) {
        return SpvcBridge.getTypeImageDim(compiler(type), typeId(type));
    }

    public static int spvc_compiler_get_decoration(long compiler, int id, int decoration) {
        return SpvcBridge.getDecoration(compiler, id, decoration);
    }
    public static boolean spvc_compiler_get_binary_offset_for_decoration(long compiler, int id, int decoration,
                                                                          IntBuffer offset) {
        int index = SpvcBridge.getBinaryOffsetForDecoration(compiler, id, decoration);
        if (index < 0) return false;
        offset.put(offset.position(), index);
        return true;
    }
    public static int spvc_compiler_get_declared_struct_size(long compiler, long type, PointerBuffer size) {
        int bytes = SpvcBridge.getDeclaredStructSize(compiler, typeId(type));
        if (bytes < 0) return SPVC_ERROR_INVALID_ARGUMENT;
        size.put(size.position(), bytes);
        return SPVC_SUCCESS;
    }
    public static String spvc_compiler_get_name(long compiler, int id) { return SpvcBridge.getName(compiler, id); }
    public static void spvc_compiler_set_name(long compiler, int id, CharSequence name) {
        SpvcBridge.setName(compiler, id, name.toString());
    }
    public static int spvc_compiler_create_compiler_options(long compiler, PointerBuffer output) {
        if (!COMPILERS.containsKey(compiler)) return SPVC_ERROR_INVALID_ARGUMENT;
        output.put(output.position(), compiler);
        return SPVC_SUCCESS;
    }
    public static int spvc_compiler_options_set_bool(long options, int option, boolean value) {
        SpvcBridge.optionsSetBool(options, option, value);
        return SPVC_SUCCESS;
    }
    public static int spvc_compiler_options_set_uint(long options, int option, int value) {
        SpvcBridge.optionsSetUint(options, option, value);
        return SPVC_SUCCESS;
    }
    public static int spvc_compiler_install_compiler_options(long compiler, long options) {
        return compiler == options ? SPVC_SUCCESS : SPVC_ERROR_INVALID_ARGUMENT;
    }
    public static int spvc_compiler_set_entry_point(long compiler, CharSequence entryPoint, int model) {
        SpvcBridge.setEntryPoint(compiler, entryPoint.toString(), model);
        return SPVC_SUCCESS;
    }
    public static int spvc_compiler_compile(long compiler, PointerBuffer output) {
        Context state = COMPILERS.get(compiler);
        if (state == null) return SPVC_ERROR_INVALID_ARGUMENT;
        String glsl = SpvcBridge.compileToGlsl(compiler);
        if (glsl == null) return SPVC_ERROR_UNSUPPORTED_SPIRV;
        output.put(output.position(), state.string(glsl));
        return SPVC_SUCCESS;
    }
}
