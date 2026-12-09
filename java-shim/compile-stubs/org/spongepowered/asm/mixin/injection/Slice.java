package org.spongepowered.asm.mixin.injection;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.CLASS)
public @interface Slice {
    String id() default "";
    At from() default @At("HEAD");
    At to() default @At("TAIL");
}
