/*
 * PhotoWeaver - 应用引导
 *
 * 页面加载完成后创建 Workspace，并把可脚本调用的入口挂到 window.photoWeaver：
 *
 *   photoWeaver.workspace          Workspace 实例
 *   photoWeaver.loadImageFile(f)   载入 File/Blob
 *   photoWeaver.loadImageUrl(u,n)  载入 URL
 *   photoWeaver.addCircleRegion(x,y,r)   以图像像素坐标追加圆形区域
 *   photoWeaver.addStrokeRegion(pts,r)   以图像像素坐标追加笔画区域
 *   photoWeaver.undoLastRegion()   撤销最后一个区域
 *   photoWeaver.deleteRegion(id)   删除指定区域
 *   photoWeaver.clearRegions()     清空全部区域
 *   photoWeaver.exportImage(opts)  按原分辨率合成并下载（{download:false} 可只取结果）
 *   photoWeaver.setBrushDiameter(cssPx) / setZoom(z) / zoomAt / fit()
 *   photoWeaver.MaskStore / Viewport / Compositor  三个独立模块的构造入口
 */
(function (global) {
  'use strict';
  const PhotoWeaver = global.PhotoWeaver || (global.PhotoWeaver = {});

  function boot() {
    if (PhotoWeaver.workspace) return PhotoWeaver.workspace;
    const root = document.getElementById('pw-app');
    if (!root) {
      // 脚本在 DOM 构建完成前执行时，等 DOMContentLoaded 再启动；
      // 捕获阶段注册保证先于页面内其他 DOMContentLoaded 监听完成引导
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true, capture: true });
      }
      return null;
    }
    const workspace = new PhotoWeaver.Workspace(root);
    PhotoWeaver.workspace = workspace;

    // 便捷脚本入口
    PhotoWeaver.loadImageFile = (f) => workspace.loadImageFile(f);
    PhotoWeaver.loadImageUrl = (u, n) => workspace.loadImageUrl(u, n);
    PhotoWeaver.addCircleRegion = (x, y, r) => workspace.addCircleRegion(x, y, r);
    PhotoWeaver.addStrokeRegion = (pts, r) => workspace.addStrokeRegion(pts, r);
    PhotoWeaver.undoLastRegion = () => workspace.undoLastRegion();
    PhotoWeaver.deleteRegion = (id) => workspace.deleteRegion(id);
    PhotoWeaver.clearRegions = () => workspace.clearRegions();
    PhotoWeaver.exportImage = (opts) => workspace.exportImage(opts);
    PhotoWeaver.setBrushDiameter = (v) => workspace.setBrushDiameter(v);
    PhotoWeaver.setZoom = (z) => workspace.viewport && workspace.viewport.setZoom(z);
    PhotoWeaver.zoomAt = (x, y, z) => workspace.viewport && workspace.viewport.zoomAt(x, y, z);
    PhotoWeaver.fit = () => workspace.viewport && workspace.viewport.fit();
    PhotoWeaver.screenToImage = (x, y) => workspace.viewport.screenToImage(x, y);
    PhotoWeaver.imageToScreen = (x, y) => workspace.viewport.imageToScreen(x, y);

    // 便于自动化/测试感知启动完成
    global.document.dispatchEvent(new CustomEvent('photoweaver:ready', { detail: { workspace } }));
    return workspace;
  }

  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', boot, { once: true, capture: true });
  } else {
    boot();
  }

  global.photoWeaver = PhotoWeaver;
})(typeof window !== 'undefined' ? window : globalThis);
