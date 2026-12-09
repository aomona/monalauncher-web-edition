package dev.mineweb.webgpu.mixin;

import com.mojang.renderpearl.api.device.BackendCreationException;
import com.mojang.renderpearl.api.device.GpuDebugOptions;
import com.mojang.renderpearl.api.device.GpuDevice;
import com.mojang.renderpearl.backend.vulkan.VulkanBackend;
import com.mojang.renderpearl.backend.webgpu.WebGpuBackend;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(value = VulkanBackend.class, remap = false)
public class VulkanBackendMixin {
    private static boolean isWebGpuActive() {
        return "webgpu".equals(System.getProperty("mineweb.graphicsBackend"));
    }

    @Inject(method = "getName()Ljava/lang/String;", at = @At("HEAD"), cancellable = true, remap = false)
    private void mineweb$getName(CallbackInfoReturnable<String> cir) {
        if (isWebGpuActive()) {
            cir.setReturnValue(WebGpuBackend.INSTANCE.getName());
        }
    }

    @Inject(method = "loadLibrary()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void mineweb$loadLibrary(CallbackInfo ci) throws BackendCreationException {
        if (isWebGpuActive()) {
            WebGpuBackend.INSTANCE.loadLibrary();
            ci.cancel();
        }
    }

    @Inject(method = "unloadLibrary()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void mineweb$unloadLibrary(CallbackInfo ci) {
        if (isWebGpuActive()) {
            WebGpuBackend.INSTANCE.unloadLibrary();
            ci.cancel();
        }
    }

    @Inject(
        method = "checkBackendAvailable()Lcom/mojang/renderpearl/api/device/BackendCreationException;",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private static void mineweb$checkBackendAvailable(CallbackInfoReturnable<BackendCreationException> cir) {
        if (isWebGpuActive()) {
            cir.setReturnValue(WebGpuBackend.checkAvailable());
        }
    }

    @Inject(method = "createWindow(Ljava/lang/String;IIJ)J", at = @At("HEAD"), cancellable = true, remap = false)
    private void mineweb$createWindow(String title, int width, int height, long flags, CallbackInfoReturnable<Long> cir) {
        if (isWebGpuActive()) {
            cir.setReturnValue(WebGpuBackend.INSTANCE.createWindow(title, width, height, flags));
        }
    }

    @Inject(
        method = "createDevice(Ljava/lang/String;ILcom/mojang/renderpearl/api/device/GpuDebugOptions;)Lcom/mojang/renderpearl/api/device/GpuDevice;",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private void mineweb$createDevice(
        String appName,
        int appVersion,
        GpuDebugOptions debugOptions,
        CallbackInfoReturnable<GpuDevice> cir
    ) throws BackendCreationException {
        if (isWebGpuActive()) {
            cir.setReturnValue(WebGpuBackend.INSTANCE.createDevice(appName, appVersion, debugOptions));
        }
    }
}
