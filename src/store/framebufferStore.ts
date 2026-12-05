import {
  type PixelData,
  type CanvasViewMode,
  type ResolutionPreset,
  type FrameGrid,
  RESOLUTION_PRESETS,
  createEmptyGrid,
  isInsideGrid,
  resampleGridNearestNeighbor,
  rasterizeGrid,
  FRAMEBUFFER_BACKGROUND,
} from '../lib/framebuffer.ts';

export interface FramebufferState {
  resolution: ResolutionPreset;
  viewMode: CanvasViewMode;
  zoom: '1x' | '2x' | '4x' | 'fit';
  pixelCount: number;
  activeCoreCount: number;
  fps: number;
  throughput: number;
  isDirty: boolean;
  activeCores: Set<number>;
  /**
   * The single live pixel grid. Its dimensions always match `resolution` and
   * every key is `y * grid.width + x`. A resolution switch replaces the whole
   * grid atomically (after nearest-neighbor resampling the old one), so pixels
   * arriving from a stream that still uses the old coordinate space can never
   * be written into the retired grid or mix stale coordinates into the new
   * picture.
   */
  grid: FrameGrid;
  /**
   * Backward-compatible alias of `grid.pixels` (same Map instance). New code
   * should use `state.grid`; the alias keeps older consumers/tests working.
   */
  pixelsMap: Map<number, PixelData>;
}

export class FramebufferStore {
  public state: FramebufferState = (() => {
    const grid = createEmptyGrid(RESOLUTION_PRESETS[0].width, RESOLUTION_PRESETS[0].height); // 160x120
    return {
      resolution: RESOLUTION_PRESETS[0],
      viewMode: 'rgb',
      zoom: 'fit',
      pixelCount: 0,
      activeCoreCount: 0,
      fps: 0,
      throughput: 0,
      isDirty: false,
      activeCores: new Set<number>(),
      grid,
      pixelsMap: grid.pixels,
    };
  })();

  private listeners: Set<() => void> = new Set();
  private fpsCounter = 0;
  private lastFpsTime = Date.now();

  constructor() {
    if (typeof window !== 'undefined') {
      window.setInterval(() => {
        const now = Date.now();
        const dt = (now - this.lastFpsTime) / 1000;
        if (dt >= 1.0) {
          this.state.throughput = Math.round(this.fpsCounter / dt);
          this.fpsCounter = 0;
          this.lastFpsTime = now;
          this.notify();
        }
      }, 1000);
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  /**
   * Switches resolution while preserving the existing picture: the current
   * grid is nearest-neighbor resampled into a freshly allocated grid and the
   * store state is published in one synchronous step. The retired grid is
   * detached from the store immediately; every pixel ingested afterwards is
   * validated/clipped against the NEW rectangle in {@link ingestPixels}.
   * Pixel count, active-core count and fill rate are all recomputed from the
   * new grid before listeners are notified, so the footer readouts and the
   * canvas always describe the same buffer.
   */
  public setResolution(res: ResolutionPreset): void {
    if (res.width === this.state.resolution.width && res.height === this.state.resolution.height) {
      return;
    }

    const resampled = resampleGridNearestNeighbor(this.state.grid, res.width, res.height);

    const activeCores = new Set<number>();
    resampled.pixels.forEach((p) => activeCores.add(p.coreId));

    this.state.resolution = res;
    this.state.grid = resampled;
    this.state.pixelsMap = resampled.pixels;
    this.state.activeCores = activeCores;
    this.state.activeCoreCount = activeCores.size;
    this.state.pixelCount = resampled.pixels.size;
    this.state.isDirty = true;
    this.notify();
  }

  public setViewMode(mode: CanvasViewMode): void {
    if (mode === this.state.viewMode) return;
    this.state.viewMode = mode;
    this.state.isDirty = true;
    this.notify();
  }

  public setZoom(zoom: '1x' | '2x' | '4x' | 'fit'): void {
    this.state.zoom = zoom;
    this.notify();
  }

  public putPixels(pixels: PixelData[]): void {
    this.ingestPixels(pixels);
  }

  public getPixelAt(x: number, y: number): PixelData | null {
    const grid = this.state.grid;
    if (!isInsideGrid(grid, x, y)) return null;
    return grid.pixels.get(y * grid.width + x) || null;
  }

  /**
   * Ingests pixels into the CURRENT live grid. Coordinates outside the current
   * resolution rectangle are clipped (dropped) rather than producing corrupt
   * keys. Because `state.grid` is swapped atomically by {@link setResolution},
   * a batch processed after the switch always targets the new grid even if the
   * MCU is still emitting old-resolution coordinates; there is no retained
   * reference to the retired map that a writer could fall back to.
   */
  public ingestPixels(pixels: PixelData[]): void {
    if (pixels.length === 0) return;
    const grid = this.state.grid;
    const cores = this.state.activeCores;

    let added = 0;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      if (isInsideGrid(grid, p.x, p.y)) {
        grid.pixels.set(p.y * grid.width + p.x, p);
        cores.add(p.coreId);
        added++;
      }
    }

    if (added > 0) {
      this.fpsCounter += added;
      this.state.pixelCount = grid.pixels.size;
      this.state.activeCoreCount = cores.size;
      this.state.isDirty = true;
      this.notify();
    }
  }

  /** Fill fraction of the current grid in the 0..1 range. Kept next to the
   *  buffer so pixel count, core count and fill rate always describe the same
   * grid the renderer and exporter read. */
  public getFillRate(): number {
    const total = this.state.grid.width * this.state.grid.height;
    return total > 0 ? this.state.pixelCount / total : 0;
  }

  /**
   * Rasterizes the live grid into a raw RGBA buffer (one byte per channel per
   * cell, row-major) using the current view mode. Shared by canvas rendering
   * and PNG export so both consume the exact same latest buffer.
   */
  public getRgbaSnapshot(): Uint8ClampedArray {
    return rasterizeGrid(this.state.grid, this.state.viewMode);
  }

  public renderToCanvas(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = this.state.resolution;
    // Keep the canvas bitmap in lock-step with the grid (a stale canvas size
    // from a previous resolution must not clip the new frame).
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const rgba = this.getRgbaSnapshot();
    const imgData = ctx.createImageData(width, height);
    imgData.data.set(rgba);
    ctx.putImageData(imgData, 0, 0);
    this.state.isDirty = false;
  }

  /**
   * Exports the current buffer as a PNG data URL rendered from the same RGBA
   * snapshot as the on-screen canvas. The image is therefore pixel-identical to
   * the displayed frame and never includes hover crosshairs, highlight boxes or
   * any other DOM overlay (those live outside the canvas bitmap).
   */
  public exportPngDataUrl(): string {
    const { width, height } = this.state.resolution;
    const rgba = this.getRgbaSnapshot();

    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable for PNG export');
    }
    const imgData = ctx.createImageData(width, height);
    imgData.data.set(rgba);
    ctx.putImageData(imgData, 0, 0);
    return offscreen.toDataURL('image/png');
  }

  public clear(): void {
    const { width, height } = this.state.resolution;
    // Replace the grid with an empty one rather than clearing in place: any
    // reference held by an in-flight resample/render iteration stays valid and
    // the next ingest writes exclusively into the fresh blank grid.
    const grid = createEmptyGrid(width, height);
    this.state.grid = grid;
    this.state.pixelsMap = grid.pixels;
    this.state.activeCores = new Set<number>();
    this.state.activeCoreCount = 0;
    this.state.pixelCount = 0;
    this.state.throughput = 0;
    this.fpsCounter = 0;
    this.state.isDirty = true;
    this.notify();
  }
}

export const framebufferStore = new FramebufferStore();

/** Background color as an uppercase `#RRGGBB` string for the hover readout. */
export const FRAMEBUFFER_BACKGROUND_HEX = (() => {
  const [r, g, b] = FRAMEBUFFER_BACKGROUND;
  const toByte = (v: number): string => v.toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
})();
