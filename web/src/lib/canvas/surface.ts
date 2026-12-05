/**
 * A stack of canvases sharing one coordinate space.
 *
 * Separating layers is what makes interaction cheap: dragging a selection
 * rectangle repaints only the overlay, leaving the schematic — which may hold
 * thousands of components — exactly where it was.
 */

import { canvasToBlob, releaseExportCanvas } from './export';

export interface SurfaceSize {
	width: number;
	height: number;
}

/** Options for flattening the stack into one image. */
export interface SurfaceExportOptions {
	/**
	 * Opaque colour painted beneath the layers, as a CSS colour. The layer
	 * canvases themselves are transparent — the page's canvas background is
	 * a CSS background on the host — so passing the theme's canvas colour
	 * makes the export match what is on screen. Omit it for the raw layer
	 * overlay (transparent backdrop).
	 */
	background?: string;
	/** Encoding MIME type; defaults to `image/png`. */
	type?: string;
	/** Encoding quality for lossy types; unused for PNG. */
	quality?: number;
}

/** The result of a synchronous composite: the offscreen canvas plus the snapshot geometry. */
export interface SurfaceExport {
	/** Fresh offscreen canvas holding the composite; not attached to the DOM. */
	canvas: HTMLCanvasElement;
	/** CSS-pixel width captured when the export started. */
	width: number;
	/** CSS-pixel height captured when the export started. */
	height: number;
	/** `devicePixelRatio` captured when the export started. */
	dpr: number;
	/** Output pixel width, equal to every live layer's backing-store width. */
	pixelWidth: number;
	/** Output pixel height, equal to every live layer's backing-store height. */
	pixelHeight: number;
}

/** A completed PNG export with the trigger-time snapshot geometry. */
export interface SurfacePngSnapshot {
	blob: Blob;
	width: number;
	height: number;
	dpr: number;
	pixelWidth: number;
	pixelHeight: number;
}

export class LayeredSurface {
	readonly container: HTMLElement;
	readonly names: readonly string[];

	private canvases = new Map<string, HTMLCanvasElement>();
	private contexts = new Map<string, CanvasRenderingContext2D>();
	private observer: ResizeObserver | null = null;
	private destroyed = false;

	width = 0;
	height = 0;
	dpr = 1;

	/** Called after a resize, so the owner can repaint everything. */
	onResize: (() => void) | null = null;

	constructor(container: HTMLElement, names: readonly string[]) {
		this.container = container;
		this.names = names;

		if (getComputedStyle(container).position === 'static') {
			container.style.position = 'relative';
		}

		for (const name of names) {
			const canvas = document.createElement('canvas');
			canvas.dataset.layer = name;
			canvas.style.position = 'absolute';
			canvas.style.inset = '0';
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			// Input is handled once, on the container, rather than per layer.
			canvas.style.pointerEvents = 'none';
			container.appendChild(canvas);

			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('this browser has no 2D canvas context');
			this.canvases.set(name, canvas);
			this.contexts.set(name, ctx);
		}

		this.measure();
		if (typeof ResizeObserver !== 'undefined') {
			this.observer = new ResizeObserver(() => {
				if (this.measure()) this.onResize?.();
			});
			this.observer.observe(container);
		}
	}

	context(name: string): CanvasRenderingContext2D {
		const ctx = this.contexts.get(name);
		if (!ctx) throw new Error(`no such layer: ${name}`);
		return ctx;
	}

	get size(): SurfaceSize {
		return { width: this.width, height: this.height };
	}

	/** Whether {@link destroy} has run. Exports fail safely once true. */
	get isDestroyed(): boolean {
		return this.destroyed;
	}

	/**
	 * Re-read the container size and resize the backing stores.
	 * Returns true if anything actually changed.
	 */
	measure(): boolean {
		const rect = this.container.getBoundingClientRect();
		const dpr = window.devicePixelRatio || 1;
		const width = Math.max(Math.round(rect.width), 0);
		const height = Math.max(Math.round(rect.height), 0);

		if (width === this.width && height === this.height && dpr === this.dpr) return false;

		this.width = width;
		this.height = height;
		this.dpr = dpr;

		for (const canvas of this.canvases.values()) {
			// Resizing the backing store also clears it, which is what we want.
			canvas.width = Math.max(Math.round(width * dpr), 1);
			canvas.height = Math.max(Math.round(height * dpr), 1);
		}
		return true;
	}

	clear(name: string): void {
		const ctx = this.context(name);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
	}

	/**
	 * Flatten the stack into a fresh offscreen canvas, capturing the geometry
	 * and every layer bitmap at the moment of the call.
	 *
	 * The whole snapshot — size read, layer lookup, canvas allocation and all
	 * `drawImage` calls — is synchronous, so a resize triggered from another
	 * task (the ResizeObserver callback runs after layout) cannot interleave
	 * with it: if `measure()` runs afterwards it replaces and clears the live
	 * backing stores and the owner repaints them at the new size, while this
	 * output already holds the trigger-time pixels at the trigger-time size.
	 *
	 * Nothing on the live surface is touched: source canvases are only read,
	 * no source context transform is changed, and the returned canvas is a
	 * private copy the caller owns (release it with `releaseExportCanvas`).
	 *
	 * Throws a plain `Error` when the surface was destroyed, has no measurable
	 * size, or a layer is missing — callers going through {@link exportPng}
	 * get the same failure as a rejected promise.
	 */
	exportCanvas(options: SurfaceExportOptions = {}): SurfaceExport {
		if (this.destroyed) throw new Error('LayeredSurface has been destroyed');
		const { width, height, dpr } = this;
		if (!(width > 0) || !(height > 0)) {
			throw new Error('LayeredSurface has no measurable size to export');
		}

		// Same integer backing dimensions `measure()` gives each live layer.
		const pixelWidth = Math.max(1, Math.round(width * dpr));
		const pixelHeight = Math.max(1, Math.round(height * dpr));

		// Resolve the ordered sources before any encoding/await: the names
		// order is the bottom-to-top stacking order from the constructor.
		const layers: HTMLCanvasElement[] = [];
		for (const name of this.names) {
			const layer = this.canvases.get(name);
			if (!layer) throw new Error(`no such layer: ${name}`);
			layers.push(layer);
		}

		const output = document.createElement('canvas');
		output.width = pixelWidth;
		output.height = pixelHeight;
		const ctx = output.getContext('2d');
		if (!ctx) throw new Error('this browser has no 2D canvas context');
		// Identity transform in device pixels: we are copying already-dpr-scaled
		// layer bitmaps, not re-running Painter's dpr-multiplied matrices.
		ctx.setTransform(1, 0, 0, 1, 0, 0);

		if (options.background) {
			ctx.fillStyle = options.background;
			ctx.fillRect(0, 0, pixelWidth, pixelHeight);
		}

		for (const layer of layers) {
			// Explicit destination equals the source backing size, so this is
			// a pixel-for-pixel copy with no smoothing scale.
			ctx.drawImage(layer, 0, 0, pixelWidth, pixelHeight);
		}

		return { canvas: output, width, height, dpr, pixelWidth, pixelHeight };
	}

	/**
	 * Export the stack as an encoded image blob (PNG by default).
	 *
	 * The composite canvas is released as soon as encoding has consumed it.
	 * Because this is an `async` method, every synchronous failure from
	 * {@link exportCanvas} becomes a rejected promise — including a call after
	 * {@link destroy} — so callers never get an uncaught exception.
	 */
	async exportPng(options: SurfaceExportOptions = {}): Promise<Blob> {
		const exported = this.exportCanvas(options);
		try {
			return await canvasToBlob(exported.canvas, options.type ?? 'image/png', options.quality);
		} finally {
			releaseExportCanvas(exported);
		}
	}

	/** Synchronous export to a `data:` URL; the temporary canvas is released. */
	exportPngDataUrl(options: SurfaceExportOptions = {}): string {
		const exported = this.exportCanvas(options);
		try {
			return exported.canvas.toDataURL(options.type ?? 'image/png');
		} finally {
			releaseExportCanvas(exported);
		}
	}

	/**
	 * Null-safe export: the PNG blob together with the trigger-time geometry,
	 * or `null` when the surface has been destroyed, has no measurable size, a
	 * layer is missing, or encoding fails. This variant never rejects and never
	 * throws — callers that treat "unavailable" as a value use it; {@link exportPng}
	 * is the strict form that lets the caller handle the failure.
	 */
	async exportPngSnapshot(options: SurfaceExportOptions = {}): Promise<SurfacePngSnapshot | null> {
		try {
			const exported = this.exportCanvas(options);
			try {
				const blob = await canvasToBlob(exported.canvas, options.type ?? 'image/png', options.quality);
				return {
					blob,
					width: exported.width,
					height: exported.height,
					dpr: exported.dpr,
					pixelWidth: exported.pixelWidth,
					pixelHeight: exported.pixelHeight
				};
			} finally {
				releaseExportCanvas(exported);
			}
		} catch {
			return null;
		}
	}

	destroy(): void {
		this.destroyed = true;
		this.observer?.disconnect();
		this.observer = null;
		for (const canvas of this.canvases.values()) canvas.remove();
		this.canvases.clear();
		this.contexts.clear();
	}
}
