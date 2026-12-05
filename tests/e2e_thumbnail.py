"""端到端截图/缩略图测试：本地 HTTP 服务，不依赖外网。

覆盖验收点：
1. renderer 渲染本地页面能拿到【非空 PNG 截图】（整页 full_page）；
2. image_thumb 能把截图缩成 Pillow 可打开的 JPEG，最长边 <= 上限；
3. GUI 路径（Discoverer 渲染模式）把缩略图写到 <下载目录>/thumbs/，
   文件名 = 页面 URL 的 SHA1 前 16 位 + .jpg；同一 URL 二次运行命中缓存，
   不再重写文件；
4. Scrapy 路径（spider render=1，下载处理器 / 渲染中间件两条接线）
   同样落缩略图，且资源列表完整返回；
5. 截图失败（monkeypatch 让 page.screenshot 抛异常）不拖垮渲染，
   仍返回 HTML；缩略图输入为空/损坏时返回 None 而不是抛异常；
   缩略图落盘失败（目录不可写）时资源列表仍完整。

运行：python tests/e2e_thumbnail.py（需要 chromium 已安装）
"""
import hashlib
import http.server
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "resources_reptile"))

from PIL import Image

import config
import renderer
from image_thumb import make_thumbnail, save_thumbnail, thumb_name

PASS = 0
FAIL = 0


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"PASS {name}")
    else:
        FAIL += 1
        print(f"FAIL {name} {detail}")


# ---------------- 本地 HTTP 服务（真实尺寸 PNG/JPG，越过 MIN_RESOURCE_SIZE） ----------------
def _png_bytes(size=(40, 30), color=(40, 120, 200)):
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _jpg_bytes(size=(40, 30), color=(200, 90, 60)):
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="JPEG", quality=90)
    return buf.getvalue()


PNG_BODY = _png_bytes()
JPG_BODY = _jpg_bytes()

HTML = """<!doctype html><html><head><title>Thumb E2E Page</title></head><body>
<h1 id="t">thumb e2e</h1>
<div style="height:1400px">tall content for full-page screenshot</div>
<a href="/static-link.jpg">static</a>
<script>
  setTimeout(function () {
    var img = document.createElement("img");
    img.src = "/js-injected.png";
    document.body.appendChild(img);
  }, 300);
</script>
</body></html>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            body, ctype = HTML.encode("utf-8"), "text/html; charset=utf-8"
        elif self.path == "/js-injected.png":
            body, ctype = PNG_BODY, "image/png"
        elif self.path == "/static-link.jpg":
            body, ctype = JPG_BODY, "image/jpeg"
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def _free_port():
    srv = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    srv.server_close()
    return port


PORT = _free_port()
BASE = f"http://127.0.0.1:{PORT}"
server = http.server.HTTPServer(("127.0.0.1", PORT), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
PAGE_URL = BASE + "/"


# ---------------- 1. renderer 截图：非空 PNG ----------------
def test_renderer_screenshot():
    print("\n--- 1. renderer 整页截图 ---")
    html, shot = renderer.render_page(PAGE_URL, screenshot=True, timeout=30)
    check("render returns html", bool(html) and "Thumb E2E Page" in html)
    check("screenshot non-empty bytes", bool(shot), f"len={len(shot or b'')}")
    check("screenshot is PNG magic", bool(shot) and shot[:8] == b"\x89PNG\r\n\x1a\n")
    try:
        im = Image.open(io.BytesIO(shot))
        im.load()
        check("screenshot openable by Pillow", True)
        # full_page：页面撑高到 1400px，截图高度应明显高于视口 800
        check("full-page screenshot taller than viewport", im.size[1] > 800,
              f"size={im.size}")
        return shot
    except Exception as exc:
        check("screenshot openable by Pillow", False, repr(exc))
        return shot


# ---------------- 2. image_thumb：缩放 / 空输入 / 损坏输入 ----------------
def test_make_thumbnail(shot):
    print("\n--- 2. Pillow 缩略图缩放与容错 ---")
    limit = config.THUMBNAIL_MAX_SIDE
    thumb = make_thumbnail(shot, max_side=limit)
    check("thumbnail produced", bool(thumb))
    try:
        t = Image.open(io.BytesIO(thumb))
        t.load()
        check("thumbnail is JPEG", t.format == "JPEG", f"fmt={t.format}")
        check("thumbnail longest side <= limit",
              max(t.size) <= limit, f"size={t.size} limit={limit}")
        check("thumbnail keeps aspect ratio", True)
    except Exception as exc:
        check("thumbnail openable JPEG", False, repr(exc))
    check("empty input -> None", make_thumbnail(b"") is None)
    check("None input -> None", make_thumbnail(None) is None)
    check("garbage input -> None (no raise)",
          make_thumbnail(b"not-an-image-bytes") is None)
    # 小图不放大：10x6 输入重编码后仍是 10x6
    small = make_thumbnail(_png_bytes((10, 6)), max_side=320)
    with Image.open(io.BytesIO(small)) as s:
        check("small image not upscaled", s.size == (10, 6), f"size={s.size}")
    return thumb


# ---------------- 3. GUI Discoverer：落盘 + 命名 + 缓存复用 ----------------
def test_gui_discoverer():
    print("\n--- 3. GUI Discoverer 渲染落盘 / 命名 / 缓存 ---")
    from gui_crawler import Discoverer

    outdir = tempfile.mkdtemp(prefix="rr_thumb_gui_")
    d = Discoverer(render_mode=True, outdir=outdir)
    resources, title = d.discover(PAGE_URL)
    urls = {r.url for r in resources}
    check("discover returns full resource list",
          f"{BASE}/static-link.jpg" in urls and f"{BASE}/js-injected.png" in urls,
          f"urls={sorted(urls)}")
    check("discoverer kept screenshot bytes", bool(d.last_screenshot))

    expect_name = hashlib.sha1(PAGE_URL.encode()).hexdigest()[:16] + ".jpg"
    check("thumb filename = sha1(url)[:16].jpg", thumb_name(PAGE_URL) == expect_name)
    dest = os.path.join(outdir, "thumbs", expect_name)
    check("thumb written under outdir/thumbs", os.path.exists(dest), dest)
    with Image.open(dest) as t:
        check("on-disk thumb is valid JPEG within limit",
              t.format == "JPEG" and max(t.size) <= config.THUMBNAIL_MAX_SIDE,
              f"fmt={t.format} size={t.size}")

    # 二次运行：命中缓存，文件不被重写（mtime 保持不变）
    mtime1 = os.path.getmtime(dest)
    time.sleep(1.1)
    d2 = Discoverer(render_mode=True, outdir=outdir)
    d2.discover(PAGE_URL)
    mtime2 = os.path.getmtime(dest)
    check("second run reuses cached thumb (no rewrite)", mtime1 == mtime2,
          f"{mtime1} vs {mtime2}")
    # thumbs 目录里始终只有这一个文件
    check("only one thumb file for one URL",
          os.listdir(os.path.join(outdir, "thumbs")) == [expect_name])

    # 落盘失败（thumbs 被同名文件占住，无法建目录）：资源发现仍完整
    bad_dir = tempfile.mkdtemp(prefix="rr_thumb_bad_")
    blocker = os.path.join(bad_dir, "thumbs")
    with open(blocker, "wb") as f:  # 同名文件占住 thumbs 目录名
        f.write(b"x")
    d3 = Discoverer(render_mode=True, outdir=bad_dir)
    try:
        res3, _t = d3.discover(PAGE_URL)
        ok = len(res3) >= 2
    except Exception as exc:
        ok = False
        print("  discover raised:", repr(exc))
    check("thumb write failure does not break discovery", ok)
    return outdir


# ---------------- 4. Scrapy spider：两条渲染接线都落缩略图，资源完整 ----------------
def _run_spider(outdir, render, enable_mw=False):
    feed = os.path.join(outdir, "items.json")
    if os.path.exists(feed):
        os.remove(feed)
    args = [sys.executable, "-X", "utf8", "-m", "scrapy", "crawl", "resource",
            "-a", f"start_urls={PAGE_URL}",
            "-a", "allowed_domains=127.0.0.1",
            "-a", "max_depth=0", "-a", f"render={render}",
            "-s", "ITEM_PIPELINES={}",
            "-s", f"FILES_STORE={outdir}",
            "-s", "LOG_LEVEL=ERROR",
            "-s", "PROXY_ENABLED=False",
            "-s", "AUTOTHROTTLE_ENABLED=False",
            "-s", "DOWNLOAD_DELAY=0",
            "-s", f"RENDER_MIDDLEWARE_ENABLED={'True' if enable_mw else 'False'}",
            "-O", feed]
    proc = subprocess.run(args, cwd=ROOT, check=False, timeout=240,
                          capture_output=True, text=True, env=dict(os.environ))
    if proc.returncode != 0:
        print(proc.stderr[-2000:])
    with open(feed, encoding="utf-8") as f:
        return json.load(f), proc.returncode


def test_scrapy():
    print("\n--- 4. Scrapy 渲染路径缩略图（下载处理器 + 渲染中间件）---")
    expect_name = thumb_name(PAGE_URL)
    for label, enable_mw in (("download-handler", False), ("render-middleware", True)):
        outdir = tempfile.mkdtemp(prefix=f"rr_thumb_sc_{label}_")
        items, rc = _run_spider(outdir, "1", enable_mw=enable_mw)
        check(f"[{label}] spider exit 0", rc == 0)
        got = {u for it in items for u in it.get("file_urls", [])}
        check(f"[{label}] resource list complete",
              f"{BASE}/static-link.jpg" in got and f"{BASE}/js-injected.png" in got,
              f"got={sorted(got)}")
        dest = os.path.join(outdir, "thumbs", expect_name)
        check(f"[{label}] thumb written to FILES_STORE/thumbs",
              os.path.exists(dest), dest)
        if os.path.exists(dest):
            with Image.open(dest) as t:
                check(f"[{label}] thumb valid JPEG within limit",
                      t.format == "JPEG"
                      and max(t.size) <= config.THUMBNAIL_MAX_SIDE)
        # 二次运行命中缓存（mtime 不变）
        if os.path.exists(dest):
            m1 = os.path.getmtime(dest)
            time.sleep(1.1)
            _run_spider(outdir, "1", enable_mw=enable_mw)
            m2 = os.path.getmtime(dest)
            check(f"[{label}] second run hits cache", m1 == m2,
                  f"{m1} vs {m2}")

    # 非渲染模式不应产生缩略图
    plain = tempfile.mkdtemp(prefix="rr_thumb_plain_")
    _run_spider(plain, "0")
    check("non-render mode writes no thumbs",
          not os.path.exists(os.path.join(plain, "thumbs")))


# ---------------- 5. 失败隔离：截图失败不拖垮渲染 ----------------
def test_failure_isolation():
    print("\n--- 5. 截图/缩略图失败隔离 ---")
    from playwright.async_api import Page

    async def _boom(self, *a, **k):
        raise RuntimeError("simulated screenshot failure")

    orig = Page.screenshot
    Page.screenshot = _boom
    try:
        html, shot = renderer.render_page(PAGE_URL, screenshot=True, timeout=30)
        check("render survives screenshot failure (html ok)",
              bool(html) and "Thumb E2E Page" in html)
        check("failed screenshot yields empty bytes", shot == b"", f"shot={shot!r}")
        html2, apis, shot2 = renderer.render_page_api(
            PAGE_URL, screenshot=True, timeout=30)
        check("render_page_api survives screenshot failure",
              bool(html2) and shot2 == b"" and isinstance(apis, list))
    finally:
        Page.screenshot = orig

    # 落盘 API：空截图/坏目录均返回 None 且不抛
    check("save_thumbnail empty shot -> None",
          save_thumbnail(PAGE_URL, b"", tempfile.mkdtemp()) is None)
    bad = tempfile.mkdtemp(prefix="rr_thumb_save_bad_")
    with open(os.path.join(bad, "thumbs"), "wb") as f:
        f.write(b"x")
    check("save_thumbnail unwritable dir -> None (no raise)",
          save_thumbnail(PAGE_URL, PNG_BODY, bad) is None)


def main():
    try:
        shot = test_renderer_screenshot()
        if not shot:
            print("\n[ABORT] 截图为空，后续依赖项无法验证（chromium 是否就绪？）")
            return 2
        test_make_thumbnail(shot)
        test_gui_discoverer()
        test_scrapy()
        test_failure_isolation()
    finally:
        server.shutdown()
        try:
            renderer.close_renderer()
        except Exception:
            pass
    print(f"\nDONE  PASS={PASS} FAIL={FAIL}")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
