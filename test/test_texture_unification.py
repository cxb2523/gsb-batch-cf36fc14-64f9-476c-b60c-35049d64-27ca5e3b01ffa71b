"""Acceptance contract for the unified Haralick host preparation (task A1-A5).

The texture pipeline used to split quantization and direction resolution
between the NumPy/mahotas path and the Numba kernel. These tests pin the
unified contract:

- A1: 2D and 3D inputs agree feature-by-feature across the NumPy and Numba
  backends at ``gray_levels`` 2, 8 and 256 (the project's existing
  tolerances), with 4 directions in 2D and 13 in 3D.
- A2: :func:`cp_measure.core.measuretexture.prepare_texture` is the single
  quantization + direction source: the whole image becomes uint8, background
  is cleared, levels are re-calibrated to ``0..gray_levels - 1``, and the
  offset table is the canonical host table scaled by ``scale``. The Numba
  backend consumes those exact arrays and shares the table objects.
- A3: if ANY direction has no valid pixel pair after ``ignore_zeros`` (a tiny,
  one-column or over-scale object), EVERY texture feature of that object is
  NaN in both backends.
- A4: a constant, nonzero-quantized object with valid pairs is finite in
  every feature/direction, with Contrast == 0 and AngularSecondMoment == 1
  (and Correlation == 1).
- A5: a batch (list/tuple/stacked 4D, mixed dtypes, threads) equals
  independent single calls element-wise, and the caller's ``masks``/``pixels``
  — including readonly and negative-stride arrays — are never modified.

Numba-specific cases skip cleanly when the optional dependency is absent; the
shared host and NumPy contract cases always run.
"""

import inspect

import numpy as np
import pytest
from numpy.testing import assert_allclose, assert_array_equal

from cp_measure._detect import HAS_NUMBA
from cp_measure.core import measuretexture as host
from cp_measure.core.measuretexture import get_texture as numpy_get_texture

requires_numba = pytest.mark.skipif(not HAS_NUMBA, reason="numba not installed")


def _numba_get_texture():
    from cp_measure.core.numba.measuretexture import get_texture

    return get_texture


# ---------------------------------------------------------------------------
# Data builders (fixed seeds so failures are reproducible)
# ---------------------------------------------------------------------------
def _stamp_objects(mask, n_objects, seed, obj_size=None):
    rng = np.random.default_rng(seed)
    w = mask.shape[-1]
    step = w // (n_objects + 1)
    size = obj_size or max(step // 2, 8)
    for i in range(n_objects):
        r = step * (i + 1) - size // 2
        c = step * (i + 1) - size // 2
        if mask.ndim == 2:
            mask[r : r + size, c : c + size] = i + 1
        else:
            z0, z1 = mask.shape[0] // 4, 3 * mask.shape[0] // 4
            mask[z0:z1, r : r + size, c : c + size] = i + 1
    return rng


def random_2d(shape=(64, 64), n_objects=3, seed=7):
    mask = np.zeros(shape, dtype=np.int32)
    rng = _stamp_objects(mask, n_objects, seed)
    return mask, rng.random(shape)


def random_3d(shape=(8, 32, 32), n_objects=2, seed=9):
    mask = np.zeros(shape, dtype=np.int32)
    rng = _stamp_objects(mask, n_objects, seed)
    return mask, rng.random(shape)


def constant_square(size=16, value=1.0, dtype=np.float64):
    mask = np.zeros((size, size), dtype=np.int32)
    mask[2 : size - 2, 2 : size - 2] = 1
    if np.issubdtype(dtype, np.integer):
        pixels = np.full((size, size), int(value), dtype=dtype)
    else:
        pixels = np.full((size, size), float(value), dtype=dtype)
    return mask, pixels


def vertical_pair_example():
    """The mahotas empty-direction example: a two-pixel vertical object.

    The object's bounding box is one column wide, so the horizontal and both
    diagonal directions have no in-bounds pairs at scale 1; only the vertical
    direction has one. The object must therefore be entirely NaN.
    """
    mask = np.zeros((4, 4), dtype=np.int32)
    mask[1:3, 1] = 1
    pixels = np.ones((4, 4), dtype=np.float64)  # -> uint8 255 -> top level at every g
    return mask, pixels


def thin_vertical_line(length=6, size=12):
    mask = np.zeros((size, size), dtype=np.int32)
    mask[2 : 2 + length, 5] = 1
    pixels = np.ones((size, size), dtype=np.float64)
    return mask, pixels


def single_pixel_object():
    mask = np.zeros((8, 8), dtype=np.int32)
    mask[3, 3] = 1
    pixels = np.ones((8, 8), dtype=np.float64)
    return mask, pixels


def overscale_square(size=4, scale=4):
    mask = np.ones((size, size), dtype=np.int32)
    pixels = np.ones((size, size), dtype=np.float64)
    return mask, pixels


# ---------------------------------------------------------------------------
# Comparison helpers
# ---------------------------------------------------------------------------
def assert_backends_close(got, expected):
    """Compare packed dicts with the project's existing tolerances."""
    assert set(got) == set(expected), set(got) ^ set(expected)
    for key, exp in expected.items():
        loose = key.startswith(("Variance", "Correlation"))
        assert_allclose(
            got[key],
            exp,
            rtol=1e-5 if loose else 1e-6,
            atol=1e-7 if key.startswith("InfoMeas2_") else 1e-8,
            equal_nan=True,
            err_msg=key,
        )


def direction_indices(result):
    return sorted({int(key.split("_")[-2]) for key in result})


def object_columns(result, gray_levels):
    """``(direction, feature_name) -> 1-D array over objects``."""
    columns = {}
    for key, values in result.items():
        parts = key.split("_")
        assert int(parts[-1]) == gray_levels, key
        direction = int(parts[-2])
        name = "_".join(parts[:-3])
        assert name in host.F_HARALICK, (key, name)
        columns[(direction, name)] = np.asarray(values, dtype=float)
    return columns


# ---------------------------------------------------------------------------
# A2 / architecture: one host preparation + one canonical direction table
# ---------------------------------------------------------------------------
def test_canonical_direction_tables_match_documented_vectors():
    assert host.TEXTURE_DIRECTIONS_2D.tolist() == [
        [0, 0, 1],
        [0, 1, 1],
        [0, 1, 0],
        [0, 1, -1],
    ]
    assert host.TEXTURE_DIRECTIONS_3D.tolist() == [
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
        [1, -1, 0],
        [0, 0, 1],
        [1, 0, 1],
        [0, 1, 1],
        [1, 1, 1],
        [1, -1, 1],
        [1, 0, -1],
        [0, 1, -1],
        [1, 1, -1],
        [1, -1, -1],
    ]
    assert host.TEXTURE_DIRECTIONS[4] is host.TEXTURE_DIRECTIONS_2D
    assert host.TEXTURE_DIRECTIONS[13] is host.TEXTURE_DIRECTIONS_3D
    assert host.TEXTURE_DIRECTIONS_2D.dtype == np.int64
    assert host.TEXTURE_DIRECTIONS_3D.dtype == np.int64


@pytest.mark.parametrize("gray_levels", [2, 8, 256])
@pytest.mark.parametrize("dim,expected_dirs", [("2d", 4), ("3d", 13)])
def test_A2_prepare_texture_is_single_quantization_and_direction_source(
    gray_levels, dim, expected_dirs
):
    mask, pixels = random_2d() if dim == "2d" else random_3d()
    scale = 2
    levels, offsets = host.prepare_texture(mask, pixels, scale, gray_levels)

    # Quantization contract: uint8 whole image, background exactly zeroed,
    # levels confined to 0..gray_levels-1, same shape as the input.
    assert levels.dtype == np.uint8
    assert levels.shape == pixels.shape
    assert int(levels.min()) >= 0
    assert int(levels.max()) <= gray_levels - 1
    assert_array_equal(levels[~mask.astype(bool)], 0)

    # The offset table is the canonical host table times scale, contiguous.
    table = host.TEXTURE_DIRECTIONS[expected_dirs]
    assert offsets.shape == (expected_dirs, 3)
    assert offsets.dtype == np.int64
    assert offsets.flags.c_contiguous
    assert_array_equal(offsets, np.ascontiguousarray(scale * table, dtype=np.int64))

    # The quantization follows the documented fixed rule exactly.
    from skimage.exposure import rescale_intensity
    from skimage.util import img_as_ubyte

    expected = img_as_ubyte(pixels, force_copy=True)
    expected[~mask.astype(bool)] = 0
    if gray_levels != 256:
        expected = rescale_intensity(
            expected, in_range=(0, 255), out_range=(0, gray_levels - 1)
        ).astype(np.uint8)
    assert_array_equal(levels, expected)


def test_A2_direction_count_follows_original_rank_not_promoted_shape():
    mask2d, pixels2d = random_2d()
    _, offsets2d = host.prepare_texture(mask2d, pixels2d, 1, 8)
    assert offsets2d.shape[0] == 4

    # A (1, Y, X) array is a genuine single-slice 3D volume -> 13 directions,
    # even though promoting a 2D image yields the same leading axis.
    mask_z, pixels_z = mask2d[None], pixels2d[None]
    levels_z, offsets_z = host.prepare_texture(mask_z, pixels_z, 1, 8)
    assert levels_z.ndim == 3
    assert offsets_z.shape[0] == 13


def test_A2_prepare_validates_scale_and_shape():
    mask, pixels = random_2d()
    with pytest.raises(ValueError, match="scale"):
        host.prepare_texture(mask, pixels, 0, 8)
    with pytest.raises(ValueError, match="same shape"):
        host.prepare_texture(mask, pixels[:-1, :], 1, 8)


@requires_numba
def test_A2_numba_backend_reuses_host_preparation_and_table_objects():
    import cp_measure.core.numba._texture as kernel
    import cp_measure.core.numba.measuretexture as nb_module

    # The backend entry calls the exact host preparation function.
    assert nb_module.prepare_texture is host.prepare_texture
    # The kernel module's direction tables ARE the host arrays (no second copy),
    # and the backend module carries no private delta table.
    assert kernel.DELTAS_2D is host.TEXTURE_DIRECTIONS_2D
    assert kernel.DELTAS_3D is host.TEXTURE_DIRECTIONS_3D
    assert not hasattr(nb_module, "DELTAS_2D")
    assert not hasattr(nb_module, "DELTAS_3D")

    # End-to-end: the backend output's direction suffixes match the host table.
    mask, pixels = random_2d()
    got = nb_module._texture_image(mask, pixels, 2, 8)
    assert direction_indices(got) == list(range(4))

    mask3, pixels3 = random_3d()
    got3 = nb_module._texture_image(mask3, pixels3, 2, 8)
    assert direction_indices(got3) == list(range(13))


# ---------------------------------------------------------------------------
# A1: cross-backend feature parity, 2D + 3D x gray levels
# ---------------------------------------------------------------------------
@requires_numba
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
def test_A1_2d_backends_align_all_gray_levels(gray_levels):
    mask, pixels = random_2d(seed=100 + gray_levels)
    numpy_result = numpy_get_texture(mask, pixels, scale=2, gray_levels=gray_levels)
    numba_result = _numba_get_texture()(mask, pixels, scale=2, gray_levels=gray_levels)
    assert direction_indices(numpy_result) == list(range(4))
    assert direction_indices(numba_result) == list(range(4))
    assert_backends_close(numba_result, numpy_result)


@requires_numba
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
def test_A1_3d_backends_align_all_gray_levels(gray_levels):
    mask, pixels = random_3d(seed=200 + gray_levels)
    numpy_result = numpy_get_texture(mask, pixels, scale=2, gray_levels=gray_levels)
    numba_result = _numba_get_texture()(mask, pixels, scale=2, gray_levels=gray_levels)
    assert direction_indices(numpy_result) == list(range(13))
    assert direction_indices(numba_result) == list(range(13))
    assert_backends_close(numba_result, numpy_result)


@requires_numba
def test_A1_gray8_structured_uint8_stays_informative():
    """A uint8 image spanning the range keeps several levels at g=8, so this is
    a real multi-level GLCM comparison rather than NaN-vs-NaN."""
    rng = np.random.default_rng(11)
    mask = np.zeros((48, 48), dtype=np.int32)
    mask[6:22, 6:22] = 1
    mask[26:42, 26:42] = 2
    pixels = rng.integers(0, 256, (48, 48), dtype=np.uint8)
    numpy_result = numpy_get_texture(mask, pixels, scale=1, gray_levels=8)
    numba_result = _numba_get_texture()(mask, pixels, scale=1, gray_levels=8)
    for key, values in numpy_result.items():
        assert np.all(np.isfinite(values)), key
    assert_backends_close(numba_result, numpy_result)


# ---------------------------------------------------------------------------
# A3: empty direction -> whole object NaN in both backends
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
@pytest.mark.parametrize(
    "builder,scale",
    [
        (vertical_pair_example, 1),
        (thin_vertical_line, 2),
        (single_pixel_object, 1),
        (overscale_square, 4),
    ],
    ids=["vertical-pair-s1", "thin-vline-s2", "single-pixel", "overscale-square"],
)
def test_A3_empty_direction_makes_object_all_nan_numpy(builder, scale, gray_levels):
    mask, pixels = builder()
    result = numpy_get_texture(mask, pixels, scale=scale, gray_levels=gray_levels)
    columns = object_columns(result, gray_levels)
    assert len({int(v) for v in np.unique(mask) if v > 0}) == 1
    assert columns
    for (direction, name), values in columns.items():
        assert values.shape == (1,), (name, direction, values.shape)
        assert np.isnan(values[0]), f"{name} dir {direction} should be NaN: {values}"


@requires_numba
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
@pytest.mark.parametrize(
    "builder,scale",
    [
        (vertical_pair_example, 1),
        (thin_vertical_line, 2),
        (single_pixel_object, 1),
        (overscale_square, 4),
    ],
    ids=["vertical-pair-s1", "thin-vline-s2", "single-pixel", "overscale-square"],
)
def test_A3_empty_direction_makes_object_all_nan_numba(builder, scale, gray_levels):
    mask, pixels = builder()
    result = _numba_get_texture()(mask, pixels, scale=scale, gray_levels=gray_levels)
    columns = object_columns(result, gray_levels)
    for (direction, name), values in columns.items():
        assert np.isnan(values[0]), f"{name} dir {direction} should be NaN: {values}"


def test_A3_nan_object_coexists_with_finite_object():
    """An empty-direction object is NaN per column while a normal object next to
    it stays finite, with columns aligned by label/object order."""
    mask = np.zeros((24, 24), dtype=np.int32)
    mask[4:6, 4] = 1  # thin vertical line -> NaN
    mask[12:20, 12:20] = 2  # 8x8 random-ish square -> finite
    pixels = np.zeros((24, 24), dtype=np.float64)
    pixels[4:6, 4] = 1.0
    rng = np.random.default_rng(5)
    pixels[12:20, 12:20] = rng.random((8, 8)) * 0.9 + 0.1
    backends = [numpy_get_texture]
    if HAS_NUMBA:
        backends.append(_numba_get_texture())
    for fn in backends:
        out = fn(mask, pixels, scale=1, gray_levels=8)
        for key, values in out.items():
            assert np.isnan(values[0]), f"{key}: line object should be NaN"
            assert np.isfinite(values[1]), f"{key}: square object should be finite"


@requires_numba
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
def test_A3_3d_thin_line_all_nan(gray_levels):
    mask = np.zeros((6, 8, 8), dtype=np.int32)
    mask[2:4, 3, 3] = 1  # two voxels along Z; most of the 13 directions empty
    pixels = np.zeros((6, 8, 8), dtype=np.float64)
    pixels[2:4, 3, 3] = 1.0
    for fn in (numpy_get_texture, _numba_get_texture()):
        result = fn(mask, pixels, scale=1, gray_levels=gray_levels)
        assert direction_indices(result) == list(range(13))
        for key, values in result.items():
            assert np.isnan(values[0]), key


# ---------------------------------------------------------------------------
# A4: constant object with valid pairs -> finite, Contrast 0, ASM 1
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
@pytest.mark.parametrize(
    "builder",
    [
        lambda: constant_square(value=1.0, dtype=np.float64),
        lambda: constant_square(value=255, dtype=np.uint8),
    ],
    ids=["float-one", "uint8-255"],
)
def test_A4_constant_object_finite_contrast0_asm1_numpy(builder, gray_levels):
    mask, pixels = builder()
    result = numpy_get_texture(mask, pixels, scale=2, gray_levels=gray_levels)
    columns = object_columns(result, gray_levels)
    for (direction, name), values in columns.items():
        assert np.isfinite(values[0]), f"{name} dir {direction} not finite"
        if name == "Contrast":
            assert values[0] == 0.0, (direction, values[0])
        elif name == "AngularSecondMoment":
            assert values[0] == pytest.approx(1.0, abs=1e-12), (direction, values[0])
        elif name == "Correlation":
            assert values[0] == 1.0, (direction, values[0])


@requires_numba
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
@pytest.mark.parametrize(
    "builder",
    [
        lambda: constant_square(value=1.0, dtype=np.float64),
        lambda: constant_square(value=255, dtype=np.uint8),
    ],
    ids=["float-one", "uint8-255"],
)
def test_A4_constant_object_finite_contrast0_asm1_numba(builder, gray_levels):
    mask, pixels = builder()
    result = _numba_get_texture()(mask, pixels, scale=2, gray_levels=gray_levels)
    columns = object_columns(result, gray_levels)
    for (direction, name), values in columns.items():
        assert np.isfinite(values[0]), f"{name} dir {direction} not finite"
        if name == "Contrast":
            assert values[0] == 0.0, (direction, values[0])
        elif name == "AngularSecondMoment":
            assert values[0] == pytest.approx(1.0, abs=1e-12), (direction, values[0])
        elif name == "Correlation":
            assert values[0] == 1.0, (direction, values[0])


@requires_numba
@pytest.mark.parametrize("gray_levels", [2, 8, 256])
def test_A4_constant_3d_cube_finite(gray_levels):
    mask = np.zeros((6, 16, 16), dtype=np.int32)
    mask[1:5, 3:13, 3:13] = 1
    pixels = np.ones((6, 16, 16), dtype=np.float64)
    numpy_result = numpy_get_texture(mask, pixels, scale=1, gray_levels=gray_levels)
    numba_result = _numba_get_texture()(mask, pixels, scale=1, gray_levels=gray_levels)
    for result in (numpy_result, numba_result):
        columns = object_columns(result, gray_levels)
        for (direction, name), values in columns.items():
            assert np.isfinite(values[0]), f"{name} dir {direction}"
            if name == "Contrast":
                assert values[0] == 0.0
            if name == "AngularSecondMoment":
                assert values[0] == pytest.approx(1.0, abs=1e-12)
    assert_backends_close(numba_result, numpy_result)


def test_A4_constant_midlevel_at_gray2_collapses_to_background_is_nan():
    """A uint8 level that the g=2 fixed-range remap sends to 0 is excluded as
    background: with no surviving nonzero pairs the object is NaN (the same
    empty-direction/zero rule), not a finite constant."""
    mask, pixels = constant_square(size=12, value=100, dtype=np.uint8)
    result = numpy_get_texture(mask, pixels, scale=1, gray_levels=2)
    for key, values in result.items():
        assert np.isnan(values[0]), key


# ---------------------------------------------------------------------------
# A5: batch == single, element-wise, and inputs are never mutated
# ---------------------------------------------------------------------------
def _batch_fixture_2d():
    mask, pixels = random_2d(shape=(48, 48), n_objects=2, seed=21)
    masks = [mask, np.ascontiguousarray(np.flip(mask, axis=-1))]
    images = [pixels, np.ascontiguousarray(np.flip(pixels, axis=-1) * 0.7)]
    return masks, images


@pytest.mark.parametrize("backend", ["numpy", "numba"])
@pytest.mark.parametrize("container", ["list", "tuple", "stacked4d"])
def test_A5_batch_matches_single_and_inputs_unchanged(backend, container):
    if backend == "numba":
        pytest.importorskip("numba")
        fn = _numba_get_texture()
    else:
        fn = numpy_get_texture

    masks, images = _batch_fixture_2d()
    scale, gray = 2, 8

    mask_snaps = [m.copy() for m in masks]
    pixel_snaps = [p.copy() for p in images]
    mask_bytes = [m.tobytes() for m in masks]
    pixel_bytes = [p.tobytes() for p in images]

    if container == "stacked4d":
        m4 = np.stack([m[None] for m in masks])
        p4 = np.stack([p[None] for p in images])
        m4_snap, p4_snap = m4.copy(), p4.copy()
        batch = fn(m4, p4, scale=scale, gray_levels=gray)
        singles = [
            fn(m[None], p[None], scale=scale, gray_levels=gray)
            for m, p in zip(masks, images)
        ]
        assert_array_equal(m4, m4_snap)
        assert_array_equal(p4, p4_snap)
    else:
        factory = list if container == "list" else tuple
        batch = fn(factory(masks), factory(images), scale=scale, gray_levels=gray)
        singles = [
            fn(m, p, scale=scale, gray_levels=gray) for m, p in zip(masks, images)
        ]

    assert isinstance(batch, list) and len(batch) == len(singles) == 2
    for got, single in zip(batch, singles):
        assert set(got) == set(single)
        for key in single:
            # rtol=atol=0 -> bit-for-bit elementwise equality, NaN patterns included.
            assert_allclose(
                got[key], single[key], rtol=0.0, atol=0.0, equal_nan=True, err_msg=key
            )

    for m, snap, raw in zip(masks, mask_snaps, mask_bytes):
        assert_array_equal(m, snap)
        assert m.tobytes() == raw
    for p, snap, raw in zip(images, pixel_snaps, pixel_bytes):
        assert_array_equal(p, snap)
        assert p.tobytes() == raw


@pytest.mark.parametrize("backend", ["numpy", "numba"])
def test_A5_mixed_float_dtype_batch_matches_per_dtype_singles(backend):
    """A list mixing float32 and float64 images must measure each at its own
    dtype exactly as the independent call does (no batch-wide dtype cast)."""
    if backend == "numba":
        pytest.importorskip("numba")
        fn = _numba_get_texture()
    else:
        fn = numpy_get_texture

    rng = np.random.default_rng(31337)
    base = rng.random((32, 32))
    p32 = base.astype(np.float32)
    p64 = base.astype(np.float64)
    m = np.zeros((32, 32), dtype=np.int32)
    m[4:28, 4:28] = 1
    masks = [m, m]
    images = [p32, p64]

    batch = fn(list(masks), list(images), scale=1, gray_levels=8)
    for got, mask, image in zip(batch, masks, images):
        single = fn(mask, image, scale=1, gray_levels=8)
        for key in single:
            assert_allclose(
                got[key], single[key], rtol=0.0, atol=0.0, equal_nan=True, err_msg=key
            )


@pytest.mark.parametrize("backend", ["numpy", "numba"])
def test_A5_readonly_and_negative_stride_inputs_not_mutated(backend):
    if backend == "numba":
        pytest.importorskip("numba")
        fn = _numba_get_texture()
    else:
        fn = numpy_get_texture

    mask, pixels = random_2d(shape=(32, 40), seed=88)
    mask_ro, pixels_ro = mask.copy(), pixels.copy()
    mask.setflags(write=False)
    pixels.setflags(write=False)
    for gray in (2, 8, 256):
        fn(mask, pixels, scale=2, gray_levels=gray)
    assert_array_equal(mask, mask_ro)
    assert_array_equal(pixels, pixels_ro)

    mv, pv = mask_ro[::-1, ::-1], pixels_ro[::-1, ::-1]
    mv_before, pv_before = mv.copy(), pv.copy()
    fn(mv, pv, scale=2, gray_levels=8)
    assert_array_equal(mv, mv_before)
    assert_array_equal(pv, pv_before)


@requires_numba
def test_A5_batch_through_public_registry_matches_singles():
    import cp_measure
    from cp_measure.bulk import get_core_measurements

    masks, images = _batch_fixture_2d()
    previous = cp_measure._ACCELERATOR
    cp_measure.set_accelerator("numba")
    try:
        fn = get_core_measurements(sanitize=False)["texture"]
        batch = fn(list(masks), list(images), scale=2, gray_levels=8)
        for got, m, p in zip(batch, masks, images):
            single = fn(m, p, scale=2, gray_levels=8)
            assert set(got) == set(single)
            for key in single:
                assert_allclose(
                    got[key],
                    single[key],
                    rtol=1e-12,
                    atol=1e-12,
                    equal_nan=True,
                    err_msg=key,
                )
    finally:
        cp_measure.set_accelerator(previous)


def test_A5_numpy_entry_keeps_batch_dispatch_contract():
    # The public numpy entry stays the batch_dispatch-wrapped function with the
    # raw per-image implementation reachable via __wrapped__ (used by the
    # featurizer and the batch contract tests).
    assert numpy_get_texture.__wrapped__ is not None
    assert list(inspect.signature(numpy_get_texture).parameters)[:2] == [
        "masks",
        "pixels",
    ]
    mask, pixels = random_2d(shape=(24, 24), n_objects=2, seed=31)
    batch = numpy_get_texture([mask, mask], [pixels, pixels], scale=1, gray_levels=8)
    single = numpy_get_texture(mask, pixels, scale=1, gray_levels=8)
    assert len(batch) == 2
    for got in batch:
        for key in single:
            assert_allclose(
                got[key], single[key], rtol=0.0, atol=0.0, equal_nan=True, err_msg=key
            )
