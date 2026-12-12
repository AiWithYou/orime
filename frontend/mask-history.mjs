const TILE = 64;

function readTile(ctx, offset) {
  const { width, height } = ctx.canvas;
  const x = offset % width,
    y = Math.floor(offset / width);
  return ctx.getImageData(
    x,
    y,
    Math.min(TILE, width - x),
    Math.min(TILE, height - y),
  );
}

function hasAlpha({ data }) {
  for (let i = 3; i < data.length; i += 4) if (data[i]) return true;
  return false;
}

// A tile's key is the pixel offset of its top left corner in the source.
export class MaskHistory {
  #past = [];
  #future = [];
  #candidates = new Set();
  #stroke;
  #limit;

  constructor(limit = 64 * 1024 ** 2) {
    this.#limit = limit;
  }
  get canUndo() {
    return this.#past.length > 0;
  }
  get canRedo() {
    return this.#future.length > 0;
  }

  setLimit(bytes) {
    this.#limit = bytes;
    let total = [...this.#past, ...this.#future].reduce(
      (sum, item) => sum + item.bytes,
      0,
    );
    while (
      this.#past.length + this.#future.length > 1 &&
      (total > bytes || this.#past.length + this.#future.length > 12)
    ) {
      const stack = this.#past.length > 1 ? this.#past : this.#future;
      total -= stack.shift().bytes;
    }
  }

  load({ data, width, height }) {
    this.#candidates.clear();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!data[(y * width + x) * 4 + 3]) continue;
        this.#candidates.add((y - (y % TILE)) * width + x - (x % TILE));
        x += TILE - (x % TILE) - 1;
      }
    }
    return this.#candidates.size > 0;
  }

  begin() {
    this.#stroke = { tiles: new Map(), bytes: 0 };
  }
  #save(ctx, offset) {
    if (this.#stroke.tiles.has(offset)) return;
    const pixels = readTile(ctx, offset);
    this.#stroke.tiles.set(offset, pixels);
    this.#stroke.bytes += pixels.data.byteLength;
  }

  capture(ctx, [x0, y0], [x1, y1], radius) {
    const { width, height } = ctx.canvas;
    const r = radius + 2; // Include antialiased edges.
    const dx = x1 - x0,
      dy = y1 - y0;
    const first = (n) => Math.max(0, Math.floor(n / TILE) * TILE);
    // Limit each horizontal strip to the segment crossing it, even if the
    // pointer jumped all the way across the image between two events.
    const bottom = Math.min(height, Math.max(y0, y1) + r);
    for (let y = first(Math.min(y0, y1) - r); y < bottom; y += TILE) {
      const at = (row) => x0 + dx * Math.max(0, Math.min(1, (row - y0) / dy));
      const a = dy ? at(y - r) : x0;
      const b = dy ? at(y + TILE + r) : x1;
      const right = Math.min(width, Math.max(a, b) + r);
      for (let x = first(Math.min(a, b) - r); x < right; x += TILE)
        this.#save(ctx, y * width + x);
    }
  }

  #push() {
    if (this.#stroke.bytes) {
      this.#future.length = 0;
      this.#past.push(this.#stroke);
      this.setLimit(this.#limit);
    }
    this.#stroke = null;
  }
  #hasInk(ctx) {
    // Stroke bounds may touch transparent tiles. Resolve them lazily.
    for (const offset of this.#candidates) {
      if (hasAlpha(readTile(ctx, offset))) return true;
      this.#candidates.delete(offset);
    }
    return false;
  }
  commit(ctx, erase) {
    for (const offset of this.#stroke.tiles.keys())
      this.#candidates.add(offset);
    this.#push();
    return erase ? this.#hasInk(ctx) : this.#candidates.size > 0;
  }
  clear(ctx) {
    this.begin();
    for (const offset of this.#candidates) this.#save(ctx, offset);
    this.#push();
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    this.#candidates.clear();
  }
  #swap(ctx, from, to) {
    const item = from.pop();
    if (!item) return this.#hasInk(ctx);
    const width = ctx.canvas.width;
    for (const [offset, pixels] of item.tiles) {
      item.tiles.set(offset, readTile(ctx, offset));
      ctx.putImageData(pixels, offset % width, Math.floor(offset / width));
      if (hasAlpha(pixels)) this.#candidates.add(offset);
      else this.#candidates.delete(offset);
    }
    to.push(item);
    return this.#hasInk(ctx);
  }
  undo(ctx) {
    return this.#swap(ctx, this.#past, this.#future);
  }
  redo(ctx) {
    return this.#swap(ctx, this.#future, this.#past);
  }
}
