package com.mojang.renderpearl.api.pipeline;

import com.mojang.renderpearl.api.GpuFormat;
import it.unimi.dsi.fastutil.bytes.ByteList;
import java.util.List;

public class RenderPassLayout {
    public static final int MAXIMUM_ATTACHMENTS = 16;
    public static final int MAXIMUM_SUBPASSES = 16;
    public static final int MAX_COLOR_ATTACHMENTS = 8;
    public static final int MAX_INPUT_ATTACHMENTS = 8;
    public static final int ATTACHMENT_UNUSED = -1;

    public String name() { return ""; }
    public List<GpuFormat> attachmentFormats() { return List.of(); }
    public List<Subpass> subpasses() { return List.of(); }
    public Subpass subpass(int index) { return null; }

    public static class Subpass {
        public String name() { return ""; }
        public RenderPassLayout renderPassLayout() { return null; }
        public int index() { return 0; }
        public ByteList inputAttachments() { return null; }
        public ByteList colorAttachments() { return null; }
        public int depthStencilAttachment() { return ATTACHMENT_UNUSED; }
    }
}
