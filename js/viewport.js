/*
 * PhotoWeaver - 画布缩放/视口模块 (Viewport)
 *
 * 职责：
 *  - 维护“图像像素坐标 → 屏幕 CSS 像素坐标”的仿射映射（缩放 + 平移）；
 *  - 画笔轨迹在屏幕上捕获后，统一经 screenToImage 转换到图像像素坐标，
 *    因此调整缩放、改变容器尺寸、调整画笔大小都不会让已有区域错位；
 *  - 管理 canvas backing store 的 DPR 适配（图像数据始终以原始尺寸存在 MaskStore）；
 *  - 支持滚轮以指针为锚点缩放、程序化 setZoom/zoomAt/fit/pan。
 *
 * 该模块只做坐标数学与 canvas 尺寸管理，不处理任何业务状态。
 */
(function (global) {
  'use strict';
  const PhotoWeaver = global.PhotoWeaver || (global.PhotoWeaver = {});

  const MIN_ZOOM = 0.01;
  const MAX_ZOOM = 40;
  const FIT_MARGIN = 24; // CSS 像素

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  class Viewport {
    /**
     * @param {HTMLCanvasElement} canvas 显示用 canvas
     * @param {object} opts { imageWidth, imageHeight }
     */
    constructor(canvas, opts) {
      if (!canvas || !canvas.getBoundingClientRect) {
        throw new Error('Viewport: 需要一个 canvas 元素');
      }
      this._canvas = canvas;
      this._ctx = canvas.getContext('2d');
      this._imageWidth = Math.round(opts.imageWidth);
      this._imageHeight = Math.round(opts.imageHeight);
      this._scale = 1;
      this._tx = 0;
      this._ty = 0;
      this._dpr = 1;
      this._cssWidth = 0;
      this._cssHeight = 0;
      this.resize();
      this.fit();
    }

    get imageWidth() { return this._imageWidth; }
    get imageHeight() { return this._imageHeight; }
    get scale() { return this._scale; }
    get offsetX() { return this._tx; }
    get offsetY() { return this._ty; }
    get dpr() { return this._dpr; }
    get cssWidth() { return this._cssWidth; }
    get cssHeight() { return this._cssHeight; }
    get ctx() { return this._ctx; }
    get canvas() { return this._canvas; }

    /**
     * 根据容器实际尺寸 + 设备像素比重设 backing store。
     * 锚定策略：让图像中心始终对齐“容器中心”，缩放比保持不变。
     * 因此容器尺寸变化后，图像中心对应的图像像素坐标 (w/2,h/2) 不变，
     * 已存储的蒙版区域（图像像素坐标系）也就不会错位。
     * @param {{width:number,height:number,dpr:number}} [explicit]
     *        可选的显式尺寸（测试用）；缺省时从 canvas 的布局尺寸读取。
     */
    resize(explicit) {
      const rect = this._canvas.getBoundingClientRect();
      const cssWidth = Math.max(1, Math.round(explicit ? explicit.width : rect.width));
      const cssHeight = Math.max(1, Math.round(explicit ? explicit.height : rect.height));
      const dpr = Math.min(2, explicit && explicit.dpr ? explicit.dpr : (global.devicePixelRatio || 1));

      this._cssWidth = cssWidth;
      this._cssHeight = cssHeight;
      this._dpr = dpr;
      this._canvas.width = Math.round(cssWidth * dpr);
      this._canvas.height = Math.round(cssHeight * dpr);

      // 图像中心 (imageWidth/2, imageHeight/2) 对齐新容器中心 (cssWidth/2, cssHeight/2)
      this._tx = cssWidth / 2 - (this._imageWidth / 2) * this._scale;
      this._ty = cssHeight / 2 - (this._imageHeight / 2) * this._scale;
    }

    /** 图像像素坐标 → 屏幕 CSS 像素坐标（相对 canvas 左上角） */
    imageToScreen(x, y) {
      return {
        x: x * this._scale + this._tx,
        y: y * this._scale + this._ty
      };
    }

    /** 屏幕 CSS 像素坐标 → 图像像素坐标（浮点，可能落在图像外） */
    screenToImage(clientX, clientY) {
      const rect = this._canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      return {
        x: (sx - this._tx) / this._scale,
        y: (sy - this._ty) / this._scale
      };
    }

    /** 屏幕上的长度（CSS px）→ 图像像素长度 */
    screenToImageLength(cssPixels) {
      return cssPixels / this._scale;
    }

    /** 图像像素长度 → 屏幕 CSS 像素长度 */
    imageToScreenLength(imagePixels) {
      return imagePixels * this._scale;
    }

    /**
     * 以屏幕锚点 (anchorX, anchorY) 为不动点设置缩放。
     * 锚点坐标相对 canvas 左上角，单位为 CSS 像素。
     */
    zoomAt(anchorX, anchorY, newScale) {
      const s = clamp(newScale, MIN_ZOOM, MAX_ZOOM);
      const image = {
        x: (anchorX - this._tx) / this._scale,
        y: (anchorY - this._ty) / this._scale
      };
      this._scale = s;
      this._tx = anchorX - image.x * s;
      this._ty = anchorY - image.y * s;
    }

    /** 无锚点缩放，保持当前屏幕中心不动 */
    setZoom(newScale) {
      this.zoomAt(this._cssWidth / 2, this._cssHeight / 2, newScale);
    }

    /** 相对缩放（factor>1 放大），以屏幕中心为锚点 */
    zoomBy(factor) {
      this.zoomAt(this._cssWidth / 2, this._cssHeight / 2, this._scale * factor);
    }

    /** 平移（CSS 像素增量） */
    pan(deltaX, deltaY) {
      this._tx += deltaX;
      this._ty += deltaY;
    }

    /** 居中并让整张图完整显示（保留 FIT_MARGIN 边距），返回适配后的缩放比 */
    fit() {
      const sx = (this._cssWidth - FIT_MARGIN * 2) / this._imageWidth;
      const sy = (this._cssHeight - FIT_MARGIN * 2) / this._imageHeight;
      const s = clamp(Math.min(sx, sy), MIN_ZOOM, MAX_ZOOM);
      this._scale = s;
      this._tx = (this._cssWidth - this._imageWidth * s) / 2;
      this._ty = (this._cssHeight - this._imageHeight * s) / 2;
      return s;
    }

    /** 100% 显示（1 图像像素 = 1 CSS 像素），保持中心不动 */
    actualSize() {
      this.setZoom(1);
    }

    /** 把 backing store 的像素变换准备好：之后按 CSS 坐标绘制即可 */
    applyTransform(ctx) {
      ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    }
  }

  PhotoWeaver.Viewport = Viewport;
  PhotoWeaver.VIEWPORT_LIMITS = { MIN_ZOOM, MAX_ZOOM, FIT_MARGIN };
})(typeof window !== 'undefined' ? window : globalThis);
