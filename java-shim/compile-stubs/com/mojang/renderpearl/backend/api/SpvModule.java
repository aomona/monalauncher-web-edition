package com.mojang.renderpearl.backend.api;

import com.mojang.renderpearl.api.pipeline.ShaderType;
import com.mojang.renderpearl.util.ShaderCompileException;
import java.nio.ByteBuffer;
import java.util.List;

public interface SpvModule extends AutoCloseable {
    @Override
    void close();
    ByteBuffer spv();
    ShaderType type();
    Reflection reflect() throws ShaderCompileException;
    Reflection getReflectionInfoIfAvailable();

    interface Reflection {
        List<InterfaceVariable> inputs();
        List<InterfaceVariable> outputs();
        List<Descriptor> descriptors(int set);
        List<Descriptor> descriptors();
        List<PushConstant> pushConstants();

        interface Descriptor {
            String name();
            Type type();
            int resourceType();
            int descriptorSetIndex();
            void descriptorSetIndex(int set);
            int binding();
            void binding(int binding);
        }

        interface InterfaceVariable {
            String name();
            Type type();
            int location();
            void location(int location);
            default boolean hasDecoration(int decoration) { return false; }
            int decoration(int decoration);
        }

        interface PushConstant {
            int size();
        }

        interface Type {
            int baseType();
            int dimensions();
            int vectorSize();
            int arrayDimensions();
            int arrayLength(int dim);
        }
    }
}
