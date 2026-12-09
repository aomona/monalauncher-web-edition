package com.mojang.renderpearl.api.commands;

import com.mojang.renderpearl.api.textures.GpuTextureView;

public interface RenderPass {
    record RenderArea(int x, int y, int width, int height) {
        public boolean fillsTexture(GpuTextureView view) {
            return x == 0 && y == 0 && width == view.getWidth(0) && height == view.getHeight(0);
        }
    }
}
