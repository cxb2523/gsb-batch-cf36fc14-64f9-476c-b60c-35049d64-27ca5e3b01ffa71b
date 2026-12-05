"""Render ``proxies/map.png``: an equirectangular choropleth of proxy counts.

The map reads the ``countries`` object of ``proxies/stats.json`` (ISO-3166
alpha-2 code -> proxy count) and paints every country in the hand-made sample
basemap (``country_shapes.py``) with a color from a fixed count scale. A country
with count 0, a missing count, or no entry in this run gets the neutral
"no data" color, so a country that disappears from the run can never keep its
previous color: the PNG is rebuilt from scratch every run and replaced
atomically.

Only the Python standard library is used: PNGs are written with ``zlib`` and
``struct`` (8-bit RGB, filter type 0). No Pillow / matplotlib / cartopy.

``merge.py`` calls :func:`update_published_map` after writing stats.json. Any
failure (missing or unreadable basemap, bad stats, disk error) is caught
there: the previous ``map.png`` is left untouched, a warning is logged and the
returned status records ``updated: false`` for ``stats.json``. The release must
never fail because of the map.

Run standalone to (re)build the published map from the current stats::

    python scripts/worldmap.py [stats.json] [map.png]

Tests can point the basemap at a JSON file with the ``PROXY_MAP_DATA``
environment variable (format: ``{"US": [[[lon, lat], ...]], ...}`` or
``{"countries": {...}}``); a missing/broken file simulates a basemap failure.
"""
from __future__ import annotations

import json
import math
import os
import struct
import sys
import tempfile
import zlib
from pathlib import Path
from typing import Any, Optional

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_STATS = ROOT / "proxies" / "stats.json"
DEFAULT_MAP = ROOT / "proxies" / "map.png"
MAP_REL = "proxies/map.png"

WIDTH = 1200
MAP_HEIGHT = 600          # equirectangular 2:1 keeps degrees square
LEGEND_HEIGHT = 84
HEIGHT = MAP_HEIGHT + LEGEND_HEIGHT

OCEAN = (236, 243, 249)       # #ecf3f9
NO_DATA = (226, 230, 235)      # #e2e6eb
BORDER = (255, 255, 255)      # white hairline between countries
LEGEND_BG = (255, 255, 255)
SEPARATOR = (214, 220, 227)
LEGEND_TEXT = (58, 66, 76)

#: Fixed count bins so colors are stable across runs and easy to test.
#: (min inclusive, max inclusive, rgb, legend label)
BINS: list[tuple[int, int, tuple[int, int, int], str]] = [
    (0, 0, NO_DATA, "0"),
    (1, 4, (206, 235, 211), "1-4"),
    (5, 14, (158, 214, 165), "5-14"),
    (15, 49, (87, 184, 112), "15-49"),
    (50, 149, (46, 140, 74), "50-149"),
    (150, 499, (24, 101, 52), "150-499"),
    (500, 10**12, (12, 64, 34), "500+"),
]
SCALE_NAME = "count-bins-v1"

# A tiny 5x7 bitmap font for the numeric legend labels (rows of five pixels).
_FONT: dict[str, list[str]] = {
    "0": [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
    "3": [".###.", "#...#", "....#", "..##.", "....#", "#...#", ".###."],
    "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
    "5": ["#####", "#....", "#....", "####.", "....#", "#...#", ".###."],
    "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
    "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
    "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
    "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
    "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
    "+": [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
    " ": ["....."] * 7,
}


# ------------------------------------------------------------------ colors / projection

def color_for_count(count: Any) -> tuple[int, int, int]:
    """Bin color for a proxy count; 0 or missing/non-numeric is no-data gray."""
    try:
        n = int(count)
    except (TypeError, ValueError):
        return NO_DATA
    if n <= 0:
        return NO_DATA
    for low, high, rgb, _label in BINS[1:]:  # the first bin is the zero case
        if low <= n <= high:
            return rgb
    return BINS[-1][2]


def bin_label(count: Any) -> str:
    try:
        n = int(count)
    except (TypeError, ValueError):
        return BINS[0][3]
    for low, high, _rgb, label in BINS:
        if low <= n <= high:
            return label
    return BINS[-1][3]


def project(lon: float, lat: float, width: int = WIDTH,
            map_height: int = MAP_HEIGHT) -> tuple[float, float]:
    """Equirectangular projection: lon/lat degrees -> pixel coordinates."""
    x = (lon + 180.0) / 360.0 * width
    y = (90.0 - lat) / 180.0 * map_height
    return x, y


# ------------------------------------------------------------------ PNG output

def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return (struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))


def write_png(path: Path, width: int, height: int, pixels: bytearray) -> None:
    """Write an 8-bit RGB PNG (one filter-0 scanline per row) from flat RGB bytes."""
    stride = width * 3
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # PNG filter: None
        start = y * stride
        raw.extend(pixels[start:start + stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)  # 8-bit RGB
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(_png_chunk(b"IHDR", ihdr))
        f.write(_png_chunk(b"IDAT", zlib.compress(bytes(raw), 6)))
        f.write(_png_chunk(b"IEND", b""))


# ------------------------------------------------------------------ rasterizer

def _set_px(buf: bytearray, width: int, height: int, x: int, y: int,
            color: tuple[int, int, int]) -> None:
    if 0 <= x < width and 0 <= y < height:
        i = (y * width + x) * 3
        buf[i], buf[i + 1], buf[i + 2] = color


def _fill_ring(buf: bytearray, width: int, height: int,
               ring: list[tuple[float, float]], color: tuple[int, int, int]) -> None:
    """Scanline-fill one projected polygon ring into the RGB buffer."""
    if len(ring) < 3:
        return
    y_values = [y for _x, y in ring]
    y_min = max(0, int(math.floor(min(y_values))))
    y_max = min(height - 1, int(math.ceil(max(y_values))))
    for py in range(y_min, y_max + 1):
        sample_y = py + 0.5  # center of pixel row py
        crossings: list[float] = []
        for i in range(len(ring)):
            x1, y1 = ring[i]
            x2, y2 = ring[(i + 1) % len(ring)]
            if (y1 <= sample_y < y2) or (y2 <= sample_y < y1):
                crossings.append(x1 + (sample_y - y1) * (x2 - x1) / (y2 - y1))
        crossings.sort()
        for i in range(0, len(crossings) - 1, 2):
            left, right = crossings[i], crossings[i + 1]
            first = max(0, int(math.floor(left)))
            last = min(width - 1, int(math.ceil(right)))
            for px in range(first, last + 1):
                if left - 1e-9 <= px + 0.5 <= right + 1e-9:
                    _set_px(buf, width, height, px, py, color)


def _line(buf: bytearray, width: int, height: int,
          x0: float, y0: float, x1: float, y1: float,
          color: tuple[int, int, int]) -> None:
    steps = max(int(abs(x1 - x0)), int(abs(y1 - y0)), 1)
    for i in range(steps + 1):
        t = i / steps
        _set_px(buf, width, height, int(round(x0 + (x1 - x0) * t)),
                int(round(y0 + (y1 - y0) * t)), color)


def _draw_text(buf: bytearray, width: int, height: int, text: str,
                x: int, y: int, scale: int, color: tuple[int, int, int]) -> int:
    """Draw with the 5x7 font; return the x cursor after the text."""
    cursor = x
    for ch in text:
        glyph = _FONT.get(ch, _FONT[" "])
        for row, pattern in enumerate(glyph):
            for col, bit in enumerate(pattern):
                if bit == "#":
                    for dy in range(scale):
                        for dx in range(scale):
                            _set_px(buf, width, height,
                                    cursor + col * scale + dx, y + row * scale + dy, color)
        cursor += 6 * scale
    return cursor


def _draw_legend(buf: bytearray, width: int, height: int, top: int) -> None:
    """Legend strip: one swatch + numeric label per count bin (strip bg already painted)."""
    # separator between map and legend
    for x in range(width):
        _set_px(buf, width, height, x, top, SEPARATOR)
    x = 40
    swatch_w, swatch_h = 30, 20
    swatch_y = top + (LEGEND_HEIGHT - swatch_h) // 2
    label_y = swatch_y + (swatch_h - 7 * 2) // 2
    for _low, _high, rgb, label in BINS:
        for yy in range(swatch_y, swatch_y + swatch_h):
            for xx in range(x, x + swatch_w):
                _set_px(buf, width, height, xx, yy, rgb)
        # thin neutral outline around the swatch
        for xx in range(x, x + swatch_w):
            _set_px(buf, width, height, xx, swatch_y, SEPARATOR)
            _set_px(buf, width, height, xx, swatch_y + swatch_h - 1, SEPARATOR)
        for yy in range(swatch_y, swatch_y + swatch_h):
            _set_px(buf, width, height, x, yy, SEPARATOR)
            _set_px(buf, width, height, x + swatch_w - 1, yy, SEPARATOR)
        text_x = x + swatch_w + 10
        _draw_text(buf, width, height, label, text_x, label_y, 2, LEGEND_TEXT)
        x = text_x + len(label) * 12 + 34


def _ring_area(ring_px: list[tuple[float, float]]) -> float:
    """Shoelace area in pixel space (used only for draw ordering)."""
    total = 0.0
    for i in range(len(ring_px)):
        x1, y1 = ring_px[i]
        x2, y2 = ring_px[(i + 1) % len(ring_px)]
        total += x1 * y2 - x2 * y1
    return abs(total) / 2.0


# ------------------------------------------------------------------ boundaries

def load_boundaries(data_path: Optional[Path] = None) -> dict[str, list[list[tuple[float, float]]]]:
    """Country rings as ``CODE -> [[(lon, lat), ...], ...]``.

    Defaults to the bundled hand-made ``country_shapes`` module. When
    ``data_path`` is given (or ``PROXY_MAP_DATA`` is set) it reads a JSON file
    instead; that path is the test seam for a missing/corrupt basemap.
    """
    if data_path is None:
        env_path = os.environ.get("PROXY_MAP_DATA")
        data_path = Path(env_path) if env_path else None
    if data_path is not None:
        raw = json.loads(Path(data_path).read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("countries"), dict):
            raw = raw["countries"]
        if not isinstance(raw, dict):
            raise ValueError("boundary JSON must be an object of country rings")
        shapes: dict[str, list[list[tuple[float, float]]]] = {}
        for code, rings in raw.items():
            if not isinstance(rings, list):
                continue
            parsed = []
            for ring in rings:
                parsed.append([(float(lon), float(lat)) for lon, lat in ring])
            shapes[str(code).upper()] = parsed
        return shapes
    # Lazy import so a missing/unreadable basemap data file turns into a caught
    # render failure (previous map kept, stats marks updated=false) instead of
    # breaking `import merge` and the whole release.
    try:
        import country_shapes  # noqa: F401
    except ImportError as e:
        raise OSError(f"basemap data module scripts/country_shapes.py unavailable: {e}") from e
    return country_shapes.POLYGONS


# ------------------------------------------------------------------ rendering

def render_map(counts: dict[str, Any], out_path: Path,
               boundaries: Optional[dict[str, list[list[tuple[float, float]]]]] = None,
               width: int = WIDTH, map_height: int = MAP_HEIGHT,
               legend: bool = True) -> dict[str, int]:
    """Paint the choropleth for ``counts`` and write the PNG to ``out_path``.

    Returns layout dimensions. Raises on bad input or disk failure; callers that
    publish (see :func:`update_published_map`) catch and keep the old map.
    """
    if boundaries is None:
        boundaries = load_boundaries()
    total_height = map_height + (LEGEND_HEIGHT if legend else 0)
    buf = bytearray(width * total_height * 3)

    # Ocean / map background.
    for y in range(map_height):
        base = y * width * 3
        for x in range(width):
            i = base + x * 3
            buf[i], buf[i + 1], buf[i + 2] = OCEAN
    if legend:
        for y in range(map_height, total_height):
            base = y * width * 3
            for x in range(width):
                i = base + x * 3
                buf[i], buf[i + 1], buf[i + 2] = LEGEND_BG

    norm_counts = {str(code).upper(): int(n) for code, n in counts.items()
                   if isinstance(n, (int, float)) and not isinstance(n, bool)}

    # Project every ring and order large rings first: crude overlapping sample
    # boxes then let small countries paint on top of the big neighbours.
    draw_rings: list[tuple[float, str, list[tuple[float, float]]]] = []
    for code, rings in boundaries.items():
        color = color_for_count(norm_counts.get(code, 0))
        for ring in rings:
            projected = [project(lon, lat, width, map_height) for lon, lat in ring]
            draw_rings.append((_ring_area(projected), code, projected))
    draw_rings.sort(key=lambda item: -item[0])

    for _area, code, projected in draw_rings:
        _fill_ring(buf, width, map_height, projected,
                   color_for_count(norm_counts.get(code, 0)))

    # Borders on top of all fills so every sample ring stays readable.
    for _area, _code, projected in draw_rings:
        for i in range(len(projected)):
            x1, y1 = projected[i]
            x2, y2 = projected[(i + 1) % len(projected)]
            _line(buf, width, map_height, x1, y1, x2, y2, BORDER)

    if legend:
        _draw_legend(buf, width, total_height, map_height)

    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    write_png(out_path, width, total_height, buf)
    return {"width": width, "height": total_height, "map_height": map_height}


def update_published_map(out: Path) -> dict[str, Any]:
    """Rebuild ``out/map.png`` from ``out/stats.json`` atomically.

    Never raises: on failure the existing map is preserved (or no map exists
    yet), a warning is printed and a ``{"updated": False, ...}`` status is
    returned for ``stats.json``.
    """
    out = Path(out)
    map_path = out / "map.png"
    stats_path = out / "stats.json"
    tmp_path: Optional[Path] = None
    try:
        stats = json.loads(stats_path.read_text(encoding="utf-8"))
        counts = stats.get("countries") if isinstance(stats, dict) else None
        if not isinstance(counts, dict):
            counts = {}
        counts = {str(k): v for k, v in counts.items()}
        boundaries = load_boundaries()  # the basemap read that may fail in tests

        fd, tmp_name = tempfile.mkstemp(dir=out, prefix=".map-", suffix=".tmp.png")
        os.close(fd)
        tmp_path = Path(tmp_name)
        layout = render_map(counts, tmp_path, boundaries=boundaries)
        os.replace(tmp_path, map_path)
        tmp_path = None

        shaded = sum(1 for code in boundaries if _safe_count(counts.get(code)) > 0)
        status: dict[str, Any] = {
            "updated": True,
            "file": MAP_REL,
            "width": layout["width"],
            "height": layout["height"],
            "map_height": layout["map_height"],
            "basemap_countries": len(boundaries),
            "countries_with_proxies": shaded,
            "scale": SCALE_NAME,
        }
        print(f"map: wrote {map_path} {layout['width']}x{layout['height']} "
              f"({shaded}/{len(boundaries)} basemap countries have proxies)")
        return status
    except Exception as e:  # the map must never break the release
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
        print(f"map: render failed ({type(e).__name__}: {e}); keeping previous {map_path}")
        return {"updated": False, "file": MAP_REL, "error": f"{type(e).__name__}: {e}"}


def _safe_count(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def main(argv: Optional[list[str]] = None) -> int:
    args = list(argv if argv is not None else sys.argv[1:])
    stats_path = Path(args[0]) if len(args) > 0 else DEFAULT_STATS
    map_path = Path(args[1]) if len(args) > 1 else DEFAULT_MAP
    stats = json.loads(stats_path.read_text(encoding="utf-8"))
    counts = stats.get("countries", {}) if isinstance(stats, dict) else {}
    layout = render_map(counts, map_path)
    print(f"map: wrote {map_path} {layout['width']}x{layout['height']} "
          f"from {stats_path} ({len(counts)} country entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
