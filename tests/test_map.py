"""Acceptance tests for the README world map (scripts/worldmap.py + merge.py).

These cover the task's verification path with the same fake-data setup as
tests/test_merge.py (no network, no third-party imaging library):

1. ``merge.main`` with the fake GeoIP data writes a valid ``proxies/map.png``
   and the pixel color inside a country follows its proxy count;
2. a second run in which a country disappears repaints that country with the
   no-data color (no stale fill);
3. a basemap read failure lets the release finish, keeps the previous
   ``map.png`` byte-for-byte and records ``map.updated == false`` in
   stats.json.

Run: python -m unittest discover -s tests -v
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import country_shapes  # noqa: E402
import geoip  # noqa: E402
import merge  # noqa: E402
import worldmap  # noqa: E402

NOW = datetime(2026, 11, 18, 10, 35, tzinfo=timezone.utc)
ALL_SOURCES = ["iplocate/free-proxy-list", "monosans/proxy-list", "ProxyScrape/free-proxy-list",
               "vakhov/fresh-proxy-list", "Zaeem20/FREE_PROXIES_LIST"]

# Same fake GeoIP ranges as tests/test_merge.py: 1.0.0.0/24 -> AU, 8.8.8.0/24 -> US,
# 45.0.0.0/16 -> IN; the ZZ/IPv6/malformed rows are skipped by CountryDB.
DB_ROWS = [
    ("1.0.0.0", "1.0.0.255", "AU"),
    ("8.8.8.0", "8.8.8.255", "US"),
    ("10.0.0.0", "10.255.255.255", "ZZ"),
    ("2001:db8::", "2001:db8::ffff", "DE"),
    ("45.0.0.0", "45.255.255.255", "IN"),
    ("bad", "row", "XX"),
]

PROXIES = ["http://8.8.8.8:80", "socks5://1.0.0.1:1080",
           "socks4://45.1.1.2:4145", "http://9.9.9.9:8080"]
PROVENANCE = {
    "http://8.8.8.8:80": ALL_SOURCES[:1],            # -> US
    "socks5://1.0.0.1:1080": ALL_SOURCES[:2],         # -> AU
    "socks4://45.1.1.2:4145": ALL_SOURCES[3:4],      # -> IN
    "http://9.9.9.9:8080": ALL_SOURCES[4:],         # no GeoIP match -> XX
}
AU_PROXY = "socks5://1.0.0.1:1080"


def fake_db() -> geoip.CountryDB:
    return geoip.CountryDB.from_rows([list(r) for r in DB_ROWS], "test db")


def read_png_rgb(path: Path) -> tuple[int, int, bytes]:
    """Minimal PNG reader for files written by worldmap (8-bit RGB).

    Parses chunks, concatenates IDAT and reverses the five PNG filters, so the
    tests need no Pillow.
    """
    data = Path(path).read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "bad PNG signature"
    pos = 8
    idat = b""
    width = height = bit_depth = color_type = 0
    saw_iend = False
    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        tag = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if tag == b"IHDR":
            width, height, bit_depth, color_type, _comp, _filt, _inter = struct.unpack(
                ">IIBBBBB", chunk)
            assert (bit_depth, color_type) == (8, 2), "tests expect 8-bit RGB"
        elif tag == b"IDAT":
            idat += chunk
        elif tag == b"IEND":
            saw_iend = True
            break
    assert saw_iend and idat, "PNG missing IDAT/IEND"
    raw = zlib.decompress(idat)
    channels = 3
    stride = width * channels
    pixels = bytearray()
    prev = bytearray(stride)
    p = 0
    for _y in range(height):
        filter_type = raw[p]
        p += 1
        line = bytearray(raw[p:p + stride])
        p += stride
        if filter_type == 1:  # Sub
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + left) & 0xFF
        elif filter_type == 2:  # Up
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif filter_type == 3:  # Average
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif filter_type == 4:  # Paeth
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                up = prev[i]
                up_left = prev[i - channels] if i >= channels else 0
                predictor = left + up - up_left
                pa, pb, pc = abs(predictor - left), abs(predictor - up), abs(predictor - up_left)
                if pa <= pb and pa <= pc:
                    pr = left
                elif pb <= pc:
                    pr = up
                else:
                    pr = up_left
                line[i] = (line[i] + pr) & 0xFF
        elif filter_type != 0:
            raise AssertionError(f"unsupported PNG filter {filter_type}")
        pixels.extend(line)
        prev = line
    return width, height, bytes(pixels)


def pixel_at(rgb: bytes, width: int, x: int, y: int) -> tuple[int, int, int]:
    i = (y * width + x) * 3
    return rgb[i], rgb[i + 1], rgb[i + 2]


def country_center_pixel(rgb: bytes, width: int, code: str) -> tuple[int, int, int]:
    """Sample the projected center of the first ring of a sample country."""
    ring = country_shapes.POLYGONS[code][0]
    lon = sum(lon for lon, _lat in ring) / len(ring)
    lat = sum(lat for _lon, lat in ring) / len(ring)
    x, y = worldmap.project(lon, lat)
    return pixel_at(rgb, width, int(x), int(y))


def patch_root() -> Path:
    root = Path(tempfile.mkdtemp())
    (root / "proxies" / "badges").mkdir(parents=True)
    (root / "proxies" / "badges" / "total.json").write_text(json.dumps({"message": "5"}))
    (root / "README.md").write_text(
        "intro\n<!-- stats:start -->\nold\n<!-- stats:end -->\noutro\n")
    return root


def run_merge(root: Path, now: datetime, proxies: list[str]) -> None:
    def fetch():
        return list(proxies), {p: PROVENANCE[p] for p in proxies}, list(ALL_SOURCES)

    with mock.patch("builtins.print"):
        merge.main(root, now, fetch, lambda _cache, _now: fake_db())


class RendererPixelTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_valid_png_and_pixels_track_counts(self):
        first = self.tmp / "low.png"
        layout = worldmap.render_map({"US": 1, "AU": 1, "IN": 1}, first)
        w, h, rgb = read_png_rgb(first)
        self.assertEqual((w, h), (worldmap.WIDTH, worldmap.HEIGHT))
        self.assertEqual((w, h), (layout["width"], layout["height"]))
        self.assertEqual(first.read_bytes()[:8], b"\x89PNG\r\n\x1a\n")
        bin1 = worldmap.BINS[1][2]
        for code in ("US", "AU", "IN"):
            self.assertEqual(country_center_pixel(rgb, w, code), bin1, code)

        second = self.tmp / "high.png"
        worldmap.render_map({"US": 658, "AU": 10, "IN": 106}, second)
        w2, _h2, rgb2 = read_png_rgb(second)
        self.assertEqual(country_center_pixel(rgb2, w2, "US"), worldmap.BINS[-1][2])  # 500+
        self.assertEqual(country_center_pixel(rgb2, w2, "AU"), (158, 214, 165))        # 5-14
        self.assertEqual(country_center_pixel(rgb2, w2, "IN"), (46, 140, 74))        # 50-149
        # changing counts actually changes the country pixels
        self.assertNotEqual(country_center_pixel(rgb, w, "US"),
                            country_center_pixel(rgb2, w2, "US"))
        self.assertNotEqual(first.read_bytes(), second.read_bytes())

    def test_zero_or_missing_country_is_no_data(self):
        path = self.tmp / "empty.png"
        worldmap.render_map({"US": 0}, path)  # AU/IN absent from counts
        w, _h, rgb = read_png_rgb(path)
        for code in ("US", "AU", "IN"):
            self.assertEqual(country_center_pixel(rgb, w, code), worldmap.NO_DATA, code)


class MergeMapAcceptance(unittest.TestCase):
    def setUp(self):
        self.root = patch_root()
        self.map_path = self.root / "proxies" / "map.png"

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def stats(self) -> dict:
        return json.loads((self.root / "proxies" / "stats.json").read_text(encoding="utf-8"))

    def test_full_acceptance_flow(self):
        # --- Run 1: all four fake proxies; AU/US/IN each have one proxy ---
        run_merge(self.root, NOW, PROXIES)
        self.assertTrue(self.map_path.is_file(), "map.png must be published")
        w, _h, rgb = read_png_rgb(self.map_path)
        st1 = self.stats()
        self.assertTrue(st1["map"]["updated"], st1["map"])
        self.assertEqual(st1["map"]["basemap_countries"], len(country_shapes.POLYGONS))
        self.assertEqual(country_center_pixel(rgb, w, "AU"), worldmap.BINS[1][2])
        self.assertEqual(country_center_pixel(rgb, w, "US"), worldmap.BINS[1][2])
        map_run1 = self.map_path.read_bytes()

        # --- Run 2: the AU proxy is gone -> AU count missing, region must go gray ---
        later = NOW + timedelta(minutes=30)
        without_au = [p for p in PROXIES if p != AU_PROXY]
        self.assertEqual(len(without_au), 3)
        run_merge(self.root, later, without_au)
        st2 = self.stats()
        self.assertNotIn("AU", st2["countries"])
        self.assertEqual(st2["countries"], {"IN": 1, "US": 1, "XX": 1})
        self.assertTrue(st2["map"]["updated"])
        w2, _h2, rgb2 = read_png_rgb(self.map_path)
        self.assertEqual(country_center_pixel(rgb2, w2, "AU"), worldmap.NO_DATA,
                         "disappeared country must return to the no-data color")
        self.assertEqual(country_center_pixel(rgb2, w2, "US"), worldmap.BINS[1][2])
        map_run2 = self.map_path.read_bytes()
        self.assertNotEqual(map_run1, map_run2, "map must be rebuilt from the new counts")

        # --- Run 3: basemap read fails (PROXY_MAP_DATA points at nothing) ---
        # The previous good map (run 2) must be preserved and the release finish.
        missing_data = self.root / "no-such-boundaries.json"
        with mock.patch.dict(os.environ, {"PROXY_MAP_DATA": str(missing_data)}):
            run_merge(self.root, NOW + timedelta(minutes=60), without_au)
        st3 = self.stats()
        self.assertFalse(st3["map"]["updated"], st3["map"])
        self.assertIn("error", st3["map"])
        self.assertIn("FileNotFoundError", st3["map"]["error"])
        self.assertEqual(self.map_path.read_bytes(), map_run2,
                         "a failed render must keep the previous map.png untouched")
        # the release itself still completed
        self.assertEqual(st3["total"], 3)
        self.assertTrue((self.root / "proxies" / "all.txt").read_text().startswith(
            "http://8.8.8.8:80\n"))
        read_png_rgb(self.map_path)  # preserved file is still a valid PNG

        # --- Run 4: any loader exception (not just a missing JSON) is contained ---
        with mock.patch.object(worldmap, "load_boundaries",
                               side_effect=OSError("basemap sample went missing")):
            run_merge(self.root, NOW + timedelta(minutes=90), without_au)
        st4 = self.stats()
        self.assertFalse(st4["map"]["updated"], st4["map"])
        self.assertIn("OSError", st4["map"]["error"])
        self.assertEqual(self.map_path.read_bytes(), map_run2)
        self.assertEqual(self.stats()["total"], 3)

    def test_existing_merge_suite_fixture_also_gets_a_map(self):
        """The EndToEnd fake data from tests/test_merge.py produces a map too."""
        run_merge(self.root, NOW, PROXIES)
        st = self.stats()
        self.assertIn("map", st)
        self.assertTrue(st["map"]["updated"])
        self.assertEqual(st["countries"]["AU"], 1)
        # stats.json remains valid and the map marker is JSON-serializable
        self.assertIsInstance(st["map"]["updated"], bool)


if __name__ == "__main__":
    unittest.main(verbosity=2)
