"""Workspace isolation and bit-exact layout tests for the six floating filters.

The contract under test (see ``albucore.filtering``):

* ``box_blur``, ``erode``, ``dilate``, ``convolve``, ``linear_transformation_rgb`` and
  ``unsharp_mask`` return a writable array with the input dtype and shape that never shares
  storage with the caller's image;
* the caller's bytes are identical before and after the call, including for read-only arrays,
  reversed slices, padded/offset views and column-major (Fortran) storage, in both float16
  (widened into an independent float32 workspace) and float32;
* results are bit-for-bit equal to the packed OpenCV reference, including NaN payloads,
  ``+/-inf`` and ``-0.0`` sign bits;
* the per-channel kernel branch of ``convolve`` (``kernel.ndim == 3``) and the threshold branch
  of ``unsharp_mask`` (``threshold > 0``) honor the same isolation.

The images are intentionally small (well below every measured platform routing threshold), so the
generic OpenCV paths are exercised deterministically on every platform.
"""

from __future__ import annotations

from collections.abc import Callable

import cv2
import numpy as np
import pytest

import albucore as core

KERNEL = np.array([[0, -0.25, 0], [-0.25, 2.0, -0.25], [0, -0.25, 0]], dtype=np.float32)
CHANNEL_KERNELS = np.stack([KERNEL * (channel + 1) / 3.0 for channel in range(3)])
ELEMENT = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=np.uint8)
MATRIX = np.array([[1.125, 0.125, 0.0], [0.0, 0.875, 0.125], [-0.125, 0.25, 1.0]], dtype=np.float32)

KSIZE = 3
SIGMA = 1.0
ALPHA = 0.5
THRESHOLD = 10

FLOAT_DTYPES: tuple[type[np.generic], ...] = (np.float16, np.float32)
REQUIRED_LAYOUTS: tuple[str, ...] = ("readonly", "reversed", "fortran")
SIX_FILTERS: tuple[str, ...] = (
    "box_blur",
    "erode",
    "dilate",
    "convolve",
    "linear_transformation_rgb",
    "unsharp_mask",
)
UNSIGNED_VIEW: dict[np.dtype, type[np.generic]] = {
    np.dtype(np.float16): np.uint16,
    np.dtype(np.float32): np.uint32,
}
SPECIAL_BITS: tuple[float, ...] = (np.nan, np.inf, -np.inf, -0.0)


def _base_image(
    dtype: type[np.generic],
    channels: int = 3,
    *,
    seed: int = 137,
    shape: tuple[int, int] = (13, 17),
) -> np.ndarray:
    height, width = shape
    values = np.random.default_rng(seed).random((height, width, channels), dtype=np.float32)
    return (values * 1.5 - 0.25).astype(dtype)


def _with_special_bits(image: np.ndarray) -> np.ndarray:
    """Place NaN, +inf, -inf and -0.0 in the first four C-order words."""
    image.flat[: len(SPECIAL_BITS)] = SPECIAL_BITS
    return image


def _as_layout(image: np.ndarray, layout: str) -> np.ndarray:
    """Build one of the caller layouts named by the task."""
    if layout == "contiguous":
        return image
    if layout == "readonly":
        packed = image.copy(order="C")
        packed.setflags(write=False)
        return packed
    if layout == "reversed":
        # Reverse both spatial axes: negative strides on H and W, no contiguous packing.
        return image[::-1, ::-1, :]
    if layout == "reversed_w":
        return image[:, ::-1]
    if layout == "fortran":
        return np.asfortranarray(image)
    if layout in {"offset", "offset_readonly"}:
        # A padded buffer with a slice that keeps wider row strides than the logical row width and
        # a non-zero data offset (the shape stays (13, 17, C)).
        padded = np.pad(image, ((2, 3), (4, 1), (0, 0)))
        view = padded[2 : 2 + image.shape[0], 4 : 4 + image.shape[1], :]
        if layout == "offset_readonly":
            view.setflags(write=False)
        return view
    raise ValueError(f"unknown layout: {layout}")


def _reference(image: np.ndarray, name: str, *, threshold: int = THRESHOLD) -> np.ndarray:
    """Packed C-contiguous OpenCV reference with the same dtype round-trip as the public kernels."""
    original_dtype = image.dtype
    working = image.astype(np.float32, order="C") if original_dtype.type is np.float16 else image.copy(order="C")
    if name == "box_blur":
        result = cv2.blur(working, (KSIZE, KSIZE))
    elif name in {"erode", "dilate"}:
        result = getattr(cv2, name)(working, ELEMENT)
    elif name == "convolve":
        result = cv2.filter2D(working, -1, KERNEL)
    elif name == "convolve_channels":
        result = np.stack(
            [
                cv2.filter2D(working[..., channel], -1, channel_kernel)
                for channel, channel_kernel in enumerate(CHANNEL_KERNELS)
            ],
            axis=-1,
        )
    elif name == "linear_transformation_rgb":
        result = cv2.transform(working, MATRIX)
    elif name == "unsharp_mask":
        blurred = cv2.GaussianBlur(working, (KSIZE, KSIZE), sigmaX=SIGMA)
        result = cv2.addWeighted(working, 1.0 + ALPHA, blurred, -ALPHA, 0.0)
        result = np.clip(result, 0.0, 1.0)
        if threshold > 0:
            difference = cv2.absdiff(working, blurred)
            result = np.where(difference > threshold / 255.0, result, working)
    else:  # pragma: no cover - guarded by the parametrized call tables
        raise AssertionError(name)
    if name in {"convolve", "convolve_channels", "linear_transformation_rgb"}:
        result = np.clip(result, 0.0, 1.0)
    return result.astype(original_dtype)


_CALLS: dict[str, Callable[[np.ndarray], np.ndarray]] = {
    "box_blur": lambda image: core.box_blur(image, KSIZE),
    "erode": lambda image: core.erode(image, ELEMENT),
    "dilate": lambda image: core.dilate(image, ELEMENT),
    "convolve": lambda image: core.convolve(image, KERNEL),
    "convolve_channels": lambda image: core.convolve(image, CHANNEL_KERNELS),
    "linear_transformation_rgb": lambda image: core.linear_transformation_rgb(image, MATRIX),
    "unsharp_mask": lambda image: core.unsharp_mask(image, KSIZE, SIGMA, ALPHA, THRESHOLD),
}


def _assert_contract(image: np.ndarray, actual: np.ndarray, expected: np.ndarray) -> None:
    unsigned = UNSIGNED_VIEW[image.dtype]
    assert actual.dtype == image.dtype
    assert actual.shape == image.shape
    assert actual.flags.writeable
    assert not np.shares_memory(actual, image)
    # Compare the raw storage words so NaN payloads, infinities and the -0.0 sign bit count.
    np.testing.assert_array_equal(actual.view(unsigned), expected.view(unsigned))


@pytest.mark.parametrize("layout", REQUIRED_LAYOUTS)
@pytest.mark.parametrize("dtype", FLOAT_DTYPES)
@pytest.mark.parametrize("name", SIX_FILTERS)
def test_six_filters_isolate_readonly_reverse_and_fortran_views(
    name: str, dtype: type[np.generic], layout: str
) -> None:
    image = _as_layout(_base_image(dtype), layout)
    original_bytes = image.tobytes()
    expected = _reference(image, name)

    with np.errstate(all="ignore"):
        actual = _CALLS[name](image)

    _assert_contract(image, actual, expected)
    assert image.tobytes() == original_bytes
    if layout == "readonly":
        assert not image.flags.writeable

    # The returned buffer is independent and writable: overwriting it cannot reach the caller.
    actual.fill(0)
    assert image.tobytes() == original_bytes


@pytest.mark.parametrize("name", SIX_FILTERS)
@pytest.mark.parametrize("dtype", FLOAT_DTYPES)
def test_six_filters_isolate_padded_offset_views(name: str, dtype: type[np.generic]) -> None:
    image = _as_layout(_base_image(dtype), "offset_readonly")
    assert not image.flags.c_contiguous
    assert not image.flags.writeable
    original_bytes = image.tobytes()
    expected = _reference(image, name)

    with np.errstate(all="ignore"):
        actual = _CALLS[name](image)

    _assert_contract(image, actual, expected)
    assert image.tobytes() == original_bytes
    assert not image.flags.writeable


@pytest.mark.parametrize("layout", (*REQUIRED_LAYOUTS, "offset_readonly"))
@pytest.mark.parametrize("dtype", FLOAT_DTYPES)
def test_convolve_per_channel_kernel_branch_keeps_isolation(dtype: type[np.generic], layout: str) -> None:
    image = _as_layout(_base_image(dtype, channels=3), layout)
    assert CHANNEL_KERNELS.ndim == 3
    original_bytes = image.tobytes()
    expected = _reference(image, "convolve_channels")

    with np.errstate(all="ignore"):
        actual = core.convolve(image, CHANNEL_KERNELS)

    _assert_contract(image, actual, expected)
    assert image.tobytes() == original_bytes


@pytest.mark.parametrize("threshold", [0, 1, 10, 137, 255])
@pytest.mark.parametrize("layout", REQUIRED_LAYOUTS)
@pytest.mark.parametrize("dtype", FLOAT_DTYPES)
def test_unsharp_threshold_branch_keeps_isolation(dtype: type[np.generic], layout: str, threshold: int) -> None:
    image = _as_layout(_base_image(dtype, channels=3, seed=419), layout)
    original_bytes = image.tobytes()
    expected = _reference(image, "unsharp_mask", threshold=threshold)

    with np.errstate(all="ignore"):
        actual = core.unsharp_mask(image, KSIZE, SIGMA, ALPHA, threshold)

    _assert_contract(image, actual, expected)
    assert image.tobytes() == original_bytes


@pytest.mark.parametrize("layout", ("contiguous", *REQUIRED_LAYOUTS, "offset_readonly"))
@pytest.mark.parametrize("dtype", FLOAT_DTYPES)
@pytest.mark.parametrize("name", SIX_FILTERS)
def test_special_float_bits_are_preserved_bit_for_bit(name: str, dtype: type[np.generic], layout: str) -> None:
    image = _as_layout(_with_special_bits(_base_image(dtype, seed=7)), layout)
    original_bytes = image.tobytes()

    with np.errstate(all="ignore"):
        expected = _reference(image, name)
        actual = _CALLS[name](image)

    unsigned = UNSIGNED_VIEW[image.dtype]
    _assert_contract(image, actual, expected)
    # The leading output words (the injected NaN / +/-inf / -0.0 lanes for contiguous and readonly
    # sources) must match the packed reference bit-for-bit; the full-array comparison above covers
    # every lane after reversal/column-major/offset remapping as well.
    np.testing.assert_array_equal(
        actual.reshape(-1)[: len(SPECIAL_BITS)].view(unsigned),
        expected.reshape(-1)[: len(SPECIAL_BITS)].view(unsigned),
    )
    assert image.tobytes() == original_bytes


def test_float16_readonly_box_blur_result_is_an_independent_writable_buffer() -> None:
    image = _as_layout(_base_image(np.float16), "readonly")
    original_bytes = image.tobytes()

    actual = core.box_blur(image, KSIZE)

    assert actual.dtype == np.float16
    assert actual.flags.writeable
    assert not np.shares_memory(actual, image)
    actual.fill(np.float16(0.5))
    assert image.tobytes() == original_bytes
    assert not image.flags.writeable
