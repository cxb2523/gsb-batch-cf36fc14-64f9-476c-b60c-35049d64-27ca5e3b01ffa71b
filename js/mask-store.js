/*
 * PhotoWeaver - 区域蒙版模块 (MaskStore)
 *
 * 职责：
 *  - 蒙版始终以“图像原始像素尺寸”存储，与显示缩放完全解耦；
 *  - 支持多个独立擦除区域，每个区域持有独立的离屏 canvas；
 *  - 新区域落笔时自动剔除与既有区域重叠的像素，从存储层保证区域互不重叠；
 *  - 支持撤销最后一个区域、按 id 删除单个区域、整体清空；
 *  - dispose/clear/切图时把离屏 canvas 缩到 1x1 并断开引用，释放位图缓冲。
 *
 * 该模块不依赖任何 DOM 事件，只依赖 document.createElement('canvas')，
 * 可在测试页中直接实例化验证。
 */
(function (global) {
  'use strict';
  const PhotoWeaver = global.PhotoWeaver || (global.PhotoWeaver = {});

  const TAU = Math.PI * 2;

  const REGION_COLORS = [
    'hsl(0, 85%, 62%)',
    'hsl(45, 92%, 55%)',
    'hsl(120, 60%, 48%)',
    'hsl(190, 85%, 48%)',
    'hsl(265, 80%, 66%)',
    'hsl(330, 85%, 64%)',
    'hsl(30, 95%, 55%)',
    'hsl(160, 70%, 42%)'
  ];

  function createCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  // 把离屏 canvas 缩到最小尺寸，尽快释放底层位图缓冲
  function releaseCanvas(canvas) {
    canvas.width = 1;
    canvas.height = 1;
  }

  class MaskStore {
    constructor(width, height) {
      width = Math.round(width);
      height = Math.round(height);
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        throw new Error('MaskStore: 宽高必须为正整数，收到 ' + width + 'x' + height);
      }
      this._width = width;
      this._height = height;
      this._disposed = false;

      // 合并蒙版：白色不透明 = 被任意区域圈选
      this._combined = createCanvas(width, height);
      this._combinedCtx = this._combined.getContext('2d');

      this._regions = [];      // 已完成区域
      this._active = null;     // 正在绘制的区域
      this._nextId = 1;
      this._maskedPixelCount = 0;
    }

    get width() { return this._width; }
    get height() { return this._height; }
    get regionCount() { return this._regions.length; }
    get isDisposed() { return this._disposed; }
    get maskCanvas() { return this._combined; }
    get maskedPixelCount() { return this._maskedPixelCount; }

    // 对外只暴露纯数据快照，避免外部改写内部状态
    get regions() {
      return this._regions.map((r) => ({
        id: r.id,
        color: r.color,
        bounds: { x0: r.bounds.x0, y0: r.bounds.y0, x1: r.bounds.x1, y1: r.bounds.y1 },
        maskedPixels: r.maskedPixels
      }));
    }

    _ensureAlive() {
      if (this._disposed) throw new Error('MaskStore 已 dispose，不能继续使用');
    }

    /**
     * 开始一个新区域。若上一个区域还未结束，会先自动结束它。
     * @returns {number} 区域 id
     */
    beginRegion() {
      this._ensureAlive();
      if (this._active) this.endRegion();
      const id = this._nextId++;
      this._active = {
        id,
        canvas: createCanvas(this._width, this._height),
        tint: null, // 着色缓冲，首次渲染时惰性创建
        color: REGION_COLORS[(id - 1) % REGION_COLORS.length],
        bounds: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
        maskedPixels: 0
      };
      this._active.ctx = this._active.canvas.getContext('2d');
      return id;
    }

    /**
     * 向当前区域追加一段画笔轨迹。
     * @param {Array<{x:number,y:number}>} points 图像像素坐标系下的点（浮点）
     * @param {number} radius 图像像素坐标系下的画笔半径
     */
    paintStroke(points, radius) {
      this._ensureAlive();
      if (!this._active) throw new Error('paintStroke 前必须先 beginRegion');
      if (!Array.isArray(points) || points.length === 0) return;
      const r = Math.max(0.5, Number(radius) || 0.5);
      const region = this._active;
      const ctx = region.ctx;

      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = r * 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      let prev = null;
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (i === 0) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, TAU);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, TAU);
          ctx.fill();
        }
        prev = p;

        // 用轨迹点 + 半径维护包围盒（裁剪到图像范围）
        region.bounds.x0 = Math.min(region.bounds.x0, Math.max(0, Math.floor(p.x - r)));
        region.bounds.y0 = Math.min(region.bounds.y0, Math.max(0, Math.floor(p.y - r)));
        region.bounds.x1 = Math.max(region.bounds.x1, Math.min(this._width - 1, Math.ceil(p.x + r)));
        region.bounds.y1 = Math.max(region.bounds.y1, Math.min(this._height - 1, Math.ceil(p.y + r)));
      }
      // 注意：互不重叠的剔除放在 endRegion 一次性完成，
      // 避免每个鼠标点都对整张全尺寸 canvas 做 destination-out 合成（大图上会严重卡顿）
    }

    /**
     * 结束当前区域。空区域（完全落在既有区域上）会被丢弃。
     * @returns {number|null} 保留下来的区域 id；被丢弃时返回 null
     */
    endRegion() {
      this._ensureAlive();
      const region = this._active;
      if (!region) return null;
      this._active = null;

      // 互不重叠保证：从当前区域一次性抠掉“此前已被其他区域圈选”的像素。
      // 此时 _combined 只包含已完成区域，当前区域尚未合并。
      const ctx = region.ctx;
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(this._combined, 0, 0);
      ctx.globalCompositeOperation = 'source-over';

      const data = ctx.getImageData(0, 0, this._width, this._height).data;
      let count = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] > 127) count++;
      }

      if (count === 0) {
        // 整段轨迹都与既有区域重叠 → 不产生新区域
        releaseCanvas(region.canvas);
        return null;
      }

      region.maskedPixels = count;
      region.tint = this._buildTint(region.canvas, region.color);
      this._regions.push(region);
      // 区域互不重叠，因此直接叠加即为并集，像素计数可直接相加
      this._combinedCtx.drawImage(region.canvas, 0, 0);
      this._maskedPixelCount += count;
      return region.id;
    }

    /** 撤销最后一个区域，返回被移除的 id（无区域时返回 null） */
    undoLastRegion() {
      this._ensureAlive();
      if (this._active) {
        releaseCanvas(this._active.canvas);
        this._active = null;
      }
      const region = this._regions.pop();
      if (!region) return null;
      releaseCanvas(region.canvas);
      if (region.tint) releaseCanvas(region.tint);
      this._rebuildCombined();
      return region.id;
    }

    /** 按 id 删除任意一个区域 */
    deleteRegion(id) {
      this._ensureAlive();
      const index = this._regions.findIndex((r) => r.id === id);
      if (index < 0) return false;
      const [region] = this._regions.splice(index, 1);
      releaseCanvas(region.canvas);
      if (region.tint) releaseCanvas(region.tint);
      this._rebuildCombined();
      return true;
    }

    /** 清空全部区域并释放所有区域缓冲（蒙版 canvas 与着色 canvas） */
    clear() {
      if (this._active) {
        releaseCanvas(this._active.canvas);
        this._active = null;
      }
      for (const r of this._regions) {
        releaseCanvas(r.canvas);
        if (r.tint) releaseCanvas(r.tint);
      }
      this._regions = [];
      this._combinedCtx.setTransform(1, 0, 0, 1, 0, 0);
      this._combinedCtx.globalCompositeOperation = 'source-over';
      this._combinedCtx.clearRect(0, 0, this._width, this._height);
      this._maskedPixelCount = 0;
    }

    _rebuildCombined() {
      const ctx = this._combinedCtx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, this._width, this._height);
      let count = 0;
      for (const r of this._regions) {
        ctx.drawImage(r.canvas, 0, 0);
        count += r.maskedPixels;
      }
      this._maskedPixelCount = count;
    }

    /** 用蒙版 alpha 作遮罩生成纯色着色 canvas，供 UI 叠加显示 */
    _buildTint(maskCanvas, color) {
      const tint = createCanvas(this._width, this._height);
      const tctx = tint.getContext('2d');
      tctx.drawImage(maskCanvas, 0, 0);
      tctx.globalCompositeOperation = 'source-in';
      tctx.fillStyle = color;
      tctx.fillRect(0, 0, this._width, this._height);
      tctx.globalCompositeOperation = 'source-over';
      return tint;
    }

    /** 单像素查询（坐标会被截断为整数并裁剪到图像范围） */
    isMasked(x, y) {
      this._ensureAlive();
      const ix = Math.round(x);
      const iy = Math.round(y);
      if (ix < 0 || iy < 0 || ix >= this._width || iy >= this._height) return false;
      const px = this._combinedCtx.getImageData(ix, iy, 1, 1).data;
      return px[3] > 127;
    }

    /** 导出整张蒙版的 alpha 数组（1=圈选，0=未圈选），供批量校验/合成使用 */
    getMaskAlphaArray() {
      this._ensureAlive();
      const data = this._combinedCtx.getImageData(0, 0, this._width, this._height).data;
      const out = new Uint8Array(this._width * this._height);
      for (let i = 0, j = 0; i < data.length; i += 4, j++) {
        out[j] = data[i + 3] > 127 ? 1 : 0;
      }
      return out;
    }

    /**
     * 提供各区域的着色显示 canvas（含正在绘制的区域）。
     * 已结束区域返回缓存的 tint；绘制中的区域每次实时生成。
     */
    regionCanvases() {
      this._ensureAlive();
      const list = this._regions.map((r) => ({ id: r.id, canvas: r.tint, color: r.color }));
      if (this._active) {
        const liveTint = this._buildTint(this._active.canvas, this._active.color);
        list.push({ id: this._active.id, canvas: liveTint, color: this._active.color, live: true });
      }
      return list;
    }

    stats() {
      this._ensureAlive();
      return {
        width: this._width,
        height: this._height,
        regionCount: this._regions.length,
        maskedPixels: this._maskedPixelCount
      };
    }

    /** 释放全部缓冲；之后该实例不可再用 */
    dispose() {
      if (this._disposed) return;
      this.clear();
      releaseCanvas(this._combined);
      this._combined = null;
      this._combinedCtx = null;
      this._regions = [];
      this._disposed = true;
    }
  }

  PhotoWeaver.MaskStore = MaskStore;
})(typeof window !== 'undefined' ? window : globalThis);
