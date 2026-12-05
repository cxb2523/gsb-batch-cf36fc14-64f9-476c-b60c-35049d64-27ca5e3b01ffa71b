"""截图缩略图处理：PNG 截图 -> 等比缩放 JPEG 缩略图 -> 落盘缓存。

渲染链路（renderer.py）产出的是整页 PNG 字节，体积大、不适合直接作为
资源列表缩略图。本模块用 Pillow 做两件事：

1. make_thumbnail：把 PNG/任意图片字节按【最长边】等比缩放到指定上限，
   输出 JPEG 字节（RGB，质量 85）。输入为空或解码失败一律返回 None，
   不抛异常——缩略图是附加能力，不能因为它中断资源发现/下载。
2. save_thumbnail：按资源 URL 的 SHA1 前 16 位命名，写入下载目录下的
   thumbs/ 子目录；同一 URL 已有缩略图时直接复用路径，不重复生成。

GUI（gui_crawler.Discoverer）与 Scrapy（resource_spider / 渲染中间件、
下载处理器）共用同一套命名与缓存规则。
"""

from __future__ import annotations

import hashlib
import io
import logging
import os

import config

# JPEG 编码质量（85：肉眼无损级、体积约为 PNG 的 1/5~1/10）
_JPEG_QUALITY = 85
_THUMB_SUBDIR = "thumbs"

log = logging.getLogger("webscoop.image_thumb")


def make_thumbnail(image_bytes: bytes | None,
                   max_side: int | None = None) -> bytes | None:
    """把图片字节按最长边等比缩放到 max_side 以内，返回 JPEG 字节。

    - 保持宽高比，只缩小不放大（原图本就小于上限时原样重编码）；
    - 输入为空 / 非图片 / Pillow 解码失败时返回 None，不抛异常；
    - max_side 缺省取 config.THUMBNAIL_MAX_SIDE。
    """
    if not image_bytes:
        return None
    limit = int(max_side or config.THUMBNAIL_MAX_SIDE)
    if limit <= 0:
        return None
    try:
        from PIL import Image
    except ImportError:
        log.warning("Pillow 未安装，缩略图生成跳过")
        return None
    try:
        with Image.open(io.BytesIO(image_bytes)) as im:
            im.load()
            w, h = im.size
            if w <= 0 or h <= 0:
                return None
            longest = max(w, h)
            if longest > limit:
                scale = limit / float(longest)
                new_size = (max(1, int(w * scale)), max(1, int(h * scale)))
                im = im.resize(new_size, Image.LANCZOS)
            # JPEG 不支持透明通道：统一转 RGB（透明区按白底合成）
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=_JPEG_QUALITY, optimize=True)
            data = buf.getvalue()
    except Exception as exc:  # Pillow 对损坏输入会抛各类异常，统一降级
        log.info("缩略图解码/编码失败: %s", type(exc).__name__)
        return None
    return data or None


def thumb_name(url: str) -> str:
    """缩略图文件名：资源 URL 的 SHA1 前 16 位 + .jpg。"""
    return hashlib.sha1(url.encode("utf-8", errors="replace")).hexdigest()[:16] + ".jpg"


def thumb_path(outdir: str, url: str) -> str:
    """缩略图完整路径：<下载目录>/thumbs/<sha1前16位>.jpg。"""
    return os.path.join(outdir, _THUMB_SUBDIR, thumb_name(url))


def save_thumbnail(url: str, screenshot: bytes | None, outdir: str,
                   max_side: int | None = None,
                   logger: logging.Logger | None = None) -> str | None:
    """生成缩略图并落盘到 outdir/thumbs/，返回文件路径。

    - 同一 URL 已存在缩略图：直接复用，不重复生成、不重写文件；
    - 截图为空 / 解码失败 / 磁盘不可写：返回 None，只记日志，不抛异常；
    - 命名只取决于 URL（SHA1 前 16 位），天然跨运行命中缓存。
    """
    lg = logger or log
    if not url or not screenshot:
        return None
    try:
        dest = thumb_path(outdir, url)
    except Exception:
        return None
    try:
        if os.path.exists(dest) and os.path.getsize(dest) > 0:
            return dest
        data = make_thumbnail(screenshot, max_side=max_side)
        if not data:
            return None
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        # 同目录临时文件 + replace：并发/中断时不会留下半截缩略图
        tmp = dest + ".part"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, dest)
        return dest
    except Exception as exc:
        lg.warning("缩略图落盘失败 url=%s: %s", url[:120], exc)
        try:
            if "tmp" in locals() and os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass
        return None
