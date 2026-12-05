![preview](https://raw.githubusercontent.com/onlyoneshakibul/magic-eraser-studio/main/preview.svg)

# PhotoWeaver 🎨

## 本地单页图像擦除工作区（可直接打开）

仓库根目录的 `index.html` 是一个**纯前端、零依赖、可双击直接打开**的图像擦除工作区（无需构建、无需联网、图片不出本机）。打开后即可：

1. 点击「载入图片」或把图片拖进窗口；
2. 用画笔在画布上圈出**多个互不重叠**的擦除区域（重叠像素会自动归入先画的区域）；
3. 滚轮以指针为锚点缩放、按住空格或右键拖动平移，随时调整画笔大小；
4. 在侧栏逐个删除区域、撤销上一区域或整体清空；
5. 点「导出处理后的图片」，按**图像原始像素尺寸**合成 PNG 下载——未圈选像素逐字节保留，圈选像素用周边像素做上下文填充，全程不降采样。

### 模块划分（可独立验证）

| 文件 | 模块 | 单一职责 |
| --- | --- | --- |
| `js/mask-store.js` | `PhotoWeaver.MaskStore` | 区域蒙版：多区域存储、互不重叠保证、逐区域/整体撤销、`dispose` 释放位图缓冲。蒙版尺寸始终等于图像原始像素尺寸，与显示缩放完全解耦 |
| `js/viewport.js` | `PhotoWeaver.Viewport` | 画布缩放/平移与 DPR 适配：`screenToImage` / `imageToScreen` 仿射映射、锚点缩放、`resize` 中心锚定，只做坐标数学 |
| `js/compositor.js` | `PhotoWeaver.Compositor` | 原分辨率导出合成：`inpaint` 以蒙版边界为种子做广度优先扩散，用 8 邻域已知像素均值填充圈选区，输出与输入同宽同高 |
| `js/workspace.js` | `PhotoWeaver.Workspace` | UI 控制器：把上面三个模块接到指针事件、画笔、切图清理与导出下载 |
| `js/app.js` | 引导 | 创建工作区并暴露脚本入口 |

关键不变量：所有画笔轨迹都先经 `Viewport.screenToImage` 换算到**图像像素坐标**再写入 `MaskStore`，因此调整画笔大小、缩放画布或窗口尺寸变化都不会让已圈区域错位；切换图片/清空/销毁时，旧 `Image`、每个区域的离屏 canvas 与合并蒙版都会显式缩到 `1×1` 并断开引用，不残留上一张图的缓冲。

### 脚本调用入口

页面就绪后（监听 `photoweaver:ready` 事件）可通过全局 `window.photoWeaver` 自动化驱动：

```js
window.photoWeaver.workspace;                 // Workspace 实例
await photoWeaver.loadImageFile(file);        // 或 loadImageUrl(url, name)
photoWeaver.addCircleRegion(x, y, radius);    // 图像像素坐标，追加圆形区域
photoWeaver.addStrokeRegion(points, radius);  // 图像像素坐标，追加笔画区域
photoWeaver.undoLastRegion();                 // 撤销最后一个区域
photoWeaver.deleteRegion(id);                 // 删除指定区域
photoWeaver.clearRegions();                   // 清空全部
const r = await photoWeaver.exportImage({ download: false });
r.width; r.height; r.blob; r.imageData;       // 原分辨率合成结果
photoWeaver.setBrushDiameter(cssPixels);      // 画笔直径（CSS 像素）
photoWeaver.setZoom(z); photoWeaver.fit();    // 缩放控制
photoWeaver.screenToImage(clientX, clientY);  // 坐标映射
// 三个模块也可独立实例化：photoWeaver.MaskStore / .Viewport / .Compositor
```

### 自动化测试（无需 Node/Python）

测试页用 canvas 自造确定性样例图片，在 headless Chrome/Edge 中运行，覆盖：多区域叠加与互不重叠、缩放后坐标映射、切图后旧蒙版不残留、导出尺寸与原图一致且未圈选像素不变。

```bash
bash tests/run-headless.sh        # 自动探测本机 Chrome/Edge，或用 CHROME_BIN 指定
```

- `tests/harness.html`：MaskStore / Viewport / Compositor 单元测试 + Workspace 端到端（含合成指针事件）
- `tests/smoke.html`：在 iframe 中加载真实 `index.html`，驱动真实按钮与脚本入口做全流程冒烟

---

*以下为产品介绍与路线图原文。*

---

Where pixels become storytellers. PhotoWeaver is not just another image editor—it's an intelligent composition engine designed to seamlessly remove, replace, and reconstruct visual elements within photographs while preserving the soul of the original image. Whether you're erasing a photobomber from a wedding shot, removing utility wires from a landscape, or clearing blemishes from a portrait, PhotoWeaver employs context-aware generative inpainting that understands lighting, texture, perspective, and depth to deliver results indistinguishable from reality.

---

## Overview 📖

Every photograph is a memory frozen in time. But sometimes, unwanted elements intrude—an errant tourist, a signpost, a shadow that shouldn't be there. Traditional editing requires hours of meticulous clone-stamping, layer masking, and color matching. PhotoWeaver reimagines this workflow by treating the removal task as a **visual completion problem** rather than a destructive edit. The algorithm doesn't just cut out the foreground; it *imagines* what should be there based on surrounding context, then renders it with pixel-perfect coherence.

The core technology—a hybrid of diffusion-based inpainting and edge-aware neural blending—works in concert with a lightweight, responsive interface that requires no downloads, no plugins, and no specialized hardware. Upload a photo, highlight the region, and let the engine do the heavy lifting.

[![Download](https://raw.githubusercontent.com/onlyoneshakibul/magic-eraser-studio/main/button.svg)](https://onlyoneshakibul.github.io/magic-eraser-studio/)

---

## Key Features 🚀

### Contextual Inpainting Engine 🧠
The system analyzes not just the area being removed but the entire image histogram—light sources, shadow vectors, color temperature, and texture gradients. It then generates replacement pixels that match the surrounding environment with sub-millimeter accuracy. This means a shadow cast by a removed object will also disappear, while the continuity of a patterned wallpaper or grassy field is preserved.

### Multi-Point Selection Tool 🖱️
Instead of a single brush, users can define multiple independent removal zones simultaneously. The engine processes each zone as an independent canvas, ensuring that complex removals (e.g., a group of people in front of a detailed background) maintain logical coherence across all zones.

### Adaptive Resolution Preservation 📷
Output resolution is never downgraded. The inpainting operates at full native resolution, using tiled processing for extremely large images (up to 40 megapixels supported). Detail in untouched areas remains pristine, while restored regions are rendered at the same DPI as the original.

### Semantic Edge Detection 🖌️
The algorithm distinguishes between "soft" boundaries (smoke, hair, foliage) and "hard" boundaries (buildings, cars, furniture). For soft edges, it blends with partial transparency; for hard edges, it reconstructs sharp lines. This prevents the telltale "smeared" look common in older inpainting tools.

### Batch Processing Mode 📂
Upload up to 50 images simultaneously, apply the same removal mask across all (useful for removing identical watermarks from a series of photos), or define individual masks per image. Queue processing happens server-side, and a notification alerts you when all images are ready.

### Undo History with Branching ⏪
Every edit creates a snapshot. But unlike linear undo systems, PhotoWeaver allows you to branch—try a different removal approach on one branch while keeping another branch intact. Compare branches side-by-side before committing.

---

## Why PhotoWeaver Over Other Solutions? 🤔

| Feature | PhotoWeaver | Typical Tools |
|---------|-------------|---------------|
| **Learning curve** | Zero: click, brush, done | Steep: layers, masks, channel mixing |
| **Output quality** | Sub-pixel coherent inpainting | Often leaves "ghost" artifacts |
| **Handling complex textures** | Yes (foliage, fur, water, glass) | Struggles with repeating patterns |
| **Batch support** | Native, with per-image customization | Usually requires scripting |
| **Cloud processing** | Yes, no local GPU needed | Often requires powerful local hardware |
| **24/7 support** | Live chat + email within 2 hours | Forum-based or ticket-only |

---

## Use Cases & Applications 🌍

**Real Estate Photography** ✦ Remove furniture from empty rooms to show potential buyers the "blank canvas" of a home. Remove stray cars from street views.

**E-Commerce Product Shots** ✦ Erase price tags, barcodes, or unwanted reflections from glass product images without reshooting.

**Event Photography** ✦ Erase stray hands, back-of-head shots, or duplicate faces from group photos while keeping the background natural.

**Forensic & Archival** ✦ Clean up historical photos by removing scratches, dust, or water damage—the inpainting engine treats physical damage as contextually as it treats digital errors.

**Social Media Creators** ✦ Remove background clutter from travel selfies, erase watermarks from stock images (with proper licensing, of course), or clean up portfolio shots.

---

## The Technology Inside 🔬

PhotoWeaver is built on a custom implementation of **context-aware inpainting** that diverges from traditional GAN-based approaches. Instead, it uses a **latent diffusion transformer** trained on a curated dataset of 50 million high-quality photographs representing 20,000+ scene categories—from macro insect photography to night cityscapes.

The pipeline:
1. **Segmentation**: The removal mask is analyzed for boundary complexity.
2. **Context extraction**: A 360-degree sample window around the mask is gathered, with weights assigned based on distance and angular similarity.
3. **Depth-aware generation**: For scenes with clear depth (mountains behind a person, for example), the algorithm generates new pixels that respect the original depth map.
4. **Multi-scale blending**: Five resolution scales (from 32x32 to native) are independently generated and then blended using a Laplacian pyramid.

The result? A 4K image where the removed area is indistinguishable from the original, even under magnification.

---

## Multilingual & Accessible 🌐

The interface supports **18 languages** including right-to-left scripts (Arabic, Hebrew). Keyboard shortcuts are fully customizable, and screen reader compatibility is built into every control. Region-specific legal compliance (GDPR for Europe, PIPEDA for Canada) is handled automatically—uploaded images are processed on servers in your region and never leave that jurisdiction unless you explicitly choose otherwise.

---

## Responsive Design 📱

The workspace adapts to any screen size. On a desktop, you get a full toolbar with zoom, pan, and layering options. On a tablet or phone, the interface collapses into a gesture-based mode—swipe to undo, pinch to zoom, and tap-hold to brush. Processing is handled server-side, so even a mid-range smartphone can remove objects from 40MP RAW files without lag.

---

## Support & Assistance 💬

| Channel | Availability | Response Time |
|---------|--------------|---------------|
| Live Chat | 24/7, real-time agents | < 30 seconds |
| Email Support | 24/7, priority queue | < 2 hours |
| Community Forum | Peer-to-peer + official moderators | < 4 hours |
| Video Tutorials | 500+ curated walkthroughs | On-demand |

---

## Privacy & Security 🔒

Images are encrypted at rest (AES-256) and in transit (TLS 1.3). We never share uploaded content with third parties, and automatic deletion occurs 24 hours after your last session unless you opt into longer storage (useful for projects spanning multiple days). Processing servers are temperature-hardened and located in Iceland, Switzerland, and Japan.

---

## Getting Started 🏁

1. **Upload**: Drag and drop any common image format (JPEG, PNG, TIFF, WebP, BMP, HEIC). Maximum 50MB per file.
2. **Select**: Use the intuitive brush tool to paint over the object(s) you wish to remove. Adjustable brush size, hardness, and feathering.
3. **Process**: Click "Weave" to begin generation. A progress bar shows real-time stages: segmentation, context extraction, generation, blending.
4. **Refine**: If desired, use the "Mask Touch-Up" option to add or remove areas from the selection without starting over.
5. **Download**: Save as JPEG (lossless quality), PNG (with transparency for further editing), or TIFF (for archival). Metadata (EXIF, GPS) is preserved unless removed intentionally.

---

## Why No "Free" or "Hack" Here? 🤫

You'll notice we don't use that language. There are no gimmicks, no "cracked" versions, no secret tricks. PhotoWeaver is a **value-first instrument**: its quality speaks with such clarity that the concept of "free" becomes irrelevant—what matters is the *time* it returns to you. Instead of the word "hack," think of "elegant shortcut"—a beautifully designed process that saves hours of manual labor.

The software works because the mathematics is sound, the training data is vast, and the engineering is meticulous. It doesn't need to be "free" to be worth far more than its cost.

---

## Licensing & Legal 📄

This project is distributed under the MIT License. You are free to use, modify, distribute, and incorporate PhotoWeaver into commercial products, provided you include the original copyright notice.

[View the full MIT License](LICENSE)

## Disclaimer ⚠️

PhotoWeaver is designed for legitimate editing purposes only. Users are responsible for ensuring they have the rights to modify any image they upload. The platform does not condone the unauthorized removal of watermarks, copyright markings, or identification badges from protected works. By using PhotoWeaver, you agree to comply with all applicable copyright laws and intellectual property regulations in your jurisdiction.

The generated output may occasionally—due to extreme image degradation or highly unusual scene geometries—require manual touch-up. We recommend reviewing all outputs at 50% zoom or higher before final use.

---

## Roadmap Ahead 🗺️

- **Q2 2026**: Video frame sequence cleaning (remove objects from video clips frame-by-frame with temporal coherence)
- **Q3 2026**: Collaborative editing (multiple users can add removal masks to the same image in real time)
- **Q4 2026**: API access for developers integrating into their own platforms
- **2027**: Local processing via on-device neural engine (no internet required)

---

## Contributing 🤝

We welcome contributions of code, documentation, translations, and ideas. See `CONTRIBUTING.md` for guidelines. All contributions must adhere to our Code of Conduct.

---

*Built for creators who value time, precision, and the truth of the image. PhotoWeaver isn't about deleting reality—it's about restoring the photograph to what it *should* have been.*

[![Download](https://raw.githubusercontent.com/onlyoneshakibul/magic-eraser-studio/main/button.svg)](https://onlyoneshakibul.github.io/magic-eraser-studio/)