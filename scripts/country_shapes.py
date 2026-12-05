"""Minimal hand-made country boundary sample for ``proxies/map.png``.

This is deliberately **not** survey-grade geography. Each ISO-3166 alpha-2 code
maps to one or more simple rings (rectangles and a few coarse polygons) given
as ``(longitude, latitude)`` vertices at approximately the right place on the
equirectangular projection. It exists so the choropleth renderer in
``worldmap.py`` has a basemap with zero third-party data dependencies, and it
covers every country code that ``proxies/stats.json`` can contain for this
repository (the test fake data uses AU, US and IN).

Rings are closed implicitly by the rasterizer; winding does not matter (the
scanline filler uses even-odd intersection pairing). Overlapping rough boxes are
resolved at draw time by painting larger rings first and smaller ones on top,
so every modeled country keeps its own interior.
"""
from __future__ import annotations

#: code -> list of rings; each ring is a list of (lon, lat) vertices.
POLYGONS: dict[str, list[list[tuple[float, float]]]] = {}


def rect(west: float, south: float, east: float, north: float) -> list[tuple[float, float]]:
    """A four-vertex rectangle ring from bounding-box degrees."""
    return [(west, south), (east, south), (east, north), (west, north)]


def _add(code: str, *rings: list[tuple[float, float]]) -> None:
    POLYGONS[code] = [list(ring) for ring in rings]


# ---------------------------------------------------------------- North America
_add("US",
     rect(-125.0, 24.5, -66.5, 49.0),    # contiguous United States
     rect(-170.0, 54.0, -141.0, 71.5),   # Alaska
     rect(-160.5, 18.9, -154.5, 22.3))   # Hawaii
_add("CA", rect(-141.0, 41.5, -52.5, 83.0))
_add("MX", rect(-117.2, 14.5, -86.7, 32.8))
_add("BZ", rect(-89.3, 15.9, -88.1, 18.6))
_add("GT", rect(-92.3, 13.7, -88.2, 18.5))
_add("HN", rect(-89.4, 12.9, -83.1, 16.6))
_add("NI", rect(-87.7, 10.7, -83.1, 15.0))
_add("CR", rect(-85.9, 8.0, -82.5, 11.2))
_add("PA", rect(-83.1, 7.2, -77.2, 9.7))
_add("CU", rect(-84.9, 21.8, -74.1, 23.2))  # not in current stats, handy sample
_add("DO", rect(-71.9, 17.6, -68.3, 19.9))
_add("PR", rect(-67.3, 17.9, -65.2, 18.55))
_add("CW", rect(-69.15, 12.05, -68.72, 12.42))
_add("TT", rect(-61.95, 10.05, -60.9, 10.95))
_add("VG", rect(-64.95, 18.3, -64.3, 18.85))

# ---------------------------------------------------------------- South America
_add("BR", rect(-74.0, -33.8, -34.8, 5.3))
_add("AR", rect(-73.5, -55.1, -53.6, -21.8))
_add("CL", rect(-75.6, -55.9, -66.5, -17.5))
_add("CO", rect(-79.0, -4.2, -66.8, 12.5))
_add("PE", rect(-81.3, -18.3, -68.7, -0.05))
_add("EC", rect(-81.1, -5.0, -75.2, 1.6))
_add("VE", rect(-73.4, 0.6, -59.8, 11.9))
_add("BO", rect(-69.6, -22.9, -57.5, -9.7))
_add("PY", rect(-62.6, -27.6, -54.2, -19.3))

# ---------------------------------------------------------------- Europe
_add("GB", rect(-8.6, 49.9, 1.8, 58.7))
_add("IE", rect(-10.5, 51.4, -6.0, 55.4))
_add("FR",
     rect(-5.1, 41.0, 9.6, 51.1),        # metropolitan France
     rect(8.5, 41.3, 9.5, 43.0))         # Corsica
_add("ES", rect(-9.3, 35.9, 3.3, 43.8))
_add("PT", rect(-9.5, 36.9, -6.2, 42.2))
_add("DE", rect(5.9, 47.3, 15.0, 55.1))
_add("NL", rect(3.3, 50.7, 7.2, 53.6))
_add("BE", rect(2.5, 49.5, 6.4, 51.5))
_add("CH", rect(5.9, 45.8, 10.5, 47.8))
_add("AT", rect(9.5, 46.4, 17.2, 49.0))
_add("IT",
     rect(6.6, 44.0, 13.0, 47.1),        # north
     rect(12.0, 37.0, 18.5, 44.0),       # peninsula
     rect(12.4, 36.6, 15.7, 38.3))       # Sicily
_add("PL", rect(14.1, 49.0, 24.2, 54.8))
_add("CZ", rect(12.1, 48.5, 18.9, 51.1))
_add("HU", rect(16.0, 45.7, 22.9, 48.6))
_add("RO", rect(20.2, 43.7, 29.7, 48.3))
_add("BG", rect(22.4, 41.2, 28.6, 44.2))
_add("RS", rect(18.8, 42.2, 23.0, 46.2))
_add("BA", rect(15.7, 42.5, 19.6, 45.2))
_add("GR", rect(19.3, 34.9, 28.2, 41.7))
_add("AL", rect(19.2, 39.6, 21.1, 42.7))
_add("CY", rect(32.2, 34.5, 34.7, 35.7))
_add("SE", rect(11.1, 55.3, 24.2, 69.1))
_add("FI", rect(20.5, 59.8, 31.6, 70.1))
_add("DK", rect(8.0, 54.5, 12.7, 57.8))
_add("EE", rect(21.8, 57.5, 28.2, 59.7))
_add("LV", rect(20.9, 55.6, 28.2, 58.1))
_add("LT", rect(20.9, 53.9, 26.8, 56.5))
_add("BY", rect(23.1, 51.2, 32.8, 56.3))
_add("UA", rect(22.1, 44.4, 40.2, 52.4))
_add("MD", rect(26.6, 45.2, 30.1, 48.5))
_add("RU",
     rect(28.0, 41.0, 179.0, 78.0),      # main body (capped before the dateline)
     rect(19.5, 54.3, 23.0, 55.8))       # Kaliningrad

# ---------------------------------------------------------------- Middle East / Asia
_add("TR", rect(26.0, 36.0, 45.0, 42.2))
_add("SY", rect(35.7, 32.3, 42.4, 37.3))
_add("IL", rect(34.2, 29.5, 35.9, 33.3))
_add("PS", rect(34.2, 31.2, 35.6, 32.6))
_add("SA", rect(34.5, 16.0, 55.7, 32.2))
_add("YE", rect(42.7, 12.0, 53.1, 19.0))
_add("AE", rect(51.5, 22.5, 56.4, 26.2))
_add("QA", rect(50.7, 24.5, 51.7, 26.2))
_add("IQ", rect(38.8, 29.0, 48.6, 37.3))
_add("IR", rect(44.0, 25.0, 63.3, 40.2))
_add("AM", rect(43.4, 38.8, 46.6, 41.3))
_add("AZ", rect(44.8, 38.2, 50.4, 41.9))
_add("GE", rect(39.9, 41.0, 46.7, 43.5))
_add("KZ", rect(46.5, 40.5, 87.3, 55.5))
_add("UZ", rect(55.9, 37.2, 73.2, 45.6))
_add("AF", rect(60.5, 29.3, 74.9, 38.5))
_add("PK", rect(60.9, 23.6, 77.8, 37.1))
_add("IN", rect(68.1, 6.5, 97.4, 35.5))
_add("BD", rect(88.0, 20.6, 92.7, 26.6))
_add("NP", rect(80.0, 26.3, 88.2, 30.5))
_add("BT", rect(88.7, 26.7, 92.1, 28.3))
_add("CN", rect(73.5, 18.2, 134.8, 53.6))
_add("MN", rect(87.7, 41.6, 119.9, 52.2))
_add("HK", rect(113.8, 22.15, 114.5, 22.55))
_add("TW", rect(120.0, 21.9, 122.0, 25.3))
_add("JP",
     rect(130.0, 31.0, 141.0, 45.5),     # main islands box
     rect(140.0, 41.5, 145.8, 45.6),     # Hokkaido
     rect(126.0, 26.0, 129.5, 27.8))     # Ryukyu
_add("KR", rect(126.1, 34.3, 129.5, 38.6))
_add("MM", rect(92.1, 9.8, 101.2, 28.5))
_add("TH", rect(97.3, 5.6, 105.6, 20.5))
_add("KH", rect(102.2, 10.0, 107.6, 14.7))
_add("VN", rect(102.1, 8.5, 109.5, 23.4))
_add("MY",
     rect(100.0, 1.2, 104.2, 7.4),       # Peninsular Malaysia
     rect(109.5, 0.8, 119.5, 7.0))       # East Malaysia (Borneo)
_add("SG", rect(103.55, 1.15, 104.05, 1.45))
_add("ID",
     rect(95.0, -6.0, 106.5, 5.6),        # Sumatra
     rect(105.2, -8.8, 114.6, -5.8),     # Java
     rect(108.8, -4.2, 119.2, 7.0),      # Kalimantan
     rect(119.0, -5.7, 125.5, 2.5),      # Sulawesi
     rect(130.8, -9.5, 141.0, -1.5))     # Papua
_add("PH", rect(117.0, 4.5, 126.6, 21.2))

# ---------------------------------------------------------------- Africa
_add("EG", rect(24.7, 22.0, 36.9, 31.7))
_add("LY", rect(9.5, 19.5, 25.2, 33.2))
_add("NE", rect(0.2, 11.7, 15.9, 23.5))
_add("NG", rect(2.7, 4.2, 14.8, 13.9))
_add("BJ", rect(0.8, 6.1, 3.9, 12.4))
_add("BF", rect(-5.5, 10.9, 2.5, 15.1))
_add("GM", rect(-16.8, 13.0, -13.7, 13.9))
_add("SN", rect(-17.5, 12.3, -11.3, 16.7))
_add("SL", rect(-13.3, 6.9, -10.2, 10.0))
_add("CM", rect(8.4, 1.6, 16.2, 13.1))
_add("GQ", rect(9.3, 1.0, 11.4, 2.3))
_add("BI", rect(28.8, -4.5, 30.9, -2.3))
_add("KE", rect(33.9, -4.7, 41.9, 5.5))
_add("UG", rect(29.5, -1.5, 35.0, 4.3))
_add("TZ", rect(29.3, -11.7, 40.5, -0.9))
_add("ZA", rect(16.4, -34.8, 32.9, -22.1))
_add("ZM", rect(21.9, -17.9, 33.7, -8.2))
_add("MW", rect(32.7, -16.9, 35.9, -9.2))
_add("LS", rect(27.0, -30.7, 29.5, -28.5))
_add("BW", rect(19.9, -26.9, 29.4, -17.7))

# ---------------------------------------------------------------- Oceania
_add("AU",
     rect(113.0, -39.0, 154.0, -10.0),   # mainland
     rect(144.5, -43.6, 148.5, -40.5))   # Tasmania
_add("PG", rect(141.0, -11.0, 158.0, -2.5))
_add("WS", rect(-172.9, -14.1, -171.1, -13.3))


def coverage_codes() -> set[str]:
    """All country codes the sample basemap knows."""
    return set(POLYGONS)
