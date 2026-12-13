// One page is an integral number of 1024-texel rows for every supported TBO format.
const PAGE_BYTES = 16 * 1024;

/** Track sparse edits to a CPU shadow without allocating a range per chunk. */
export class TexelUploads {
  private readonly pages: Uint8Array;
  private first: number;
  private end = 0;

  constructor(size: number) {
    this.pages = new Uint8Array(Math.ceil(size / PAGE_BYTES));
    this.first = this.pages.length;
  }

  mark(offset: number, length: number): void {
    if (length <= 0) return;
    const first = Math.floor(offset / PAGE_BYTES);
    const end = Math.ceil((offset + length) / PAGE_BYTES);
    this.pages.fill(1, first, end);
    this.first = Math.min(this.first, first);
    this.end = Math.max(this.end, end);
  }

  flush(queue: GPUQueue, texture: GPUTexture, shadow: Uint8Array, bytesPerRow: number): void {
    if (this.first >= this.end) return;
    const rowsPerPage = PAGE_BYTES / bytesPerRow;
    let page = this.first;
    while (page < this.end) {
      if (!this.pages[page]) {
        page++;
        continue;
      }
      const start = page;
      while (page < this.end && this.pages[page]) page++;
      const y = start * rowsPerPage;
      const rows = Math.min(texture.height, page * rowsPerPage) - y;
      if (rows <= 0) break;
      const size = rows * bytesPerRow;
      let bytes: Uint8Array = shadow.subarray(start * PAGE_BYTES, start * PAGE_BYTES + size);
      if (bytes.byteLength < size) {
        const padded = new Uint8Array(size);
        padded.set(bytes);
        bytes = padded;
      }
      queue.writeTexture({ texture, origin: [0, y, 0] }, bytes, { bytesPerRow }, [texture.width, rows, 1]);
    }
    this.pages.fill(0, this.first, this.end);
    this.first = this.pages.length;
    this.end = 0;
  }
}
