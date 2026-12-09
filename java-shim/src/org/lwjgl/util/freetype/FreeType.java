package org.lwjgl.util.freetype;

import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import org.lwjgl.PointerBuffer;
import org.lwjgl.system.SharedLibrary;

public final class FreeType {
    private FreeType() {}

    public static final int FT_LOAD_DEFAULT = 0;
    public static final int FT_LOAD_NO_SCALE = 1;
    public static final int FT_LOAD_NO_HINTING = 2;
    public static final int FT_LOAD_RENDER = 4;
    public static final int FT_LOAD_NO_BITMAP = 8;
    public static final int FT_LOAD_VERTICAL_LAYOUT = 16;
    public static final int FT_LOAD_FORCE_AUTOHINT = 32;
    public static final int FT_LOAD_CROP_BITMAP = 64;
    public static final int FT_LOAD_PEDANTIC = 128;
    public static final int FT_LOAD_IGNORE_GLOBAL_ADVANCE_WIDTH = 512;
    public static final int FT_LOAD_NO_RECURSE = 1024;
    public static final int FT_LOAD_IGNORE_TRANSFORM = 2048;
    public static final int FT_LOAD_MONOCHROME = 4096;
    public static final int FT_LOAD_LINEAR_DESIGN = 8192;
    public static final int FT_LOAD_SBITS_ONLY = 16384;
    public static final int FT_LOAD_NO_AUTOHINT = 32768;
    public static final int FT_LOAD_COLOR = 1048576;
    public static final int FT_LOAD_COMPUTE_METRICS = 2097152;
    public static final int FT_LOAD_BITMAP_METRICS_ONLY = 4194304;
    public static final int FT_LOAD_NO_SVG = 16777216;
    public static final int FT_LOAD_ADVANCE_ONLY = 256;
    public static final int FT_LOAD_SVG_ONLY = 8388608;
    public static final int FT_Err_Ok = 0;
    public static final int FT_Err_Cannot_Open_Resource = 1;
    public static final int FT_Err_Unknown_File_Format = 2;
    public static final int FT_Err_Invalid_Argument = 6;
    public static final int FT_Err_Invalid_Glyph_Index = 16;
    public static final int FT_PIXEL_MODE_NONE = 0;
    public static final int FT_PIXEL_MODE_MONO = 1;
    public static final int FT_PIXEL_MODE_GRAY = 2;
    public static final int FT_PIXEL_MODE_GRAY2 = 3;
    public static final int FT_PIXEL_MODE_GRAY4 = 4;
    public static final int FT_PIXEL_MODE_LCD = 5;
    public static final int FT_PIXEL_MODE_LCD_V = 6;
    public static final int FT_PIXEL_MODE_BGRA = 7;
    public static final int FT_PIXEL_MODE_MAX = 8;

    public static final int FT_ENCODING_UNICODE = 0x756E6963; // 'unic'
    private static final SharedLibrary LIBRARY = SharedLibrary.browser("freetype");

    public static SharedLibrary getLibrary() { return LIBRARY; }
    public static int FT_Init_FreeType(PointerBuffer output) {
        long library = FreeTypeBridge.initFreeType();
        if (library == 0) return FT_Err_Cannot_Open_Resource;
        output.put(output.position(), library);
        return FT_Err_Ok;
    }
    public static int FT_Done_Library(long library) { return FreeTypeBridge.doneLibrary(library); }
    public static int FT_New_Memory_Face(long library, ByteBuffer font, long faceIndex, PointerBuffer output) {
        byte[] bytes;
        int offset;
        int length = font.remaining();
        if (font.hasArray()) {
            bytes = font.array();
            offset = font.arrayOffset() + font.position();
        } else {
            bytes = new byte[length];
            font.duplicate().get(bytes);
            offset = 0;
        }
        long face = FreeTypeBridge.newMemoryFace(library, bytes, offset, length, faceIndex);
        if (face == 0) return FT_Err_Unknown_File_Format;
        output.put(output.position(), face);
        return FT_Err_Ok;
    }
    public static int FT_Done_Face(FT_Face face) {
        try {
            return FreeTypeBridge.doneFace(face.address());
        } finally {
            face.glyph().bitmap().free();
        }
    }
    public static int FT_Select_Charmap(FT_Face face, int encoding) {
        return FreeTypeBridge.selectCharmap(face.address(), encoding);
    }
    public static int FT_Set_Pixel_Sizes(FT_Face face, int width, int height) {
        return FreeTypeBridge.setPixelSizes(face.address(), width, height);
    }
    public static String FT_Get_Font_Format(FT_Face face) { return FreeTypeBridge.getFontFormat(face.address()); }
    public static long FT_Get_First_Char(FT_Face face, IntBuffer glyphIndex) {
        int[] output = new int[1];
        long charCode = FreeTypeBridge.getFirstChar(face.address(), output);
        glyphIndex.put(glyphIndex.position(), output[0]);
        return charCode;
    }
    public static long FT_Get_Next_Char(FT_Face face, long charCode, IntBuffer glyphIndex) {
        int[] output = new int[1];
        long next = FreeTypeBridge.getNextChar(face.address(), charCode, output);
        glyphIndex.put(glyphIndex.position(), output[0]);
        return next;
    }
    public static synchronized int FT_Load_Glyph(FT_Face face, int glyphIndex, int flags) {
        int[] metrics = new int[5];
        int status = FreeTypeBridge.loadGlyph(face.address(), glyphIndex, flags, metrics);
        if (status == FT_Err_Ok) {
            byte[] bitmap = FreeTypeBridge.getLastGlyphBitmap();
            face.glyph().update(metrics, bitmap);
        }
        return status;
    }
    public static void FT_Set_Transform(FT_Face face, FT_Matrix matrix, FT_Vector delta) {
        face.glyph().offset(delta == null ? 0 : delta.x(), delta == null ? 0 : delta.y());
    }
    public static String FT_Error_String(int error) {
        return switch (error) {
            case FT_Err_Ok -> "no error";
            case FT_Err_Cannot_Open_Resource -> "cannot open resource";
            case FT_Err_Unknown_File_Format -> "unknown file format";
            case FT_Err_Invalid_Argument -> "invalid argument";
            case FT_Err_Invalid_Glyph_Index -> "invalid glyph index";
            default -> "FreeType error " + error;
        };
    }
}
