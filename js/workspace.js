/*
 * PhotoWeaver - 工作区控制器 (Workspace)
 *
 * 把三个独立模块接起来：
 *   MaskStore    管理图像像素坐标系下的多区域蒙版
 *   Viewport     管理屏幕 ↔ 图像像素的仿射映射与缩放
 *   Compositor   按原分辨率做上下文填充导出
 *
 * 关键不变量：
 *  1. MaskStore 的尺寸永远等于当前图片的原始像素尺寸；
 *  2. 画笔轨迹一律经 Viewport.screenToImage 转换后再写入 MaskStore，
 *     缩放、容器 resize、画笔大小调整都不改动蒙版的图像坐标；
 *  3. 切换图片 / 清空 / 销毁时，旧 Image、MaskStore 与所有离屏缓冲显式释放，
 *     不残留上一张图的区域。
 */
(function (global) {
  'use strict';
  const PhotoWeaver = global.PhotoWeaver || (global.PhotoWeaver = {});

  const DEFAULT_BRUSH_CSS = 28;   // 默认画笔直径（CSS 像素）
  const MIN_BRUSH_CSS = 4;
  const MAX_BRUSH_CSS = 300;

  function $(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error('Workspace: 缺少 DOM 元素 #' + id);
    return el;
  }

  class Workspace {
    constructor(root) {
      this._root = root;

      // 图层：底图 + 蒙版叠加，尺寸与变换完全一致
      this._baseCanvas = $('pw-canvas');
      this._overlayCanvas = $('pw-overlay');
      this._dropZone = $('pw-dropzone');
      this._fileInput = $('pw-file-input');

      this._brushInput = $('pw-brush-size');
      this._brushValue = $('pw-brush-value');
      this._zoomIn = $('pw-zoom-in');
      this._zoomOut = $('pw-zoom-out');
      this._zoomFit = $('pw-zoom-fit');
      this._zoomActual = $('pw-zoom-actual');
      this._undoBtn = $('pw-undo');
      this._clearBtn = $('pw-clear');
      this._exportBtn = $('pw-export');
      this._regionList = $('pw-region-list');
      this._status = $('pw-status');
      this._zoomLabel = $('pw-zoom-label');
      this._cursor = $('pw-brush-cursor');

      this._brushDiameterCss = DEFAULT_BRUSH_CSS;
      this._brushInput.min = String(MIN_BRUSH_CSS);
      this._brushInput.max = String(MAX_BRUSH_CSS);
      this._brushInput.value = String(DEFAULT_BRUSH_CSS);

      this._viewport = null;
      this._maskStore = null;
      this._image = null;          // HTMLImageElement
      this._imageWidth = 0;
      this._imageHeight = 0;
      this._imageName = '';

      this._drawing = false;
      this._panning = false;
      this._spaceDown = false;
      this._lastPointer = null;
      this._activeRegionId = null;
      this._dirty = true;

      this._destroyed = false;
      this._listeners = [];

      this._bindEvents();
      this._setControlsEnabled(false);
      this._renderLoop();
    }

    // ---------- 事件绑定 ----------

    _on(target, type, handler, options) {
      target.addEventListener(type, handler, options);
      this._listeners.push({ target, type, handler, options });
    }

    _bindEvents() {
      this._on(this._fileInput, 'change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) this.loadImageFile(file);
        e.target.value = '';
      });

      this._on(this._brushInput, 'input', () => {
        this._brushDiameterCss = Number(this._brushInput.value);
        this._brushValue.textContent = this._brushDiameterCss + ' px';
        this._updateCursorSize();
      });
      this._brushValue.textContent = this._brushDiameterCss + ' px';

      this._on(this._zoomIn, 'click', () => this._viewport && this._viewport.zoomBy(1.25));
      this._on(this._zoomOut, 'click', () => this._viewport && this._viewport.zoomBy(1 / 1.25));
      this._on(this._zoomFit, 'click', () => this._viewport && this._viewport.fit());
      this._on(this._zoomActual, 'click', () => this._viewport && this._viewport.actualSize());

      this._on(this._undoBtn, 'click', () => this.undoLastRegion());
      this._on(this._clearBtn, 'click', () => this.clearRegions());
      this._on(this._exportBtn, 'click', () => this.exportImage());

      // 滚轮以指针为锚点缩放（ctrl/⌘ 或直接滚动均可）
      this._on(this._overlayCanvas, 'wheel', (e) => {
        if (!this._viewport) return;
        e.preventDefault();
        const rect = this._overlayCanvas.getBoundingClientRect();
        const anchorX = e.clientX - rect.left;
        const anchorY = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0015);
        this._viewport.zoomAt(anchorX, anchorY, this._viewport.scale * factor);
        this._dirty = true;
      }, { passive: false });

      this._on(this._overlayCanvas, 'pointerdown', (e) => this._handlePointerDown(e));
      this._on(this._overlayCanvas, 'pointermove', (e) => this._handlePointerMove(e));
      // pointer capture 生效时 up 会重定向到 canvas；直接监听 canvas 即可，
      // 不依赖 window，合成事件（自动化/测试）场景同样可靠
      this._on(this._overlayCanvas, 'pointerup', (e) => this._handlePointerUp(e));
      this._on(this._overlayCanvas, 'pointercancel', () => this._handlePointerUp(null));
      // 兜底：capture 不可用且指针在 canvas 外松开时，也能结束当前区域
      this._on(global, 'pointerup', () => {
        if (this._drawing || this._panning) this._handlePointerUp(null);
      });
      this._on(this._overlayCanvas, 'pointerleave', () => {
        this._cursor.style.opacity = '0';
      });
      this._on(this._overlayCanvas, 'pointerenter', () => {
        if (this._image) this._cursor.style.opacity = '1';
      });
      this._on(this._overlayCanvas, 'contextmenu', (e) => e.preventDefault());

      this._on(global, 'keydown', (e) => {
        if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
        if (e.code === 'Space') {
          this._spaceDown = true;
          this._overlayCanvas.style.cursor = 'grab';
          e.preventDefault();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          this.undoLastRegion();
        }
      });
      this._on(global, 'keyup', (e) => {
        if (e.code === 'Space') {
          this._spaceDown = false;
          this._overlayCanvas.style.cursor = 'crosshair';
        }
      });

      // 容器尺寸变化：重设 backing store，中心锚定保证不错位
      if (global.ResizeObserver) {
        this._resizeObserver = new ResizeObserver(() => {
          if (this._viewport) {
            this._viewport.resize();
            this._dirty = true;
          }
        });
        this._resizeObserver.observe(this._baseCanvas.parentElement);
      }

      // 拖拽载入
      this._on(this._root, 'dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      });
      this._on(this._root, 'drop', (e) => {
        e.preventDefault();
        const file = e.dataTransfer.files && e.dataTransfer.files[0];
        if (file && /^image\//.test(file.type)) this.loadImageFile(file);
      });
    }

    // ---------- 图片载入 / 释放 ----------

    /** 从 File/Blob 载入图片 */
    loadImageFile(file) {
      if (!file || !/^image\//.test(file.type)) {
        return Promise.reject(new Error('仅支持图片文件'));
      }
      const url = URL.createObjectURL(file);
      return this.loadImageUrl(url, file.name || 'image.png')
        .finally(() => URL.revokeObjectURL(url));
    }

    /** 从 URL（http(s)/blob/data）载入图片 */
    loadImageUrl(url, name) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          try {
            this.setImage(img, name);
            resolve({
              width: img.naturalWidth,
              height: img.naturalHeight,
              name: name || ''
            });
          } catch (err) {
            reject(err);
          }
        };
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = url;
      });
    }

    /**
     * 直接绑定已解码的 HTMLImageElement/HTMLCanvasElement/ImageBitmap。
     * 会先释放上一张图的全部蒙版与位图缓冲。
     */
    setImage(image, name) {
      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      if (!width || !height) throw new Error('setImage: 图片尺寸无效');

      // —— 释放上一张图：旧蒙版、旧视口、旧 Image 引用全部清掉 ——
      this._releaseCurrentImage();

      this._image = image;
      this._imageWidth = width;
      this._imageHeight = height;
      this._imageName = name || ((image.src && 'export') || 'image');

      // 蒙版尺寸严格等于图像原始像素尺寸
      this._maskStore = new PhotoWeaver.MaskStore(width, height);
      this._viewport = new PhotoWeaver.Viewport(this._baseCanvas, {
        imageWidth: width,
        imageHeight: height
      });
      // 叠加层 backing store 与底图保持一致
      this._syncOverlaySize();

      this._dropZone.style.display = 'none';
      this._baseCanvas.style.display = 'block';
      this._overlayCanvas.style.display = 'block';
      this._setControlsEnabled(true);
      this._refreshRegionList();
      this._updateStatus();
      this._dirty = true;
    }

    _releaseCurrentImage() {
      if (this._maskStore) {
        this._maskStore.dispose();   // 释放所有区域与合并蒙版的位图缓冲
        this._maskStore = null;
      }
      this._viewport = null;
      this._drawing = false;
      this._panning = false;
      this._activeRegionId = null;
      this._lastPointer = null;
      // 清掉两张显示 canvas 的 backing store
      for (const c of [this._baseCanvas, this._overlayCanvas]) {
        c.width = 1;
        c.height = 1;
      }
      // 断开旧位图引用，交给 GC 回收
      this._image = null;
      this._imageWidth = 0;
      this._imageHeight = 0;
    }

    _syncOverlaySize() {
      this._overlayCanvas.width = this._baseCanvas.width;
      this._overlayCanvas.height = this._baseCanvas.height;
    }

    // ---------- 指针交互 ----------

    _imageRadius() {
      // 画笔直径以屏幕 CSS 像素定义，映射成图像像素半径；
      // 缩放变化只影响显示大小，不改写已存储的蒙版坐标
      return Math.max(0.5, this._viewport.screenToImageLength(this._brushDiameterCss) / 2);
    }

    _handlePointerDown(e) {
      if (!this._image || !this._viewport) return;
      try {
        this._overlayCanvas.setPointerCapture && this._overlayCanvas.setPointerCapture(e.pointerId);
      } catch (_) { /* 合成事件环境可能不支持 capture，忽略后仍可在 canvas 上收到 up */ }
      const panMode = this._spaceDown || e.button === 1 || e.button === 2;

      if (panMode) {
        this._panning = true;
        this._lastPointer = { x: e.clientX, y: e.clientY };
        this._overlayCanvas.style.cursor = 'grabbing';
        return;
      }

      e.preventDefault();
      this._drawing = true;
      this._activeRegionId = this._maskStore.beginRegion();
      const p = this._viewport.screenToImage(e.clientX, e.clientY);
      this._maskStore.paintStroke([p], this._imageRadius());
      this._lastPointer = { x: e.clientX, y: e.clientY };
      this._dirty = true;
    }

    _handlePointerMove(e) {
      this._updateCursorPosition(e);
      if (!this._image || !this._viewport) return;

      if (this._panning) {
        const dx = e.clientX - this._lastPointer.x;
        const dy = e.clientY - this._lastPointer.y;
        this._viewport.pan(dx, dy);
        this._lastPointer = { x: e.clientX, y: e.clientY };
        this._dirty = true;
        return;
      }

      if (!this._drawing) return;
      const p = this._viewport.screenToImage(e.clientX, e.clientY);
      this._maskStore.paintStroke([p], this._imageRadius());
      this._lastPointer = { x: e.clientX, y: e.clientY };
      this._dirty = true;
    }

    _handlePointerUp(e) {
      if (this._panning) {
        this._panning = false;
        this._overlayCanvas.style.cursor = this._spaceDown ? 'grab' : 'crosshair';
      }
      if (this._drawing) {
        this._drawing = false;
        const keptId = this._maskStore.endRegion();
        this._activeRegionId = null;
        if (keptId != null) {
          this._refreshRegionList();
        }
        this._updateStatus();
        this._dirty = true;
      }
    }

    _updateCursorPosition(e) {
      const rect = this._overlayCanvas.getBoundingClientRect();
      this._cursor.style.transform =
        'translate(' + (e.clientX - rect.left) + 'px,' + (e.clientY - rect.top) + 'px)';
    }

    _updateCursorSize() {
      const d = this._brushDiameterCss;
      this._cursor.style.width = d + 'px';
      this._cursor.style.height = d + 'px';
    }

    // ---------- 区域操作 ----------

    /** 撤销最后一个区域（绘制中的轨迹也会一并取消） */
    undoLastRegion() {
      if (!this._maskStore) return null;
      const id = this._maskStore.undoLastRegion();
      this._activeRegionId = null;
      this._drawing = false;
      this._refreshRegionList();
      this._updateStatus();
      this._dirty = true;
      return id;
    }

    /** 删除指定区域 */
    deleteRegion(id) {
      if (!this._maskStore) return false;
      const ok = this._maskStore.deleteRegion(id);
      this._refreshRegionList();
      this._updateStatus();
      this._dirty = true;
      return ok;
    }

    /** 清空全部区域并释放区域缓冲（保留当前图片） */
    clearRegions() {
      if (!this._maskStore) return;
      this._maskStore.clear();
      this._activeRegionId = null;
      this._drawing = false;
      this._refreshRegionList();
      this._updateStatus();
      this._dirty = true;
    }

    /** 程序化圈选：直接在图像像素坐标系追加一个圆形区域，便于脚本/测试调用 */
    addCircleRegion(imageX, imageY, imageRadius) {
      if (!this._maskStore) throw new Error('尚未载入图片');
      const id = this._maskStore.beginRegion();
      this._maskStore.paintStroke([{ x: imageX, y: imageY }], imageRadius);
      const keptId = this._maskStore.endRegion();
      this._refreshRegionList();
      this._updateStatus();
      this._dirty = true;
      return keptId == null ? null : id;
    }

    /** 程序化圈选：在图像像素坐标系下沿折线刷一道 */
    addStrokeRegion(points, imageRadius) {
      if (!this._maskStore) throw new Error('尚未载入图片');
      const id = this._maskStore.beginRegion();
      this._maskStore.paintStroke(points, imageRadius);
      const keptId = this._maskStore.endRegion();
      this._refreshRegionList();
      this._updateStatus();
      this._dirty = true;
      return keptId == null ? null : id;
    }

    // ---------- 导出 ----------

    /**
     * 按图像原始像素尺寸合成并触发下载。
     * @returns {Promise<{blob:Blob,width:number,height:number,imageData:ImageData,canvas:HTMLCanvasElement}>}
     */
    async exportImage(options) {
      if (!this._image) throw new Error('尚未载入图片');
      const opts = options || {};
      const type = opts.type || 'image/png';
      const result = PhotoWeaver.Compositor.composeToCanvas(this._image, this._maskStore.maskCanvas);
      const blob = await PhotoWeaver.Compositor.canvasToBlob(result.canvas, type, opts.quality);

      if (opts.download !== false) {
        const a = document.createElement('a');
        const url = URL.createObjectURL(blob);
        const base = (this._imageName || 'image').replace(/\.[^.]+$/, '');
        a.href = url;
        a.download = base + '-weaved.' + (type === 'image/jpeg' ? 'jpg' : 'png');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      return {
        blob,
        width: result.width,
        height: result.height,
        imageData: result.imageData,
        canvas: result.canvas
      };
    }

    // ---------- 渲染 ----------

    _renderLoop() {
      const frame = () => {
        if (this._destroyed) return;
        if (this._dirty && this._viewport && this._image) {
          this._render();
          this._dirty = false;
        }
        global.requestAnimationFrame(frame);
      };
      global.requestAnimationFrame(frame);
    }

    _render() {
      const vp = this._viewport;
      const baseCtx = this._baseCanvas.getContext('2d');
      const overlayCtx = this._overlayCanvas.getContext('2d');

      // 保持两个图层 backing store 一致（resize / DPR 变化后自校正）
      if (this._overlayCanvas.width !== this._baseCanvas.width ||
          this._overlayCanvas.height !== this._baseCanvas.height) {
        this._syncOverlaySize();
      }

      vp.applyTransform(baseCtx);
      vp.applyTransform(overlayCtx);
      baseCtx.clearRect(0, 0, vp.cssWidth, vp.cssHeight);
      overlayCtx.clearRect(0, 0, vp.cssWidth, vp.cssHeight);

      // 底图：按视口变换绘制，导出时另走原分辨率路径，不受显示缩放影响
      baseCtx.imageSmoothingEnabled = true;
      baseCtx.imageSmoothingQuality = 'high';
      baseCtx.drawImage(
        this._image, 0, 0, this._imageWidth, this._imageHeight,
        vp.offsetX, vp.offsetY, this._imageWidth * vp.scale, this._imageHeight * vp.scale
      );

      // 蒙版叠加：每个区域的着色 canvas（alpha 即蒙版）半透明平铺
      const entries = this._maskStore.regionCanvases();
      for (const entry of entries) {
        overlayCtx.save();
        overlayCtx.globalAlpha = 0.55;
        overlayCtx.imageSmoothingEnabled = false; // 蒙版边缘保持硬边界，不被平滑
        overlayCtx.drawImage(
          entry.canvas, 0, 0, this._imageWidth, this._imageHeight,
          vp.offsetX, vp.offsetY, this._imageWidth * vp.scale, this._imageHeight * vp.scale
        );
        overlayCtx.restore();
      }

      this._zoomLabel.textContent = Math.round(vp.scale * 100) + '%';
    }

    // ---------- 面板/状态 ----------

    _refreshRegionList() {
      this._regionList.innerHTML = '';
      if (!this._maskStore) return;
      const regions = this._maskStore.regions;
      if (regions.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'pw-region-empty';
        empty.textContent = '还没有擦除区域';
        this._regionList.appendChild(empty);
        return;
      }
      regions.forEach((r, index) => {
        const item = document.createElement('div');
        item.className = 'pw-region-item';

        const dot = document.createElement('span');
        dot.className = 'pw-region-dot';
        dot.style.background = r.color;

        const label = document.createElement('span');
        label.className = 'pw-region-label';
        label.textContent = '区域 ' + (index + 1) + ' · ' + r.maskedPixels.toLocaleString() + ' px';

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'pw-region-del';
        del.textContent = '删除';
        del.addEventListener('click', () => this.deleteRegion(r.id));

        item.appendChild(dot);
        item.appendChild(label);
        item.appendChild(del);
        this._regionList.appendChild(item);
      });
    }

    _updateStatus() {
      if (!this._maskStore) {
        this._status.textContent = '未载入图片';
        return;
      }
      const s = this._maskStore.stats();
      this._status.textContent =
        this._imageWidth + ' × ' + this._imageHeight + ' px · ' +
        s.regionCount + ' 个区域 · ' +
        s.maskedPixels.toLocaleString() + ' 个圈选像素';
    }

    _setControlsEnabled(enabled) {
      [this._undoBtn, this._clearBtn, this._exportBtn,
        this._zoomIn, this._zoomOut, this._zoomFit, this._zoomActual].forEach((b) => {
          b.disabled = !enabled;
        });
    }

    // ---------- 只读访问器（供脚本/测试验证） ----------

    get maskStore() { return this._maskStore; }
    get viewport() { return this._viewport; }
    get image() { return this._image; }
    get imageWidth() { return this._imageWidth; }
    get imageHeight() { return this._imageHeight; }
    get brushDiameterCss() { return this._brushDiameterCss; }

    setBrushDiameter(cssPixels) {
      const v = Math.min(MAX_BRUSH_CSS, Math.max(MIN_BRUSH_CSS, Number(cssPixels) || DEFAULT_BRUSH_CSS));
      this._brushDiameterCss = v;
      this._brushInput.value = String(v);
      this._brushValue.textContent = v + ' px';
      this._updateCursorSize();
    }

    /** 销毁工作区：释放全部缓冲并移除事件 */
    destroy() {
      this._destroyed = true;
      if (this._resizeObserver) this._resizeObserver.disconnect();
      for (const { target, type, handler, options } of this._listeners) {
        target.removeEventListener(type, handler, options);
      }
      this._listeners = [];
      this._releaseCurrentImage();
    }
  }

  PhotoWeaver.Workspace = Workspace;
  PhotoWeaver.BRUSH_LIMITS = { MIN: MIN_BRUSH_CSS, MAX: MAX_BRUSH_CSS, DEFAULT: DEFAULT_BRUSH_CSS };
})(typeof window !== 'undefined' ? window : globalThis);
