package dev.mineweb.visibility.mixin;

import dev.mineweb.visibility.VisibilityBridge;
import java.util.Arrays;
import java.util.BitSet;
import net.minecraft.client.renderer.chunk.VisibilitySet;
import net.minecraft.core.Direction;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(targets = "net.minecraft.client.renderer.chunk.VisGraph", remap = false)
public abstract class VisGraphMixin {
    @Shadow(remap = false) @Final private BitSet bitSet;
    @Shadow(remap = false) private int empty;

    @Inject(method = "resolve()Lnet/minecraft/client/renderer/chunk/VisibilitySet;",
            at = @At("HEAD"), cancellable = true, remap = false)
    private void mineweb$resolveVisibility(CallbackInfoReturnable<VisibilitySet> cir) {
        // Leave the two constant-time cases to Minecraft.
        if (empty <= 0 || empty > 4096 - 256 || bitSet.length() > 4096) return;
        long[] cells = bitSet.toLongArray();
        if (cells.length < 64) cells = Arrays.copyOf(cells, 64);
        int pairs = VisibilityBridge.resolve(cells);
        if (pairs < 0) return;

        VisibilitySet visible = new VisibilitySet();
        Direction[] directions = Direction.values();
        for (int a = 0; a < directions.length; a++) {
            for (int b = a; b < directions.length; b++, pairs >>>= 1) {
                if ((pairs & 1) != 0) visible.set(directions[a], directions[b], true);
            }
        }
        // The original flood fill marks all reachable cells in the graph.
        bitSet.or(BitSet.valueOf(cells));
        cir.setReturnValue(visible);
    }
}
