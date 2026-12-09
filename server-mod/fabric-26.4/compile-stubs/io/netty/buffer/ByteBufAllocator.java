package io.netty.buffer;

public interface ByteBufAllocator {
    ByteBuf buffer();
    ByteBuf buffer(int initialCapacity);
    ByteBuf ioBuffer();
    ByteBuf ioBuffer(int initialCapacity);
}
