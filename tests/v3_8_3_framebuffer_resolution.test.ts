import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  type PixelData,
  RESOLUTION_PRESETS,
  createEmptyGrid,
  resampleGridNearestNeighbor,
  rasterizeGrid,
  getCoreHeatmapRgb,
  FRAMEBUFFER_BACKGROUND,
} from '../src/lib/framebuffer.ts';
import { FramebufferStore } from '../src/store/framebufferStore.ts';

const px = (x: number, y: number, r = 200, g = 100, b = 50, coreId = 3): PixelData => ({
  x,
  y,
  r,
  g,
  b,
  coreId,
});

function presetOf(w: number, h: number) {
  const found = RESOLUTION_PRESETS.find((r) => r.width === w && r.height === h);
  assert.ok(found, `resolution preset ${w}x${h} must exist`);
  return found;
}

/** Minimal canvas stub: records the last ImageData drawn and captures size. */
class FakeImageData {
  public readonly data: Uint8ClampedArray;
  public readonly width: number;
  public readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

class FakeCanvas {
  public width: number;
  public height: number;
  public lastImageData: FakeImageData | null = null;
  public dataUrl = 'data:image/png;base64,FAKE';

  constructor(width = 300, height = 150) {
    this.width = width;
    this.height = height;
  }

  getContext() {
    return {
      createImageData: (w: number, h: number) => new FakeImageData(w, h),
      putImageData: (img: FakeImageData) => {
        this.lastImageData = img;
      },
    };
  }

  toDataURL() {
    return this.dataUrl;
  }
}

describe('v3.8.3 — Framebuffer nearest-neighbor resolution resampling', () => {
  it('upscales a fully covered 80x60 grid to 160x120 with nearest neighbors and no holes', () => {
    const small = createEmptyGrid(80, 60);
    for (let y = 0; y < 60; y++) {
      for (let x = 0; x < 80; x++) {
        small.pixels.set(y * 80 + x, px(x, y, 10 + x, 20 + y, 40, (x + y) % 64));
      }
    }
    assert.equal(small.pixels.size, 80 * 60);

    const big = resampleGridNearestNeighbor(small, 160, 120);
    assert.equal(big.width, 160);
    assert.equal(big.height, 120);
    // Full coverage must stay full coverage under nearest-neighbor upscaling.
    assert.equal(big.pixels.size, 160 * 120);

    // Spot-check the nearest-neighbor projection of several cells.
    const checkCell = (nx: number, ny: number) => {
      const sx = Math.floor((nx * 80) / 160);
      const sy = Math.floor((ny * 60) / 120);
      const src = small.pixels.get(sy * 80 + sx)!;
      const dst = big.pixels.get(ny * 160 + nx)!;
      assert.ok(dst, `destination cell ${nx},${ny} must be covered`);
      assert.equal(dst.x, nx);
      assert.equal(dst.y, ny);
      assert.deepEqual([dst.r, dst.g, dst.b, dst.coreId], [src.r, src.g, src.b, src.coreId]);
    };
    checkCell(0, 0);
    checkCell(31, 23);
    checkCell(159, 119);

    // The retired source grid is untouched.
    assert.equal(small.width, 80);
    assert.equal(small.pixels.size, 80 * 60);
    assert.equal(small.pixels.get(0)!.x, 0);
  });

  it('downscales a 320x240 grid to 80x60, dropping source detail without leaking coordinates', () => {
    const big = createEmptyGrid(320, 240);
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 320; x++) {
        big.pixels.set(y * 320 + x, px(x, y, x % 256, y % 256, 90, (x * y) % 64));
      }
    }

    const small = resampleGridNearestNeighbor(big, 80, 60);
    assert.equal(small.width, 80);
    assert.equal(small.height, 60);
    assert.equal(small.pixels.size, 80 * 60);

    // Every retained pixel is re-keyed to a valid in-grid destination cell and
    // carries its new coordinates — no stale 320x240 coordinates survive.
    small.pixels.forEach((p, key) => {
      assert.ok(p.x >= 0 && p.x < 80 && p.y >= 0 && p.y < 60);
      assert.equal(key, p.y * 80 + p.x);
    });

    const sx = Math.floor((40 * 320) / 80); // 160
    const sy = Math.floor((30 * 240) / 60); // 120
    const src = big.pixels.get(sy * 320 + sx)!;
    const dst = small.pixels.get(30 * 80 + 40)!;
    assert.deepEqual([dst.r, dst.g, dst.b, dst.coreId], [src.r, src.g, src.b, src.coreId]);
  });

  it('leaves uncovered regions empty after partial upscaling (background on export)', () => {
    const grid = createEmptyGrid(4, 4);
    // Only the top-left 2x2 block is covered.
    grid.pixels.set(0, px(0, 0, 255, 0, 0, 7));
    grid.pixels.set(1, px(1, 0, 0, 255, 0, 8));
    grid.pixels.set(4, px(0, 1, 0, 0, 255, 9));
    grid.pixels.set(5, px(1, 1, 10, 20, 30, 10));

    const up = resampleGridNearestNeighbor(grid, 8, 8);
    assert.equal(up.width, 8);
    // Top-left 4x4 region maps the covered 2x2 block; the rest stays empty.
    assert.equal(up.pixels.size, 16);
    assert.ok(up.pixels.has(0));
    assert.equal(up.pixels.get(0)!.r, 255);
    assert.equal(up.pixels.get(0)!.coreId, 7);
    // Cell (4, 4) samples source (2, 2) which was never written.
    assert.equal(up.pixels.has(4 * 8 + 4), false);

    const rgba = rasterizeGrid(up, 'rgb');
    const idx = (4 * 8 + 4) * 4;
    assert.deepEqual(
      [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]],
      [FRAMEBUFFER_BACKGROUND[0], FRAMEBUFFER_BACKGROUND[1], FRAMEBUFFER_BACKGROUND[2], 255]
    );
  });
});

describe('v3.8.3 — Store resolution switching interleaved with a live pixel stream', () => {
  let store: FramebufferStore;

  beforeEach(() => {
    store = new FramebufferStore();
  });

  it('rebuilds the grid atomically and refreshes pixel count, cores and fill rate', () => {
    const r160 = presetOf(160, 120);
    const r80 = presetOf(80, 60);
    store.setResolution(r160);
    // Pixels chosen so the 2:1 downscale lands them in distinct 80x60 cells.
    store.ingestPixels([px(0, 0, 1, 2, 3, 5), px(158, 118, 4, 5, 6, 11)]);
    assert.equal(store.state.pixelCount, 2);
    assert.equal(store.state.activeCoreCount, 2);

    store.setResolution(r80);
    assert.equal(store.state.resolution.width, 80);
    assert.equal(store.state.grid.width, 80);
    assert.equal(store.state.grid.height, 60);

    // (158,118) maps onto (79,59) under nearest neighbor; (0,0) stays put.
    assert.equal(store.state.pixelCount, 2);
    assert.equal(store.state.activeCoreCount, 2);
    assert.ok(store.getPixelAt(0, 0));
    const corner = store.getPixelAt(79, 59);
    assert.ok(corner);
    assert.equal(corner!.coreId, 11);
    assert.equal(store.getFillRate(), 2 / (80 * 60));
  });

  it('merges colliding source pixels when downscaling and recomputes stats', () => {
    store.setResolution(presetOf(80, 60));
    // Two distinct source cells. In a 40x30 target both project to (1,1):
    // floor(2*40/80)=1 and floor(3*40/80)=1. Strict nearest neighbor keeps the
    // anchor cell (2,2); pixel (3,3) is folded away rather than duplicated.
    store.ingestPixels([px(2, 2, 10, 10, 10, 4), px(3, 3, 20, 20, 20, 6)]);
    assert.equal(store.state.pixelCount, 2);
    assert.equal(store.state.activeCoreCount, 2);

    store.setResolution({ width: 40, height: 30, label: '40x30 (test)' });
    assert.equal(store.state.grid.width, 40);
    assert.equal(store.state.pixelCount, 1);
    const merged = store.getPixelAt(1, 1);
    assert.ok(merged);
    assert.deepEqual([merged!.r, merged!.g, merged!.b], [10, 10, 10]);
    assert.equal(merged!.coreId, 4);
    // Only core 4 survives the fold, so the active-core count is recomputed.
    assert.equal(store.state.activeCoreCount, 1);
    assert.equal(store.getFillRate(), 1 / (40 * 30));
  });

  it('clips post-switch writes to the new grid and never writes the retired grid', () => {
    const r160 = presetOf(160, 120);
    const r80 = presetOf(80, 60);
    store.setResolution(r160);
    store.ingestPixels([px(100, 90, 201, 202, 203, 13)]);
    const retiredGrid = store.state.grid;

    store.setResolution(r80);
    assert.notEqual(store.state.grid, retiredGrid);
    const retiredSizeBefore = retiredGrid.pixels.size;

    // Stream packet produced against the OLD 160x120 coordinate space:
    // (100,90) is out of range for 80x60 and must be dropped; (10,20) kept.
    store.ingestPixels([px(100, 90, 1, 1, 1, 13), px(10, 20, 9, 8, 7, 17)]);

    assert.equal(store.state.grid.width, 80);
    assert.equal(store.getPixelAt(100, 90), null);
    const kept = store.getPixelAt(10, 20);
    assert.ok(kept);
    assert.deepEqual([kept!.r, kept!.g, kept!.b, kept!.coreId], [9, 8, 7, 17]);
    assert.equal(store.state.pixelCount, store.state.grid.pixels.size);
    assert.equal(store.state.activeCoreCount, store.state.activeCores.size);

    // The retired old grid must be byte-for-byte untouched.
    assert.equal(retiredGrid.pixels.size, retiredSizeBefore);
    assert.equal(retiredGrid.width, 160);
    assert.equal(retiredGrid.pixels.get(90 * 160 + 100)!.r, 201);

    // Up-scale again: the post-switch pixel rides along into the new grid.
    store.setResolution(presetOf(320, 240));
    assert.equal(store.state.grid.width, 320);
    // (10,20) in 80x60 projects to (40,80) in 320x240.
    assert.ok(store.getPixelAt(40, 80));
    assert.equal(store.getPixelAt(100, 90), null); // clipped data never returns
    assert.equal(store.getFillRate(), store.state.pixelCount / (320 * 240));
  });

  it('serves resampled hover readouts from the new grid and background color on gaps', () => {
    store.setResolution(presetOf(80, 60));
    store.ingestPixels([px(2, 3, 123, 222, 11, 21)]);
    store.setResolution(presetOf(160, 120));

    const moved = store.getPixelAt(4, 6); // nearest neighbor of source (2,3)
    assert.ok(moved);
    assert.deepEqual([moved!.r, moved!.g, moved!.b], [123, 222, 11]);
    assert.equal(moved!.coreId, 21);

    // Uncovered cell reports no pixel (UI paints the shared background color).
    assert.equal(store.getPixelAt(150, 110), null);
    assert.equal(store.getPixelAt(159, 119), null);
  });
});

describe('v3.8.3 — Clear / view mode / PNG export share one live buffer', () => {
  let store: FramebufferStore;

  beforeEach(() => {
    store = new FramebufferStore();
    store.setResolution(presetOf(160, 120));
  });

  it('exports a pixel-identical blank frame after clear (no overlays)', () => {
    store.ingestPixels([px(0, 0, 255, 255, 255, 1), px(5, 6, 10, 20, 30, 2)]);
    assert.equal(store.state.pixelCount, 2);

    store.clear();
    assert.equal(store.state.pixelCount, 0);
    assert.equal(store.state.activeCoreCount, 0);
    assert.equal(store.getFillRate(), 0);
    assert.equal(store.getPixelAt(0, 0), null);

    const canvas = new FakeCanvas(999, 999); // deliberately wrong size
    store.renderToCanvas(canvas as unknown as HTMLCanvasElement);
    assert.equal(canvas.width, 160);
    assert.equal(canvas.height, 120);
    const drawn = canvas.lastImageData!;
    assert.equal(drawn.width, 160);
    assert.equal(drawn.height, 120);

    const expected = rasterizeGrid(store.state.grid, 'rgb');
    assert.equal(drawn.data.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.equal(drawn.data[i], expected[i], `blank frame byte ${i}`);
    }
    // Every cell is background, fully opaque.
    for (let i = 0; i < drawn.data.length; i += 4) {
      assert.deepEqual(
        [drawn.data[i], drawn.data[i + 1], drawn.data[i + 2], drawn.data[i + 3]],
        [FRAMEBUFFER_BACKGROUND[0], FRAMEBUFFER_BACKGROUND[1], FRAMEBUFFER_BACKGROUND[2], 255]
      );
    }
  });

  it('renders PNG export from the same RGBA snapshot as the on-screen canvas', () => {
    store.ingestPixels([px(12, 34, 180, 60, 240, 9), px(0, 0, 1, 2, 3, 10)]);

    const canvas = new FakeCanvas();
    store.renderToCanvas(canvas as unknown as HTMLCanvasElement);

    // Minimal DOM stub just for the export path.
    const exportCanvas = new FakeCanvas();
    const prevDocument = (globalThis as { document?: Document }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: () => exportCanvas,
    };
    try {
      const url = store.exportPngDataUrl();
      assert.equal(url, exportCanvas.dataUrl);
    } finally {
      (globalThis as { document?: Document }).document = prevDocument;
    }

    // The exported raster equals the displayed raster byte for byte.
    const exported = exportCanvas.lastImageData!;
    const displayed = canvas.lastImageData!;
    assert.equal(exported.width, displayed.width);
    assert.equal(exported.height, displayed.height);
    for (let i = 0; i < displayed.data.length; i++) {
      assert.equal(exported.data[i], displayed.data[i]);
    }
  });

  it('heatmap view mode repaints from the untouched grid using core palette colors', () => {
    store.ingestPixels([px(7, 8, 33, 44, 55, 15)]);
    const gridBefore = store.state.grid;

    store.setViewMode('heatmap');
    const rgba = store.getRgbaSnapshot();
    const [hr, hg, hb] = getCoreHeatmapRgb(15);
    const idx = (8 * 160 + 7) * 4;
    assert.deepEqual([rgba[idx], rgba[idx + 1], rgba[idx + 2]], [hr, hg, hb]);

    // Grid contents are untouched by a view-mode switch; RGB mode restores raw color.
    assert.equal(store.state.grid, gridBefore);
    store.setViewMode('rgb');
    const rgbRgba = store.getRgbaSnapshot();
    assert.deepEqual(
      [rgbRgba[idx], rgbRgba[idx + 1], rgbRgba[idx + 2]],
      [33, 44, 55]
    );
  });
});
