/**
 * Compositing a {@link LayeredSurface} stack into one PNG.
 *
 * The live surface is a stack of transparent canvases, each with a backing
 * store sized `cssSize * dpr`. Export is a *read-only* flatten: every layer
 * canvas is drawn, in `names` order and bottom-to-top, onto a fresh offscreen
 * canvas whose backing store is the same pixel size. Because the source layers
 * and the target are the same number of device pixels, `drawImage` is a 1:1
 * copy — there is no second dpr multiplication (which would produce a
 * half-resolution or doubled image) and no transform to get out of sync with
 * Painter's `world()`/`screen()` matrices.
 *
 * The geometry and the layer references are captured synchronously inside
 * `LayeredSurface.exportCanvas`, so a resize observer callback landing after
 * the export started — `measure()` replacing the backing stores and clearing
 * them, followed by the owner's repaint — cannot splice the new size into a
 * snapshot taken at the trigger moment. The offscreen canvas is private to the
 * export and is released once encoding has consumed it.
 */

import type { LayeredSurface, SurfaceExport, SurfaceExportOptions } from './surface';

/** Encoding options shared by the blob and data-URL entries. */
export type PngEncodeOptions = SurfaceExportOptions;

/**
 * Encode a canvas to a blob.
 *
 * Prefers the async `toBlob`; falls back to a `toDataURL` round trip for
 * environments (and lightweight canvas doubles in tests) that only implement
 * the synchronous API. The callback is wrapped so callers get a promise and
 * failures become rejections rather than thrown exceptions.
 */
export function canvasToBlob(
	canvas: HTMLCanvasElement,
	type = 'image/png',
	quality?: number
): Promise<Blob> {
	return new Promise((resolve, reject) => {
		if (typeof canvas.toBlob === 'function') {
			try {
				canvas.toBlob(
					(blob) => {
						if (blob) resolve(blob);
						else reject(new Error(`Canvas encoding failed: no ${type} blob was produced`));
					},
					type,
					quality
				);
			} catch (cause) {
				reject(cause instanceof Error ? cause : new Error(String(cause)));
			}
			return;
		}

		try {
			resolve(dataUrlToBlob(canvas.toDataURL(type, quality), type));
		} catch (cause) {
			reject(cause instanceof Error ? cause : new Error(String(cause)));
		}
	});
}

/** Convert a `data:<type>;base64,....` URL into a Blob. */
export function dataUrlToBlob(dataUrl: string, fallbackType = 'image/png'): Blob {
	const match = /^data:([^,;]+)?(;base64)?,(.*)$/s.exec(dataUrl);
	if (!match) throw new Error('Not a data URL');
	const mime = match[1] || fallbackType;
	const base64 = match[2] !== undefined;
	const payload = match[3];
	if (!base64) return new Blob([decodeURIComponent(payload)], { type: mime });
	const binary = atob(payload);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return new Blob([bytes], { type: mime });
}

/**
 * Release an export's temporary raster.
 *
 * The canvas is never attached to the DOM, so dropping the reference makes it
 * collectable; resetting its dimensions frees the backing store immediately in
 * browsers. Safe to call more than once and safe with canvas doubles that
 * reject dimension writes.
 */
export function releaseExportCanvas(exported: SurfaceExport | HTMLCanvasElement): void {
	const canvas =
		typeof HTMLCanvasElement !== 'undefined' && exported instanceof HTMLCanvasElement
			? exported
			: (exported as SurfaceExport).canvas;
	try {
		canvas.width = 0;
		canvas.height = 0;
	} catch {
		// A test double may make the dimensions read-only; the reference is
		// dropped by the caller either way.
	}
}

/**
 * Composite the surface right now into a fresh offscreen canvas.
 *
 * Thin functional entry for callers that do not want to go through the
 * `LayeredSurface` method; the snapshot semantics live in
 * {@link LayeredSurface.exportCanvas}. The returned canvas is owned by the
 * caller — encode it and call {@link releaseExportCanvas} when done.
 */
export function compositeSurface(
	surface: LayeredSurface,
	options?: SurfaceExportOptions
): SurfaceExport {
	return surface.exportCanvas(options);
}

/**
 * Export the current layer stack as a PNG `Blob`.
 *
 * This is the usual entry for a download. It never mutates the live layers:
 * the composite is a separate canvas and the source canvases are only read.
 * Rejects (rather than throwing) when the surface has been destroyed, has no
 * size, or the browser cannot encode the image.
 */
export async function exportSurfacePng(
	surface: LayeredSurface,
	options?: SurfaceExportOptions
): Promise<Blob> {
	return surface.exportPng(options);
}

/**
 * Null-safe functional entry with the same contract as
 * {@link LayeredSurface.exportPngSnapshot}: resolves to the PNG blob, or
 * `null` when the export is unavailable (destroyed surface, zero size, encode
 * failure). Never rejects, so a caller can await it without a catch.
 */
export async function exportPng(
	surface: LayeredSurface,
	options?: SurfaceExportOptions
): Promise<Blob | null> {
	const snapshot = await surface.exportPngSnapshot(options);
	return snapshot?.blob ?? null;
}

/** Synchronous PNG data-URL entry, for callers that need a string immediately. */
export function exportSurfacePngDataUrl(
	surface: LayeredSurface,
	options?: SurfaceExportOptions
): string {
	return surface.exportPngDataUrl(options);
}

/**
 * Trigger a browser download of a blob, following the same pattern as
 * `saveToFile`: the object URL is revoked on a later tick so Safari does not
 * lose the download to an early revoke.
 */
export function downloadBlob(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	// Not appended to the document: `click()` works on a detached anchor in
	// every browser this app targets, and keeping the DOM clean matters for
	// the canvas host's layout.
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}
