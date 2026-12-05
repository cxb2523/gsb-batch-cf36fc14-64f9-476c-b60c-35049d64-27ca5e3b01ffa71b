"""Numba-accelerated MeasureTexture (Haralick) backend.

Drop-in for :func:`cp_measure.core.measuretexture.get_texture`, which documents
what the measurement is. Almost all of that function's cost is
``mahotas.features.haralick`` per object (mahotas accumulates its entropies in
Python); this backend replaces it with one fused GLCM + 13-feature numba kernel,
:func:`cp_measure.core.numba._texture.haralick_object`.

Host preparation is the numpy module's single
:func:`cp_measure.core.measuretexture.prepare_texture` stage: it performs the
one whole-image quantization (uint8 conversion, background clear,
``gray_levels`` re-calibration) and resolves the canonical direction table
(4 vectors in 2D, 13 in 3D, from the caller's original rank). This backend
consumes that exact ``levels`` array and scaled ``offsets`` table — it never
re-quantizes or builds its own directions. Output packing is the shared
``_pack``, so both backends name their features identically. Values agree with
mahotas to ~1e-5 relative — see ``_texture`` for the two expressions where
they differ, and why.
"""

import numpy
from numpy.typing import NDArray

from cp_measure.core.measuretexture import _pack, prepare_texture
from cp_measure.core.numba._texture import haralick_all
from cp_measure.primitives.parallel import map_images
from cp_measure.primitives.shapes import _reject_ragged, native


def get_texture(
    masks: NDArray[numpy.integer],
    pixels: NDArray[numpy.floating],
    scale: int = 3,
    gray_levels: int = 256,
) -> dict[str, NDArray[numpy.floating]] | list[dict[str, NDArray[numpy.floating]]]:
    """Haralick texture features per object; a single image/volume, or a batch.

    Each image is 2D ``(Y, X)`` or 3D ``(Z, Y, X)``, mask and pixels the same
    shape, as in the numpy backend. A batch is a list/tuple of such images or a
    4D ``(B, Z, Y, X)`` array, and yields one result dict per image — matching
    the ``to_bzyx`` convention that 3D is a single volume, never a batch. Images
    are measured as given rather than
    normalised to ``(Z, Y, X)`` first: the direction count follows
    ``pixels.ndim``, and normalising would make a 2D image indistinguishable from
    a single-slice volume.
    """
    masks_batched = isinstance(masks, (list, tuple)) or numpy.ndim(masks) == 4
    pixels_batched = isinstance(pixels, (list, tuple)) or numpy.ndim(pixels) == 4
    if masks_batched != pixels_batched:
        raise ValueError("masks and pixels must both be batches, or both single images")
    if not masks_batched:
        return _texture_image(masks, pixels, scale, gray_levels)
    # A list/tuple batch must be equal-shape (the same contract as the
    # serial batch dispatch): ragged batches are rejected before any work.
    if isinstance(masks, (list, tuple)):
        _reject_ragged([numpy.shape(m) for m in masks], "masks")
    if isinstance(pixels, (list, tuple)):
        _reject_ragged([numpy.shape(p) for p in pixels], "pixels")
    if len(masks) != len(pixels):
        raise ValueError(
            f"batch size mismatch: {len(masks)} masks vs {len(pixels)} images"
        )
    if len(masks) == 0:  # an empty batch measures nothing
        return []

    def one(item):
        mask, image = item
        # Each image is measured at its own dtype and rank, exactly as an
        # independent call would: a batch-wide dtype cast could widen a
        # float32 image to float64 and shift its uint8 quantization at a
        # rounding boundary, breaking batch-vs-single elementwise equality.
        return _texture_image(
            numpy.asarray(mask),
            numpy.asarray(image),
            scale,
            gray_levels,
        )

    # Images are independent and the Haralick kernel releases the GIL, so
    # map_images runs a batch on threads.
    return map_images(
        one,
        list(zip(masks, pixels)),
        pixels=sum(numpy.size(m) for m in masks),
    )


def _texture_image(
    masks: NDArray[numpy.integer],
    pixels: NDArray[numpy.floating],
    scale: int,
    gray_levels: int,
) -> dict[str, NDArray[numpy.floating]]:
    # The unique host preparation: one whole-image quantization plus the
    # canonical, scale-multiplied direction table (4 rows for a 2D input,
    # 13 for 3D). The rank decision happens inside prepare_texture on the
    # original arrays, before the unit-Z promotion below.
    levels, offsets = prepare_texture(masks, pixels, scale, gray_levels)
    labels = native(masks)
    if labels.ndim == 2:  # the kernel always takes (Z, Y, X)
        labels, levels = labels[numpy.newaxis], levels[numpy.newaxis]
    features = haralick_all(
        numpy.ascontiguousarray(labels), numpy.ascontiguousarray(levels), offsets
    )
    return _pack(features, scale, gray_levels)
