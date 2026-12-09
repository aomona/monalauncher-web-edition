package io.netty.buffer;

import io.netty.util.ReferenceCounted;
import java.nio.charset.Charset;

public abstract class ByteBuf implements ReferenceCounted {
    public abstract int readableBytes();
    public abstract boolean isReadable();
    public abstract int readerIndex();
    public abstract ByteBuf readerIndex(int readerIndex);
    public abstract byte getByte(int index);
    public abstract byte readByte();
    public abstract short readUnsignedByte();
    public abstract int readUnsignedShort();
    public abstract int readInt();
    public abstract long readLong();
    public abstract ByteBuf readBytes(byte[] dst);
    public abstract ByteBuf readSlice(int length);
    public abstract ByteBuf readRetainedSlice(int length);
    public abstract ByteBuf writeByte(int value);
    public abstract ByteBuf writeShort(int value);
    public abstract ByteBuf writeLong(long value);
    public abstract ByteBuf writeBytes(byte[] src);
    public abstract ByteBuf writeBytes(ByteBuf src);
    public abstract ByteBuf writeBytes(ByteBuf src, int length);
    public abstract ByteBuf discardReadBytes();
    public abstract ByteBuf markReaderIndex();
    public abstract ByteBuf resetReaderIndex();
    public abstract int indexOf(int fromIndex, int toIndex, byte value);
    public abstract String toString(Charset charset);
    public abstract ByteBuf retainedDuplicate();
    @Override public abstract ByteBuf retain();
    @Override public abstract boolean release();
}
