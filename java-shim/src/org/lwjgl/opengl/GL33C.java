package org.lwjgl.opengl;

import org.lwjgl.PointerBuffer;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.MemoryUtil;
import java.nio.ByteBuffer;
import java.util.Objects;

public final class GL33C {
    public static final int GL_NEVER = 512;
    public static final int GL_LESS = 513;
    public static final int GL_EQUAL = 514;
    public static final int GL_LEQUAL = 515;
    public static final int GL_GREATER = 516;
    public static final int GL_NOTEQUAL = 517;
    public static final int GL_GEQUAL = 518;
    public static final int GL_ALWAYS = 519;
    public static final int GL_DEPTH_BUFFER_BIT = 256;
    public static final int GL_STENCIL_BUFFER_BIT = 1024;
    public static final int GL_COLOR_BUFFER_BIT = 16384;
    public static final int GL_POINTS = 0;
    public static final int GL_LINES = 1;
    public static final int GL_LINE_LOOP = 2;
    public static final int GL_LINE_STRIP = 3;
    public static final int GL_TRIANGLES = 4;
    public static final int GL_TRIANGLE_STRIP = 5;
    public static final int GL_TRIANGLE_FAN = 6;
    public static final int GL_QUADS = 7;
    public static final int GL_ZERO = 0;
    public static final int GL_ONE = 1;
    public static final int GL_SRC_COLOR = 768;
    public static final int GL_ONE_MINUS_SRC_COLOR = 769;
    public static final int GL_SRC_ALPHA = 770;
    public static final int GL_ONE_MINUS_SRC_ALPHA = 771;
    public static final int GL_DST_ALPHA = 772;
    public static final int GL_ONE_MINUS_DST_ALPHA = 773;
    public static final int GL_DST_COLOR = 774;
    public static final int GL_ONE_MINUS_DST_COLOR = 775;
    public static final int GL_SRC_ALPHA_SATURATE = 776;
    public static final int GL_TRUE = 1;
    public static final int GL_FALSE = 0;
    public static final int GL_BYTE = 5120;
    public static final int GL_UNSIGNED_BYTE = 5121;
    public static final int GL_SHORT = 5122;
    public static final int GL_UNSIGNED_SHORT = 5123;
    public static final int GL_INT = 5124;
    public static final int GL_UNSIGNED_INT = 5125;
    public static final int GL_FLOAT = 5126;
    public static final int GL_DOUBLE = 5130;
    public static final int GL_NONE = 0;
    public static final int GL_FRONT_LEFT = 1024;
    public static final int GL_FRONT_RIGHT = 1025;
    public static final int GL_BACK_LEFT = 1026;
    public static final int GL_BACK_RIGHT = 1027;
    public static final int GL_FRONT = 1028;
    public static final int GL_BACK = 1029;
    public static final int GL_LEFT = 1030;
    public static final int GL_RIGHT = 1031;
    public static final int GL_FRONT_AND_BACK = 1032;
    public static final int GL_NO_ERROR = 0;
    public static final int GL_INVALID_ENUM = 1280;
    public static final int GL_INVALID_VALUE = 1281;
    public static final int GL_INVALID_OPERATION = 1282;
    public static final int GL_STACK_OVERFLOW = 1283;
    public static final int GL_STACK_UNDERFLOW = 1284;
    public static final int GL_OUT_OF_MEMORY = 1285;
    public static final int GL_CW = 2304;
    public static final int GL_CCW = 2305;
    public static final int GL_POINT_SIZE = 2833;
    public static final int GL_POINT_SIZE_RANGE = 2834;
    public static final int GL_POINT_SIZE_GRANULARITY = 2835;
    public static final int GL_LINE_SMOOTH = 2848;
    public static final int GL_LINE_WIDTH = 2849;
    public static final int GL_LINE_WIDTH_RANGE = 2850;
    public static final int GL_LINE_WIDTH_GRANULARITY = 2851;
    public static final int GL_POLYGON_MODE = 2880;
    public static final int GL_POLYGON_SMOOTH = 2881;
    public static final int GL_CULL_FACE = 2884;
    public static final int GL_CULL_FACE_MODE = 2885;
    public static final int GL_FRONT_FACE = 2886;
    public static final int GL_DEPTH_RANGE = 2928;
    public static final int GL_DEPTH_TEST = 2929;
    public static final int GL_DEPTH_WRITEMASK = 2930;
    public static final int GL_DEPTH_CLEAR_VALUE = 2931;
    public static final int GL_DEPTH_FUNC = 2932;
    public static final int GL_STENCIL_TEST = 2960;
    public static final int GL_STENCIL_CLEAR_VALUE = 2961;
    public static final int GL_STENCIL_FUNC = 2962;
    public static final int GL_STENCIL_VALUE_MASK = 2963;
    public static final int GL_STENCIL_FAIL = 2964;
    public static final int GL_STENCIL_PASS_DEPTH_FAIL = 2965;
    public static final int GL_STENCIL_PASS_DEPTH_PASS = 2966;
    public static final int GL_STENCIL_REF = 2967;
    public static final int GL_STENCIL_WRITEMASK = 2968;
    public static final int GL_VIEWPORT = 2978;
    public static final int GL_DITHER = 3024;
    public static final int GL_BLEND_DST = 3040;
    public static final int GL_BLEND_SRC = 3041;
    public static final int GL_BLEND = 3042;
    public static final int GL_LOGIC_OP_MODE = 3056;
    public static final int GL_COLOR_LOGIC_OP = 3058;
    public static final int GL_DRAW_BUFFER = 3073;
    public static final int GL_READ_BUFFER = 3074;
    public static final int GL_SCISSOR_BOX = 3088;
    public static final int GL_SCISSOR_TEST = 3089;
    public static final int GL_COLOR_CLEAR_VALUE = 3106;
    public static final int GL_COLOR_WRITEMASK = 3107;
    public static final int GL_DOUBLEBUFFER = 3122;
    public static final int GL_STEREO = 3123;
    public static final int GL_LINE_SMOOTH_HINT = 3154;
    public static final int GL_POLYGON_SMOOTH_HINT = 3155;
    public static final int GL_UNPACK_SWAP_BYTES = 3312;
    public static final int GL_UNPACK_LSB_FIRST = 3313;
    public static final int GL_UNPACK_ROW_LENGTH = 3314;
    public static final int GL_UNPACK_SKIP_ROWS = 3315;
    public static final int GL_UNPACK_SKIP_PIXELS = 3316;
    public static final int GL_UNPACK_ALIGNMENT = 3317;
    public static final int GL_PACK_SWAP_BYTES = 3328;
    public static final int GL_PACK_LSB_FIRST = 3329;
    public static final int GL_PACK_ROW_LENGTH = 3330;
    public static final int GL_PACK_SKIP_ROWS = 3331;
    public static final int GL_PACK_SKIP_PIXELS = 3332;
    public static final int GL_PACK_ALIGNMENT = 3333;
    public static final int GL_MAX_TEXTURE_SIZE = 3379;
    public static final int GL_MAX_VIEWPORT_DIMS = 3386;
    public static final int GL_SUBPIXEL_BITS = 3408;
    public static final int GL_TEXTURE_1D = 3552;
    public static final int GL_TEXTURE_2D = 3553;
    public static final int GL_TEXTURE_WIDTH = 4096;
    public static final int GL_TEXTURE_HEIGHT = 4097;
    public static final int GL_TEXTURE_INTERNAL_FORMAT = 4099;
    public static final int GL_TEXTURE_BORDER_COLOR = 4100;
    public static final int GL_DONT_CARE = 4352;
    public static final int GL_FASTEST = 4353;
    public static final int GL_NICEST = 4354;
    public static final int GL_CLEAR = 5376;
    public static final int GL_AND = 5377;
    public static final int GL_AND_REVERSE = 5378;
    public static final int GL_COPY = 5379;
    public static final int GL_AND_INVERTED = 5380;
    public static final int GL_NOOP = 5381;
    public static final int GL_XOR = 5382;
    public static final int GL_OR = 5383;
    public static final int GL_NOR = 5384;
    public static final int GL_EQUIV = 5385;
    public static final int GL_INVERT = 5386;
    public static final int GL_OR_REVERSE = 5387;
    public static final int GL_COPY_INVERTED = 5388;
    public static final int GL_OR_INVERTED = 5389;
    public static final int GL_NAND = 5390;
    public static final int GL_SET = 5391;
    public static final int GL_TEXTURE = 5890;
    public static final int GL_COLOR = 6144;
    public static final int GL_DEPTH = 6145;
    public static final int GL_STENCIL = 6146;
    public static final int GL_STENCIL_INDEX = 6401;
    public static final int GL_DEPTH_COMPONENT = 6402;
    public static final int GL_RED = 6403;
    public static final int GL_GREEN = 6404;
    public static final int GL_BLUE = 6405;
    public static final int GL_ALPHA = 6406;
    public static final int GL_RGB = 6407;
    public static final int GL_RGBA = 6408;
    public static final int GL_POINT = 6912;
    public static final int GL_LINE = 6913;
    public static final int GL_FILL = 6914;
    public static final int GL_KEEP = 7680;
    public static final int GL_REPLACE = 7681;
    public static final int GL_INCR = 7682;
    public static final int GL_DECR = 7683;
    public static final int GL_VENDOR = 7936;
    public static final int GL_RENDERER = 7937;
    public static final int GL_VERSION = 7938;
    public static final int GL_EXTENSIONS = 7939;
    public static final int GL_NEAREST = 9728;
    public static final int GL_LINEAR = 9729;
    public static final int GL_NEAREST_MIPMAP_NEAREST = 9984;
    public static final int GL_LINEAR_MIPMAP_NEAREST = 9985;
    public static final int GL_NEAREST_MIPMAP_LINEAR = 9986;
    public static final int GL_LINEAR_MIPMAP_LINEAR = 9987;
    public static final int GL_TEXTURE_MAG_FILTER = 10240;
    public static final int GL_TEXTURE_MIN_FILTER = 10241;
    public static final int GL_TEXTURE_WRAP_S = 10242;
    public static final int GL_TEXTURE_WRAP_T = 10243;
    public static final int GL_REPEAT = 10497;
    public static final int GL_POLYGON_OFFSET_FACTOR = 32824;
    public static final int GL_POLYGON_OFFSET_UNITS = 10752;
    public static final int GL_POLYGON_OFFSET_POINT = 10753;
    public static final int GL_POLYGON_OFFSET_LINE = 10754;
    public static final int GL_POLYGON_OFFSET_FILL = 32823;
    public static final int GL_R3_G3_B2 = 10768;
    public static final int GL_RGB4 = 32847;
    public static final int GL_RGB5 = 32848;
    public static final int GL_RGB8 = 32849;
    public static final int GL_RGB10 = 32850;
    public static final int GL_RGB12 = 32851;
    public static final int GL_RGB16 = 32852;
    public static final int GL_RGBA2 = 32853;
    public static final int GL_RGBA4 = 32854;
    public static final int GL_RGB5_A1 = 32855;
    public static final int GL_RGBA8 = 32856;
    public static final int GL_RGB10_A2 = 32857;
    public static final int GL_RGBA12 = 32858;
    public static final int GL_RGBA16 = 32859;
    public static final int GL_TEXTURE_RED_SIZE = 32860;
    public static final int GL_TEXTURE_GREEN_SIZE = 32861;
    public static final int GL_TEXTURE_BLUE_SIZE = 32862;
    public static final int GL_TEXTURE_ALPHA_SIZE = 32863;
    public static final int GL_PROXY_TEXTURE_1D = 32867;
    public static final int GL_PROXY_TEXTURE_2D = 32868;
    public static final int GL_TEXTURE_BINDING_1D = 32872;
    public static final int GL_TEXTURE_BINDING_2D = 32873;
    public static final int GL_VERTEX_ARRAY = 32884;
    public static final int GL_ALIASED_LINE_WIDTH_RANGE = 33902;
    public static final int GL_SMOOTH_POINT_SIZE_RANGE = 2834;
    public static final int GL_SMOOTH_POINT_SIZE_GRANULARITY = 2835;
    public static final int GL_SMOOTH_LINE_WIDTH_RANGE = 2850;
    public static final int GL_SMOOTH_LINE_WIDTH_GRANULARITY = 2851;
    public static final int GL_TEXTURE_BINDING_3D = 32874;
    public static final int GL_PACK_SKIP_IMAGES = 32875;
    public static final int GL_PACK_IMAGE_HEIGHT = 32876;
    public static final int GL_UNPACK_SKIP_IMAGES = 32877;
    public static final int GL_UNPACK_IMAGE_HEIGHT = 32878;
    public static final int GL_TEXTURE_3D = 32879;
    public static final int GL_PROXY_TEXTURE_3D = 32880;
    public static final int GL_TEXTURE_DEPTH = 32881;
    public static final int GL_TEXTURE_WRAP_R = 32882;
    public static final int GL_MAX_3D_TEXTURE_SIZE = 32883;
    public static final int GL_BGR = 32992;
    public static final int GL_BGRA = 32993;
    public static final int GL_UNSIGNED_BYTE_3_3_2 = 32818;
    public static final int GL_UNSIGNED_BYTE_2_3_3_REV = 33634;
    public static final int GL_UNSIGNED_SHORT_5_6_5 = 33635;
    public static final int GL_UNSIGNED_SHORT_5_6_5_REV = 33636;
    public static final int GL_UNSIGNED_SHORT_4_4_4_4 = 32819;
    public static final int GL_UNSIGNED_SHORT_4_4_4_4_REV = 33637;
    public static final int GL_UNSIGNED_SHORT_5_5_5_1 = 32820;
    public static final int GL_UNSIGNED_SHORT_1_5_5_5_REV = 33638;
    public static final int GL_UNSIGNED_INT_8_8_8_8 = 32821;
    public static final int GL_UNSIGNED_INT_8_8_8_8_REV = 33639;
    public static final int GL_UNSIGNED_INT_10_10_10_2 = 32822;
    public static final int GL_UNSIGNED_INT_2_10_10_10_REV = 33640;
    public static final int GL_CLAMP_TO_EDGE = 33071;
    public static final int GL_TEXTURE_MIN_LOD = 33082;
    public static final int GL_TEXTURE_MAX_LOD = 33083;
    public static final int GL_TEXTURE_BASE_LEVEL = 33084;
    public static final int GL_TEXTURE_MAX_LEVEL = 33085;
    public static final int GL_MAX_ELEMENTS_VERTICES = 33000;
    public static final int GL_MAX_ELEMENTS_INDICES = 33001;
    public static final int GL_COMPRESSED_RGB = 34029;
    public static final int GL_COMPRESSED_RGBA = 34030;
    public static final int GL_TEXTURE_COMPRESSION_HINT = 34031;
    public static final int GL_TEXTURE_COMPRESSED_IMAGE_SIZE = 34464;
    public static final int GL_TEXTURE_COMPRESSED = 34465;
    public static final int GL_NUM_COMPRESSED_TEXTURE_FORMATS = 34466;
    public static final int GL_COMPRESSED_TEXTURE_FORMATS = 34467;
    public static final int GL_TEXTURE_CUBE_MAP = 34067;
    public static final int GL_TEXTURE_BINDING_CUBE_MAP = 34068;
    public static final int GL_TEXTURE_CUBE_MAP_POSITIVE_X = 34069;
    public static final int GL_TEXTURE_CUBE_MAP_NEGATIVE_X = 34070;
    public static final int GL_TEXTURE_CUBE_MAP_POSITIVE_Y = 34071;
    public static final int GL_TEXTURE_CUBE_MAP_NEGATIVE_Y = 34072;
    public static final int GL_TEXTURE_CUBE_MAP_POSITIVE_Z = 34073;
    public static final int GL_TEXTURE_CUBE_MAP_NEGATIVE_Z = 34074;
    public static final int GL_PROXY_TEXTURE_CUBE_MAP = 34075;
    public static final int GL_MAX_CUBE_MAP_TEXTURE_SIZE = 34076;
    public static final int GL_MULTISAMPLE = 32925;
    public static final int GL_SAMPLE_ALPHA_TO_COVERAGE = 32926;
    public static final int GL_SAMPLE_ALPHA_TO_ONE = 32927;
    public static final int GL_SAMPLE_COVERAGE = 32928;
    public static final int GL_SAMPLE_BUFFERS = 32936;
    public static final int GL_SAMPLES = 32937;
    public static final int GL_SAMPLE_COVERAGE_VALUE = 32938;
    public static final int GL_SAMPLE_COVERAGE_INVERT = 32939;
    public static final int GL_TEXTURE0 = 33984;
    public static final int GL_TEXTURE1 = 33985;
    public static final int GL_TEXTURE2 = 33986;
    public static final int GL_TEXTURE3 = 33987;
    public static final int GL_TEXTURE4 = 33988;
    public static final int GL_TEXTURE5 = 33989;
    public static final int GL_TEXTURE6 = 33990;
    public static final int GL_TEXTURE7 = 33991;
    public static final int GL_TEXTURE8 = 33992;
    public static final int GL_TEXTURE9 = 33993;
    public static final int GL_TEXTURE10 = 33994;
    public static final int GL_TEXTURE11 = 33995;
    public static final int GL_TEXTURE12 = 33996;
    public static final int GL_TEXTURE13 = 33997;
    public static final int GL_TEXTURE14 = 33998;
    public static final int GL_TEXTURE15 = 33999;
    public static final int GL_TEXTURE16 = 34000;
    public static final int GL_TEXTURE17 = 34001;
    public static final int GL_TEXTURE18 = 34002;
    public static final int GL_TEXTURE19 = 34003;
    public static final int GL_TEXTURE20 = 34004;
    public static final int GL_TEXTURE21 = 34005;
    public static final int GL_TEXTURE22 = 34006;
    public static final int GL_TEXTURE23 = 34007;
    public static final int GL_TEXTURE24 = 34008;
    public static final int GL_TEXTURE25 = 34009;
    public static final int GL_TEXTURE26 = 34010;
    public static final int GL_TEXTURE27 = 34011;
    public static final int GL_TEXTURE28 = 34012;
    public static final int GL_TEXTURE29 = 34013;
    public static final int GL_TEXTURE30 = 34014;
    public static final int GL_TEXTURE31 = 34015;
    public static final int GL_ACTIVE_TEXTURE = 34016;
    public static final int GL_CLAMP_TO_BORDER = 33069;
    public static final int GL_CONSTANT_COLOR = 32769;
    public static final int GL_ONE_MINUS_CONSTANT_COLOR = 32770;
    public static final int GL_CONSTANT_ALPHA = 32771;
    public static final int GL_ONE_MINUS_CONSTANT_ALPHA = 32772;
    public static final int GL_BLEND_COLOR = 32773;
    public static final int GL_FUNC_ADD = 32774;
    public static final int GL_MIN = 32775;
    public static final int GL_MAX = 32776;
    public static final int GL_BLEND_EQUATION = 32777;
    public static final int GL_FUNC_SUBTRACT = 32778;
    public static final int GL_FUNC_REVERSE_SUBTRACT = 32779;
    public static final int GL_DEPTH_COMPONENT16 = 33189;
    public static final int GL_DEPTH_COMPONENT24 = 33190;
    public static final int GL_DEPTH_COMPONENT32 = 33191;
    public static final int GL_TEXTURE_DEPTH_SIZE = 34890;
    public static final int GL_TEXTURE_COMPARE_MODE = 34892;
    public static final int GL_TEXTURE_COMPARE_FUNC = 34893;
    public static final int GL_POINT_FADE_THRESHOLD_SIZE = 33064;
    public static final int GL_BLEND_DST_RGB = 32968;
    public static final int GL_BLEND_SRC_RGB = 32969;
    public static final int GL_BLEND_DST_ALPHA = 32970;
    public static final int GL_BLEND_SRC_ALPHA = 32971;
    public static final int GL_INCR_WRAP = 34055;
    public static final int GL_DECR_WRAP = 34056;
    public static final int GL_TEXTURE_LOD_BIAS = 34049;
    public static final int GL_MAX_TEXTURE_LOD_BIAS = 34045;
    public static final int GL_MIRRORED_REPEAT = 33648;
    public static final int GL_SRC1_ALPHA = 34185;
    public static final int GL_ARRAY_BUFFER = 34962;
    public static final int GL_ELEMENT_ARRAY_BUFFER = 34963;
    public static final int GL_ARRAY_BUFFER_BINDING = 34964;
    public static final int GL_ELEMENT_ARRAY_BUFFER_BINDING = 34965;
    public static final int GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING = 34975;
    public static final int GL_STREAM_DRAW = 35040;
    public static final int GL_STREAM_READ = 35041;
    public static final int GL_STREAM_COPY = 35042;
    public static final int GL_STATIC_DRAW = 35044;
    public static final int GL_STATIC_READ = 35045;
    public static final int GL_STATIC_COPY = 35046;
    public static final int GL_DYNAMIC_DRAW = 35048;
    public static final int GL_DYNAMIC_READ = 35049;
    public static final int GL_DYNAMIC_COPY = 35050;
    public static final int GL_READ_ONLY = 35000;
    public static final int GL_WRITE_ONLY = 35001;
    public static final int GL_READ_WRITE = 35002;
    public static final int GL_BUFFER_SIZE = 34660;
    public static final int GL_BUFFER_USAGE = 34661;
    public static final int GL_BUFFER_ACCESS = 35003;
    public static final int GL_BUFFER_MAPPED = 35004;
    public static final int GL_BUFFER_MAP_POINTER = 35005;
    public static final int GL_SAMPLES_PASSED = 35092;
    public static final int GL_QUERY_COUNTER_BITS = 34916;
    public static final int GL_CURRENT_QUERY = 34917;
    public static final int GL_QUERY_RESULT = 34918;
    public static final int GL_QUERY_RESULT_AVAILABLE = 34919;
    public static final int GL_SHADING_LANGUAGE_VERSION = 35724;
    public static final int GL_CURRENT_PROGRAM = 35725;
    public static final int GL_SHADER_TYPE = 35663;
    public static final int GL_DELETE_STATUS = 35712;
    public static final int GL_COMPILE_STATUS = 35713;
    public static final int GL_LINK_STATUS = 35714;
    public static final int GL_VALIDATE_STATUS = 35715;
    public static final int GL_INFO_LOG_LENGTH = 35716;
    public static final int GL_ATTACHED_SHADERS = 35717;
    public static final int GL_ACTIVE_UNIFORMS = 35718;
    public static final int GL_ACTIVE_UNIFORM_MAX_LENGTH = 35719;
    public static final int GL_ACTIVE_ATTRIBUTES = 35721;
    public static final int GL_ACTIVE_ATTRIBUTE_MAX_LENGTH = 35722;
    public static final int GL_SHADER_SOURCE_LENGTH = 35720;
    public static final int GL_FLOAT_VEC2 = 35664;
    public static final int GL_FLOAT_VEC3 = 35665;
    public static final int GL_FLOAT_VEC4 = 35666;
    public static final int GL_INT_VEC2 = 35667;
    public static final int GL_INT_VEC3 = 35668;
    public static final int GL_INT_VEC4 = 35669;
    public static final int GL_BOOL = 35670;
    public static final int GL_BOOL_VEC2 = 35671;
    public static final int GL_BOOL_VEC3 = 35672;
    public static final int GL_BOOL_VEC4 = 35673;
    public static final int GL_FLOAT_MAT2 = 35674;
    public static final int GL_FLOAT_MAT3 = 35675;
    public static final int GL_FLOAT_MAT4 = 35676;
    public static final int GL_SAMPLER_1D = 35677;
    public static final int GL_SAMPLER_2D = 35678;
    public static final int GL_SAMPLER_3D = 35679;
    public static final int GL_SAMPLER_CUBE = 35680;
    public static final int GL_SAMPLER_1D_SHADOW = 35681;
    public static final int GL_SAMPLER_2D_SHADOW = 35682;
    public static final int GL_VERTEX_SHADER = 35633;
    public static final int GL_MAX_VERTEX_UNIFORM_COMPONENTS = 35658;
    public static final int GL_MAX_VARYING_FLOATS = 35659;
    public static final int GL_MAX_VERTEX_ATTRIBS = 34921;
    public static final int GL_MAX_TEXTURE_IMAGE_UNITS = 34930;
    public static final int GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS = 35660;
    public static final int GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS = 35661;
    public static final int GL_VERTEX_PROGRAM_POINT_SIZE = 34370;
    public static final int GL_VERTEX_ATTRIB_ARRAY_ENABLED = 34338;
    public static final int GL_VERTEX_ATTRIB_ARRAY_SIZE = 34339;
    public static final int GL_VERTEX_ATTRIB_ARRAY_STRIDE = 34340;
    public static final int GL_VERTEX_ATTRIB_ARRAY_TYPE = 34341;
    public static final int GL_VERTEX_ATTRIB_ARRAY_NORMALIZED = 34922;
    public static final int GL_CURRENT_VERTEX_ATTRIB = 34342;
    public static final int GL_VERTEX_ATTRIB_ARRAY_POINTER = 34373;
    public static final int GL_FRAGMENT_SHADER = 35632;
    public static final int GL_MAX_FRAGMENT_UNIFORM_COMPONENTS = 35657;
    public static final int GL_FRAGMENT_SHADER_DERIVATIVE_HINT = 35723;
    public static final int GL_MAX_DRAW_BUFFERS = 34852;
    public static final int GL_DRAW_BUFFER0 = 34853;
    public static final int GL_DRAW_BUFFER1 = 34854;
    public static final int GL_DRAW_BUFFER2 = 34855;
    public static final int GL_DRAW_BUFFER3 = 34856;
    public static final int GL_DRAW_BUFFER4 = 34857;
    public static final int GL_DRAW_BUFFER5 = 34858;
    public static final int GL_DRAW_BUFFER6 = 34859;
    public static final int GL_DRAW_BUFFER7 = 34860;
    public static final int GL_DRAW_BUFFER8 = 34861;
    public static final int GL_DRAW_BUFFER9 = 34862;
    public static final int GL_DRAW_BUFFER10 = 34863;
    public static final int GL_DRAW_BUFFER11 = 34864;
    public static final int GL_DRAW_BUFFER12 = 34865;
    public static final int GL_DRAW_BUFFER13 = 34866;
    public static final int GL_DRAW_BUFFER14 = 34867;
    public static final int GL_DRAW_BUFFER15 = 34868;
    public static final int GL_POINT_SPRITE_COORD_ORIGIN = 36000;
    public static final int GL_LOWER_LEFT = 36001;
    public static final int GL_UPPER_LEFT = 36002;
    public static final int GL_BLEND_EQUATION_RGB = 32777;
    public static final int GL_BLEND_EQUATION_ALPHA = 34877;
    public static final int GL_STENCIL_BACK_FUNC = 34816;
    public static final int GL_STENCIL_BACK_FAIL = 34817;
    public static final int GL_STENCIL_BACK_PASS_DEPTH_FAIL = 34818;
    public static final int GL_STENCIL_BACK_PASS_DEPTH_PASS = 34819;
    public static final int GL_STENCIL_BACK_REF = 36003;
    public static final int GL_STENCIL_BACK_VALUE_MASK = 36004;
    public static final int GL_STENCIL_BACK_WRITEMASK = 36005;
    public static final int GL_FLOAT_MAT2x3 = 35685;
    public static final int GL_FLOAT_MAT2x4 = 35686;
    public static final int GL_FLOAT_MAT3x2 = 35687;
    public static final int GL_FLOAT_MAT3x4 = 35688;
    public static final int GL_FLOAT_MAT4x2 = 35689;
    public static final int GL_FLOAT_MAT4x3 = 35690;
    public static final int GL_PIXEL_PACK_BUFFER = 35051;
    public static final int GL_PIXEL_UNPACK_BUFFER = 35052;
    public static final int GL_PIXEL_PACK_BUFFER_BINDING = 35053;
    public static final int GL_PIXEL_UNPACK_BUFFER_BINDING = 35055;
    public static final int GL_SRGB = 35904;
    public static final int GL_SRGB8 = 35905;
    public static final int GL_SRGB_ALPHA = 35906;
    public static final int GL_SRGB8_ALPHA8 = 35907;
    public static final int GL_COMPRESSED_SRGB = 35912;
    public static final int GL_COMPRESSED_SRGB_ALPHA = 35913;
    public static final int GL_MAJOR_VERSION = 33307;
    public static final int GL_MINOR_VERSION = 33308;
    public static final int GL_NUM_EXTENSIONS = 33309;
    public static final int GL_CONTEXT_FLAGS = 33310;
    public static final int GL_CONTEXT_FLAG_FORWARD_COMPATIBLE_BIT = 1;
    public static final int GL_COMPARE_REF_TO_TEXTURE = 34894;
    public static final int GL_CLIP_DISTANCE0 = 12288;
    public static final int GL_CLIP_DISTANCE1 = 12289;
    public static final int GL_CLIP_DISTANCE2 = 12290;
    public static final int GL_CLIP_DISTANCE3 = 12291;
    public static final int GL_CLIP_DISTANCE4 = 12292;
    public static final int GL_CLIP_DISTANCE5 = 12293;
    public static final int GL_CLIP_DISTANCE6 = 12294;
    public static final int GL_CLIP_DISTANCE7 = 12295;
    public static final int GL_MAX_CLIP_DISTANCES = 3378;
    public static final int GL_MAX_VARYING_COMPONENTS = 35659;
    public static final int GL_VERTEX_ATTRIB_ARRAY_INTEGER = 35069;
    public static final int GL_SAMPLER_1D_ARRAY = 36288;
    public static final int GL_SAMPLER_2D_ARRAY = 36289;
    public static final int GL_SAMPLER_1D_ARRAY_SHADOW = 36291;
    public static final int GL_SAMPLER_2D_ARRAY_SHADOW = 36292;
    public static final int GL_SAMPLER_CUBE_SHADOW = 36293;
    public static final int GL_UNSIGNED_INT_VEC2 = 36294;
    public static final int GL_UNSIGNED_INT_VEC3 = 36295;
    public static final int GL_UNSIGNED_INT_VEC4 = 36296;
    public static final int GL_INT_SAMPLER_1D = 36297;
    public static final int GL_INT_SAMPLER_2D = 36298;
    public static final int GL_INT_SAMPLER_3D = 36299;
    public static final int GL_INT_SAMPLER_CUBE = 36300;
    public static final int GL_INT_SAMPLER_1D_ARRAY = 36302;
    public static final int GL_INT_SAMPLER_2D_ARRAY = 36303;
    public static final int GL_UNSIGNED_INT_SAMPLER_1D = 36305;
    public static final int GL_UNSIGNED_INT_SAMPLER_2D = 36306;
    public static final int GL_UNSIGNED_INT_SAMPLER_3D = 36307;
    public static final int GL_UNSIGNED_INT_SAMPLER_CUBE = 36308;
    public static final int GL_UNSIGNED_INT_SAMPLER_1D_ARRAY = 36310;
    public static final int GL_UNSIGNED_INT_SAMPLER_2D_ARRAY = 36311;
    public static final int GL_MIN_PROGRAM_TEXEL_OFFSET = 35076;
    public static final int GL_MAX_PROGRAM_TEXEL_OFFSET = 35077;
    public static final int GL_QUERY_WAIT = 36371;
    public static final int GL_QUERY_NO_WAIT = 36372;
    public static final int GL_QUERY_BY_REGION_WAIT = 36373;
    public static final int GL_QUERY_BY_REGION_NO_WAIT = 36374;
    public static final int GL_MAP_READ_BIT = 1;
    public static final int GL_MAP_WRITE_BIT = 2;
    public static final int GL_MAP_INVALIDATE_RANGE_BIT = 4;
    public static final int GL_MAP_INVALIDATE_BUFFER_BIT = 8;
    public static final int GL_MAP_FLUSH_EXPLICIT_BIT = 16;
    public static final int GL_MAP_UNSYNCHRONIZED_BIT = 32;
    public static final int GL_BUFFER_ACCESS_FLAGS = 37151;
    public static final int GL_BUFFER_MAP_LENGTH = 37152;
    public static final int GL_BUFFER_MAP_OFFSET = 37153;
    public static final int GL_CLAMP_READ_COLOR = 35100;
    public static final int GL_FIXED_ONLY = 35101;
    public static final int GL_DEPTH_COMPONENT32F = 36012;
    public static final int GL_DEPTH32F_STENCIL8 = 36013;
    public static final int GL_FLOAT_32_UNSIGNED_INT_24_8_REV = 36269;
    public static final int GL_TEXTURE_RED_TYPE = 35856;
    public static final int GL_TEXTURE_GREEN_TYPE = 35857;
    public static final int GL_TEXTURE_BLUE_TYPE = 35858;
    public static final int GL_TEXTURE_ALPHA_TYPE = 35859;
    public static final int GL_TEXTURE_DEPTH_TYPE = 35862;
    public static final int GL_UNSIGNED_NORMALIZED = 35863;
    public static final int GL_RGBA32F = 34836;
    public static final int GL_RGB32F = 34837;
    public static final int GL_RGBA16F = 34842;
    public static final int GL_RGB16F = 34843;
    public static final int GL_R11F_G11F_B10F = 35898;
    public static final int GL_UNSIGNED_INT_10F_11F_11F_REV = 35899;
    public static final int GL_RGB9_E5 = 35901;
    public static final int GL_UNSIGNED_INT_5_9_9_9_REV = 35902;
    public static final int GL_TEXTURE_SHARED_SIZE = 35903;
    public static final int GL_FRAMEBUFFER = 36160;
    public static final int GL_READ_FRAMEBUFFER = 36008;
    public static final int GL_DRAW_FRAMEBUFFER = 36009;
    public static final int GL_RENDERBUFFER = 36161;
    public static final int GL_STENCIL_INDEX1 = 36166;
    public static final int GL_STENCIL_INDEX4 = 36167;
    public static final int GL_STENCIL_INDEX8 = 36168;
    public static final int GL_STENCIL_INDEX16 = 36169;
    public static final int GL_RENDERBUFFER_WIDTH = 36162;
    public static final int GL_RENDERBUFFER_HEIGHT = 36163;
    public static final int GL_RENDERBUFFER_INTERNAL_FORMAT = 36164;
    public static final int GL_RENDERBUFFER_RED_SIZE = 36176;
    public static final int GL_RENDERBUFFER_GREEN_SIZE = 36177;
    public static final int GL_RENDERBUFFER_BLUE_SIZE = 36178;
    public static final int GL_RENDERBUFFER_ALPHA_SIZE = 36179;
    public static final int GL_RENDERBUFFER_DEPTH_SIZE = 36180;
    public static final int GL_RENDERBUFFER_STENCIL_SIZE = 36181;
    public static final int GL_RENDERBUFFER_SAMPLES = 36011;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE = 36048;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_OBJECT_NAME = 36049;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL = 36050;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE = 36051;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_TEXTURE_LAYER = 36052;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_COLOR_ENCODING = 33296;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_COMPONENT_TYPE = 33297;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_RED_SIZE = 33298;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_GREEN_SIZE = 33299;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_BLUE_SIZE = 33300;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_ALPHA_SIZE = 33301;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_DEPTH_SIZE = 33302;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_STENCIL_SIZE = 33303;
    public static final int GL_FRAMEBUFFER_DEFAULT = 33304;
    public static final int GL_COLOR_ATTACHMENT0 = 36064;
    public static final int GL_COLOR_ATTACHMENT1 = 36065;
    public static final int GL_COLOR_ATTACHMENT2 = 36066;
    public static final int GL_COLOR_ATTACHMENT3 = 36067;
    public static final int GL_COLOR_ATTACHMENT4 = 36068;
    public static final int GL_COLOR_ATTACHMENT5 = 36069;
    public static final int GL_COLOR_ATTACHMENT6 = 36070;
    public static final int GL_COLOR_ATTACHMENT7 = 36071;
    public static final int GL_COLOR_ATTACHMENT8 = 36072;
    public static final int GL_COLOR_ATTACHMENT9 = 36073;
    public static final int GL_COLOR_ATTACHMENT10 = 36074;
    public static final int GL_COLOR_ATTACHMENT11 = 36075;
    public static final int GL_COLOR_ATTACHMENT12 = 36076;
    public static final int GL_COLOR_ATTACHMENT13 = 36077;
    public static final int GL_COLOR_ATTACHMENT14 = 36078;
    public static final int GL_COLOR_ATTACHMENT15 = 36079;
    public static final int GL_COLOR_ATTACHMENT16 = 36080;
    public static final int GL_COLOR_ATTACHMENT17 = 36081;
    public static final int GL_COLOR_ATTACHMENT18 = 36082;
    public static final int GL_COLOR_ATTACHMENT19 = 36083;
    public static final int GL_COLOR_ATTACHMENT20 = 36084;
    public static final int GL_COLOR_ATTACHMENT21 = 36085;
    public static final int GL_COLOR_ATTACHMENT22 = 36086;
    public static final int GL_COLOR_ATTACHMENT23 = 36087;
    public static final int GL_COLOR_ATTACHMENT24 = 36088;
    public static final int GL_COLOR_ATTACHMENT25 = 36089;
    public static final int GL_COLOR_ATTACHMENT26 = 36090;
    public static final int GL_COLOR_ATTACHMENT27 = 36091;
    public static final int GL_COLOR_ATTACHMENT28 = 36092;
    public static final int GL_COLOR_ATTACHMENT29 = 36093;
    public static final int GL_COLOR_ATTACHMENT30 = 36094;
    public static final int GL_COLOR_ATTACHMENT31 = 36095;
    public static final int GL_DEPTH_ATTACHMENT = 36096;
    public static final int GL_STENCIL_ATTACHMENT = 36128;
    public static final int GL_DEPTH_STENCIL_ATTACHMENT = 33306;
    public static final int GL_MAX_SAMPLES = 36183;
    public static final int GL_FRAMEBUFFER_COMPLETE = 36053;
    public static final int GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT = 36054;
    public static final int GL_FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT = 36055;
    public static final int GL_FRAMEBUFFER_INCOMPLETE_DRAW_BUFFER = 36059;
    public static final int GL_FRAMEBUFFER_INCOMPLETE_READ_BUFFER = 36060;
    public static final int GL_FRAMEBUFFER_UNSUPPORTED = 36061;
    public static final int GL_FRAMEBUFFER_INCOMPLETE_MULTISAMPLE = 36182;
    public static final int GL_FRAMEBUFFER_UNDEFINED = 33305;
    public static final int GL_FRAMEBUFFER_BINDING = 36006;
    public static final int GL_DRAW_FRAMEBUFFER_BINDING = 36006;
    public static final int GL_READ_FRAMEBUFFER_BINDING = 36010;
    public static final int GL_RENDERBUFFER_BINDING = 36007;
    public static final int GL_MAX_COLOR_ATTACHMENTS = 36063;
    public static final int GL_MAX_RENDERBUFFER_SIZE = 34024;
    public static final int GL_INVALID_FRAMEBUFFER_OPERATION = 1286;
    public static final int GL_DEPTH_STENCIL = 34041;
    public static final int GL_UNSIGNED_INT_24_8 = 34042;
    public static final int GL_DEPTH24_STENCIL8 = 35056;
    public static final int GL_TEXTURE_STENCIL_SIZE = 35057;
    public static final int GL_HALF_FLOAT = 5131;
    public static final int GL_RGBA32UI = 36208;
    public static final int GL_RGB32UI = 36209;
    public static final int GL_RGBA16UI = 36214;
    public static final int GL_RGB16UI = 36215;
    public static final int GL_RGBA8UI = 36220;
    public static final int GL_RGB8UI = 36221;
    public static final int GL_RGBA32I = 36226;
    public static final int GL_RGB32I = 36227;
    public static final int GL_RGBA16I = 36232;
    public static final int GL_RGB16I = 36233;
    public static final int GL_RGBA8I = 36238;
    public static final int GL_RGB8I = 36239;
    public static final int GL_RED_INTEGER = 36244;
    public static final int GL_GREEN_INTEGER = 36245;
    public static final int GL_BLUE_INTEGER = 36246;
    public static final int GL_RGB_INTEGER = 36248;
    public static final int GL_RGBA_INTEGER = 36249;
    public static final int GL_BGR_INTEGER = 36250;
    public static final int GL_BGRA_INTEGER = 36251;
    public static final int GL_TEXTURE_1D_ARRAY = 35864;
    public static final int GL_TEXTURE_2D_ARRAY = 35866;
    public static final int GL_PROXY_TEXTURE_2D_ARRAY = 35867;
    public static final int GL_PROXY_TEXTURE_1D_ARRAY = 35865;
    public static final int GL_TEXTURE_BINDING_1D_ARRAY = 35868;
    public static final int GL_TEXTURE_BINDING_2D_ARRAY = 35869;
    public static final int GL_MAX_ARRAY_TEXTURE_LAYERS = 35071;
    public static final int GL_COMPRESSED_RED_RGTC1 = 36283;
    public static final int GL_COMPRESSED_SIGNED_RED_RGTC1 = 36284;
    public static final int GL_COMPRESSED_RG_RGTC2 = 36285;
    public static final int GL_COMPRESSED_SIGNED_RG_RGTC2 = 36286;
    public static final int GL_R8 = 33321;
    public static final int GL_R16 = 33322;
    public static final int GL_RG8 = 33323;
    public static final int GL_RG16 = 33324;
    public static final int GL_R16F = 33325;
    public static final int GL_R32F = 33326;
    public static final int GL_RG16F = 33327;
    public static final int GL_RG32F = 33328;
    public static final int GL_R8I = 33329;
    public static final int GL_R8UI = 33330;
    public static final int GL_R16I = 33331;
    public static final int GL_R16UI = 33332;
    public static final int GL_R32I = 33333;
    public static final int GL_R32UI = 33334;
    public static final int GL_RG8I = 33335;
    public static final int GL_RG8UI = 33336;
    public static final int GL_RG16I = 33337;
    public static final int GL_RG16UI = 33338;
    public static final int GL_RG32I = 33339;
    public static final int GL_RG32UI = 33340;
    public static final int GL_RG = 33319;
    public static final int GL_COMPRESSED_RED = 33317;
    public static final int GL_COMPRESSED_RG = 33318;
    public static final int GL_RG_INTEGER = 33320;
    public static final int GL_TRANSFORM_FEEDBACK_BUFFER = 35982;
    public static final int GL_TRANSFORM_FEEDBACK_BUFFER_START = 35972;
    public static final int GL_TRANSFORM_FEEDBACK_BUFFER_SIZE = 35973;
    public static final int GL_TRANSFORM_FEEDBACK_BUFFER_BINDING = 35983;
    public static final int GL_INTERLEAVED_ATTRIBS = 35980;
    public static final int GL_SEPARATE_ATTRIBS = 35981;
    public static final int GL_PRIMITIVES_GENERATED = 35975;
    public static final int GL_TRANSFORM_FEEDBACK_PRIMITIVES_WRITTEN = 35976;
    public static final int GL_RASTERIZER_DISCARD = 35977;
    public static final int GL_MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS = 35978;
    public static final int GL_MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS = 35979;
    public static final int GL_MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS = 35968;
    public static final int GL_TRANSFORM_FEEDBACK_VARYINGS = 35971;
    public static final int GL_TRANSFORM_FEEDBACK_BUFFER_MODE = 35967;
    public static final int GL_TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH = 35958;
    public static final int GL_VERTEX_ARRAY_BINDING = 34229;
    public static final int GL_FRAMEBUFFER_SRGB = 36281;
    public static final int GL_R8_SNORM = 36756;
    public static final int GL_RG8_SNORM = 36757;
    public static final int GL_RGB8_SNORM = 36758;
    public static final int GL_RGBA8_SNORM = 36759;
    public static final int GL_R16_SNORM = 36760;
    public static final int GL_RG16_SNORM = 36761;
    public static final int GL_RGB16_SNORM = 36762;
    public static final int GL_RGBA16_SNORM = 36763;
    public static final int GL_SIGNED_NORMALIZED = 36764;
    public static final int GL_SAMPLER_BUFFER = 36290;
    public static final int GL_INT_SAMPLER_2D_RECT = 36301;
    public static final int GL_INT_SAMPLER_BUFFER = 36304;
    public static final int GL_UNSIGNED_INT_SAMPLER_2D_RECT = 36309;
    public static final int GL_UNSIGNED_INT_SAMPLER_BUFFER = 36312;
    public static final int GL_COPY_READ_BUFFER = 36662;
    public static final int GL_COPY_WRITE_BUFFER = 36663;
    public static final int GL_PRIMITIVE_RESTART = 36765;
    public static final int GL_PRIMITIVE_RESTART_INDEX = 36766;
    public static final int GL_TEXTURE_BUFFER = 35882;
    public static final int GL_MAX_TEXTURE_BUFFER_SIZE = 35883;
    public static final int GL_TEXTURE_BINDING_BUFFER = 35884;
    public static final int GL_TEXTURE_BUFFER_DATA_STORE_BINDING = 35885;
    public static final int GL_TEXTURE_RECTANGLE = 34037;
    public static final int GL_TEXTURE_BINDING_RECTANGLE = 34038;
    public static final int GL_PROXY_TEXTURE_RECTANGLE = 34039;
    public static final int GL_MAX_RECTANGLE_TEXTURE_SIZE = 34040;
    public static final int GL_SAMPLER_2D_RECT = 35683;
    public static final int GL_SAMPLER_2D_RECT_SHADOW = 35684;
    public static final int GL_UNIFORM_BUFFER = 35345;
    public static final int GL_UNIFORM_BUFFER_BINDING = 35368;
    public static final int GL_UNIFORM_BUFFER_START = 35369;
    public static final int GL_UNIFORM_BUFFER_SIZE = 35370;
    public static final int GL_MAX_VERTEX_UNIFORM_BLOCKS = 35371;
    public static final int GL_MAX_GEOMETRY_UNIFORM_BLOCKS = 35372;
    public static final int GL_MAX_FRAGMENT_UNIFORM_BLOCKS = 35373;
    public static final int GL_MAX_COMBINED_UNIFORM_BLOCKS = 35374;
    public static final int GL_MAX_UNIFORM_BUFFER_BINDINGS = 35375;
    public static final int GL_MAX_UNIFORM_BLOCK_SIZE = 35376;
    public static final int GL_MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS = 35377;
    public static final int GL_MAX_COMBINED_GEOMETRY_UNIFORM_COMPONENTS = 35378;
    public static final int GL_MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS = 35379;
    public static final int GL_UNIFORM_BUFFER_OFFSET_ALIGNMENT = 35380;
    public static final int GL_ACTIVE_UNIFORM_BLOCK_MAX_NAME_LENGTH = 35381;
    public static final int GL_ACTIVE_UNIFORM_BLOCKS = 35382;
    public static final int GL_UNIFORM_TYPE = 35383;
    public static final int GL_UNIFORM_SIZE = 35384;
    public static final int GL_UNIFORM_NAME_LENGTH = 35385;
    public static final int GL_UNIFORM_BLOCK_INDEX = 35386;
    public static final int GL_UNIFORM_OFFSET = 35387;
    public static final int GL_UNIFORM_ARRAY_STRIDE = 35388;
    public static final int GL_UNIFORM_MATRIX_STRIDE = 35389;
    public static final int GL_UNIFORM_IS_ROW_MAJOR = 35390;
    public static final int GL_UNIFORM_BLOCK_BINDING = 35391;
    public static final int GL_UNIFORM_BLOCK_DATA_SIZE = 35392;
    public static final int GL_UNIFORM_BLOCK_NAME_LENGTH = 35393;
    public static final int GL_UNIFORM_BLOCK_ACTIVE_UNIFORMS = 35394;
    public static final int GL_UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES = 35395;
    public static final int GL_UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER = 35396;
    public static final int GL_UNIFORM_BLOCK_REFERENCED_BY_GEOMETRY_SHADER = 35397;
    public static final int GL_UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER = 35398;
    public static final int GL_INVALID_INDEX = -1;
    public static final int GL_CONTEXT_PROFILE_MASK = 37158;
    public static final int GL_CONTEXT_CORE_PROFILE_BIT = 1;
    public static final int GL_CONTEXT_COMPATIBILITY_PROFILE_BIT = 2;
    public static final int GL_MAX_VERTEX_OUTPUT_COMPONENTS = 37154;
    public static final int GL_MAX_GEOMETRY_INPUT_COMPONENTS = 37155;
    public static final int GL_MAX_GEOMETRY_OUTPUT_COMPONENTS = 37156;
    public static final int GL_MAX_FRAGMENT_INPUT_COMPONENTS = 37157;
    public static final int GL_FIRST_VERTEX_CONVENTION = 36429;
    public static final int GL_LAST_VERTEX_CONVENTION = 36430;
    public static final int GL_PROVOKING_VERTEX = 36431;
    public static final int GL_QUADS_FOLLOW_PROVOKING_VERTEX_CONVENTION = 36428;
    public static final int GL_TEXTURE_CUBE_MAP_SEAMLESS = 34895;
    public static final int GL_SAMPLE_POSITION = 36432;
    public static final int GL_SAMPLE_MASK = 36433;
    public static final int GL_SAMPLE_MASK_VALUE = 36434;
    public static final int GL_TEXTURE_2D_MULTISAMPLE = 37120;
    public static final int GL_PROXY_TEXTURE_2D_MULTISAMPLE = 37121;
    public static final int GL_TEXTURE_2D_MULTISAMPLE_ARRAY = 37122;
    public static final int GL_PROXY_TEXTURE_2D_MULTISAMPLE_ARRAY = 37123;
    public static final int GL_MAX_SAMPLE_MASK_WORDS = 36441;
    public static final int GL_MAX_COLOR_TEXTURE_SAMPLES = 37134;
    public static final int GL_MAX_DEPTH_TEXTURE_SAMPLES = 37135;
    public static final int GL_MAX_INTEGER_SAMPLES = 37136;
    public static final int GL_TEXTURE_BINDING_2D_MULTISAMPLE = 37124;
    public static final int GL_TEXTURE_BINDING_2D_MULTISAMPLE_ARRAY = 37125;
    public static final int GL_TEXTURE_SAMPLES = 37126;
    public static final int GL_TEXTURE_FIXED_SAMPLE_LOCATIONS = 37127;
    public static final int GL_SAMPLER_2D_MULTISAMPLE = 37128;
    public static final int GL_INT_SAMPLER_2D_MULTISAMPLE = 37129;
    public static final int GL_UNSIGNED_INT_SAMPLER_2D_MULTISAMPLE = 37130;
    public static final int GL_SAMPLER_2D_MULTISAMPLE_ARRAY = 37131;
    public static final int GL_INT_SAMPLER_2D_MULTISAMPLE_ARRAY = 37132;
    public static final int GL_UNSIGNED_INT_SAMPLER_2D_MULTISAMPLE_ARRAY = 37133;
    public static final int GL_DEPTH_CLAMP = 34383;
    public static final int GL_GEOMETRY_SHADER = 36313;
    public static final int GL_GEOMETRY_VERTICES_OUT = 36314;
    public static final int GL_GEOMETRY_INPUT_TYPE = 36315;
    public static final int GL_GEOMETRY_OUTPUT_TYPE = 36316;
    public static final int GL_MAX_GEOMETRY_TEXTURE_IMAGE_UNITS = 35881;
    public static final int GL_MAX_GEOMETRY_UNIFORM_COMPONENTS = 36319;
    public static final int GL_MAX_GEOMETRY_OUTPUT_VERTICES = 36320;
    public static final int GL_MAX_GEOMETRY_TOTAL_OUTPUT_COMPONENTS = 36321;
    public static final int GL_LINES_ADJACENCY = 10;
    public static final int GL_LINE_STRIP_ADJACENCY = 11;
    public static final int GL_TRIANGLES_ADJACENCY = 12;
    public static final int GL_TRIANGLE_STRIP_ADJACENCY = 13;
    public static final int GL_FRAMEBUFFER_INCOMPLETE_LAYER_TARGETS = 36264;
    public static final int GL_FRAMEBUFFER_ATTACHMENT_LAYERED = 36263;
    public static final int GL_PROGRAM_POINT_SIZE = 34370;
    public static final int GL_MAX_SERVER_WAIT_TIMEOUT = 37137;
    public static final int GL_OBJECT_TYPE = 37138;
    public static final int GL_SYNC_CONDITION = 37139;
    public static final int GL_SYNC_STATUS = 37140;
    public static final int GL_SYNC_FLAGS = 37141;
    public static final int GL_SYNC_FENCE = 37142;
    public static final int GL_SYNC_GPU_COMMANDS_COMPLETE = 37143;
    public static final int GL_UNSIGNALED = 37144;
    public static final int GL_SIGNALED = 37145;
    public static final int GL_SYNC_FLUSH_COMMANDS_BIT = 1;
    public static final long GL_TIMEOUT_IGNORED = -1l;
    public static final int GL_ALREADY_SIGNALED = 37146;
    public static final int GL_TIMEOUT_EXPIRED = 37147;
    public static final int GL_CONDITION_SATISFIED = 37148;
    public static final int GL_WAIT_FAILED = 37149;
    public static final int GL_SRC1_COLOR = 35065;
    public static final int GL_ONE_MINUS_SRC1_COLOR = 35066;
    public static final int GL_ONE_MINUS_SRC1_ALPHA = 35067;
    public static final int GL_MAX_DUAL_SOURCE_DRAW_BUFFERS = 35068;
    public static final int GL_ANY_SAMPLES_PASSED = 35887;
    public static final int GL_SAMPLER_BINDING = 35097;
    public static final int GL_RGB10_A2UI = 36975;
    public static final int GL_TEXTURE_SWIZZLE_R = 36418;
    public static final int GL_TEXTURE_SWIZZLE_G = 36419;
    public static final int GL_TEXTURE_SWIZZLE_B = 36420;
    public static final int GL_TEXTURE_SWIZZLE_A = 36421;
    public static final int GL_TEXTURE_SWIZZLE_RGBA = 36422;
    public static final int GL_TIME_ELAPSED = 35007;
    public static final int GL_TIMESTAMP = 36392;
    public static final int GL_VERTEX_ATTRIB_ARRAY_DIVISOR = 35070;
    public static final int GL_INT_2_10_10_10_REV = 36255;

    private static final boolean LITTLE_ENDIAN = java.nio.ByteOrder.nativeOrder() == java.nio.ByteOrder.LITTLE_ENDIAN;
    private static final int MAP_POOL_MAX_SLOTS = 8;
    private static final int MAP_POOL_MAX_BYTES = 262144;
    private static final long[] MAP_POOL_ADDR = new long[MAP_POOL_MAX_SLOTS];
    private static final int[] MAP_POOL_CAP = new int[MAP_POOL_MAX_SLOTS];
    private static int mapPoolCount = 0;
    private static int lastAcquiredCap = 0;

    private static final java.util.Map<Integer, Mapping> MAPPINGS = new java.util.HashMap<>();
    private static int pixelUnpackBuffer = 0;
    private static int pixelPackBuffer = 0;
    private static int unpackAlignment = 4;
    private static int unpackRowLength = 0;
    private static int unpackSkipRows = 0;
    private static int unpackSkipPixels = 0;
    private static int activeTextureUnit = GL_TEXTURE0;
    private static int currentProgram = 0;
    private static int currentVao = 0;
    private static final int[] BOUND_SAMPLERS = new int[32];
    private static final int[] BOUND_TEX_2D = new int[32];
    private static final boolean[] UNIT_HAS_TBO = new boolean[32];
    private static final int[] UBO_BUF = new int[32];
    private static final long[] UBO_OFF = new long[32];
    private static final long[] UBO_SIZE = new long[32];
    private static final int TEX_PARAM_CACHE_CAP = 4096;
    private static final int TEX_PARAM_SLOTS = 8;
    private static final int[] TEX_PARAM_CACHE = new int[TEX_PARAM_CACHE_CAP * TEX_PARAM_SLOTS];
    private static int capKnownMask = 0;
    private static int capStateMask = 0;
    private static final int[] BLEND_I_STATE = new int[16];
    private static final int[] COLOR_MASK_I = new int[16];
    private static boolean blendFuncValid = false;
    private static int blendSrcRgb, blendDstRgb, blendSrcAlpha, blendDstAlpha;
    private static boolean blendEqValid = false;
    private static int blendEqRgb, blendEqAlpha;
    private static boolean polyOffsetValid = false;
    private static int polyOffsetFactorBits, polyOffsetUnitsBits;
    private static boolean clearColorValid = false;
    private static int clearRBits, clearGBits, clearBBits, clearABits;
    private static boolean clearDepthValid = false;
    private static long clearDepthBits;
    private static final int UNIFORM1I_CAP = 4096;
    private static final int[] UNIFORM1I_CACHE = new int[UNIFORM1I_CAP];
    static {
        java.util.Arrays.fill(BOUND_SAMPLERS, -1);
        java.util.Arrays.fill(BOUND_TEX_2D, -1);
        java.util.Arrays.fill(UBO_BUF, -1);
        java.util.Arrays.fill(TEX_PARAM_CACHE, Integer.MIN_VALUE);
        java.util.Arrays.fill(BLEND_I_STATE, -1);
        java.util.Arrays.fill(COLOR_MASK_I, -1);
        java.util.Arrays.fill(UNIFORM1I_CACHE, Integer.MIN_VALUE);
    }
    private static int depthMaskState = 1;
    private static int depthFuncState = GL_LESS;
    private static int boundArrayBuffer = -1;
    private static int boundUniformBuffer = -1;
    private static int boundCopyReadBuffer = -1;
    private static int boundCopyWriteBuffer = -1;
    private static int boundTextureBuffer = -1;
    private static int boundTransformFeedbackBuffer = -1;
    private static final java.util.Map<Integer, Integer> VAO_ELEMENT_BUFFERS = new java.util.HashMap<>();
    private static int boundDrawFbo = -1;
    private static int boundReadFbo = -1;
    private static int scissorX;
    private static int scissorY;
    private static int scissorW = -1;
    private static int scissorH;
    private static int viewportX;
    private static int viewportY;
    private static int viewportW = -1;
    private static int viewportH;

    private static final int OP_ACTIVE_TEXTURE = 1;
    private static final int OP_BIND_BUFFER = 2;
    private static final int OP_BIND_BUFFER_RANGE = 3;
    private static final int OP_BIND_FRAMEBUFFER = 4;
    private static final int OP_BIND_SAMPLER = 5;
    private static final int OP_BIND_TEXTURE = 6;
    private static final int OP_BIND_VERTEX_ARRAY = 7;
    private static final int OP_USE_PROGRAM = 8;
    private static final int OP_ENABLE = 9;
    private static final int OP_DISABLE = 10;
    private static final int OP_ENABLEI = 11;
    private static final int OP_DISABLEI = 12;
    private static final int OP_DEPTH_FUNC = 13;
    private static final int OP_DEPTH_MASK = 14;
    private static final int OP_BLEND_EQUATION_SEPARATE = 15;
    private static final int OP_BLEND_FUNC_SEPARATE = 16;
    private static final int OP_COLOR_MASKI = 17;
    private static final int OP_POLYGON_OFFSET = 18;
    private static final int OP_SCISSOR = 19;
    private static final int OP_VIEWPORT = 20;
    private static final int OP_CLEAR = 21;
    private static final int OP_CLEAR_COLOR = 22;
    private static final int OP_CLEAR_DEPTH = 23;
    private static final int OP_UNIFORM1I = 24;
    private static final int OP_PIXEL_STOREI = 25;
    private static final int OP_TEX_PARAMETERI = 26;
    private static final int OP_DRAW_BUFFER = 27;
    private static final int OP_DRAW_ARRAYS = 28;
    private static final int OP_DRAW_ARRAYS_INSTANCED = 29;
    private static final int OP_DRAW_ELEMENTS = 30;
    private static final int OP_DRAW_ELEMENTS_INSTANCED_BV = 31;

    private static final int CMD_BUF_CAP = 4096;
    private static final int[] CMD_BUF = new int[CMD_BUF_CAP];
    private static int cmdPos = 0;

    private static void ensureCmdSpace(int ints) {
        if (cmdPos + ints > CMD_BUF_CAP) {
            flushCommands();
        }
    }

    public static void flushCommands() {
        int n = cmdPos;
        if (n > 0) {
            cmdPos = 0;
            WebGLBridge.glFlushCommands(CMD_BUF, n);
        }
    }

    private static void emit1(int op, int a) {
        ensureCmdSpace(2);
        int p = cmdPos;
        CMD_BUF[p] = op;
        CMD_BUF[p + 1] = a;
        cmdPos = p + 2;
    }

    private static void emit2(int op, int a, int b) {
        ensureCmdSpace(3);
        int p = cmdPos;
        CMD_BUF[p] = op;
        CMD_BUF[p + 1] = a;
        CMD_BUF[p + 2] = b;
        cmdPos = p + 3;
    }

    private static void emit3(int op, int a, int b, int c) {
        ensureCmdSpace(4);
        int p = cmdPos;
        CMD_BUF[p] = op;
        CMD_BUF[p + 1] = a;
        CMD_BUF[p + 2] = b;
        CMD_BUF[p + 3] = c;
        cmdPos = p + 4;
    }

    private static void emit4(int op, int a, int b, int c, int d) {
        ensureCmdSpace(5);
        int p = cmdPos;
        CMD_BUF[p] = op;
        CMD_BUF[p + 1] = a;
        CMD_BUF[p + 2] = b;
        CMD_BUF[p + 3] = c;
        CMD_BUF[p + 4] = d;
        cmdPos = p + 5;
    }

    private static void emit5(int op, int a, int b, int c, int d, int e) {
        ensureCmdSpace(6);
        int p = cmdPos;
        CMD_BUF[p] = op;
        CMD_BUF[p + 1] = a;
        CMD_BUF[p + 2] = b;
        CMD_BUF[p + 3] = c;
        CMD_BUF[p + 4] = d;
        CMD_BUF[p + 5] = e;
        cmdPos = p + 6;
    }

    private static void emit6(int op, int a, int b, int c, int d, int e, int f) {
        ensureCmdSpace(7);
        int p = cmdPos;
        CMD_BUF[p] = op;
        CMD_BUF[p + 1] = a;
        CMD_BUF[p + 2] = b;
        CMD_BUF[p + 3] = c;
        CMD_BUF[p + 4] = d;
        CMD_BUF[p + 5] = e;
        CMD_BUF[p + 6] = f;
        cmdPos = p + 7;
    }

    private static int texParamSlot(int pname) {
        return switch (pname) {
            case GL_TEXTURE_MIN_FILTER -> 0;
            case GL_TEXTURE_MAG_FILTER -> 1;
            case GL_TEXTURE_WRAP_S -> 2;
            case GL_TEXTURE_WRAP_T -> 3;
            case GL_TEXTURE_BASE_LEVEL -> 4;
            case GL_TEXTURE_MAX_LEVEL -> 5;
            case GL_TEXTURE_MIN_LOD -> 6;
            case GL_TEXTURE_MAX_LOD -> 7;
            default -> -1;
        };
    }

    private static int capBit(int cap) {
        return switch (cap) {
            case GL_BLEND -> 1 << 0;
            case GL_CULL_FACE -> 1 << 1;
            case GL_DEPTH_TEST -> 1 << 2;
            case GL_DITHER -> 1 << 3;
            case GL_POLYGON_OFFSET_FILL -> 1 << 4;
            case GL_SAMPLE_ALPHA_TO_COVERAGE -> 1 << 5;
            case GL_SAMPLE_COVERAGE -> 1 << 6;
            case GL_SCISSOR_TEST -> 1 << 7;
            case GL_STENCIL_TEST -> 1 << 8;
            case GL_RASTERIZER_DISCARD -> 1 << 9;
            default -> 0;
        };
    }

    private static long acquireMapAddr(int bytes) {
        if (bytes <= MAP_POOL_MAX_BYTES) {
            int bestIdx = -1;
            int bestCap = Integer.MAX_VALUE;
            int maxAcceptable = Math.max(bytes * 2, bytes + 4096);
            for (int i = 0; i < mapPoolCount; i++) {
                int cap = MAP_POOL_CAP[i];
                if (cap >= bytes && cap <= maxAcceptable && cap < bestCap) {
                    bestCap = cap;
                    bestIdx = i;
                }
            }
            if (bestIdx >= 0) {
                long addr = MAP_POOL_ADDR[bestIdx];
                lastAcquiredCap = bestCap;
                int last = --mapPoolCount;
                MAP_POOL_ADDR[bestIdx] = MAP_POOL_ADDR[last];
                MAP_POOL_CAP[bestIdx] = MAP_POOL_CAP[last];
                return addr;
            }
        }
        lastAcquiredCap = bytes;
        return MemoryArena.alloc(bytes);
    }

    private static void releaseMapAddr(long addr, int cap) {
        if (addr == 0L) return;
        if (cap <= MAP_POOL_MAX_BYTES && mapPoolCount < MAP_POOL_MAX_SLOTS) {
            MAP_POOL_ADDR[mapPoolCount] = addr;
            MAP_POOL_CAP[mapPoolCount] = cap;
            mapPoolCount++;
        } else {
            MemoryArena.free(addr);
        }
    }

    private record Mapping(long dstOffset, long address, int length, int poolCap, int access) {
        void commit(int relativeOffset, int bytes, int target) {
            if (bytes == 0) return;
            flushCommands();
            long source = address + relativeOffset;
            WebGLBridge.glMapBufferCommit(target, dstOffset + relativeOffset,
                MemoryArena.slab(source), MemoryArena.offset(source), bytes);
        }
    }

    private record Bytes(byte[] slab, int offset, int length) {
        static Bytes from(ByteBuffer buffer) {
            if (buffer.hasArray()) {
                return new Bytes(buffer.array(), buffer.arrayOffset() + buffer.position(), buffer.remaining());
            }
            byte[] copy = new byte[buffer.remaining()];
            buffer.duplicate().get(copy);
            return new Bytes(copy, 0, copy.length);
        }

        static Bytes from(long address, int length) {
            if (MemoryUtil.isDirectAddress(address)) {
                byte[] copy = new byte[length];
                MemoryUtil.copyDirectToArray(address, copy, 0, length);
                return new Bytes(copy, 0, length);
            }
            return new Bytes(MemoryArena.slab(address), MemoryArena.offset(address), length);
        }
    }

    private static int currentBoundBuffer(int target) {
        return switch (target) {
            case GL_ARRAY_BUFFER -> Math.max(0, boundArrayBuffer);
            case GL_ELEMENT_ARRAY_BUFFER -> VAO_ELEMENT_BUFFERS.getOrDefault(Math.max(0, currentVao), 0);
            case GL_UNIFORM_BUFFER -> Math.max(0, boundUniformBuffer);
            case GL_COPY_READ_BUFFER -> Math.max(0, boundCopyReadBuffer);
            case GL_COPY_WRITE_BUFFER -> Math.max(0, boundCopyWriteBuffer);
            case GL_PIXEL_UNPACK_BUFFER -> Math.max(0, pixelUnpackBuffer);
            case GL_PIXEL_PACK_BUFFER -> Math.max(0, pixelPackBuffer);
            case GL_TEXTURE_BUFFER -> Math.max(0, boundTextureBuffer);
            case GL_TRANSFORM_FEEDBACK_BUFFER -> Math.max(0, boundTransformFeedbackBuffer);
            default -> 0;
        };
    }

    private static int mappingKey(int target) {
        int id = currentBoundBuffer(target);
        return id != 0 ? id : -target;
    }

    private GL33C() {}

    public static void glBindBuffer(int target, int buffer) {
        switch (target) {
            case GL_ARRAY_BUFFER:
                if (boundArrayBuffer == buffer) return;
                boundArrayBuffer = buffer;
                break;
            case GL_ELEMENT_ARRAY_BUFFER:
                int vaoKey = Math.max(0, currentVao);
                Integer prevElement = VAO_ELEMENT_BUFFERS.get(vaoKey);
                if (currentVao >= 0 && prevElement != null && prevElement == buffer) return;
                VAO_ELEMENT_BUFFERS.put(vaoKey, buffer);
                break;
            case GL_UNIFORM_BUFFER:
                if (boundUniformBuffer == buffer) return;
                boundUniformBuffer = buffer;
                break;
            case GL_COPY_READ_BUFFER:
                if (boundCopyReadBuffer == buffer) return;
                boundCopyReadBuffer = buffer;
                break;
            case GL_COPY_WRITE_BUFFER:
                if (boundCopyWriteBuffer == buffer) return;
                boundCopyWriteBuffer = buffer;
                break;
            case GL_PIXEL_UNPACK_BUFFER:
                if (pixelUnpackBuffer == buffer) return;
                pixelUnpackBuffer = buffer;
                break;
            case GL_PIXEL_PACK_BUFFER:
                if (pixelPackBuffer == buffer) return;
                pixelPackBuffer = buffer;
                break;
            case GL_TEXTURE_BUFFER:
                boundTextureBuffer = buffer;
                break;
            case GL_TRANSFORM_FEEDBACK_BUFFER:
                boundTransformFeedbackBuffer = buffer;
                break;
            default:
                break;
        }
        emit2(OP_BIND_BUFFER, target, buffer);
    }

    public static void glDeleteBuffers(int buffer) {
        flushCommands();
        WebGLBridge.glDeleteBuffers(buffer);
        Mapping stale = MAPPINGS.remove(buffer);
        if (stale != null) releaseMapAddr(stale.address(), stale.poolCap());
        if (pixelUnpackBuffer == buffer) pixelUnpackBuffer = 0;
        if (pixelPackBuffer == buffer) pixelPackBuffer = 0;
        if (boundArrayBuffer == buffer) boundArrayBuffer = -1;
        if (boundUniformBuffer == buffer) boundUniformBuffer = -1;
        if (boundCopyReadBuffer == buffer) boundCopyReadBuffer = -1;
        if (boundCopyWriteBuffer == buffer) boundCopyWriteBuffer = -1;
        if (boundTextureBuffer == buffer) boundTextureBuffer = -1;
        if (boundTransformFeedbackBuffer == buffer) boundTransformFeedbackBuffer = -1;
        VAO_ELEMENT_BUFFERS.entrySet().removeIf(entry -> entry.getValue() == buffer);
        for (int i = 0; i < UBO_BUF.length; i++) {
            if (UBO_BUF[i] == buffer) UBO_BUF[i] = -1;
        }
    }

    public static void glBufferData(int target, long size, int usage) {
        flushCommands();
        WebGLBridge.glBufferDataAlloc(target, size, usage);
    }

    public static void glBufferData(int target, ByteBuffer data, int usage) {
        flushCommands();
        Bytes bytes = Bytes.from(data);
        WebGLBridge.glBufferDataBytes(target, bytes.slab(), bytes.offset(), bytes.length(), usage);
    }

    public static void glBufferSubData(int target, long offset, ByteBuffer data) {
        flushCommands();
        Bytes bytes = Bytes.from(data);
        WebGLBridge.glBufferSubDataBytes(target, offset, bytes.slab(), bytes.offset(), bytes.length());
    }

    public static ByteBuffer glMapBufferRange(int target, long offset, long length, int access) {
        long address = nglMapBufferRange(target, offset, length, access);
        return address == 0 ? null : MemoryUtil.memByteBuffer(address, Math.toIntExact(length));
    }

    public static long nglMapBufferRange(int target, long offset, long length, int access) {
        int key = mappingKey(target);
        if (MAPPINGS.containsKey(key)) return 0;
        int bytes = Math.toIntExact(length);
        long addr = acquireMapAddr(bytes);
        int poolCap = lastAcquiredCap;
        try {
            boolean needsInit = (access & GL_MAP_READ_BIT) != 0
                || ((access & GL_MAP_WRITE_BIT) != 0
                    && (access & (GL_MAP_INVALIDATE_RANGE_BIT | GL_MAP_INVALIDATE_BUFFER_BIT | GL_MAP_FLUSH_EXPLICIT_BIT)) == 0);
            if (needsInit) {
                flushCommands();
                WebGLBridge.glMapBufferInit(target, offset, length, access, MemoryArena.slab(addr), MemoryArena.offset(addr));
            }
            MAPPINGS.put(key, new Mapping(offset, addr, bytes, poolCap, access));
            return addr;
        } catch (RuntimeException | Error e) {
            releaseMapAddr(addr, poolCap);
            throw e;
        }
    }

    public static void glFlushMappedBufferRange(int target, long offset, long length) {
        Mapping mapping = MAPPINGS.get(mappingKey(target));
        if (mapping == null || (mapping.access() & GL_MAP_WRITE_BIT) == 0) return;
        int relativeOffset = Math.toIntExact(offset);
        int bytes = Math.toIntExact(length);
        Objects.checkFromIndexSize(relativeOffset, bytes, mapping.length());
        mapping.commit(relativeOffset, bytes, target);
    }

    public static boolean glUnmapBuffer(int target) {
        Mapping mapping = MAPPINGS.remove(mappingKey(target));
        if (mapping == null) return false;
        try {
            if ((mapping.access() & (GL_MAP_WRITE_BIT | GL_MAP_FLUSH_EXPLICIT_BIT)) == GL_MAP_WRITE_BIT) {
                mapping.commit(0, mapping.length(), target);
            }
            return true;
        } finally {
            releaseMapAddr(mapping.address(), mapping.poolCap());
        }
    }

    public static void nglShaderSource(int shader, int count, long stringsPtr, long lengthsPtr) {
        flushCommands();
        PointerBuffer strings = PointerBuffer.create(stringsPtr, count);
        StringBuilder source = new StringBuilder();
        for (int i = 0; i < count; i++) {
            long address = strings.get(i);
            int length = lengthsPtr == 0 ? 0 : MemoryUtil.memGetInt(lengthsPtr + (long) i * Integer.BYTES);
            source.append(length <= 0 ? MemoryUtil.memUTF8(address) : MemoryUtil.memUTF8(address, length));
        }
        WebGLBridge.glShaderSourceString(shader, source.toString());
    }

    public static void nglMultiDrawArrays(int mode, long firsts, long counts, int drawcount) {
        if (drawcount <= 0) return;
        flushCommands();
        WebGLBridge.glMultiDrawArraysRaw(mode,
            MemoryArena.slab(firsts), MemoryArena.offset(firsts),
            MemoryArena.slab(counts), MemoryArena.offset(counts),
            drawcount, LITTLE_ENDIAN);
    }

    public static void nglMultiDrawElementsBaseVertex(int mode, long counts, int type, long indices,
                                                     int drawcount, long basevertices) {
        if (drawcount <= 0) return;
        flushCommands();
        WebGLBridge.glMultiDrawElementsBaseVertexRaw(mode,
            MemoryArena.slab(counts), MemoryArena.offset(counts),
            type,
            MemoryArena.slab(indices), MemoryArena.offset(indices),
            drawcount,
            MemoryArena.slab(basevertices), MemoryArena.offset(basevertices),
            LITTLE_ENDIAN);
    }

    public static void glPixelStorei(int pname, int param) {
        switch (pname) {
            case GL_UNPACK_ALIGNMENT:
                if (unpackAlignment == param) return;
                unpackAlignment = param;
                break;
            case GL_UNPACK_ROW_LENGTH:
                if (unpackRowLength == param) return;
                unpackRowLength = param;
                break;
            case GL_UNPACK_SKIP_ROWS:
                if (unpackSkipRows == param) return;
                unpackSkipRows = param;
                break;
            case GL_UNPACK_SKIP_PIXELS:
                if (unpackSkipPixels == param) return;
                unpackSkipPixels = param;
                break;
            default:
                break;
        }
        emit2(OP_PIXEL_STOREI, pname, param);
    }

    public static void glTexImage2D(int target, int level, int internalformat, int width, int height, int border,
                                    int format, int type, ByteBuffer pixels) {
        flushCommands();
        Bytes bytes = pixels == null ? new Bytes(null, 0, 0) : Bytes.from(pixels);
        WebGLBridge.glTexImage2DBytes(target, level, internalformat, width, height, border, format, type,
            bytes.slab(), bytes.offset(), bytes.length());
    }

    public static void glTexSubImage2D(int target, int level, int x, int y, int width, int height,
                                       int format, int type, ByteBuffer pixels) {
        uploadSubImage(target, level, x, y, width, height, format, type, Bytes.from(pixels));
    }

    public static void glTexSubImage2D(int target, int level, int x, int y, int width, int height,
                                       int format, int type, long pixels) {
        Bytes bytes = pixelUnpackBuffer == 0
            ? Bytes.from(pixels, unpackBytes(width, height, format, type))
            : new Bytes(null, Math.toIntExact(pixels), 0);
        uploadSubImage(target, level, x, y, width, height, format, type, bytes);
    }

    private static void uploadSubImage(int target, int level, int x, int y, int width, int height,
                                       int format, int type, Bytes bytes) {
        flushCommands();
        WebGLBridge.glTexSubImage2DBytes(target, level, x, y, width, height, format, type,
            bytes.slab(), bytes.offset(), bytes.length());
    }

    public static void glReadPixels(int x, int y, int width, int height, int format, int type, long pixels) {
        flushCommands();
        Bytes bytes = pixelPackBuffer == 0
            ? Bytes.from(pixels, 0) : new Bytes(null, Math.toIntExact(pixels), 0);
        WebGLBridge.glReadPixelsBytes(x, y, width, height, format, type, bytes.slab(), bytes.offset());
    }

    private static int unpackBytes(int width, int height, int format, int type) {
        if (width == 0 || height == 0) return 0;
        int channels = switch (format) {
            case GL_RGBA, GL_BGRA, GL_RGBA_INTEGER -> 4;
            case GL_RGB, GL_BGR, GL_RGB_INTEGER -> 3;
            case GL_RG, GL_RG_INTEGER, GL_DEPTH_STENCIL -> 2;
            default -> 1;
        };
        int pixelSize = switch (type) {
            case GL_UNSIGNED_BYTE_3_3_2, GL_UNSIGNED_BYTE_2_3_3_REV -> 1;
            case GL_UNSIGNED_SHORT_5_6_5, GL_UNSIGNED_SHORT_5_6_5_REV, GL_UNSIGNED_SHORT_4_4_4_4,
                 GL_UNSIGNED_SHORT_4_4_4_4_REV, GL_UNSIGNED_SHORT_5_5_5_1, GL_UNSIGNED_SHORT_1_5_5_5_REV -> 2;
            case GL_UNSIGNED_INT_8_8_8_8, GL_UNSIGNED_INT_8_8_8_8_REV, GL_UNSIGNED_INT_10_10_10_2,
                 GL_UNSIGNED_INT_2_10_10_10_REV, GL_UNSIGNED_INT_24_8,
                 GL_UNSIGNED_INT_10F_11F_11F_REV, GL_UNSIGNED_INT_5_9_9_9_REV -> 4;
            case GL_FLOAT_32_UNSIGNED_INT_24_8_REV -> 8;
            case GL_SHORT, GL_UNSIGNED_SHORT, GL_HALF_FLOAT -> 2 * channels;
            case GL_INT, GL_UNSIGNED_INT, GL_FLOAT -> 4 * channels;
            default -> channels;
        };
        int alignment = unpackAlignment;
        int rowLength = unpackRowLength;
        int skipRows = unpackSkipRows;
        int skipPixels = unpackSkipPixels;
        long row = (long) (rowLength == 0 ? width : rowLength) * pixelSize;
        long stride = (row + alignment - 1) & -alignment;
        return Math.toIntExact((skipRows + (long) height - 1) * stride + (skipPixels + (long) width) * pixelSize);
    }

    public static void glActiveTexture(int texture) {
        if (activeTextureUnit == texture) return;
        activeTextureUnit = texture;
        emit1(OP_ACTIVE_TEXTURE, texture);
    }

    public static void glAttachShader(int program, int shader) {
        flushCommands();
        WebGLBridge.glAttachShader(program, shader);
    }

    public static void glBindAttribLocation(int program, int index, CharSequence name) {
        flushCommands();
        WebGLBridge.glBindAttribLocation(program, index, name.toString());
    }

    public static void glBindBufferRange(int target, int index, int buffer, long offset, long size) {
        if (target == GL_UNIFORM_BUFFER && index >= 0 && index < UBO_BUF.length) {
            if (UBO_BUF[index] == buffer && UBO_OFF[index] == offset && UBO_SIZE[index] == size && boundUniformBuffer == buffer) {
                return;
            }
            UBO_BUF[index] = buffer;
            UBO_OFF[index] = offset;
            UBO_SIZE[index] = size;
            boundUniformBuffer = buffer;
        } else if (target == GL_TRANSFORM_FEEDBACK_BUFFER) {
            boundTransformFeedbackBuffer = buffer;
        }
        if (offset >= 0L && offset <= Integer.MAX_VALUE && size >= 0L && size <= Integer.MAX_VALUE) {
            emit5(OP_BIND_BUFFER_RANGE, target, index, buffer, (int) offset, (int) size);
        } else {
            flushCommands();
            WebGLBridge.glBindBufferRange(target, index, buffer, offset, size);
        }
    }

    public static void glBindFramebuffer(int target, int framebuffer) {
        if (target == GL_FRAMEBUFFER) {
            if (boundDrawFbo == framebuffer && boundReadFbo == framebuffer) return;
            boundDrawFbo = framebuffer;
            boundReadFbo = framebuffer;
        } else if (target == GL_DRAW_FRAMEBUFFER) {
            if (boundDrawFbo == framebuffer) return;
            boundDrawFbo = framebuffer;
        } else if (target == GL_READ_FRAMEBUFFER) {
            if (boundReadFbo == framebuffer) return;
            boundReadFbo = framebuffer;
        }
        emit2(OP_BIND_FRAMEBUFFER, target, framebuffer);
    }

    public static void glBindSampler(int unit, int sampler) {
        if (unit >= 0 && unit < BOUND_SAMPLERS.length) {
            if (BOUND_SAMPLERS[unit] == sampler) return;
            BOUND_SAMPLERS[unit] = sampler;
        }
        emit2(OP_BIND_SAMPLER, unit, sampler);
    }

    public static void glBindTexture(int target, int texture) {
        int unit = activeTextureUnit - GL_TEXTURE0;
        if (unit >= 0 && unit < BOUND_TEX_2D.length) {
            if (target == GL_TEXTURE_2D) {
                if (BOUND_TEX_2D[unit] == texture && !UNIT_HAS_TBO[unit]) return;
                BOUND_TEX_2D[unit] = texture;
                UNIT_HAS_TBO[unit] = false;
            } else if (target == GL_TEXTURE_BUFFER) {
                UNIT_HAS_TBO[unit] = (texture != 0);
            }
        }
        emit2(OP_BIND_TEXTURE, target, texture);
    }

    public static void glBindVertexArray(int array) {
        if (currentVao == array) return;
        currentVao = array;
        emit1(OP_BIND_VERTEX_ARRAY, array);
    }

    public static void glBlendEquationSeparate(int modeRGB, int modeAlpha) {
        if (blendEqValid && blendEqRgb == modeRGB && blendEqAlpha == modeAlpha) {
            return;
        }
        blendEqValid = true;
        blendEqRgb = modeRGB;
        blendEqAlpha = modeAlpha;
        emit2(OP_BLEND_EQUATION_SEPARATE, modeRGB, modeAlpha);
    }

    public static void glBlendFuncSeparate(int sfactorRGB, int dfactorRGB, int sfactorAlpha, int dfactorAlpha) {
        if (blendFuncValid && blendSrcRgb == sfactorRGB && blendDstRgb == dfactorRGB &&
            blendSrcAlpha == sfactorAlpha && blendDstAlpha == dfactorAlpha) {
            return;
        }
        blendFuncValid = true;
        blendSrcRgb = sfactorRGB;
        blendDstRgb = dfactorRGB;
        blendSrcAlpha = sfactorAlpha;
        blendDstAlpha = dfactorAlpha;
        emit4(OP_BLEND_FUNC_SEPARATE, sfactorRGB, dfactorRGB, sfactorAlpha, dfactorAlpha);
    }

    public static void glBlitFramebuffer(int srcX0, int srcY0, int srcX1, int srcY1, int dstX0, int dstY0, int dstX1, int dstY1, int mask, int filter) {
        flushCommands();
        WebGLBridge.glBlitFramebuffer(srcX0, srcY0, srcX1, srcY1, dstX0, dstY0, dstX1, dstY1, mask, filter);
    }

    public static void glClear(int mask) {
        emit1(OP_CLEAR, mask);
    }

    public static void glClearBufferfv(int buffer, int drawbuffer, float[] value) {
        flushCommands();
        WebGLBridge.glClearBufferfv(buffer, drawbuffer, value);
    }

    public static void glClearColor(float r, float g, float b, float a) {
        int rb = Float.floatToRawIntBits(r);
        int gb = Float.floatToRawIntBits(g);
        int bb = Float.floatToRawIntBits(b);
        int ab = Float.floatToRawIntBits(a);
        if (clearColorValid && clearRBits == rb && clearGBits == gb && clearBBits == bb && clearABits == ab) {
            return;
        }
        clearColorValid = true;
        clearRBits = rb;
        clearGBits = gb;
        clearBBits = bb;
        clearABits = ab;
        emit4(OP_CLEAR_COLOR, rb, gb, bb, ab);
    }

    public static void glClearDepth(double depth) {
        long db = Double.doubleToRawLongBits(depth);
        if (clearDepthValid && clearDepthBits == db) {
            return;
        }
        clearDepthValid = true;
        clearDepthBits = db;
        emit2(OP_CLEAR_DEPTH, (int) db, (int) (db >>> 32));
    }

    public static void glClearStencil(int s) {
        flushCommands();
        WebGLBridge.glClearStencil(s);
    }

    public static int glClientWaitSync(long sync, int flags, long timeout) {
        flushCommands();
        return WebGLBridge.glClientWaitSync(sync, flags, timeout);
    }

    public static void glColorMaski(int buf, boolean r, boolean g, boolean b, boolean a) {
        int mask = (r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0);
        if (buf >= 0 && buf < COLOR_MASK_I.length) {
            if (COLOR_MASK_I[buf] == mask) return;
            COLOR_MASK_I[buf] = mask;
        }
        emit2(OP_COLOR_MASKI, buf, mask);
    }

    public static void glCompileShader(int shader) {
        flushCommands();
        WebGLBridge.glCompileShader(shader);
    }

    public static void glCopyBufferSubData(int readTarget, int writeTarget, long readOffset, long writeOffset, long size) {
        flushCommands();
        WebGLBridge.glCopyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size);
    }

    public static int glCreateProgram() {
        flushCommands();
        return WebGLBridge.glCreateProgram();
    }

    public static int glCreateShader(int type) {
        flushCommands();
        return WebGLBridge.glCreateShader(type);
    }

    public static void glDeleteFramebuffers(int framebuffer) {
        flushCommands();
        if (boundDrawFbo == framebuffer) boundDrawFbo = -1;
        if (boundReadFbo == framebuffer) boundReadFbo = -1;
        WebGLBridge.glDeleteFramebuffers(framebuffer);
    }

    public static void glDeleteProgram(int program) {
        flushCommands();
        if (currentProgram == program) currentProgram = -1;
        WebGLBridge.glDeleteProgram(program);
    }

    public static void glDeleteQueries(int[] ids) {
        flushCommands();
        WebGLBridge.glDeleteQueries(ids);
    }

    public static void glDeleteSamplers(int sampler) {
        flushCommands();
        for (int i = 0; i < BOUND_SAMPLERS.length; i++) {
            if (BOUND_SAMPLERS[i] == sampler) BOUND_SAMPLERS[i] = -1;
        }
        WebGLBridge.glDeleteSamplers(sampler);
    }

    public static void glDeleteShader(int shader) {
        flushCommands();
        WebGLBridge.glDeleteShader(shader);
    }

    public static void glDeleteSync(long sync) {
        flushCommands();
        WebGLBridge.glDeleteSync(sync);
    }

    public static void glDeleteTextures(int texture) {
        flushCommands();
        for (int i = 0; i < BOUND_TEX_2D.length; i++) {
            if (BOUND_TEX_2D[i] == texture) {
                BOUND_TEX_2D[i] = -1;
                UNIT_HAS_TBO[i] = false;
            }
        }
        if (texture > 0 && texture < TEX_PARAM_CACHE_CAP) {
            int base = texture * TEX_PARAM_SLOTS;
            java.util.Arrays.fill(TEX_PARAM_CACHE, base, base + TEX_PARAM_SLOTS, Integer.MIN_VALUE);
        }
        WebGLBridge.glDeleteTextures(texture);
    }

    public static void glDeleteVertexArrays(int array) {
        flushCommands();
        if (currentVao == array) currentVao = -1;
        VAO_ELEMENT_BUFFERS.remove(array);
        WebGLBridge.glDeleteVertexArrays(array);
    }

    public static void glDepthFunc(int func) {
        if (depthFuncState == func) return;
        depthFuncState = func;
        emit1(OP_DEPTH_FUNC, func);
    }

    public static void glDepthMask(boolean flag) {
        int v = flag ? 1 : 0;
        if (depthMaskState == v) return;
        depthMaskState = v;
        emit1(OP_DEPTH_MASK, v);
    }

    public static void glDisable(int cap) {
        int bit = capBit(cap);
        if (bit == 0) return;
        if ((capKnownMask & bit) != 0 && (capStateMask & bit) == 0) return;
        capKnownMask |= bit;
        capStateMask &= ~bit;
        if (bit == 1) java.util.Arrays.fill(BLEND_I_STATE, 0);
        emit1(OP_DISABLE, cap);
    }

    public static void glDisablei(int cap, int index) {
        if (cap != GL_BLEND) return;
        if (index >= 0 && index < BLEND_I_STATE.length) {
            if (BLEND_I_STATE[index] == 0) return;
            BLEND_I_STATE[index] = 0;
        }
        capKnownMask &= ~1;
        emit2(OP_DISABLEI, cap, index);
    }

    public static void glDrawArrays(int mode, int first, int count) {
        emit3(OP_DRAW_ARRAYS, mode, first, count);
    }

    public static void glDrawArraysInstanced(int mode, int first, int count, int instancecount) {
        emit4(OP_DRAW_ARRAYS_INSTANCED, mode, first, count, instancecount);
    }

    public static void glDrawBuffer(int buf) {
        emit1(OP_DRAW_BUFFER, buf);
    }

    public static void glDrawBuffers(int buf) {
        flushCommands();
        WebGLBridge.glDrawBuffers(new int[]{ buf });
    }

    public static void glDrawBuffers(int[] bufs) {
        flushCommands();
        WebGLBridge.glDrawBuffers(bufs);
    }

    public static void glDrawElements(int mode, int count, int type, long indices) {
        if (indices >= 0L && indices <= Integer.MAX_VALUE) {
            emit4(OP_DRAW_ELEMENTS, mode, count, type, (int) indices);
        } else {
            flushCommands();
            WebGLBridge.glDrawElements(mode, count, type, indices);
        }
    }

    public static void glDrawElementsInstancedBaseVertex(int mode, int count, int type, long indices, int instancecount, int basevertex) {
        if (indices >= 0L && indices <= Integer.MAX_VALUE) {
            emit6(OP_DRAW_ELEMENTS_INSTANCED_BV, mode, count, type, (int) indices, instancecount, basevertex);
        } else {
            flushCommands();
            WebGLBridge.glDrawElementsInstancedBaseVertex(mode, count, type, indices, instancecount, basevertex);
        }
    }

    public static void glEnable(int cap) {
        int bit = capBit(cap);
        if (bit == 0) return;
        if ((capKnownMask & bit) != 0 && (capStateMask & bit) != 0) return;
        capKnownMask |= bit;
        capStateMask |= bit;
        if (bit == 1) java.util.Arrays.fill(BLEND_I_STATE, 1);
        emit1(OP_ENABLE, cap);
    }

    public static void glEnableVertexAttribArray(int index) {
        flushCommands();
        WebGLBridge.glEnableVertexAttribArray(index);
    }

    public static void glEnablei(int cap, int index) {
        if (cap != GL_BLEND) return;
        if (index >= 0 && index < BLEND_I_STATE.length) {
            if (BLEND_I_STATE[index] == 1) return;
            BLEND_I_STATE[index] = 1;
        }
        capKnownMask &= ~1;
        emit2(OP_ENABLEI, cap, index);
    }

    public static long glFenceSync(int condition, int flags) {
        flushCommands();
        return WebGLBridge.glFenceSync(condition, flags);
    }

    public static void glFinish() {
        flushCommands();
        WebGLBridge.glFinish();
    }

    public static void glFramebufferTexture2D(int target, int attachment, int textarget, int texture, int level) {
        flushCommands();
        WebGLBridge.glFramebufferTexture2D(target, attachment, textarget, texture, level);
    }

    public static int glGenBuffers() {
        flushCommands();
        return WebGLBridge.glGenBuffers();
    }

    public static int glGenFramebuffers() {
        flushCommands();
        return WebGLBridge.glGenFramebuffers();
    }

    public static void glGenQueries(int[] ids) {
        flushCommands();
        WebGLBridge.glGenQueries(ids);
    }

    public static int glGenSamplers() {
        flushCommands();
        return WebGLBridge.glGenSamplers();
    }

    public static int glGenTextures() {
        flushCommands();
        return WebGLBridge.glGenTextures();
    }

    public static int glGenVertexArrays() {
        flushCommands();
        return WebGLBridge.glGenVertexArrays();
    }

    public static int glGetError() {
        flushCommands();
        return WebGLBridge.glGetError();
    }

    public static float glGetFloat(int pname) {
        flushCommands();
        return WebGLBridge.glGetFloat(pname);
    }

    public static int glGetInteger(int pname) {
        flushCommands();
        return WebGLBridge.glGetInteger(pname);
    }

    public static long glGetInteger64(int pname) {
        flushCommands();
        return WebGLBridge.glGetInteger64(pname);
    }

    public static String glGetProgramInfoLog(int program, int maxLength) {
        flushCommands();
        return WebGLBridge.glGetProgramInfoLog(program, maxLength);
    }

    public static int glGetProgrami(int program, int pname) {
        flushCommands();
        return WebGLBridge.glGetProgrami(program, pname);
    }

    public static int glGetQueryObjecti(int id, int pname) {
        flushCommands();
        return WebGLBridge.glGetQueryObjecti(id, pname);
    }

    public static long glGetQueryObjectui64(int id, int pname) {
        flushCommands();
        return WebGLBridge.glGetQueryObjectui64(id, pname);
    }

    public static String glGetShaderInfoLog(int shader, int maxLength) {
        flushCommands();
        return WebGLBridge.glGetShaderInfoLog(shader, maxLength);
    }

    public static int glGetShaderi(int shader, int pname) {
        flushCommands();
        return WebGLBridge.glGetShaderi(shader, pname);
    }

    public static String glGetString(int name) {
        flushCommands();
        return WebGLBridge.glGetString(name);
    }

    public static int glGetTexLevelParameteri(int target, int level, int pname) {
        flushCommands();
        return WebGLBridge.glGetTexLevelParameteri(target, level, pname);
    }

    public static int glGetUniformBlockIndex(int program, CharSequence uniformBlockName) {
        flushCommands();
        return WebGLBridge.glGetUniformBlockIndex(program, uniformBlockName.toString());
    }

    public static int glGetUniformLocation(int program, CharSequence name) {
        flushCommands();
        return WebGLBridge.glGetUniformLocation(program, name.toString());
    }

    public static void glLinkProgram(int program) {
        flushCommands();
        java.util.Arrays.fill(UNIFORM1I_CACHE, Integer.MIN_VALUE);
        WebGLBridge.glLinkProgram(program);
    }

    public static void glLogicOp(int opcode) {
        // WebGL 2.0 has no color logic op; keep as pure Java no-op to avoid JNI crossing.
    }

    public static void glPolygonMode(int face, int mode) {
        // WebGL 2.0 has no polygonMode; keep as pure Java no-op to avoid JNI crossing.
    }

    public static void glPolygonOffset(float factor, float units) {
        int fBits = Float.floatToRawIntBits(factor);
        int uBits = Float.floatToRawIntBits(units);
        if (polyOffsetValid && polyOffsetFactorBits == fBits && polyOffsetUnitsBits == uBits) {
            return;
        }
        polyOffsetValid = true;
        polyOffsetFactorBits = fBits;
        polyOffsetUnitsBits = uBits;
        emit2(OP_POLYGON_OFFSET, fBits, uBits);
    }

    public static void glQueryCounter(int id, int target) {
        flushCommands();
        WebGLBridge.glQueryCounter(id, target);
    }

    public static void glReadBuffer(int mode) {
        flushCommands();
        WebGLBridge.glReadBuffer(mode);
    }

    public static void glSamplerParameterf(int sampler, int pname, float param) {
        flushCommands();
        WebGLBridge.glSamplerParameterf(sampler, pname, param);
    }

    public static void glSamplerParameteri(int sampler, int pname, int param) {
        flushCommands();
        WebGLBridge.glSamplerParameteri(sampler, pname, param);
    }

    public static void glScissor(int x, int y, int width, int height) {
        if (scissorW >= 0 && scissorX == x && scissorY == y && scissorW == width && scissorH == height) return;
        scissorX = x;
        scissorY = y;
        scissorW = width;
        scissorH = height;
        emit4(OP_SCISSOR, x, y, width, height);
    }

    public static void glTexBuffer(int target, int internalformat, int buffer) {
        flushCommands();
        WebGLBridge.glTexBuffer(target, internalformat, buffer);
    }

    public static void glTexParameteri(int target, int pname, int param) {
        if (target == GL_TEXTURE_2D) {
            int unit = activeTextureUnit - GL_TEXTURE0;
            if (unit >= 0 && unit < BOUND_TEX_2D.length) {
                int tex = BOUND_TEX_2D[unit];
                if (tex > 0 && tex < TEX_PARAM_CACHE_CAP) {
                    int slot = texParamSlot(pname);
                    if (slot >= 0) {
                        int idx = tex * TEX_PARAM_SLOTS + slot;
                        if (TEX_PARAM_CACHE[idx] == param) return;
                        TEX_PARAM_CACHE[idx] = param;
                    }
                }
            }
        }
        emit3(OP_TEX_PARAMETERI, target, pname, param);
    }

    public static void glUniform1i(int location, int v0) {
        if (location > 0 && location < UNIFORM1I_CAP && v0 != Integer.MIN_VALUE) {
            if (UNIFORM1I_CACHE[location] == v0) return;
            UNIFORM1I_CACHE[location] = v0;
        }
        emit2(OP_UNIFORM1I, location, v0);
    }

    public static void glUniformBlockBinding(int program, int uniformBlockIndex, int uniformBlockBinding) {
        flushCommands();
        WebGLBridge.glUniformBlockBinding(program, uniformBlockIndex, uniformBlockBinding);
    }

    public static void glUseProgram(int program) {
        if (currentProgram == program) return;
        currentProgram = program;
        emit1(OP_USE_PROGRAM, program);
    }

    public static void glVertexAttribDivisor(int index, int divisor) {
        flushCommands();
        WebGLBridge.glVertexAttribDivisor(index, divisor);
    }

    public static void glVertexAttribIPointer(int index, int size, int type, int stride, long pointer) {
        flushCommands();
        WebGLBridge.glVertexAttribIPointer(index, size, type, stride, pointer);
    }

    public static void glVertexAttribPointer(int index, int size, int type, boolean normalized, int stride, long pointer) {
        flushCommands();
        WebGLBridge.glVertexAttribPointer(index, size, type, normalized, stride, pointer);
    }

    public static void glViewport(int x, int y, int width, int height) {
        if (viewportW >= 0 && viewportX == x && viewportY == y && viewportW == width && viewportH == height) return;
        viewportX = x;
        viewportY = y;
        viewportW = width;
        viewportH = height;
        emit4(OP_VIEWPORT, x, y, width, height);
    }

    public static void glStencilFuncSeparate(int face, int func, int ref, int mask) {
        flushCommands();
        WebGLBridge.glStencilFuncSeparate(face, func, ref, mask);
    }

    public static void glStencilMask(int mask) {
        flushCommands();
        WebGLBridge.glStencilMask(mask);
    }

    public static void glStencilMaskSeparate(int face, int mask) {
        flushCommands();
        WebGLBridge.glStencilMaskSeparate(face, mask);
    }

    public static void glStencilOpSeparate(int face, int sfail, int dpfail, int dppass) {
        flushCommands();
        WebGLBridge.glStencilOpSeparate(face, sfail, dpfail, dppass);
    }
}
