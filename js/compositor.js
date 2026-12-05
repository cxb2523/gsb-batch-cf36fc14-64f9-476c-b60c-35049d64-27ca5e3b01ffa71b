/*
 * PhotoWeaver - 导出合成模块 (Compositor)
 *
 * 职责：
 *  - 按图像“原始像素尺寸”合成结果，绝不降采样：输出与输入同宽同高；
 *  - 未圈选像素逐字节保留原图；
 *  - 圈选像素用周边已知像素做简单的上下文填充：
 *    以蒙版边界为种子做广度优先扩散，每个待填充像素取 8 邻域中
 *    已知像素（原图未圈选像素或上一轮已填充像素）的均值；
 *  - 纯像素计算（ImageData + 蒙版 alpha 数组），可独立验证。
 */
(function (global) {
  'use strict';
  const PhotoWeaver = global.PhotoWeaver || (global.PhotoWeaver = {});

  // 8 邻域偏移（含对角线）
  const NEIGHBORS = [
    [-1, -1], [0, -1], [1, -1],
    [-1, 0],           [1, 0],
    [-1, 1],  [0, 1],  [1, 1]
  ];

  /**
   * 上下文填充。
   * @param {ImageData} sourceImageData 原图像素
   * @param {Uint8Array|number[]} mask  长度 w*h，1=圈选 0=保留
   * @returns {ImageData} 与输入同尺寸的新 ImageData
   */
  function inpaint(sourceImageData, mask) {
    const width = sourceImageData.width;
    const height = sourceImageData.height;
    const total = width * height;
    if (!mask || mask.length !== total) {
      throw new Error('inpaint: 蒙版长度 ' + (mask && mask.length) + ' 与像素数 ' + total + ' 不一致');
    }

    const src = sourceImageData.data;
    // 先整体复制，保证未圈选像素逐字节不变
    const out = new Uint8ClampedArray(src);

    // 状态：0=待填充的圈选像素，1=已入队，2=已知（未圈选或已填充）
    const state = new Uint8Array(total);
    const queue = [];
    let maskedCount = 0;

    for (let i = 0; i < total; i++) {
      if (mask[i]) {
        maskedCount++;
      } else {
        state[i] = 2;
      }
    }

    if (maskedCount === 0) {
      return new ImageData(out, width, height);
    }

    // 收集与已知像素 4 邻接的边界圈选像素作为扩散种子
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (!mask[idx]) continue;
        let touchesKnown = false;
        if (x > 0 && state[idx - 1] === 2) touchesKnown = true;
        else if (x + 1 < width && state[idx + 1] === 2) touchesKnown = true;
        else if (y > 0 && state[idx - width] === 2) touchesKnown = true;
        else if (y + 1 < height && state[idx + width] === 2) touchesKnown = true;
        if (touchesKnown) {
          state[idx] = 1;
          queue.push(idx);
        }
      }
    }

    let filled = 0;
    let head = 0;
    // 边界向内部扩散；若某像素出队时还没有已知邻居则重新排到队尾
    let requeued = 0;
    while (head < queue.length) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;

      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let k = 0; k < NEIGHBORS.length; k++) {
        const nx = x + NEIGHBORS[k][0];
        const ny = y + NEIGHBORS[k][1];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (state[nIdx] !== 2) continue;
        const p = nIdx * 4;
        r += src[p];
        g += src[p + 1];
        b += src[p + 2];
        a += src[p + 3];
        n++;
      }

      if (n === 0) {
        // 尚无已知邻居，回到队尾等待；总重排次数受限，避免死循环
        if (requeued < total * 2) {
          queue.push(idx);
          requeued++;
          continue;
        }
        // 理论上不会到达（全蒙版场景由下面的兜底处理）
        r = g = b = 128;
        a = 255;
        n = 1;
      }

      const p = idx * 4;
      out[p] = Math.round(r / n);
      out[p + 1] = Math.round(g / n);
      out[p + 2] = Math.round(b / n);
      out[p + 3] = Math.round(a / n);
      state[idx] = 2;
      filled++;

      // 把仍是未知的圈选邻居入队
      for (let k = 0; k < NEIGHBORS.length; k++) {
        const nx = x + NEIGHBORS[k][0];
        const ny = y + NEIGHBORS[k][1];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (mask[nIdx] && state[nIdx] === 0) {
          state[nIdx] = 1;
          queue.push(nIdx);
        }
      }
    }

    // 兜底：整图都被圈选（没有任何已知种子）时用中性灰填充
    if (filled < maskedCount) {
      for (let i = 0; i < total; i++) {
        if (mask[i] && state[i] !== 2) {
          const p = i * 4;
          out[p] = 128;
          out[p + 1] = 128;
          out[p + 2] = 128;
          out[p + 3] = src[p + 3];
        }
      }
    }

    return new ImageData(out, width, height);
  }

  /** 从蒙版 canvas 的 alpha 通道生成 0/1 数组 */
  function maskCanvasToAlpha(maskCanvas, width, height) {
    const ctx = maskCanvas.getContext('2d');
    const data = ctx.getImageData(0, 0, width, height).data;
    const mask = new Uint8Array(width * height);
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      mask[j] = data[i + 3] > 127 ? 1 : 0;
    }
    return mask;
  }

  /**
   * 按原图尺寸合成到新的离屏 canvas。
   * @param {HTMLCanvasElement|HTMLImageElement|ImageBitmap} source
   * @param {HTMLCanvasElement} maskCanvas 与 source 同尺寸的蒙版
   * @returns {{canvas: HTMLCanvasElement, width: number, height: number, imageData: ImageData}}
   */
  function composeToCanvas(source, maskCanvas) {
    const width = source.naturalWidth || source.width;
    const height = source.naturalHeight || source.height;
    if (maskCanvas.width !== width || maskCanvas.height !== height) {
      throw new Error('composeToCanvas: 蒙版尺寸 ' + maskCanvas.width + 'x' + maskCanvas.height +
        ' 与原图 ' + width + 'x' + height + ' 不一致');
    }

    const work = document.createElement('canvas');
    work.width = width;
    work.height = height;
    const wctx = work.getContext('2d');
    wctx.drawImage(source, 0, 0, width, height);
    const sourceImageData = wctx.getImageData(0, 0, width, height);
    const mask = maskCanvasToAlpha(maskCanvas, width, height);
    const result = inpaint(sourceImageData, mask);
    wctx.putImageData(result, 0, 0);

    return { canvas: work, width, height, imageData: result };
  }

  /** canvas → Blob 的 Promise 封装，供下载/测试使用 */
  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('toBlob 返回空结果'));
        }, type || 'image/png', quality);
      } catch (err) {
        reject(err);
      }
    });
  }

  PhotoWeaver.Compositor = {
    inpaint,
    maskCanvasToAlpha,
    composeToCanvas,
    canvasToBlob
  };
})(typeof window !== 'undefined' ? window : globalThis);
