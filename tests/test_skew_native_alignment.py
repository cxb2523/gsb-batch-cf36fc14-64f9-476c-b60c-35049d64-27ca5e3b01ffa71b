"""Synthetic tilted-page tests for deskew/native-coordinate consistency and mixed OCR.

Covers the three required paths with locally constructible samples (PIL + OpenCV only;
OCR is stubbed with deterministic fakes, so no RapidOCR models or network are needed):

1. ``test_preprocess_transforms_native_tokens_into_deskewed_canvas`` — a tilted page
   carrying a native text layer: ``preprocess_page`` remaps every token with the same
   rotation matrix + canvas translation used for the bitmap, clamps to the new canvas,
   keeps ``width/height/has_native_text/native_tokens`` consistent, and the transformed
   native tokens populate the deskewed grid cell-for-cell with NO OCR.
2. ``test_unreliable_native_transform_drops_layer_and_falls_back_to_ocr`` — token
   coordinates that cannot be mapped into the new canvas force the native layer to be
   discarded (``has_native_text=False`` / ``native_tokens=None``); the backend then OCRs
   the detected grid region and recovers the table instead of using stale coordinates.
3. ``test_mixed_tilted_page_ocrs_only_unfilled_grid_and_keeps_native_table`` — a tilted
   page with one natively populated table and one raster-only table: under
   ``text_source="auto"`` the backend OCRs strictly the unpopulated grid ROI, keeps the
   transformed native tokens for the populated table, and extracts both tables.

Plus focused unit checks for the affine token transformer (known matrix mapping,
clamping, and rejection of non-finite/degenerate transforms).
"""

from __future__ import annotations

import math
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
from PIL import Image, ImageDraw

from pdf_table_extractor.backends.opencv_backend import (
    OpenCVBackend,
    _compute_table_union_crop,
    _page_uses_native_text,
)
from pdf_table_extractor.cv_tables import DetectedGrid, detect_bordered_tables
from pdf_table_extractor.hardware import CPU_EP, ResolvedAccelerator
from pdf_table_extractor.models import ExtractionConfig, OcrToken, PageImage
from pdf_table_extractor.preprocess import (
    DeskewTransform,
    build_deskew_matrix,
    preprocess_page,
    transform_native_tokens,
)
from tests.conftest import _load_font


def _cpu_acc() -> ResolvedAccelerator:
    return ResolvedAccelerator(
        requested="cpu",
        resolved_device="cpu",
        gpu_id=0,
        onnx_providers=(CPU_EP,),
        onnx_primary_provider=CPU_EP,
        torch_device="cpu",
    )


def _fake_resolved_lang() -> Any:
    """Typed stand-in for `ResolvedRapidOCRLanguage`.

    The OCR entry point is stubbed in the fallback/mixed tests, so the language
    metadata is never inspected; returning `Any` also keeps these tests runnable in
    environments where the RapidOCR package is not installed.
    """
    return SimpleNamespace(pack=None)


# ---------------------------------------------------------------------------
# Synthetic tilted-page builder
# ---------------------------------------------------------------------------

TABLE_A_ROWS = [
    ["Item", "Category", "Price"],
    ["Keyboard", "Hardware", "$89.00"],
    ["Monitor", "Display", "$299.00"],
]
TABLE_B_ROWS = [
    ["SKU", "Product", "Qty"],
    ["KB-100", "Mechanical Keyboard", "15"],
    ["MS-200", "Wireless Mouse", "42"],
]


def _draw_bordered_table(
    draw: ImageDraw.ImageDraw,
    *,
    x_start: int,
    y_start: int,
    col_widths: list[int],
    row_height: int,
    rows: list[list[str]],
    font: Any,
) -> list[OcrToken]:
    """Draw one ruled table and return ink-box tokens in the STRAIGHT canvas frame."""
    total_w = sum(col_widths)
    total_h = row_height * len(rows)

    for r_idx in range(len(rows) + 1):
        y = y_start + r_idx * row_height
        draw.line([(x_start, y), (x_start + total_w, y)], fill=(0, 0, 0), width=3)
    x_cursor = x_start
    for c_idx in range(len(col_widths) + 1):
        draw.line(
            [(x_cursor, y_start), (x_cursor, y_start + total_h)],
            fill=(0, 0, 0),
            width=3,
        )
        if c_idx < len(col_widths):
            x_cursor += col_widths[c_idx]

    tokens: list[OcrToken] = []
    for r_idx, row in enumerate(rows):
        x_cursor = x_start
        y_top = y_start + r_idx * row_height
        for c_idx, text in enumerate(row):
            tx, ty = x_cursor + 20, y_top + 22
            draw.text((tx, ty), str(text), fill=(0, 0, 0), font=font)
            box = draw.textbbox((tx, ty), str(text), font=font)
            tokens.append(
                OcrToken(
                    text=str(text),
                    x1=float(box[0]),
                    y1=float(box[1]),
                    x2=float(box[2]),
                    y2=float(box[3]),
                    confidence=1.0,
                )
            )
            x_cursor += col_widths[c_idx]
    return tokens


def _build_tilted_page(
    *,
    width: int = 1500,
    height: int = 2400,
    angle: float = 3.0,
    tables: list[dict[str, Any]],
    native_table_indexes: frozenset[int] | set[int] = frozenset({0}),
    extra_native_tokens: tuple[OcrToken, ...] = (),
) -> tuple[PageImage, list[list[OcrToken]]]:
    """Render straight ruled table(s), tilt the whole bitmap with the deskew expansion
    matrix, and build a `PageImage` whose native tokens are expressed in the TILTED
    (pre-correction) canvas.

    `tables` entries: `{x_start, y_start, col_widths, row_height, rows}`.
    Native tokens are attached only for tables in `native_table_indexes` (plus any
    `extra_native_tokens`), modelling a hybrid page where some grids are raster-only.
    Returns `(page, straight_canvas_tokens_per_table)`.
    """
    base = Image.new("RGB", (width, height), (255, 255, 255))
    draw = ImageDraw.Draw(base)
    font = _load_font(30)

    straight_tokens_per_table: list[list[OcrToken]] = []
    for spec in tables:
        straight_tokens_per_table.append(
            _draw_bordered_table(
                draw,
                x_start=int(spec.get("x_start", 150)),
                y_start=int(spec["y_start"]),
                col_widths=[int(w) for w in spec["col_widths"]],
                row_height=int(spec.get("row_height", 84)),
                rows=list(spec["rows"]),
                font=font,
            )
        )

    # Tilt the rendered page with the exact same matrix construction deskew uses.
    tilt_matrix, tilt_w, tilt_h = build_deskew_matrix(width, height, angle)
    tilted_arr = cv2_warp(base, tilt_matrix, tilt_w, tilt_h)
    tilted = Image.fromarray(tilted_arr)
    tilt_transform = DeskewTransform(
        angle=angle,
        matrix=tilt_matrix,
        old_width=width,
        old_height=height,
        new_width=tilt_w,
        new_height=tilt_h,
    )

    native_tokens: list[OcrToken] = list(extra_native_tokens)
    for idx, tokens in enumerate(straight_tokens_per_table):
        if idx in native_table_indexes:
            mapped = transform_native_tokens(tuple(tokens), tilt_transform)
            assert mapped is not None
            native_tokens.extend(mapped)

    page = PageImage(
        page_number=1,
        image_index=0,
        image=tilted,
        width=tilt_w,
        height=tilt_h,
        source_mode="render",
        native_tokens=tuple(native_tokens) if native_tokens else None,
        has_native_text=bool(native_tokens),
        # The tilted page is a scan-like hybrid: a large raster content area triggers
        # deskew even though a native text layer is present.
        has_raster_scan=True,
    )
    return page, straight_tokens_per_table


def cv2_warp(image: Image.Image, matrix: np.ndarray, new_w: int, new_h: int) -> np.ndarray:
    """Warp a PIL RGB image with an affine matrix and white border (test helper)."""
    import cv2

    return cv2.warpAffine(
        np.asarray(image),
        matrix,
        (new_w, new_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def _tokens_for_grid_cells(grid: DetectedGrid, rows: list[list[str]]) -> list[OcrToken]:
    """Synthetic OCR tokens centered on each detected grid cell (corrected canvas)."""
    tokens: list[OcrToken] = []
    for r_idx, row in enumerate(rows):
        cy = 0.5 * (grid.row_bounds[r_idx] + grid.row_bounds[r_idx + 1])
        for c_idx, text in enumerate(row):
            cx = 0.5 * (grid.col_bounds[c_idx] + grid.col_bounds[c_idx + 1])
            half_w = min(70.0, max(28.0, 7.0 * len(text) + 12.0))
            tokens.append(
                OcrToken(
                    text=text,
                    x1=cx - half_w,
                    y1=cy - 13.0,
                    x2=cx + half_w,
                    y2=cy + 13.0,
                    confidence=0.99,
                )
            )
    return tokens


# ---------------------------------------------------------------------------
# Unit checks for the affine token transformer
# ---------------------------------------------------------------------------


def test_transform_native_tokens_uses_same_matrix_and_clamps() -> None:
    # A pure translation by (40, -25) maps source points to destination points.
    matrix = np.array([[1.0, 0.0, 40.0], [0.0, 1.0, -25.0]], dtype=np.float64)
    transform = DeskewTransform(
        angle=0.0,
        matrix=matrix,
        old_width=1000,
        old_height=800,
        new_width=1000,
        new_height=800,
    )
    tokens = (
        OcrToken("Edge", x1=-30.0, y1=700.0, x2=120.0, y2=760.0, confidence=1.0),
        OcrToken("Mid", x1=100.0, y1=100.0, x2=200.0, y2=130.0, confidence=1.0),
    )
    out = transform_native_tokens(tokens, transform)
    assert out is not None
    edge, mid = out

    # Translation applied to every corner; this box stays fully inside the canvas.
    assert mid.x1 == pytest.approx(140.0)
    assert mid.y1 == pytest.approx(75.0)
    assert mid.x2 == pytest.approx(240.0)
    assert mid.y2 == pytest.approx(105.0)
    assert edge.x1 == pytest.approx(10.0)  # -30 + 40
    assert edge.y1 == 675.0  # 700 - 25
    assert edge.x2 == pytest.approx(160.0)  # 120 + 40
    assert edge.y2 == 735.0  # 760 - 25

    # A box whose mapped envelope crosses the new canvas boundary gets clamped.
    crossing = (OcrToken("Cross", x1=950.0, y1=760.0, x2=1060.0, y2=830.0),)
    out_cross = transform_native_tokens(crossing, transform)
    assert out_cross is not None
    ct = out_cross[0]
    assert ct.x2 == 1000.0  # 1060 + 40 = 1100 clamped
    assert ct.y2 == 800.0  # 830 - 25 = 805 clamped
    assert ct.x1 == pytest.approx(990.0)  # 950 + 40
    assert ct.y1 == pytest.approx(735.0)  # 760 - 25


def test_transform_native_tokens_rejects_unreliable_transforms() -> None:
    good_matrix = build_deskew_matrix(1000, 800, 3.0)[0]
    good_tf = DeskewTransform(3.0, good_matrix, 1000, 800, 1050, 870)
    tokens = (OcrToken("OK", 100, 100, 200, 130),)

    # Non-finite matrix.
    nan_tf = DeskewTransform(3.0, np.full((2, 3), np.nan), 1000, 800, 1050, 870)
    assert transform_native_tokens(tokens, nan_tf) is None

    # Degenerate (zero-determinant) linear part.
    degenerate = np.array([[1.0, 1.0, 0.0], [1.0, 1.0, 0.0]], dtype=np.float64)
    deg_tf = DeskewTransform(0.0, degenerate, 1000, 800, 1000, 800)
    assert transform_native_tokens(tokens, deg_tf) is None

    # A token whose coordinates are non-finite.
    bad_tok = (OcrToken("Bad", float("nan"), 100, 200, 130),)
    assert transform_native_tokens(bad_tok, good_tf) is None

    # A token far outside the old canvas maps completely outside the new canvas.
    ghost = (OcrToken("Ghost", 90_000.0, 90_000.0, 90_100.0, 90_120.0),)
    assert transform_native_tokens(ghost, good_tf) is None

    # A valid token still transforms fine with the real expansion matrix.
    ok = transform_native_tokens(tokens, good_tf)
    assert ok is not None and len(ok) == 1 and ok[0].text == "OK"
    assert 0.0 <= ok[0].x1 <= ok[0].x2 <= good_tf.new_width
    assert 0.0 <= ok[0].y1 <= ok[0].y2 <= good_tf.new_height


# ---------------------------------------------------------------------------
# Path 1: correct coordinate transform after deskew
# ---------------------------------------------------------------------------


def test_preprocess_transforms_native_tokens_into_deskewed_canvas() -> None:
    page, straight_tokens = _build_tilted_page(
        tables=[
            {
                "x_start": 150,
                "y_start": 320,
                "col_widths": [300, 400, 300],
                "row_height": 84,
                "rows": TABLE_A_ROWS,
            }
        ],
        native_table_indexes=frozenset({0}),
    )
    assert page.has_native_text is True
    assert page.native_tokens is not None
    assert page.width != page.height  # sanity: tilted canvas is non-square-ish

    corrected = preprocess_page(page, deskew=True)

    # A4: dimensions come from the corrected bitmap and the native state is consistent.
    assert corrected.image.width == corrected.width
    assert corrected.image.height == corrected.height
    assert corrected.width > page.width or corrected.height > page.height  # expansion canvas
    assert corrected.skew_angle != 0.0
    assert corrected.has_native_text is True
    assert corrected.native_tokens is not None
    assert len(corrected.native_tokens) == len(straight_tokens[0])
    assert [t.text for t in corrected.native_tokens] == [t.text for t in straight_tokens[0]]

    # Every transformed box is inside the new canvas and well-formed.
    for tok in corrected.native_tokens:
        assert math.isfinite(tok.x1) and math.isfinite(tok.y1)
        assert 0.0 <= tok.x1 <= tok.x2 <= corrected.width
        assert 0.0 <= tok.y1 <= tok.y2 <= corrected.height
        assert tok.x2 - tok.x1 >= 1.0
        assert tok.y2 - tok.y1 >= 1.0

    # The transformed tokens must align with the grid detected on the corrected image:
    # native-only extraction (no OCR backend call) must recover every cell correctly.
    grids = detect_bordered_tables(corrected)
    assert len(grids) == 1
    grid = grids[0]
    populated = sum(
        1
        for r in range(grid.num_rows)
        for c in range(grid.num_cols)
        if any(
            grid.row_bounds[r] - 6 <= t.cy <= grid.row_bounds[r + 1] + 6
            and grid.col_bounds[c] - 6 <= t.cx <= grid.col_bounds[c + 1] + 6
            for t in corrected.native_tokens
        )
    )
    assert populated == grid.num_rows * grid.num_cols == 9

    backend = OpenCVBackend()
    tables, used_native = backend.extract_with_metadata(
        corrected,
        ExtractionConfig(device="cpu", text_source="auto", borderless_tables=False),
        _cpu_acc(),
    )
    assert used_native is True
    assert len(tables) == 1
    assert tables[0].rows == TABLE_A_ROWS


# ---------------------------------------------------------------------------
# Path 2: unreliable transform -> drop native layer -> OCR fallback
# ---------------------------------------------------------------------------


def test_unreliable_native_transform_drops_layer_and_falls_back_to_ocr(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page, _straight = _build_tilted_page(
        tables=[
            {
                "x_start": 150,
                "y_start": 320,
                "col_widths": [300, 400, 300],
                "row_height": 84,
                "rows": TABLE_A_ROWS,
            }
        ],
        # A coordinate that cannot be mapped into the new canvas makes the whole
        # native transform unreliable (as the spec requires, the layer is discarded).
        extra_native_tokens=(OcrToken("Ghost", 90_000.0, 90_000.0, 90_100.0, 90_120.0),),
    )

    corrected = preprocess_page(page, deskew=True)

    # The inconsistent native layer must NOT survive preprocessing.
    assert corrected.has_native_text is False
    assert corrected.native_tokens is None
    assert corrected.width == corrected.image.width
    assert corrected.height == corrected.image.height
    cfg = ExtractionConfig(device="cpu", text_source="auto", borderless_tables=False)
    assert _page_uses_native_text(corrected, cfg) is False

    grids = detect_bordered_tables(corrected)
    assert len(grids) == 1
    grid = grids[0]
    expected_crop = _compute_table_union_crop([grid], corrected.width, corrected.height)
    assert expected_crop is not None

    seen_crops: list[tuple[int, int, int, int] | None] = []
    seen_crop_sizes: list[tuple[int, int]] = []
    ocr_tokens = _tokens_for_grid_cells(grid, TABLE_A_ROWS)

    def _fake_ocr(
        pg: PageImage,
        _cfg: ExtractionConfig,
        _acc: ResolvedAccelerator,
        _lang: Any,
        *,
        crop_box: tuple[int, int, int, int] | None = None,
    ) -> list[OcrToken]:
        seen_crops.append(crop_box)
        if crop_box is not None:
            seen_crop_sizes.append((crop_box[2] - crop_box[0], crop_box[3] - crop_box[1]))
            pg.image.crop(crop_box)  # ensures the ROI is a valid crop of the page bitmap
        return list(ocr_tokens)

    backend = OpenCVBackend()
    monkeypatch.setattr(backend, "_run_page_ocr", _fake_ocr)

    tables, used_native = backend.extract_with_metadata(
        corrected,
        cfg,
        _cpu_acc(),
        resolved_lang=_fake_resolved_lang(),
        is_rtl=False,
    )

    # OCR ran exactly once on the detected grid ROI (not a full-page rerun).
    assert seen_crops == [expected_crop]
    assert seen_crop_sizes == [
        (expected_crop[2] - expected_crop[0], expected_crop[3] - expected_crop[1])
    ]
    assert used_native is False
    assert len(tables) == 1
    assert tables[0].rows == TABLE_A_ROWS


# ---------------------------------------------------------------------------
# Path 3: mixed page — OCR only the unfilled raster grid, keep native table
# ---------------------------------------------------------------------------


def test_mixed_tilted_page_ocrs_only_unfilled_grid_and_keeps_native_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page, _straight = _build_tilted_page(
        height=2600,
        tables=[
            {
                # Table 1: native text layer covers every cell.
                "x_start": 150,
                "y_start": 260,
                "col_widths": [300, 400, 300],
                "row_height": 84,
                "rows": TABLE_A_ROWS,
            },
            {
                # Table 2: raster-only grid (no native tokens inside).
                "x_start": 150,
                "y_start": 980,
                "col_widths": [260, 520, 200],
                "row_height": 84,
                "rows": TABLE_B_ROWS,
            },
        ],
        native_table_indexes=frozenset({0}),
    )

    corrected = preprocess_page(page, deskew=True)
    assert corrected.has_native_text is True
    assert corrected.native_tokens is not None
    assert len(corrected.native_tokens) == 9  # only table A's tokens survived transform

    grids = detect_bordered_tables(corrected)
    assert len(grids) == 2
    g_native, g_raster = grids[0], grids[1]
    assert g_native.y2 < g_raster.y1  # top table is the native one

    # Sanity: the transformed native tokens populate grid A and none fall in grid B.
    def _cell_count(grid: DetectedGrid, toks: tuple[OcrToken, ...]) -> int:
        cells: set[tuple[int, int]] = set()
        for t in toks:
            for r in range(grid.num_rows):
                if grid.row_bounds[r] - 6 <= t.cy <= grid.row_bounds[r + 1] + 6:
                    for c in range(grid.num_cols):
                        if grid.col_bounds[c] - 6 <= t.cx <= grid.col_bounds[c + 1] + 6:
                            cells.add((r, c))
        return len(cells)

    assert _cell_count(g_native, corrected.native_tokens) == 9
    assert _cell_count(g_raster, corrected.native_tokens) == 0

    expected_crop = _compute_table_union_crop(
        [g_raster], corrected.width, corrected.height, force=True
    )
    assert expected_crop is not None
    ocr_tokens = _tokens_for_grid_cells(g_raster, TABLE_B_ROWS)

    seen_crops: list[tuple[int, int, int, int] | None] = []

    def _fake_mixed_ocr(
        pg: PageImage,
        _cfg: ExtractionConfig,
        _acc: ResolvedAccelerator,
        _lang: Any,
        *,
        crop_box: tuple[int, int, int, int] | None = None,
    ) -> list[OcrToken]:
        seen_crops.append(crop_box)
        # The OCR ROI must be exactly the unfilled raster grid's padded union.
        assert crop_box == expected_crop
        cropped = pg.image.crop(crop_box)  # type: ignore[arg-type]
        assert cropped.size == (
            expected_crop[2] - expected_crop[0],
            expected_crop[3] - expected_crop[1],
        )
        return list(ocr_tokens)

    backend = OpenCVBackend()
    monkeypatch.setattr(backend, "_run_page_ocr", _fake_mixed_ocr)

    cfg = ExtractionConfig(device="cpu", text_source="auto", borderless_tables=False)
    tables, used_native = backend.extract_with_metadata(
        corrected,
        cfg,
        _cpu_acc(),
        resolved_lang=_fake_resolved_lang(),
        is_rtl=False,
    )

    # Exactly one region OCR dispatch, scoped to the unpopulated grid only.
    assert seen_crops == [expected_crop]
    # The mixed fallback reports OCR was used for the page (native table merged in).
    assert used_native is False
    assert len(tables) == 2
    assert tables[0].rows == TABLE_A_ROWS
    assert tables[1].rows == TABLE_B_ROWS

    # Direct token-routing check: the merged token set handed to mapping contains both
    # the preserved transformed native tokens and the region OCR tokens.
    merged, merged_used_native = backend._get_page_tokens(
        corrected,
        cfg,
        _cpu_acc(),
        _fake_resolved_lang(),
        grids,
    )
    assert merged_used_native is False
    texts = {t.text for t in merged}
    assert {"Item", "Keyboard", "Monitor", "$299.00"} <= texts  # native table preserved
    assert {"SKU", "Mechanical Keyboard", "Wireless Mouse", "42"} <= texts  # OCR table added
