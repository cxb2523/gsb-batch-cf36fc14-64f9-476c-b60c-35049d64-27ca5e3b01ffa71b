"""Image preprocessing (deskew, denoise) and OCR cell text cleanup."""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass, replace

import cv2
import numpy as np
from PIL import Image

from pdf_table_extractor.models import OcrToken, PageImage

_BOX_DRAWING_EDGE_RE = re.compile(r"^[\s│┃┆┇┊┋|─━┌┐└┘├┤┬┴┼]+|[\s│┃┆┇┊┋|─━┌┐└┘├┤┬┴┼]+$")
_BOX_DRAWING_EDGE_NO_PIPE_RE = re.compile(r"^[\s│┃┆┇┊┋─━┌┐└┘├┤┬┴┼]+|[\s│┃┆┇┊┋─━┌┐└┘├┤┬┴┼]+$")
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MULTI_SPACE_RE = re.compile(r"\s+")


def estimate_skew_angle(gray: np.ndarray, *, max_angle: float = 15.0) -> float:
    """Estimate small clockwise/counter-clockwise scan tilt angle in degrees.

    Returns 0.0 when the page is already straight (|angle| < 0.3 degrees) or
    no reliable line structure is detected.
    """
    h, w = gray.shape[:2]
    if h < 50 or w < 50:
        return 0.0

    # Downscale large scans for fast and stable Hough line estimation (~3.5x faster at 1000px).
    scale = 1.0
    max_dim = max(h, w)
    if max_dim > 1000:
        scale = 1000.0 / max_dim
        work = cv2.resize(
            gray,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        work = gray

    blurred = cv2.GaussianBlur(work, (3, 3), 0)
    edges = cv2.Canny(blurred, 50, 150, apertureSize=3)
    min_line_len = max(40, int(work.shape[1] * 0.12))
    lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 360.0,
        threshold=70,
        minLineLength=min_line_len,
        maxLineGap=10,
    )
    if lines is None or len(lines) == 0:
        return 0.0

    angles: list[float] = []
    weights: list[float] = []
    for raw_x1, raw_y1, raw_x2, raw_y2 in lines.reshape(-1, 4):
        x1, y1, x2, y2 = int(raw_x1), int(raw_y1), int(raw_x2), int(raw_y2)
        dx = x2 - x1
        dy = y2 - y1
        length = math.hypot(dx, dy)
        if length < min_line_len:
            continue
        angle = math.degrees(math.atan2(dy, dx))
        # Normalize to [-90, 90] and keep near-horizontal lines within ±max_angle.
        if angle < -90.0:
            angle += 180.0
        elif angle > 90.0:
            angle -= 180.0
        if abs(angle) <= max_angle:
            angles.append(angle)
            weights.append(length)

    if not angles:
        return 0.0

    # Weighted median is robust to stray diagonal strokes or graphics.
    order = np.argsort(angles)
    sorted_angles = np.array(angles, dtype=np.float64)[order]
    sorted_weights = np.array(weights, dtype=np.float64)[order]
    cum_weights = np.cumsum(sorted_weights)
    median_idx = int(np.searchsorted(cum_weights, 0.5 * cum_weights[-1]))
    estimated = float(sorted_angles[min(median_idx, len(sorted_angles) - 1)])

    if abs(estimated) < 0.3:
        return 0.0
    return estimated


@dataclass(frozen=True, slots=True)
class DeskewTransform:
    """The exact affine transform applied to a page bitmap while deskewing.

    `matrix` is the 2x3 OpenCV affine matrix passed to `cv2.warpAffine`; it maps
    pixel coordinates in the ORIGINAL canvas to pixel coordinates in the rotated,
    expanded canvas (verified against `warpAffine`'s source->destination mapping).
    """

    angle: float
    matrix: np.ndarray
    old_width: int
    old_height: int
    new_width: int
    new_height: int


def build_deskew_matrix(
    width: int,
    height: int,
    angle: float,
) -> tuple[np.ndarray, int, int]:
    """Build the rotation + canvas-expansion affine matrix used by `deskew_image`.

    The matrix rotates about the original canvas center and then translates the
    rotated content so the expanded output canvas is centered on it. The returned
    `(new_w, new_h)` are the exact `warpAffine` output dimensions.
    """
    center = (width / 2.0, height / 2.0)
    # Positive `angle` from atan2(dy, dx) means lines slope downward left-to-right,
    # so OpenCV getRotationMatrix2D(+angle) rotates counter-clockwise to level them.
    rot_mat = cv2.getRotationMatrix2D(center, angle, 1.0)
    cos_val = abs(rot_mat[0, 0])
    sin_val = abs(rot_mat[0, 1])
    new_w = round(height * sin_val + width * cos_val)
    new_h = round(height * cos_val + width * sin_val)
    rot_mat[0, 2] += (new_w / 2.0) - center[0]
    rot_mat[1, 2] += (new_h / 2.0) - center[1]
    return rot_mat, int(new_w), int(new_h)


def deskew_image_with_transform(
    image: Image.Image, *, max_angle: float = 15.0
) -> tuple[Image.Image, float, DeskewTransform | None]:
    """Rotate a slightly skewed scan back to horizontal with white border fill.

    Returns the corrected image, the estimated correction angle (0.0 when the page
    is already straight), and the `DeskewTransform` used (or `None` when no rotation
    was applied). Callers that own native text coordinates MUST transform them with
    the returned transform so tokens stay aligned with the rotated bitmap.
    """
    rgb_img = image if image.mode == "RGB" else image.convert("RGB")
    rgb = np.asarray(rgb_img)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    angle = estimate_skew_angle(gray, max_angle=max_angle)
    if angle == 0.0:
        return image, 0.0, None

    h, w = rgb.shape[:2]
    rot_mat, new_w, new_h = build_deskew_matrix(w, h, angle)

    rotated = cv2.warpAffine(
        rgb,
        rot_mat,
        (new_w, new_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )
    transform = DeskewTransform(
        angle=angle,
        matrix=rot_mat,
        old_width=w,
        old_height=h,
        new_width=new_w,
        new_height=new_h,
    )
    return Image.fromarray(rotated), angle, transform


def deskew_image(image: Image.Image, *, max_angle: float = 15.0) -> tuple[Image.Image, float]:
    """Rotate a slightly skewed scan back to horizontal with white border fill."""
    corrected, angle, _transform = deskew_image_with_transform(image, max_angle=max_angle)
    return corrected, angle


def transform_point_with_matrix(matrix: np.ndarray, x: float, y: float) -> tuple[float, float]:
    """Map a source-canvas point through a 2x3 affine matrix (source -> destination)."""
    nx = float(matrix[0, 0] * x + matrix[0, 1] * y + matrix[0, 2])
    ny = float(matrix[1, 0] * x + matrix[1, 1] * y + matrix[1, 2])
    return nx, ny


def transform_native_tokens(
    tokens: Sequence[OcrToken],
    transform: DeskewTransform,
) -> tuple[OcrToken, ...] | None:
    """Transform native token boxes from the old canvas into the deskewed canvas.

    Every corner of each token's axis-aligned box is mapped through the SAME affine
    matrix and canvas translation that `cv2.warpAffine` used for the page bitmap;
    the mapped corners are re-enveloped into an axis-aligned box and clamped to the
    new canvas bounds.

    Returns `None` when the transform cannot be applied reliably (non-finite matrix /
    coordinates, a degenerate affine, or a token whose mapped box collapses or lies
    entirely outside the new canvas). Callers must then discard the native layer and
    fall back to OCR rather than keep misaligned coordinates.
    """
    matrix = np.asarray(transform.matrix, dtype=np.float64)
    if matrix.shape != (2, 3) or not np.all(np.isfinite(matrix)):
        return None
    linear = matrix[:, :2]
    det = float(np.linalg.det(linear))
    if not math.isfinite(det) or abs(det) < 1e-6:
        return None

    new_w = int(transform.new_width)
    new_h = int(transform.new_height)
    if new_w <= 0 or new_h <= 0:
        return None

    # The expansion matrix is built from the old canvas dimensions; sanity-check that
    # it is internally consistent with the declared canvas sizes.
    if transform.old_width <= 0 or transform.old_height <= 0:
        return None

    clamped: list[OcrToken] = []
    for tok in tokens:
        corners = (
            (tok.x1, tok.y1),
            (tok.x2, tok.y1),
            (tok.x2, tok.y2),
            (tok.x1, tok.y2),
        )
        mapped: list[tuple[float, float]] = []
        for x, y in corners:
            if not (math.isfinite(x) and math.isfinite(y)):
                return None
            mx, my = transform_point_with_matrix(matrix, x, y)
            if not (math.isfinite(mx) and math.isfinite(my)):
                return None
            mapped.append((mx, my))

        min_x = min(px for px, _ in mapped)
        max_x = max(px for px, _ in mapped)
        min_y = min(py for _, py in mapped)
        max_y = max(py for _, py in mapped)

        # Clamp to the valid new canvas range.
        nx1 = max(0.0, min(float(new_w), min_x))
        ny1 = max(0.0, min(float(new_h), min_y))
        nx2 = max(0.0, min(float(new_w), max_x))
        ny2 = max(0.0, min(float(new_h), max_y))

        # A token whose transformed box collapses to a line/point or lands completely
        # outside the canvas cannot be placed reliably -> abandon the whole layer.
        if nx2 - nx1 < 1.0 or ny2 - ny1 < 1.0:
            return None
        # Reject boxes that were entirely outside the source canvas in a way that the
        # rotation cannot legitimately bring back (mapped envelope disjoint from canvas).
        if max_x < 0.0 or min_x > new_w or max_y < 0.0 or min_y > new_h:
            return None

        clamped.append(replace(tok, x1=nx1, y1=ny1, x2=nx2, y2=ny2))
    return tuple(clamped)


def denoise_image(image: Image.Image) -> Image.Image:
    """Apply edge-preserving denoising suitable for noisy scans."""
    rgb_img = image if image.mode == "RGB" else image.convert("RGB")
    rgb = np.asarray(rgb_img)
    cleaned = cv2.bilateralFilter(rgb, d=5, sigmaColor=35, sigmaSpace=35)
    return Image.fromarray(cleaned)


def preprocess_page(
    page: PageImage,
    *,
    deskew: bool = True,
    denoise: bool = False,
) -> PageImage:
    """Apply configured preprocessing steps to a PageImage.

    When deskewing rotates the bitmap into a new (expanded) canvas, any retained
    native text tokens are transformed with the exact same rotation matrix and canvas
    translation so their pixel coordinates stay aligned with the corrected image.
    If the transform cannot be applied reliably the native layer is dropped
    (`has_native_text=False`, `native_tokens=None`) so downstream routing falls back
    to OCR instead of consuming misaligned coordinates. The returned `PageImage`
    always carries the new image dimensions and a consistent native-text state.
    """
    img = page.image
    angle = 0.0
    deskew_transform: DeskewTransform | None = None
    # Rendered pure-vector PDF pages with a native text layer are mathematically straight;
    # skipping Hough deskew saves ~200-300 ms/page and keeps native token coordinates exact.
    # Stamped/hybrid scans (vector stamp + large embedded raster scan) still run deskew.
    should_deskew = deskew and not (
        page.has_native_text and page.source_mode == "render" and not page.has_raster_scan
    )
    if should_deskew:
        img, angle, deskew_transform = deskew_image_with_transform(img)
    if denoise:
        img = denoise_image(img)

    native_tokens: tuple[OcrToken, ...] | None = page.native_tokens
    has_native_text = bool(page.has_native_text and native_tokens)

    if native_tokens is not None and has_native_text and deskew_transform is not None:
        # The bitmap was rotated into a new canvas: remap every token with the identical
        # affine so token coordinates and the grid detected on the corrected image share
        # one coordinate frame.
        transformed = transform_native_tokens(native_tokens, deskew_transform)
        if transformed is None:
            # Unreliable transform (bad matrix / coordinates that cannot be placed):
            # never keep misaligned native coordinates; discard the layer and let the
            # backend run OCR on the table regions.
            native_tokens = None
            has_native_text = False
        else:
            native_tokens = transformed
    elif not has_native_text:
        native_tokens = None

    return PageImage(
        page_number=page.page_number,
        image_index=page.image_index,
        image=img,
        width=img.width,
        height=img.height,
        source_mode=page.source_mode,
        skew_angle=angle,
        native_tokens=native_tokens,
        has_native_text=has_native_text,
        has_raster_scan=page.has_raster_scan,
    )


def clean_cell_text(text: str | None, *, strip_pipes: bool = True) -> str:
    """Normalize cell text while preserving genuine punctuation and numbers.

    Pass `strip_pipes=False` for native PDF text tokens so legitimate ASCII `|` characters
    are preserved instead of being treated as OCR border artifacts.
    """
    if not text:
        return ""
    cleaned = _CONTROL_CHARS_RE.sub("", text)
    cleaned = cleaned.replace("\r\n", "\n").replace("\r", "\n")
    lines = [_MULTI_SPACE_RE.sub(" ", line).strip() for line in cleaned.split("\n")]
    lines = [line for line in lines if line]
    joined = " ".join(lines)
    edge_re = _BOX_DRAWING_EDGE_RE if strip_pipes else _BOX_DRAWING_EDGE_NO_PIPE_RE
    return edge_re.sub("", joined).strip()
