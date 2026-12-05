/**
 * v3.9 — Framebuffer resolution-switch preservation & safe stream interleaving.
 *
 * Runs fully locally with the built-in Node test runner (no browser, no native
 * deps):
 *   node --test tests/v3_9_framebuffer_resample.test.ts
 *
 * Covers the three required paths:
 *   1. nearest-neighbor upscaling AND downscaling resampling;
 *   2. resolution switch safely interleaved with a live pixel stream
 *      (stale old-coordinate packets clipped, new-coordinate packets land in
 *      the freshly swapped grid, retired grid never written back);
 *   3. clear -> export blank background frame, plus export/screen byte parity
 *      and RGB/heatmap sharing one live buffer.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  type PixelData,
  RESOLUTION_PRESETS,
  createEmptyGrid,
  resampleGridNearestNeighbor,
  rasterizeGrid,
  rgbToHex,
  FRAMEBUFFER_BACKGROUND,
  getCoreHeatmapRgb,
  encodeBinaryPixelPacket,
  parseBinaryPixelChunk,
} from '../src/lib/framebuffer.ts';
import { FramebufferStore, FRAMEBUFFER_BACKGROUND_HEX } from '../src/store/framebufferStore.ts';

const px = (
  x: number,
  y: number,
  r = 200,
  g = 100,
  b = 50,
  coreId = 3
): PixelData => ({ x, y, r, g, b, coreId });

const presetOf = (w: number, h: number) => {
  const found = RESOLUTION_PRESETS.find((r) => r.width === w && r.height === h);
  assert.ok(found, `resolution preset ${w}x${h} must exist`);
  return found;
};

/** Minimal ImageData stand-in recording the RGBA bytes handed to putImageData. */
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

/** Minimal canvas stub: sizes are mutable and the last drawn ImageData is kept. */
class FakeCanvas {
  public width: number;
  public height: number;
  public lastImageData: FakeImageData | null = null;
  public dataUrl = 'data:image/png;base64,FAKE-PNG';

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

  toDataURL(): string {
    return this.dataUrl;
  }
}

const bgBytes = (): [number, number, number, number] => [
  FRAMEBUFFER_BACKGROUND[0],
  FRAMEBUFFER_BACKGROUND[1],
  FRAMEBUFFER_BACKGROUND[2],
  255,
];

describe('v3.9 — nearest-neighbor resampling primitives (upscale & downscale)', () => {
  it('upscales a fully covered 80x60 grid to 160x120 with no holes and exact projections', () => {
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
    // Full coverage must survive nearest-neighbor upscaling.
    assert.equal(big.pixels.size, 160 * 120);

    // Every retained pixel is re-keyed to its NEW coordinate.
    for (const [key, p] of big.pixels) {
      assert.equal(key, p.y * big.width + p.x);
      assert.ok(p.x >= 0 && p.x < 160 && p.y >= 0 && p.y < 120);
    }

    // Canonical nearest-neighbor projections (destination -> source).
    const check = (nx: number, ny: number, sx: number, sy: number) => {
      const dst = big.pixels.get(ny * 160 + nx)!;
      const src = small.pixels.get(sy * 80 + sx)!;
      assert.ok(dst, `destination (${nx},${ny}) must be covered`);
      assert.equal(dst.x, nx);
      assert.equal(dst.y, ny);
      assert.deepEqual([dst.r, dst.g, dst.b, dst.coreId], [src.r, src.g, src.b, src.coreId]);
    };
    check(0, 0, 0, 0);
    check(31, 23, Math.floor((31 * 80) / 160), Math.floor((23 * 60) / 120)); // (15,11)
    check(159, 119, 79, 59);

    // Concrete edge values: dst(159,119) <- src(79,59).
    const corner = big.pixels.get(119 * 160 + 159)!;
    assert.deepEqual([corner.r, corner.g, corner.b, corner.coreId], [89, 79, 40, (79 + 59) % 64]);

    // The source grid is never mutated or re-keyed.
    assert.equal(small.width, 80);
    assert.equal(small.height, 60);
    assert.equal(small.pixels.size, 80 * 60);
    assert.equal(small.pixels.get(59 * 80 + 79)!.x, 79);
    assert.equal(small.pixels.get(0)!.r, 10);
  });

  it('downscales a fully covered 320x240 grid to 80x60 and drops source detail without leaking coordinates', () => {
    const huge = createEmptyGrid(320, 240);
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 320; x++) {
        huge.pixels.set(y * 320 + x, px(x, y, x % 256, y % 256, 90, (x * y) % 64));
      }
    }

    const small = resampleGridNearestNeighbor(huge, 80, 60);
    assert.equal(small.width, 80);
    assert.equal(small.height, 60);
    assert.equal(small.pixels.size, 80 * 60);

    small.pixels.forEach((p, key) => {
      assert.ok(p.x >= 0 && p.x < 80 && p.y >= 0 && p.y < 60);
      assert.equal(key, p.y * 80 + p.x);
    });

    // dst(40,30) samples src floor(40*320/80)=160, floor(30*240/60)=120.
    const dst = small.pixels.get(30 * 80 + 40)!;
    const src = huge.pixels.get(120 * 320 + 160)!;
    assert.deepEqual([dst.r, dst.g, dst.b, dst.coreId], [src.r, src.g, src.b, src.coreId]);
    assert.deepEqual([dst.r, dst.g, dst.b], [160, 120, 90]);
    assert.equal(dst.coreId, (160 * 120) % 64);

    // Edge dst(79,59) <- src(316,236), still inside the new grid's keys.
    const edge = small.pixels.get(59 * 80 + 79)!;
    assert.equal(edge.x, 79);
    assert.equal(edge.y, 59);
    assert.deepEqual([edge.r, edge.g], [316 % 256, 236 % 256]);
  });

  it('keeps partial coverage sparse on upscale and paints uncovered cells with the background', () => {
    const grid = createEmptyGrid(4, 4);
    grid.pixels.set(0, px(0, 0, 255, 0, 0, 7));
    grid.pixels.set(1, px(1, 0, 0, 255, 0, 8));
    grid.pixels.set(4, px(0, 1, 0, 0, 255, 9));
    grid.pixels.set(5, px(1, 1, 10, 20, 30, 10));

    const up = resampleGridNearestNeighbor(grid, 8, 8);
    assert.equal(up.width, 8);
    // The covered 2x2 source block projects onto the top-left 4x4 dest block.
    assert.equal(up.pixels.size, 16);
    assert.ok(up.pixels.has(0));
    assert.equal(up.pixels.get(0)!.r, 255);
    assert.equal(up.pixels.get(0)!.coreId, 7);
    // Cell (4,4) samples source (2,2), which was never written.
    assert.equal(up.pixels.has(4 * 8 + 4), false);

    const rgba = rasterizeGrid(up, 'rgb');
    const idx = (4 * 8 + 4) * 4;
    assert.deepEqual([rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]], bgBytes());
    // Covered cell (0,0) keeps its raw RGB and full opacity.
    assert.deepEqual([rgba[0], rgba[1], rgba[2], rgba[3]], [255, 0, 0, 255]);
  });

  it('folds colliding source cells during downscale with deterministic anchor precedence', () => {
    const grid = createEmptyGrid(80, 60);
    // At 40x30, dst(1,1) samples src(2,2); src(3,3) is skipped by the exact
    // 2:1 projection and is therefore folded away rather than duplicated.
    grid.pixels.set(2 * 80 + 2, px(2, 2, 10, 10, 10, 4));
    grid.pixels.set(3 * 80 + 3, px(3, 3, 20, 20, 20, 6));

    const down = resampleGridNearestNeighbor(grid, 40, 30);
    assert.equal(down.pixels.size, 1);
    const merged = down.pixels.get(1 * 40 + 1)!;
    assert.ok(merged);
    assert.deepEqual([merged.r, merged.g, merged.b, merged.coreId], [10, 10, 10, 4]);
  });

  it('exposes a shared background hex that matches the rasterizer constant', () => {
    assert.equal(FRAMEBUFFER_BACKGROUND_HEX, '#0F141C');
    assert.equal(rgbToHex(FRAMEBUFFER_BACKGROUND[0], FRAMEBUFFER_BACKGROUND[1], FRAMEBUFFER_BACKGROUND[2]), '#0F141C');
    assert.equal(rgbToHex(255, 0, 128), '#FF0080');
  });
});

describe('v3.9 — store switch interleaved with a live 8-byte pixel stream', () => {
  let store: FramebufferStore;

  beforeEach(() => {
    store = new FramebufferStore();
  });

  it('preserves the picture on switch and refreshes count, cores and fill rate together', () => {
    store.setResolution(presetOf(160, 120));
    store.ingestPixels([px(0, 0, 1, 2, 3, 5), px(158, 118, 4, 5, 6, 11)]);
    assert.equal(store.state.pixelCount, 2);
    assert.equal(store.state.activeCoreCount, 2);

    store.setResolution(presetOf(80, 60));
    assert.equal(store.state.resolution.width, 80);
    assert.equal(store.state.grid.width, 80);
    assert.equal(store.state.grid.height, 60);
    // pixelsMap stays an alias of the live grid's Map.
    assert.equal(store.state.pixelsMap, store.state.grid.pixels);

    // The pre-switch anchors project exactly onto (0,0) and (79,59).
    assert.ok(store.getPixelAt(0, 0));
    assert.equal(store.getPixelAt(0, 0)!.coreId, 5);
    const corner = store.getPixelAt(79, 59);
    assert.ok(corner);
    assert.equal(corner!.coreId, 11);
    assert.deepEqual([corner!.r, corner!.g, corner!.b], [4, 5, 6]);

    assert.equal(store.state.pixelCount, 2);
    assert.equal(store.state.activeCoreCount, 2);
    assert.equal(store.getFillRate(), 2 / (80 * 60));
    // The footer formatting used by FramebufferTab.
    assert.equal(((store.getFillRate() * 100).toFixed(1)), '0.0');
  });

  it('recomputes active cores after a collision-folding downscale', () => {
    store.setResolution(presetOf(80, 60));
    store.ingestPixels([px(2, 2, 10, 10, 10, 4), px(3, 3, 20, 20, 20, 6)]);
    assert.equal(store.state.activeCoreCount, 2);

    store.setResolution({ width: 40, height: 30, label: '40x30 (test)' });
    assert.equal(store.state.grid.width, 40);
    assert.equal(store.state.pixelCount, 1);
    const merged = store.getPixelAt(1, 1);
    assert.ok(merged);
    assert.deepEqual([merged!.r, merged!.g, merged!.b], [10, 10, 10]);
    assert.equal(merged!.coreId, 4);
    assert.equal(store.state.activeCoreCount, 1);
    assert.equal(store.getFillRate(), 1 / (40 * 30));
  });

  it('clips batches arriving around the switch to the new grid and never writes the retired grid', () => {
    const p160 = presetOf(160, 120);
    const p80 = presetOf(80, 60);
    const p320 = presetOf(320, 240);

    store.setResolution(p160);
    store.ingestPixels([px(0, 0, 10, 20, 30, 1), px(158, 118, 40, 50, 60, 2)]);
    const retiredGrid = store.state.grid;
    const retiredMap = retiredGrid.pixels;
    const retiredSizeBefore = retiredMap.size;

    // Atomic swap: resampled new grid, old grid detached from the store.
    store.setResolution(p80);
    const liveGrid = store.state.grid;
    assert.notEqual(liveGrid, retiredGrid);
    assert.equal(liveGrid.width, 80);
    assert.equal(retiredGrid.width, 160);

    // Stream chunks keep arriving while the UI has already switched. The MCU
    // is still emitting OLD 160x120 coordinates; those must be clipped by the
    // new 80x60 rectangle, while genuine new-coordinate packets enter the grid.
    store.ingestPixels([
      px(158, 118, 99, 99, 99, 2), // stale old-space anchor -> out of 80x60
      px(100, 90, 1, 1, 1, 13), // stale old-space interior -> out of range
      px(10, 20, 9, 8, 7, 17), // new-space packet -> kept
      px(70, 50, 5, 6, 7, 19), // new-space packet -> kept
    ]);

    // No stale old coordinate can be read through the new grid.
    assert.equal(store.getPixelAt(100, 90), null);
    assert.equal(store.getPixelAt(158, 118), null);
    assert.equal(store.getPixelAt(70, 50)!.coreId, 19);
    const kept = store.getPixelAt(10, 20)!;
    assert.deepEqual([kept.r, kept.g, kept.b, kept.coreId], [9, 8, 7, 17]);

    // Pre-switch picture survived the resample and was not overwritten by the
    // stale packet that used the same old coordinate.
    const carried = store.getPixelAt(79, 59)!;
    assert.deepEqual([carried.r, carried.g, carried.b, carried.coreId], [40, 50, 60, 2]);

    // State invariants after interleaved writes.
    for (const [key, p] of liveGrid.pixels) {
      assert.equal(key, p.y * liveGrid.width + p.x);
      assert.ok(p.x >= 0 && p.x < 80 && p.y >= 0 && p.y < 60);
    }
    assert.equal(store.state.pixelCount, liveGrid.pixels.size);
    assert.equal(store.state.activeCoreCount, store.state.activeCores.size);
    assert.equal(store.getFillRate(), store.state.pixelCount / (80 * 60));

    // The retired grid is byte-for-byte untouched by everything after the swap.
    assert.equal(retiredMap.size, retiredSizeBefore);
    assert.equal(retiredMap.get(118 * 160 + 158)!.r, 40);
    assert.equal(retiredMap.get(118 * 160 + 158)!.g, 50);

    // Even a rogue writer holding the retired Map reference cannot corrupt the
    // live view (the store never routes ingest to a detached map).
    retiredMap.set(7 * 160 + 5, px(5, 5, 255, 0, 0, 99));
    assert.equal(store.getPixelAt(5, 5), null);

    // Switch up to 320x240: post-switch pixels ride along via resampling and
    // clipped stale data never comes back.
    store.setResolution(p320);
    assert.equal(store.state.grid.width, 320);
    assert.ok(store.getPixelAt(40, 80)); // (10,20) in 80x60 -> (40,80) in 320x240
    const rode = store.getPixelAt(40, 80)!;
    assert.deepEqual([rode.r, rode.g, rode.b, rode.coreId], [9, 8, 7, 17]);
    assert.ok(store.getPixelAt(319, 239)); // carried (79,59) block reaches the edge
    assert.equal(store.getPixelAt(100, 90), null);
    assert.equal(store.getFillRate(), store.state.pixelCount / (320 * 240));
  });

  it('routes an actual 8-byte MCU packet through parse -> ingest -> resample -> hover readout', () => {
    store.setResolution(presetOf(80, 60));
    const packet = encodeBinaryPixelPacket({ x: 12, y: 18, r: 123, g: 222, b: 11, coreId: 21 });
    assert.equal(packet.length, 8);
    const [decoded] = parseBinaryPixelChunk(packet);
    assert.deepEqual(decoded, { x: 12, y: 18, r: 123, g: 222, b: 11, coreId: 21 });

    store.ingestPixels([decoded]);
    const ingested = store.getPixelAt(12, 18);
    assert.ok(ingested);
    assert.deepEqual(
      [ingested!.r, ingested!.g, ingested!.b, ingested!.coreId],
      [123, 222, 11, 21]
    );

    // A 9-bit coordinate belonging to the 512 grid is clipped at 80x60.
    const farPacket = encodeBinaryPixelPacket({ x: 300, y: 200, r: 1, g: 2, b: 3, coreId: 4 });
    const [far] = parseBinaryPixelChunk(farPacket);
    assert.ok(far);
    store.ingestPixels([far!]);
    assert.equal(store.getPixelAt(300, 200), null);
    assert.equal(store.state.pixelCount, 1);

    // Resample to 160x120 and read the canonical hover cell (24,36).
    store.setResolution(presetOf(160, 120));
    const moved = store.getPixelAt(24, 36);
    assert.ok(moved);
    assert.deepEqual([moved!.r, moved!.g, moved!.b, moved!.coreId], [123, 222, 11, 21]);

    // Uncovered coordinates report no pixel; the UI paints FRAMEBUFFER_BACKGROUND_HEX.
    assert.equal(store.getPixelAt(150, 110), null);
    assert.equal(store.getPixelAt(159, 119), null);
    assert.equal(FRAMEBUFFER_BACKGROUND_HEX, '#0F141C');
  });

  it('notifies subscribers exactly for state-changing switches, ingests and clears', () => {
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls++;
    });

    store.setResolution(presetOf(80, 60)); // +1 (default is 160x120)
    assert.equal(calls, 1);
    // Switching to the same resolution is a no-op.
    store.setResolution(presetOf(80, 60));
    assert.equal(calls, 1);

    store.ingestPixels([px(1, 1)]); // +1
    assert.equal(calls, 2);
    store.ingestPixels([px(999, 999)]); // all clipped -> no notification
    assert.equal(calls, 2);

    store.clear(); // +1
    assert.equal(calls, 3);
    unsubscribe();
    store.ingestPixels([px(2, 2)]);
    assert.equal(calls, 3);
  });
});

describe('v3.9 — clear / view mode / PNG export share one live buffer', () => {
  let store: FramebufferStore;

  beforeEach(() => {
    store = new FramebufferStore();
    store.setResolution(presetOf(160, 120));
  });

  it('clears to an empty grid and exports a pixel-identical blank background frame', () => {
    store.ingestPixels([px(0, 0, 255, 255, 255, 1), px(5, 6, 10, 20, 30, 2)]);
    assert.equal(store.state.pixelCount, 2);

    store.clear();
    assert.equal(store.state.pixelCount, 0);
    assert.equal(store.state.activeCoreCount, 0);
    assert.equal(store.state.activeCores.size, 0);
    assert.equal(store.getFillRate(), 0);
    assert.equal(store.getPixelAt(0, 0), null);
    assert.equal(store.state.grid.pixels.size, 0);

    // On-screen render path with a deliberately wrong-sized canvas.
    const screen = new FakeCanvas(999, 999);
    store.renderToCanvas(screen as unknown as HTMLCanvasElement);
    assert.equal(screen.width, 160);
    assert.equal(screen.height, 120);
    const drawn = screen.lastImageData!;
    assert.equal(drawn.width, 160);
    assert.equal(drawn.height, 120);

    // The render must equal the shared rasterizer output and be pure background.
    const expected = rasterizeGrid(store.state.grid, 'rgb');
    assert.equal(drawn.data.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.equal(drawn.data[i], expected[i], `blank frame byte ${i}`);
    }
    for (let i = 0; i < drawn.data.length; i += 4) {
      assert.deepEqual(
        [drawn.data[i], drawn.data[i + 1], drawn.data[i + 2], drawn.data[i + 3]],
        bgBytes()
      );
    }

    // The PNG export path after clear produces the same blank raster.
    const exportCanvas = new FakeCanvas();
    const prevDocument = (globalThis as { document?: Document }).document;
    (globalThis as { document?: unknown }).document = { createElement: () => exportCanvas };
    try {
      const url = store.exportPngDataUrl();
      assert.equal(url, exportCanvas.dataUrl);
    } finally {
      (globalThis as { document?: Document }).document = prevDocument;
    }
    const exported = exportCanvas.lastImageData!;
    for (let i = 0; i < exported.data.length; i += 4) {
      assert.deepEqual(
        [exported.data[i], exported.data[i + 1], exported.data[i + 2], exported.data[i + 3]],
        bgBytes()
      );
    }
  });

  it('exports PNG from the same RGBA snapshot as the on-screen canvas (byte-identical, no overlays)', () => {
    store.ingestPixels([px(12, 34, 180, 60, 240, 9), px(0, 0, 1, 2, 3, 10)]);

    const screen = new FakeCanvas();
    store.renderToCanvas(screen as unknown as HTMLCanvasElement);

    const exportCanvas = new FakeCanvas();
    const prevDocument = (globalThis as { document?: Document }).document;
    (globalThis as { document?: unknown }).document = { createElement: () => exportCanvas };
    try {
      const url = store.exportPngDataUrl();
      assert.equal(url, exportCanvas.dataUrl);
    } finally {
      (globalThis as { document?: Document }).document = prevDocument;
    }

    const displayed = screen.lastImageData!;
    const exported = exportCanvas.lastImageData!;
    assert.equal(exported.width, displayed.width);
    assert.equal(exported.height, displayed.height);
    assert.equal(exported.data.length, displayed.data.length);
    for (let i = 0; i < displayed.data.length; i++) {
      assert.equal(exported.data[i], displayed.data[i], `export differs at byte ${i}`);
    }
    // The canvas bitmap contains no hover highlight: only buffer pixels + bg.
    const idx = (34 * 160 + 12) * 4;
    assert.deepEqual([displayed.data[idx], displayed.data[idx + 1], displayed.data[idx + 2]], [180, 60, 240]);
  });

  it('repaints RGB and core heatmap from the untouched grid and exports the active view', () => {
    store.ingestPixels([px(7, 8, 33, 44, 55, 15)]);
    const gridBefore = store.state.grid;

    store.setViewMode('heatmap');
    assert.equal(store.state.grid, gridBefore); // view switch never rebuilds the buffer
    const heat = store.getRgbaSnapshot();
    const [hr, hg, hb] = getCoreHeatmapRgb(15);
    const idx = (8 * 160 + 7) * 4;
    assert.deepEqual([heat[idx], heat[idx + 1], heat[idx + 2]], [hr, hg, hb]);
    assert.notDeepEqual([heat[idx], heat[idx + 1], heat[idx + 2]], [33, 44, 55]);

    // Export in heatmap mode matches the heatmap snapshot byte-for-byte.
    const exportCanvas = new FakeCanvas();
    const prevDocument = (globalThis as { document?: Document }).document;
    (globalThis as { document?: unknown }).document = { createElement: () => exportCanvas };
    try {
      store.exportPngDataUrl();
    } finally {
      (globalThis as { document?: Document }).document = prevDocument;
    }
    const exportedHeat = exportCanvas.lastImageData!.data;
    for (let i = 0; i < heat.length; i++) assert.equal(exportedHeat[i], heat[i]);

    // Switching back to RGB restores the raw pixel colors from the same grid.
    store.setViewMode('rgb');
    assert.equal(store.state.grid, gridBefore);
    const rgb = store.getRgbaSnapshot();
    assert.deepEqual([rgb[idx], rgb[idx + 1], rgb[idx + 2]], [33, 44, 55]);
  });
});
