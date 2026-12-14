package org.lwjgl.opengl;

import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import java.util.HashMap;
import java.util.Map;

/**
 * Compatibility shim for LWJGL GL15 buffer object calls used by third-party Fabric mods
 * (e.g. Xaero's Minimap / World Map PixelBuffers), delegating to GL33C.
 */
public class GL15 {
    public static final int GL_ARRAY_BUFFER = GL33C.GL_ARRAY_BUFFER;
    public static final int GL_ELEMENT_ARRAY_BUFFER = GL33C.GL_ELEMENT_ARRAY_BUFFER;
    public static final int GL_PIXEL_PACK_BUFFER = GL33C.GL_PIXEL_PACK_BUFFER;
    public static final int GL_PIXEL_UNPACK_BUFFER = GL33C.GL_PIXEL_UNPACK_BUFFER;

    public static final int GL_READ_ONLY = 0x88B8;
    public static final int GL_WRITE_ONLY = 0x88B9;
    public static final int GL_READ_WRITE = 0x88BA;

    public static final int GL_STREAM_DRAW = GL33C.GL_STREAM_DRAW;
    public static final int GL_STREAM_READ = GL33C.GL_STREAM_READ;
    public static final int GL_STREAM_COPY = GL33C.GL_STREAM_COPY;
    public static final int GL_STATIC_DRAW = GL33C.GL_STATIC_DRAW;
    public static final int GL_STATIC_READ = GL33C.GL_STATIC_READ;
    public static final int GL_STATIC_COPY = GL33C.GL_STATIC_COPY;
    public static final int GL_DYNAMIC_DRAW = GL33C.GL_DYNAMIC_DRAW;
    public static final int GL_DYNAMIC_READ = GL33C.GL_DYNAMIC_READ;
    public static final int GL_DYNAMIC_COPY = GL33C.GL_DYNAMIC_COPY;

    public static final int GL_BUFFER_SIZE = 0x8764;
    public static final int GL_BUFFER_USAGE = 0x8765;
    public static final int GL_BUFFER_ACCESS = 0x88BB;
    public static final int GL_BUFFER_MAPPED = 0x88BC;

    private static final Map<Integer, Integer> BOUND_BUFFERS = new HashMap<>();
    private static final Map<Integer, Long> BUFFER_SIZES = new HashMap<>();

    protected GL15() {}

    public static int glGenBuffers() {
        return GL33C.glGenBuffers();
    }

    public static void glGenBuffers(IntBuffer buffers) {
        if (buffers == null) return;
        for (int i = buffers.position(), lim = buffers.limit(); i < lim; i++) {
            buffers.put(i, GL33C.glGenBuffers());
        }
    }

    public static void glGenBuffers(int[] buffers) {
        if (buffers == null) return;
        for (int i = 0; i < buffers.length; i++) {
            buffers[i] = GL33C.glGenBuffers();
        }
    }

    public static void glBindBuffer(int target, int buffer) {
        BOUND_BUFFERS.put(target, buffer);
        GL33C.glBindBuffer(target, buffer);
    }

    public static void glBufferData(int target, long size, int usage) {
        int id = BOUND_BUFFERS.getOrDefault(target, 0);
        if (id != 0) BUFFER_SIZES.put(id, size);
        GL33C.glBufferData(target, size, usage);
    }

    public static void glBufferData(int target, ByteBuffer data, int usage) {
        int id = BOUND_BUFFERS.getOrDefault(target, 0);
        if (id != 0 && data != null) BUFFER_SIZES.put(id, (long) data.remaining());
        GL33C.glBufferData(target, data, usage);
    }

    public static void glBufferSubData(int target, long offset, ByteBuffer data) {
        GL33C.glBufferSubData(target, offset, data);
    }

    public static ByteBuffer glMapBuffer(int target, int access) {
        int id = BOUND_BUFFERS.getOrDefault(target, 0);
        long size = id != 0 ? BUFFER_SIZES.getOrDefault(id, 0L) : 0L;
        if (size <= 0L) return null;
        return GL33C.glMapBufferRange(target, 0L, size, translateAccess(access));
    }

    public static ByteBuffer glMapBuffer(int target, int access, ByteBuffer old_buffer) {
        long size = old_buffer != null ? old_buffer.capacity() : 0L;
        if (size <= 0L) {
            return glMapBuffer(target, access);
        }
        return GL33C.glMapBufferRange(target, 0L, size, translateAccess(access));
    }

    public static ByteBuffer glMapBuffer(int target, int access, long length, ByteBuffer old_buffer) {
        if (length <= 0L) return null;
        return GL33C.glMapBufferRange(target, 0L, length, translateAccess(access));
    }

    public static boolean glUnmapBuffer(int target) {
        return GL33C.glUnmapBuffer(target);
    }

    public static void glDeleteBuffers(int buffer) {
        BUFFER_SIZES.remove(buffer);
        BOUND_BUFFERS.entrySet().removeIf(e -> e.getValue() == buffer);
        GL33C.glDeleteBuffers(buffer);
    }

    public static void glDeleteBuffers(IntBuffer buffers) {
        if (buffers == null) return;
        for (int i = buffers.position(), lim = buffers.limit(); i < lim; i++) {
            glDeleteBuffers(buffers.get(i));
        }
    }

    public static void glDeleteBuffers(int[] buffers) {
        if (buffers == null) return;
        for (int buffer : buffers) {
            glDeleteBuffers(buffer);
        }
    }

    private static int translateAccess(int access) {
        return switch (access) {
            case GL_READ_ONLY -> GL33C.GL_MAP_READ_BIT;
            case GL_WRITE_ONLY -> GL33C.GL_MAP_WRITE_BIT;
            case GL_READ_WRITE -> GL33C.GL_MAP_READ_BIT | GL33C.GL_MAP_WRITE_BIT;
            default -> GL33C.GL_MAP_READ_BIT | GL33C.GL_MAP_WRITE_BIT;
        };
    }
}
