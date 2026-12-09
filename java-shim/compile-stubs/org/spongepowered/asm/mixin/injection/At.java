package org.spongepowered.asm.mixin.injection;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.CLASS)
public @interface At {
    String value();
    String target() default "";
    int opcode() default -1;
    int ordinal() default -1;
    boolean remap() default true;
}
