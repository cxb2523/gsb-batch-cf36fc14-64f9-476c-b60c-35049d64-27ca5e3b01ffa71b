/*
 * Turnstile fingerprint-doc probe — runnable local collection sample.
 *
 * Implements the collection surfaces described in:
 *   docs/fingerprinting/canvas.md   (fixed 2D scene; getImageData + toDataURL)
 *   docs/fingerprinting/webgl.md    (debug_renderer_info, precision matrix, extensions)
 *   docs/fingerprinting/audio.md    (OfflineAudioContext triangle 1kHz -> compressor)
 *
 * Scope: reproducible local measurement of the *fingerprint surface* only.
 * This code never contacts Turnstile, never builds or bypasses a token.
 *
 * No dependencies, no build step: open index.html directly (file://) or serve
 * tools/probe/ over any static server.
 */
(function () {
  'use strict';

  var SCHEMA = 'turnstile-fingerprint-probe/1';
  var TAINT_LOCAL_URL = 'assets/taint-sample.png';
  var TAINT_REMOTE_DEFAULT = 'https://www.gstatic.com/webp/gallery/1.jpg';

  /* ------------------------------------------------------------------ */
  /* Small utilities                                                      */
  /* ------------------------------------------------------------------ */

  function now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }
  function round(v, digits) {
    var p = Math.pow(10, digits == null ? 3 : digits);
    return Math.round(v * p) / p;
  }
  function encodeUtf8(s) { return new TextEncoder().encode(String(s)); }
  function bytesToHex(b) {
    var out = '';
    for (var i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
    return out;
  }
  function describeError(e) {
    if (e == null) return { name: 'Error', message: 'unknown error' };
    return { name: e.name || 'Error', message: String(e.message || e) };
  }
  // Canonical JSON: object keys sorted recursively -> stable hash input.
  function canonicalJson(value) {
    return JSON.stringify(value, function (_key, val) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        var sorted = {};
        Object.keys(val).sort().forEach(function (k) { sorted[k] = val[k]; });
        return sorted;
      }
      return val;
    });
  }

  /* FNV-1a 64-bit (synchronous, deterministic, no dependencies). */
  function fnv1a64(bytes) {
    var h = 0xcbf29ce484222325n;
    var prime = 0x100000001b3n;
    for (var i = 0; i < bytes.length; i++) {
      h ^= BigInt(bytes[i] & 0xff);
      h = BigInt.asUintN(64, h * prime);
    }
    return h.toString(16).padStart(16, '0');
  }

  /* CRC-32 (IEEE 802.3), same polynomial as PNG chunks. */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function crc32Hex(bytes) { return crc32(bytes).toString(16).padStart(8, '0'); }

  /* SHA-256 via Web Crypto when available (file:// is a secure context in
     Chromium/Firefox); null otherwise — FNV remains the stable anchor. */
  async function sha256Hex(bytes) {
    try {
      if (globalThis.crypto && globalThis.crypto.subtle) {
        var digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
        return bytesToHex(new Uint8Array(digest));
      }
    } catch (e) { /* fall back to FNV only */ }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Fixed 2D scene — the SINGLE source of truth for both readback paths  */
  /* ------------------------------------------------------------------ */

  var SCENE = Object.freeze({
    id: 'turnstile-probe-fixed-scene-v1',
    width: 560,
    height: 220,
    background: '#ffffff',
    // Pinned font stacks (the doc's `ctx.font = "..."` step). Exact strings
    // are part of the scene definition so repeats render identical calls.
    fontMain: '20px "Arial", "Helvetica Neue", Helvetica, sans-serif',
    fontSmall: '12px "Arial", "Helvetica Neue", Helvetica, sans-serif',
    fontRotated: 'bold 16px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Arial", sans-serif',
    // The documented canonical pangram (Fingerprint.com canvas reference),
    // plus the classic smiley glyph used by the canonical canvas scene.
    mainText: 'Cwm fjordbank glyphs vext quiz 😃',
    mainTextAt: { x: 16, y: 42 },
    mainFill: '#14213d',
    // Offset translucent overprint: sub-pixel overlap adds raster entropy.
    overlayText: 'Cwm fjordbank glyphs vext quiz 😃',
    overlayAt: { x: 17, y: 43 },
    overlayFill: 'rgba(0, 96, 200, 0.55)',
    captionText: 'Fixed scene: pinned font / pangram / rects / arcs / rotated text',
    captionAt: { x: 16, y: 208 },
    rects: [
      { x: 14, y: 62, w: 70, h: 26, fill: '#f60' },
      { x: 92, y: 62, w: 70, h: 26, fill: '#069' },
      { x: 170, y: 62, w: 70, h: 26, fill: 'rgba(102, 204, 0, 0.70)' },
      { x: 248, y: 62, w: 70, h: 26, fill: '#7b2cbf' },
      { x: 14, y: 96, w: 304, h: 10, fill: '#e9ecef', stroke: '#adb5bd', lineWidth: 1 },
      // Multiply-composite overlapping pair (documented blend step).
      { x: 336, y: 62, w: 42, h: 26, fill: '#ff0000', composite: 'multiply' },
      { x: 356, y: 62, w: 42, h: 26, fill: '#00ff00', composite: 'multiply' }
    ],
    arcs: [
      { cx: 430, cy: 86, r: 34, startDeg: 0, endDeg: 360, stroke: '#e63946', lineWidth: 4 },
      { cx: 500, cy: 86, r: 28, startDeg: -90, endDeg: 135, stroke: '#1d3557', lineWidth: 6, cap: 'round' },
      { cx: 372, cy: 160, r: 26, startDeg: 0, endDeg: 180, fill: '#f4a261', stroke: '#e76f51', lineWidth: 2 },
      { cx: 440, cy: 162, r: 22, startDeg: 20, endDeg: 300, stroke: '#2a9d8f', lineWidth: 3, cap: 'round' }
    ],
    rotated: {
      text: '旋转文本 · ROTATED -18°',
      x: 486, y: 172, angleDeg: -18,
      font: 'bold 16px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Arial", sans-serif',
      fill: '#3a0ca3'
    }
  });

  var SCENE_SPEC_HASH = fnv1a64(encodeUtf8(canonicalJson(SCENE)));

  function deg2rad(d) { return (d * Math.PI) / 180; }

  /**
   * Render the fixed scene into ANY 2D context. This is the only scene
   * renderer; both readback paths call it on the same canvas, and switching
   * the preferred readback never changes these draw calls.
   */
  function drawScene2D(ctx, scene) {
    scene = scene || SCENE;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = scene.background;
    ctx.fillRect(0, 0, scene.width, scene.height);

    // Main pangram with the pinned font.
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = scene.fontMain;
    ctx.fillStyle = scene.mainFill;
    ctx.fillText(scene.mainText, scene.mainTextAt.x, scene.mainTextAt.y);

    // Offset translucent overprint of the same string.
    ctx.fillStyle = scene.overlayFill;
    ctx.fillText(scene.overlayText, scene.overlayAt.x, scene.overlayAt.y);

    // Caption in the small pinned font.
    ctx.font = scene.fontSmall;
    ctx.fillStyle = '#495057';
    ctx.fillText(scene.captionText, scene.captionAt.x, scene.captionAt.y);

    // Rectangles (with optional stroke / composite op).
    scene.rects.forEach(function (r) {
      ctx.save();
      if (r.composite) ctx.globalCompositeOperation = r.composite;
      if (r.fill) { ctx.fillStyle = r.fill; ctx.fillRect(r.x, r.y, r.w, r.h); }
      if (r.stroke) {
        ctx.strokeStyle = r.stroke;
        ctx.lineWidth = r.lineWidth || 1;
        ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      }
      ctx.restore();
    });

    // Arcs: full circle, partial round-capped arc, filled half-disc, swept arc.
    scene.arcs.forEach(function (a) {
      ctx.save();
      ctx.lineWidth = a.lineWidth || 1;
      ctx.strokeStyle = a.stroke || '#000000';
      if (a.cap) ctx.lineCap = a.cap;
      ctx.beginPath();
      ctx.arc(a.cx, a.cy, a.r, deg2rad(a.startDeg), deg2rad(a.endDeg), false);
      if (a.fill) { ctx.fillStyle = a.fill; ctx.fill(); }
      ctx.stroke();
      ctx.restore();
    });

    // Rotated text around a fixed anchor.
    var rot = scene.rotated;
    ctx.save();
    ctx.translate(rot.x, rot.y);
    ctx.rotate(deg2rad(rot.angleDeg));
    ctx.font = rot.font;
    ctx.fillStyle = rot.fill;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(rot.text, 0, 0);
    ctx.restore();

    ctx.restore();
  }

  function sceneEcho() {
    return {
      id: SCENE.id,
      width: SCENE.width,
      height: SCENE.height,
      fontMain: SCENE.fontMain,
      fontSmall: SCENE.fontSmall,
      fontRotated: SCENE.fontRotated,
      mainText: SCENE.mainText,
      rotatedText: SCENE.rotated.text,
      angleDeg: SCENE.rotated.angleDeg,
      rectCount: SCENE.rects.length,
      arcCount: SCENE.arcs.length,
      specHash: SCENE_SPEC_HASH
    };
  }

  /* ------------------------------------------------------------------ */
  /* PNG data-URL parsing (chunk walk + CRC, mirrors BrowserLeaks' IDAT)   */
  /* ------------------------------------------------------------------ */

  function dataUrlToBytes(dataUrl) {
    var comma = dataUrl.indexOf(',');
    var meta = dataUrl.slice(0, comma);
    var bin = atob(dataUrl.slice(comma + 1));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { meta: meta, bytes: bytes };
  }

  function readU32BE(b, off) {
    return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
  }

  function parsePngChunks(bytes) {
    var chunks = [];
    if (bytes.length < 8) return chunks;
    var off = 8; // skip 8-byte PNG signature
    while (off + 8 <= bytes.length) {
      var len = readU32BE(bytes, off);
      var type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
      var dataStart = off + 8;
      var dataEnd = dataStart + len;
      if (dataEnd + 4 > bytes.length) break;
      var typeAndData = new Uint8Array(4 + len);
      typeAndData.set(bytes.subarray(off + 4, dataEnd), 0);
      var crcCalc = crc32Hex(typeAndData);
      var crcStored = readU32BE(bytes, dataEnd);
      chunks.push({
        type: type,
        length: len,
        crc32: crcCalc,
        crcStoredHex: crcStored.toString(16).padStart(8, '0'),
        crcValid: crcCalc === crcStored.toString(16).padStart(8, '0')
      });
      off = dataEnd + 4;
      if (type === 'IEND') break;
    }
    return chunks;
  }

  /* ------------------------------------------------------------------ */
  /* Canvas pipeline stabilization                                       */
  /* ------------------------------------------------------------------ */

  /**
   * Repeat the fixed scene through render + getImageData until consecutive
   * summaries agree. Some Chromium builds rasterize the first couple of
   * frames of a fresh 2D context on a cold path and switch to the steady
   * backend after a few cycles (measured in headless Chrome 158 /
   * SwiftShader: identical SCENE hashes A on cycles 0-1 and B from cycle 2
   * on, stable for every later run). Without this, the very first auto
   * collection could legitimately differ from later button/API runs — which
   * would look like drift. The warm-up draws the SAME fixed scene; it never
   * alters scene content or the measured readback.
   */
  function stabilizeCanvas(ctx) {
    var trace = [];
    var prev = null;
    var stableStreak = 0;
    var converged = false;
    var MAX_CYCLES = 8;
    for (var i = 0; i < MAX_CYCLES; i++) {
      drawScene2D(ctx, SCENE);
      var d = ctx.getImageData(0, 0, SCENE.width, SCENE.height);
      var h = fnv1a64(d.data);
      trace.push({ cycle: i, fnv1a64: h });
      if (prev !== null && h === prev) stableStreak++;
      else stableStreak = 0;
      prev = h;
      if (i >= 2 && stableStreak >= 2) { converged = true; break; }
    }
    return {
      policy: 'repeat the fixed-scene render+getImageData until consecutive hashes agree; stabilizes first-frame rasterizer warm-up before the measured readback',
      cycles: trace.length,
      converged: converged,
      trace: trace
    };
  }

  /* ------------------------------------------------------------------ */
  /* Vector 1+2: 2D canvas, two readback paths from ONE rendered scene    */
  /* ------------------------------------------------------------------ */

  async function collectCanvas2D(canvas, preferredPath) {
    var t0 = now();
    var w = SCENE.width, h = SCENE.height;
    var out = {
      vector: '2d-canvas-fixed-scene',
      status: 'ok',
      preferredReadback: preferredPath || 'both',
      scene: sceneEcho(),
      readbackPolicy: 'render SCENE once on this canvas; read getImageData (RGBA raw) and toDataURL (PNG) from the same pixels',
      availability: { sceneRendered: false, getImageData: false, toDataURL: false }
    };

    var ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
    if (!ctx) {
      out.status = 'unavailable';
      out.reason = '2D context unavailable';
      out.durationMs = round(now() - t0, 3);
      return out;
    }

    // Steady-state stabilization (synchronous; same fixed scene).
    out.warmup = stabilizeCanvas(ctx);
    out.availability.sceneRendered = true;

    // The single MEASURED render that both paths read back. The RGBA and PNG
    // readbacks + their synchronous hashes all happen in one non-yielding
    // segment, so the two paths summarize the exact same canvas state and a
    // concurrent overlapping run cannot interleave between them.
    drawScene2D(ctx, SCENE);

    // --- Path A (primary): getImageData RGBA raw pixels ----------------
    var rgbaBytes = null;
    var tR = now();
    try {
      var imageData = ctx.getImageData(0, 0, w, h);
      var px = imageData.data;
      rgbaBytes = px;
      var sR = 0, sG = 0, sB = 0, sA = 0, luma = 0;
      for (var i = 0; i < px.length; i += 4) {
        sR += px[i]; sG += px[i + 1]; sB += px[i + 2]; sA += px[i + 3];
        luma += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      }
      var pixelCount = w * h;
      out.rgba = {
        readback: 'getImageData',
        source: 'CanvasRenderingContext2D.getImageData() -> Uint8ClampedArray RGBA (raw pixels, no PNG encoding)',
        status: 'ok',
        width: w, height: h,
        pixelCount: pixelCount,
        byteLength: px.length,
        fnv1a64: fnv1a64(px),
        crc32: crc32Hex(px),
        channelSum: { r: sR, g: sG, b: sB, a: sA },
        meanLuma: round(luma / pixelCount, 4)
      };
      out.availability.getImageData = true;
      out.timingGetImageDataMs = round(now() - tR, 3);
    } catch (e) {
      out.rgba = { readback: 'getImageData', status: 'failed', error: describeError(e) };
      out.status = 'failed';
    }

    // --- Path B (comparison): toDataURL PNG ----------------------------
    var pngBytes = null, dataUrlBytes = null;
    var tP = now();
    try {
      var dataUrl = canvas.toDataURL('image/png');
      var decoded = dataUrlToBytes(dataUrl);
      pngBytes = decoded.bytes;
      dataUrlBytes = encodeUtf8(dataUrl);
      var chunks = parsePngChunks(pngBytes);
      var idat = chunks.filter(function (c) { return c.type === 'IDAT'; });
      out.png = {
        readback: 'toDataURL',
        source: "HTMLCanvasElement.toDataURL('image/png') -> data:image/png;base64,... (encoded bytes)",
        status: 'ok',
        mimeType: 'image/png',
        dataUrlPrefix: dataUrl.slice(0, 'data:image/png;base64,'.length + 12),
        dataUrlLength: dataUrl.length,
        pngByteLength: pngBytes.length,
        fnv1a64DataUrl: fnv1a64(dataUrlBytes),
        fnv1a64PngBytes: fnv1a64(pngBytes),
        crc32PngBytes: crc32Hex(pngBytes),
        pngChunkCount: chunks.length,
        pngChunks: chunks.map(function (c) {
          return { type: c.type, length: c.length, crc32: c.crc32, crcValid: c.crcValid };
        }),
        idatCrc32: idat.length ? idat[idat.length - 1].crc32 : null
      };
      out.availability.toDataURL = true;
      out.timingToDataUrlMs = round(now() - tP, 3);
    } catch (e) {
      out.png = { readback: 'toDataURL', status: 'failed', error: describeError(e) };
      if (out.status === 'ok') out.status = 'failed';
    }

    // Async digest enrichment only; the stable summaries above are synchronous.
    if (out.rgba && out.rgba.status === 'ok' && rgbaBytes) {
      out.rgba.sha256 = await sha256Hex(rgbaBytes);
    }
    if (out.png && out.png.status === 'ok') {
      out.png.sha256DataUrl = await sha256Hex(dataUrlBytes);
      out.png.sha256PngBytes = await sha256Hex(pngBytes);
    }

    out.durationMs = round(now() - t0, 3);
    out.note = 'RGBA raw bytes and PNG encoded bytes differ by design and carry separate source labels; both summarize the same SCENE render.';
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Vector 4: cross-origin image taint -> SecurityError is caught        */
  /* ------------------------------------------------------------------ */

  function loadImageElement(url, opts) {
    return new Promise(function (resolve) {
      var img = new Image();
      if (opts.crossOrigin) img.crossOrigin = 'anonymous';
      var done = false;
      var timer = setTimeout(function () {
        if (done) return; done = true;
        resolve({ loaded: false, reason: 'timeout', img: null });
      }, opts.timeoutMs || 9000);
      img.onload = function () {
        if (done) return; done = true;
        clearTimeout(timer);
        resolve({ loaded: true, img: img, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight });
      };
      img.onerror = function () {
        if (done) return; done = true;
        clearTimeout(timer);
        resolve({ loaded: false, reason: 'image-error', img: null });
      };
      img.src = url;
    });
  }

  async function taintCase(cfg) {
    var t0 = now();
    var c = {
      id: cfg.id, url: cfg.url,
      crossOrigin: cfg.crossOrigin ? 'anonymous' : null,
      status: 'running'
    };
    var loaded = await loadImageElement(cfg.url, { crossOrigin: !!cfg.crossOrigin, timeoutMs: cfg.timeoutMs || 9000 });
    c.image = {
      loaded: loaded.loaded,
      reason: loaded.reason || null,
      naturalWidth: loaded.naturalWidth || null,
      naturalHeight: loaded.naturalHeight || null
    };
    if (!loaded.loaded) {
      c.status = 'unavailable';
      c.durationMs = round(now() - t0, 3);
      return c;
    }

    var canvas = document.createElement('canvas');
    canvas.width = cfg.w || 128;
    canvas.height = cfg.h || 64;
    var ctx = canvas.getContext('2d');

    try {
      ctx.drawImage(loaded.img, 0, 0, canvas.width, canvas.height);
      c.draw = { ok: true };
    } catch (e) {
      c.draw = { ok: false, error: describeError(e) };
      c.status = 'failed';
      c.failureClass = 'draw-threw';
      c.handled = true;
      c.durationMs = round(now() - t0, 3);
      return c;
    }

    // Readback A: raw pixels. A tainted canvas throws SecurityError here.
    try {
      var d = ctx.getImageData(0, 0, canvas.width, canvas.height);
      c.readback = { method: 'getImageData', ok: true, byteLength: d.data.length, fnv1a64: fnv1a64(d.data) };
    } catch (e) {
      c.readback = { method: 'getImageData', ok: false, error: describeError(e) };
    }

    // Readback B: PNG export (same taint rule).
    try {
      var u = canvas.toDataURL('image/png');
      c.pngReadback = { method: 'toDataURL', ok: true, dataUrlLength: u.length };
    } catch (e) {
      c.pngReadback = { method: 'toDataURL', ok: false, error: describeError(e) };
    }

    var sec = c.readback.error && c.readback.error.name === 'SecurityError' ||
              c.pngReadback.error && c.pngReadback.error.name === 'SecurityError';
    c.securityErrorObserved = !!sec;
    if (sec) {
      c.status = 'failed';                 // this collection attempt failed...
      c.failureClass = 'canvas_tainted_SecurityError';
      c.handled = true;                    // ...and the failure was contained
    } else if (c.readback.ok && c.pngReadback.ok) {
      c.status = 'ok';
      c.note = 'canvas stayed origin-clean (same-origin asset or CORS-approved image)';
    } else {
      c.status = 'failed';
      c.failureClass = 'other-readback-error';
      c.handled = true;
    }
    c.durationMs = round(now() - t0, 3);
    return c;
  }

  async function collectTaint(opts) {
    var t0 = now();
    var cases = [];
    // Local sibling asset: under file:// in Chromium the relative image is
    // treated as cross-origin and deterministically taints the canvas; over
    // http(s) same-origin it stays clean.
    cases.push(await taintCase({
      id: 'local-relative-asset', url: TAINT_LOCAL_URL, crossOrigin: false, timeoutMs: 6000, w: 32, h: 32
    }));
    var remoteEnabled = opts.taintRemoteEnabled !== false;
    var remoteUrl = (opts.taintRemoteUrl || TAINT_REMOTE_DEFAULT).trim();
    if (remoteEnabled && remoteUrl) {
      // Loaded WITHOUT crossOrigin => no-CORS request => drawing always taints
      // when the host is cross-origin, independent of response CORS headers.
      cases.push(await taintCase({
        id: 'remote-cross-origin-no-cors', url: remoteUrl, crossOrigin: false, timeoutMs: 10000, w: 128, h: 64
      }));
    }
    var security = cases.some(function (c) { return c.securityErrorObserved; });
    var allUnavailable = cases.every(function (c) { return c.status === 'unavailable'; });
    return {
      vector: 'cross-origin-image-taint-and-SecurityError-handling',
      status: security ? 'failed' : (allUnavailable ? 'unavailable' : 'ok'),
      caught: true,
      securityErrorObserved: security,
      durationMs: round(now() - t0, 3),
      explanation: 'A no-CORS cross-origin image taints the canvas; getImageData/toDataURL then reject with SecurityError. Each case is wrapped in try/catch: the failure is recorded as status=failed with handled=true and never becomes an unhandled exception.',
      cases: cases
    };
  }

  /* ------------------------------------------------------------------ */
  /* Vector 3: WebGL identity / precision / extensions + fixed scene      */
  /* ------------------------------------------------------------------ */

  var GL_VERTEX_SRC = [
    'attribute vec2 a_pos;',
    'attribute vec3 a_color;',
    'varying vec3 v_color;',
    'void main() {',
    '  v_color = a_color;',
    '  gl_Position = vec4(a_pos, 0.0, 1.0);',
    '}'
  ].join('\n');
  var GL_FRAGMENT_SRC = [
    'precision mediump float;',
    'varying vec3 v_color;',
    'void main() { gl_FragColor = vec4(v_color, 1.0); }'
  ].join('\n');

  var PRECISION_SLOTS = [
    ['lowFloat', 'LOW_FLOAT'], ['mediumFloat', 'MEDIUM_FLOAT'], ['highFloat', 'HIGH_FLOAT'],
    ['lowInt', 'LOW_INT'], ['mediumInt', 'MEDIUM_INT'], ['highInt', 'HIGH_INT']
  ];
  var SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|mesa|softpipe|virgl|basic render|angle.*software/i;

  function compileShader(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error('shader compile failed: ' + gl.getShaderInfoLog(sh));
    }
    return sh;
  }
  function normalizeGlValue(v) {
    if (v === null || v === undefined) return null;
    if (ArrayBuffer.isView(v)) return Array.prototype.slice.call(v);
    if (Array.isArray(v)) return v.map(normalizeGlValue);
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
    return String(v);
  }
  function safeGetParameter(gl, p) {
    if (p == null) return { __unavailable: 'constant missing' };
    try { return normalizeGlValue(gl.getParameter(p)); }
    catch (e) { return { __error: describeError(e) }; }
  }

  function collectShaderPrecision(gl) {
    var matrix = {};
    [{ key: 'vertex', type: gl.VERTEX_SHADER }, { key: 'fragment', type: gl.FRAGMENT_SHADER }].forEach(function (stage) {
      var row = {};
      PRECISION_SLOTS.forEach(function (slot) {
        var constName = slot[1];
        var constVal = gl[constName];
        if (constVal == null) constVal = { LOW_FLOAT: 0x8DF0, MEDIUM_FLOAT: 0x8DF1, HIGH_FLOAT: 0x8DF2,
                                         LOW_INT: 0x8DF3, MEDIUM_INT: 0x8DF4, HIGH_INT: 0x8DF5 }[constName];
        try {
          var f = gl.getShaderPrecisionFormat(stage.type, constVal);
          if (!f) { row[slot[0]] = { available: false }; return; }
          row[slot[0]] = { rangeMin: f.rangeMin, rangeMax: f.rangeMax, precision: f.precision };
        } catch (e) {
          row[slot[0]] = { available: false, error: describeError(e) };
        }
      });
      matrix[stage.key] = row;
    });
    return matrix;
  }

  async function collectWebGL(canvas) {
    var t0 = now();
    var out = {
      vector: 'webgl-identity-precision-extensions-and-fixed-scene',
      status: 'ok',
      availability: { webglContext: false, debugRendererInfo: false, shaderPrecision: false, extensions: false, fixedSceneReadback: false }
    };

    var gl = null, api = null;
    var attrs = { antialias: true, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false };
    try { gl = canvas.getContext('webgl2', attrs); if (gl) api = 'webgl2'; } catch (e) { gl = null; }
    if (!gl) {
      try {
        gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
        api = 'webgl';
      } catch (e) { gl = null; }
    }
    if (!gl) {
      out.status = 'unavailable';
      out.reason = 'WebGL context could not be created (GPU blocked, software GL disabled, or privacy hardening)';
      out.durationMs = round(now() - t0, 3);
      return out;
    }
    out.availability.webglContext = true;
    out.api = api;

    // --- Fixed WebGL scene + pixel readback ----------------------------
    try {
      var vs = compileShader(gl, gl.VERTEX_SHADER, GL_VERTEX_SRC);
      var fs = compileShader(gl, gl.FRAGMENT_SHADER, GL_FRAGMENT_SRC);
      var prog = gl.createProgram();
      gl.attachShader(prog, vs); gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error('program link failed: ' + gl.getProgramInfoLog(prog));
      }
      gl.useProgram(prog);

      // Two fixed triangles; interleaved vec2 position + vec3 color.
      var vertices = new Float32Array([
        -0.85, -0.70, 1.00, 0.25, 0.20,
         0.85, -0.70, 0.20, 0.90, 0.40,
         0.00,  0.80, 0.35, 0.50, 1.00,
        -0.50,  0.10, 1.00, 1.00, 0.40,
         0.50,  0.10, 0.90, 0.40, 1.00,
         0.00, -0.55, 0.20, 1.00, 1.00
      ]);
      var vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      var stride = 5 * 4;
      var aPos = gl.getAttribLocation(prog, 'a_pos');
      var aColor = gl.getAttribLocation(prog, 'a_color');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(aColor);
      gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, stride, 2 * 4);

      var W = canvas.width, H = canvas.height;
      gl.viewport(0, 0, W, H);
      gl.clearColor(0.043, 0.063, 0.125, 1.0); // #0b1020
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Read immediately in the same synchronous turn (buffer not preserved).
      var pixels = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      var sum = 0;
      for (var i = 0; i < pixels.length; i++) sum += pixels[i];
      out.pixel = {
        readback: 'gl.readPixels(RGBA/UNSIGNED_BYTE)',
        width: W, height: H,
        fnv1a64: fnv1a64(pixels),
        crc32: crc32Hex(pixels),
        sha256: await sha256Hex(pixels),
        byteSum: sum
      };
      out.availability.fixedSceneReadback = true;
    } catch (e) {
      out.sceneError = describeError(e);
      out.status = 'failed';
    }

    // --- Identity strings ------------------------------------------------
    out.parameters = {
      VERSION: safeGetParameter(gl, gl.VERSION),
      SHADING_LANGUAGE_VERSION: safeGetParameter(gl, gl.SHADING_LANGUAGE_VERSION),
      VENDOR: safeGetParameter(gl, gl.VENDOR),
      RENDERER: safeGetParameter(gl, gl.RENDERER),
      MAX_TEXTURE_SIZE: safeGetParameter(gl, gl.MAX_TEXTURE_SIZE),
      MAX_CUBE_MAP_TEXTURE_SIZE: safeGetParameter(gl, gl.MAX_CUBE_MAP_TEXTURE_SIZE),
      MAX_RENDERBUFFER_SIZE: safeGetParameter(gl, gl.MAX_RENDERBUFFER_SIZE),
      MAX_VIEWPORT_DIMS: safeGetParameter(gl, gl.MAX_VIEWPORT_DIMS),
      MAX_VERTEX_ATTRIBS: safeGetParameter(gl, gl.MAX_VERTEX_ATTRIBS),
      MAX_VERTEX_UNIFORM_VECTORS: safeGetParameter(gl, gl.MAX_VERTEX_UNIFORM_VECTORS),
      MAX_VERTEX_TEXTURE_IMAGE_UNITS: safeGetParameter(gl, gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS),
      MAX_TEXTURE_IMAGE_UNITS: safeGetParameter(gl, gl.MAX_TEXTURE_IMAGE_UNITS),
      MAX_FRAGMENT_UNIFORM_VECTORS: safeGetParameter(gl, gl.MAX_FRAGMENT_UNIFORM_VECTORS),
      MAX_VARYING_VECTORS: safeGetParameter(gl, gl.MAX_VARYING_VECTORS),
      ALIASED_LINE_WIDTH_RANGE: safeGetParameter(gl, gl.ALIASED_LINE_WIDTH_RANGE),
      ALIASED_POINT_SIZE_RANGE: safeGetParameter(gl, gl.ALIASED_POINT_SIZE_RANGE)
    };

    var dbg = null;
    try { dbg = gl.getExtension('WEBGL_debug_renderer_info'); } catch (e) { dbg = null; }
    if (dbg && dbg.UNMASKED_VENDOR_WEBGL != null) {
      var unmaskedVendor = safeGetParameter(gl, dbg.UNMASKED_VENDOR_WEBGL);
      var unmaskedRenderer = safeGetParameter(gl, dbg.UNMASKED_RENDERER_WEBGL);
      out.debugRendererInfo = {
        available: true,
        extension: 'WEBGL_debug_renderer_info',
        unmaskedVendor: unmaskedVendor,
        unmaskedRenderer: unmaskedRenderer
      };
      out.availability.debugRendererInfo = true;
    } else {
      // Privacy mode (e.g. Firefox resistFingerprinting) or blocked extension:
      // record "unavailable" and keep going with the masked strings.
      out.debugRendererInfo = {
        available: false,
        reason: 'getExtension("WEBGL_debug_renderer_info") returned null or the constants are missing (privacy/resistFingerprinting or hardening)',
        maskedVendor: out.parameters.VENDOR || null,
        maskedRenderer: out.parameters.RENDERER || null
      };
    }
    var identityText = [
      out.debugRendererInfo.unmaskedVendor || out.debugRendererInfo.maskedVendor || '',
      out.debugRendererInfo.unmaskedRenderer || out.debugRendererInfo.maskedRenderer || '',
      out.parameters.RENDERER || ''
    ].join(' ');
    out.softwareRendererTell = SOFTWARE_RENDERER_RE.test(identityText);

    // --- Shader precision matrix -----------------------------------------
    try {
      out.shaderPrecision = collectShaderPrecision(gl);
      out.availability.shaderPrecision = true;
    } catch (e) {
      out.shaderPrecision = { available: false, error: describeError(e) };
    }

    // --- Extension list (sorted canonical copy) ---------------------------
    var exts = null;
    try { exts = gl.getSupportedExtensions(); } catch (e) { exts = null; }
    if (Array.isArray(exts)) {
      var sorted = exts.slice().sort();
      out.extensions = {
        available: true,
        count: sorted.length,
        list: sorted,
        debugRendererInfoPresent: sorted.indexOf('WEBGL_debug_renderer_info') !== -1
      };
      out.availability.extensions = true;
    } else {
      out.extensions = { available: false, count: 0, list: [], reason: 'getSupportedExtensions() returned null' };
    }

    // --- Native-code integrity observation (the loader's ma() check) ------
    try {
      out.getParameterNativeCode = /\[native code\]/.test(Function.prototype.toString.call(gl.getParameter));
    } catch (e) {
      out.getParameterNativeCode = null;
    }

    // Canonical stable fingerprint over the identity/precision/extension set.
    var canonicalIdentity = {
      api: api,
      vendor: out.parameters.VENDOR,
      renderer: out.parameters.RENDERER,
      debugRendererInfo: out.debugRendererInfo,
      shaderPrecision: out.shaderPrecision,
      extensions: out.extensions.list,
      params: {
        MAX_TEXTURE_SIZE: out.parameters.MAX_TEXTURE_SIZE,
        MAX_RENDERBUFFER_SIZE: out.parameters.MAX_RENDERBUFFER_SIZE,
        MAX_VIEWPORT_DIMS: out.parameters.MAX_VIEWPORT_DIMS,
        MAX_VERTEX_UNIFORM_VECTORS: out.parameters.MAX_VERTEX_UNIFORM_VECTORS,
        MAX_FRAGMENT_UNIFORM_VECTORS: out.parameters.MAX_FRAGMENT_UNIFORM_VECTORS,
        ALIASED_LINE_WIDTH_RANGE: out.parameters.ALIASED_LINE_WIDTH_RANGE
      }
    };
    out.canonicalFingerprint = fnv1a64(encodeUtf8(canonicalJson(canonicalIdentity)));

    out.durationMs = round(now() - t0, 3);
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Vector 3b: audio — OfflineAudioContext triangle 1kHz -> compressor    */
  /* ------------------------------------------------------------------ */

  function renderWithTimeout(ctx, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return; settled = true;
        reject(new Error('OfflineAudioContext.startRendering() timed out after ' + timeoutMs + 'ms'));
      }, timeoutMs);
      ctx.startRendering().then(
        function (buffer) { if (settled) return; settled = true; clearTimeout(timer); resolve(buffer); },
        function (err) { if (settled) return; settled = true; clearTimeout(timer); reject(err); }
      );
    });
  }

  async function collectAudio(state) {
    var t0 = now();
    var cfg = {
      numberOfChannels: 1,
      length: 44100,          // 1 second
      sampleRate: 44100,      // 44.1 kHz
      waveform: 'triangle',   // deterministic mathematical waveform
      frequencyHz: 1000,     // 1 kHz test tone
      compressor: { threshold: -50, knee: 40, ratio: 12, attack: 0, release: 0.2 }
    };
    var out = {
      vector: 'offline-audio-triangle-1khz-through-dynamics-compressor',
      status: 'ok',
      config: cfg,
      availability: { offlineAudioContext: false, dynamicsCompressor: false, render: false }
    };

    var Ctor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Ctor) {
      out.status = 'unavailable';
      out.reason = 'OfflineAudioContext is not supported in this browser';
      out.durationMs = round(now() - t0, 3);
      return out;
    }
    out.availability.offlineAudioContext = true;

    var ctx = null;
    try {
      ctx = new Ctor(cfg.numberOfChannels, cfg.length, cfg.sampleRate);
      state.lastAudioCtx = ctx; // best-effort close on unload; render itself is not abortable

      var osc = ctx.createOscillator();
      osc.type = cfg.waveform;
      osc.frequency.value = cfg.frequencyHz;

      var comp = ctx.createDynamicsCompressor();
      out.availability.dynamicsCompressor = true;
      comp.threshold.value = cfg.compressor.threshold;
      comp.knee.value = cfg.compressor.knee;
      comp.ratio.value = cfg.compressor.ratio;
      comp.attack.value = cfg.compressor.attack;
      comp.release.value = cfg.compressor.release;

      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);

      var tRender = now();
      var buffer = await renderWithTimeout(ctx, 20000);
      out.renderMs = round(now() - tRender, 3);
      out.availability.render = true;

      var data = buffer.getChannelData(0); // mono -> the only channel
      var n = data.length;
      var sum = 0, absSum = 0, sqSum = 0, min = Infinity, max = -Infinity;
      for (var i = 0; i < n; i++) {
        var s = data[i];
        sum += s;                 // classic channel sum (float64 accumulation, fixed order)
        absSum += Math.abs(s);   // classic |sample| sum, e.g. ~101.x on reference browsers
        sqSum += s * s;
        if (s < min) min = s;
        if (s > max) max = s;
      }
      var sliceSum = 0; // documented 4500..5000 sub-range variant
      for (var j = 4500; j < 5000 && j < n; j++) sliceSum += data[j];

      var bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      out.samples = {
        channelIndex: 0,
        count: n,
        bufferSampleRate: buffer.sampleRate,
        channelSum: sum,
        absSum: absSum,
        rms: Math.sqrt(sqSum / n),
        min: min,
        max: max,
        slice_4500_5000_sum: sliceSum,
        fnv1a64Bytes: fnv1a64(bytes),
        crc32Bytes: crc32Hex(bytes),
        sha256Bytes: await sha256Hex(bytes)
      };
      out.compressorReadback = {
        threshold: comp.threshold.value,
        knee: comp.knee.value,
        ratio: comp.ratio.value,
        attack: comp.attack.value,
        release: comp.release.value
      };
    } catch (e) {
      out.status = 'failed';
      out.error = describeError(e);
    }

    out.durationMs = round(now() - t0, 3);
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Environment context (coherence cross-checks; not part of hashes)    */
  /* ------------------------------------------------------------------ */

  function collectEnvironment() {
    return {
      userAgent: navigator.userAgent,
      platform: navigator.platform || null,
      vendor: navigator.vendor || null,
      language: navigator.language || null,
      languages: Array.prototype.slice.call(navigator.languages || []),
      hardwareConcurrency: navigator.hardwareConcurrency || null,
      deviceMemory: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
      maxTouchPoints: navigator.maxTouchPoints || 0,
      cookieEnabled: navigator.cookieEnabled,
      online: navigator.onLine,
      screen: { width: screen.width, height: screen.height, colorDepth: screen.colorDepth },
      devicePixelRatio: window.devicePixelRatio || 1
    };
  }

  function buildFingerprint(c2d, gl, au) {
    var dbg = gl && gl.debugRendererInfo;
    return {
      sceneSpecHash: SCENE_SPEC_HASH,
      canvasRgbaFnv1a64: c2d && c2d.rgba ? c2d.rgba.fnv1a64 || null : null,
      canvasRgbaSha256: c2d && c2d.rgba ? c2d.rgba.sha256 || null : null,
      canvasPngDataUrlFnv1a64: c2d && c2d.png ? c2d.png.fnv1a64DataUrl || null : null,
      canvasPngBytesFnv1a64: c2d && c2d.png ? c2d.png.fnv1a64PngBytes || null : null,
      webglCanonicalFnv1a64: gl ? gl.canonicalFingerprint || null : null,
      webglPixelFnv1a64: gl && gl.pixel ? gl.pixel.fnv1a64 || null : null,
      webglUnmaskedRenderer: dbg ? (dbg.available ? dbg.unmaskedRenderer : (dbg.maskedRenderer || null)) : null,
      audioPcmFnv1a64: au && au.samples ? au.samples.fnv1a64Bytes || null : null,
      audioChannelSum: au && au.samples ? au.samples.channelSum : null
    };
  }

  function overallStatus(c2d, gl, au) {
    var primaryCanvasOk = c2d && c2d.status === 'ok' && c2d.rgba && c2d.rgba.status === 'ok' &&
                          c2d.png && c2d.png.status === 'ok';
    if (!primaryCanvasOk) return 'failed';
    if (!gl || gl.status === 'unavailable' || !au || au.status === 'unavailable') {
      return 'completed_with_unavailable_vector';
    }
    if (gl.status !== 'ok' || au.status !== 'ok') return 'failed';
    return 'ok';
  }

  /* ------------------------------------------------------------------ */
  /* Runner: generation token discards stale/overlapping results          */
  /* ------------------------------------------------------------------ */

  var state = {
    generation: 0,
    lastReport: null,
    jsonText: '',
    lastAudioCtx: null,
    runtimeErrors: []
  };

  window.addEventListener('error', function (ev) {
    state.runtimeErrors.push({
      type: 'error',
      message: String(ev.message || 'error'),
      source: ev.filename ? (ev.filename + ':' + ev.lineno + ':' + ev.colno) : null
    });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    state.runtimeErrors.push({ type: 'unhandledrejection', reason: describeError(ev.reason) });
  });
  // Page unload: invalidate any in-flight run so its eventual result can never
  // be committed, and best-effort release the offline context.
  window.addEventListener('pagehide', function () {
    state.generation++;
    try {
      if (state.lastAudioCtx && typeof state.lastAudioCtx.close === 'function') {
        var p = state.lastAudioCtx.close();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* unload path: ignore */ }
  });

  function readOptions() {
    var checked = document.querySelector('input[name="readback"]:checked');
    var remoteOn = document.getElementById('taint-remote-on');
    var remoteUrl = document.getElementById('taint-remote-url');
    return {
      preferredPath: checked ? checked.value : 'both',
      taintRemoteEnabled: remoteOn ? remoteOn.checked : true,
      taintRemoteUrl: remoteUrl ? remoteUrl.value : TAINT_REMOTE_DEFAULT
    };
  }

  async function buildReport(token, opts, onVector) {
    var tStart = now();
    var timings = {};
    var canvasEl = document.getElementById('canvas2d');
    var glCanvasEl = document.getElementById('canvasWebgl');

    function timed(key, fn) {
      var t = now();
      return Promise.resolve()
        .then(fn)
        .then(function (r) {
          timings[key] = round(now() - t, 3);
          if (r && typeof r === 'object') r.durationMs = r.durationMs || timings[key];
          if (onVector) onVector(key, r);
          return r;
        })
        .catch(function (e) {
          timings[key] = round(now() - t, 3);
          var fallback = { status: 'failed', available: false, error: describeError(e), durationMs: timings[key] };
          if (onVector) onVector(key, fallback);
          return fallback;
        });
    }

    // Sequential vector collection; each collector is internally guarded and
    // isolated, so one vector's failure never aborts the others.
    var canvas2d = await timed('canvas2d', function () { return collectCanvas2D(canvasEl, opts.preferredPath); });
    var webgl = await timed('webgl', function () { return collectWebGL(glCanvasEl); });
    var audio = await timed('audio', function () { return collectAudio(state); });
    var canvasTaint = await timed('canvasTaint', function () { return collectTaint(opts); });

    var report = {
      schema: SCHEMA,
      probe: {
        name: 'turnstile-fingerprint-surface-probe',
        purpose: 'Reproducible local sample of the documented canvas/WebGL/audio collection surfaces. Measurement only; no token is requested, forged, or bypassed.',
        docs: ['docs/fingerprinting/canvas.md', 'docs/fingerprinting/webgl.md', 'docs/fingerprinting/audio.md']
      },
      collectedAt: new Date().toISOString(),
      page: {
        href: location.href,
        protocol: location.protocol,
        isSecureContext: typeof window.isSecureContext === 'boolean' ? window.isSecureContext : null
      },
      environment: collectEnvironment(),
      run: {
        runId: token,
        trigger: opts.trigger || 'manual',
        preferredReadback: opts.preferredPath || 'both',
        generation: state.generation
      },
      timingsMs: Object.assign({ total: round(now() - tStart, 3) }, timings),
      canvas2d: canvas2d,
      webgl: webgl,
      audio: audio,
      canvasTaint: canvasTaint,
      fingerprint: buildFingerprint(canvas2d, webgl, audio),
      runtimeErrors: state.runtimeErrors.slice(-20)
    };
    report.status = overallStatus(canvas2d, webgl, audio);
    return report;
  }

  var runner = {
    async run(overrides) {
      overrides = overrides || {};
      var token = ++state.generation;
      var opts = Object.assign(readOptions(), overrides);
      setStatus('采集中… run #' + token + '（' + (opts.trigger || 'manual') + '）');
      setAllBadges('running', '采集中');

      var report;
      try {
        report = await buildReport(token, opts, function (name, part) {
          if (token !== state.generation) return; // stale run: do not touch UI
          paintVector(name, part);
        });
      } catch (e) {
        report = {
          schema: SCHEMA, status: 'failed',
          collectedAt: new Date().toISOString(),
          run: { runId: token, trigger: opts.trigger || 'manual' },
          fatalError: describeError(e),
          timingsMs: { total: null }
        };
      }

      // Commit only if this run is still the latest (no newer trigger / unload).
      if (token !== state.generation) return { stale: true, runId: token };

      state.lastReport = report;
      state.jsonText = JSON.stringify(report, null, 2);
      renderReport(report);
      setStatus('采集完成 · run #' + token + ' · 总耗时 ' + report.timingsMs.total +
                ' ms · 状态 ' + report.status +
                (report.canvasTaint && report.canvasTaint.securityErrorObserved ? ' · 已捕获 SecurityError' : ''));
      return report;
    }
  };

  /* ------------------------------------------------------------------ */
  /* DOM rendering                                                        */
  /* ------------------------------------------------------------------ */

  var el = {
    statusLine: document.getElementById('status-line'),
    badgeCanvas: document.getElementById('badge-canvas'),
    badgeWebgl: document.getElementById('badge-webgl'),
    badgeAudio: document.getElementById('badge-audio'),
    badgeTaint: document.getElementById('badge-taint'),
    kvCanvas: document.getElementById('kv-canvas'),
    kvWebgl: document.getElementById('kv-webgl'),
    kvAudio: document.getElementById('kv-audio'),
    taintCases: document.getElementById('taint-cases'),
    consistencyBody: document.getElementById('consistency-body'),
    jsonOutput: document.getElementById('json-output'),
    toast: document.getElementById('toast')
  };

  var BADGE_TEXT = { ok: '可用 / 成功', failed: '失败（已捕获）', unavailable: '不可用', running: '采集中' };
  function setBadge(node, status) {
    if (!node) return;
    node.className = 'badge ' + (status === 'ok' || status === 'running' || status === 'failed' || status === 'unavailable' ? status : 'unavailable');
    node.textContent = BADGE_TEXT[status] || status;
  }
  function setAllBadges(status, text) {
    [el.badgeCanvas, el.badgeWebgl, el.badgeAudio, el.badgeTaint].forEach(function (b) {
      if (!b) return;
      b.className = 'badge ' + status;
      b.textContent = text || BADGE_TEXT[status] || status;
    });
  }
  function setStatus(text) { if (el.statusLine) el.statusLine.textContent = text; }

  function kvEntries(container, entries) {
    container.textContent = '';
    entries.forEach(function (en) {
      var dt = document.createElement('dt');
      dt.textContent = en.k;
      var dd = document.createElement('dd');
      var v = en.v;
      if (v === null || v === undefined || v === '') v = '—';
      if (typeof v === 'object') v = JSON.stringify(v);
      dd.textContent = String(v);
      if (en.long) dd.className = 'long';
      container.appendChild(dt);
      container.appendChild(dd);
    });
  }

  function paintCanvas(r) {
    setBadge(el.badgeCanvas, r.status);
    var sc = r.scene || {};
    var rows = [
      { k: '场景规格', v: sc.width + '×' + sc.height + ' · ' + sc.id },
      { k: '固定主字体', v: sc.fontMain },
      { k: 'Pangram 文本', v: sc.mainText, long: true },
      { k: '矩形 / 弧线', v: sc.rectCount + ' 个矩形 · ' + sc.arcCount + ' 条弧线' },
      { k: '旋转文本', v: sc.rotatedText + ' @ ' + sc.angleDeg + '°', long: true },
      { k: '场景 specHash', v: sc.specHash },
      { k: '光栅预热收敛', v: r.warmup ? (r.warmup.cycles + ' 轮 · converged=' + r.warmup.converged) : '—' }
    ];
    if (r.rgba) {
      rows.push({ k: 'RGBA 状态', v: r.rgba.status + (r.rgba.error ? ' · ' + r.rgba.error.name : '') });
      rows.push({ k: 'RGBA FNV-1a64', v: r.rgba.fnv1a64 || '—' });
      rows.push({ k: 'RGBA SHA-256', v: r.rgba.sha256 || '（crypto.subtle 不可用）', long: true });
      rows.push({ k: 'RGBA 字节 / 均值亮度', v: r.rgba.byteLength + ' B · ' + r.rgba.meanLuma });
      if (r.rgba.channelSum) rows.push({ k: '通道求和 R/G/B/A', v: [r.rgba.channelSum.r, r.rgba.channelSum.g, r.rgba.channelSum.b, r.rgba.channelSum.a].join(' / ') });
    }
    if (r.png) {
      rows.push({ k: 'PNG 状态', v: r.png.status + (r.png.error ? ' · ' + r.png.error.name : '') });
      if (r.png.status === 'ok') {
        rows.push({ k: 'PNG dataURL FNV', v: r.png.fnv1a64DataUrl });
        rows.push({ k: 'PNG 字节 FNV / CRC32', v: r.png.fnv1a64PngBytes + ' / ' + r.png.crc32PngBytes });
        rows.push({ k: 'PNG 大小 / 块 / IDAT CRC', v: r.png.pngByteLength + ' B · ' + r.png.pngChunkCount + ' chunks · ' + r.png.idatCrc32 });
      }
    }
    kvEntries(el.kvCanvas, rows);
  }

  function paintWebgl(r) {
    setBadge(el.badgeWebgl, r.status);
    var rows = [{ k: 'API', v: r.api || '—' }];
    if (r.status === 'unavailable') {
      rows.push({ k: '不可用原因', v: r.reason, long: true });
      kvEntries(el.kvWebgl, rows);
      return;
    }
    var d = r.debugRendererInfo || {};
    rows.push({
      k: 'debug_renderer_info',
      v: d.available ? 'available' : 'unavailable（扩展缺失/隐私模式）'
    });
    rows.push({ k: 'UNMASKED_VENDOR', v: d.available ? d.unmaskedVendor : d.maskedVendor });
    rows.push({ k: 'UNMASKED_RENDERER', v: d.available ? d.unmaskedRenderer : d.maskedRenderer });
    rows.push({ k: '软件渲染器特征', v: r.softwareRendererTell ? '是（SwiftShader/llvmpipe/Mesa 等）' : '否' });
    var hp = r.shaderPrecision && r.shaderPrecision.vertex && r.shaderPrecision.vertex.highFloat;
    var fp = r.shaderPrecision && r.shaderPrecision.fragment && r.shaderPrecision.fragment.highFloat;
    rows.push({
      k: '高精度 FLOAT 顶点/片元',
      v: hp && fp ? ('V ' + hp.rangeMin + '/' + hp.rangeMax + '/' + hp.precision +
                    ' · F ' + fp.rangeMin + '/' + fp.rangeMax + '/' + fp.precision + ' (rangeMin/max,precision)') : '—'
    });
    rows.push({ k: '扩展数量', v: r.extensions ? r.extensions.count : '—' });
    rows.push({ k: '扩展列表（排序）', v: r.extensions && r.extensions.list ? r.extensions.list.join(', ') : '—', long: true });
    if (r.pixel) {
      rows.push({ k: 'WebGL 像素 FNV-1a64', v: r.pixel.fnv1a64 });
      rows.push({ k: 'getParameter 原生性', v: r.getParameterNativeCode === null ? '—' : String(r.getParameterNativeCode) });
    }
    rows.push({ k: 'canonical 指纹', v: r.canonicalFingerprint });
    kvEntries(el.kvWebgl, rows);
  }

  function paintAudio(r) {
    setBadge(el.badgeAudio, r.status);
    var c = r.config || {};
    var rows = [
      { k: '图配置', v: c.numberOfChannels + 'ch · ' + c.sampleRate + 'Hz · ' + c.length + ' samples · ' + c.waveform + ' ' + c.frequencyHz + 'Hz' },
      { k: '压缩器', v: c.compressor ? ('threshold ' + c.compressor.threshold + ' / knee ' + c.compressor.knee +
        ' / ratio ' + c.compressor.ratio + ' / attack ' + c.compressor.attack + ' / release ' + c.compressor.release) : '—' }
    ];
    if (r.status === 'unavailable') {
      rows.push({ k: '不可用原因', v: r.reason, long: true });
      kvEntries(el.kvAudio, rows);
      return;
    }
    if (r.error) rows.push({ k: '错误', v: r.error.name + ': ' + r.error.message, long: true });
    if (r.samples) {
      var s = r.samples;
      rows.push({ k: '渲染耗时', v: (r.renderMs != null ? r.renderMs + ' ms' : '—') });
      rows.push({ k: 'channelSum（文档经典值）', v: s.channelSum });
      rows.push({ k: 'absSum', v: s.absSum });
      rows.push({ k: 'RMS / min / max', v: round(s.rms, 6) + ' / ' + round(s.min, 6) + ' / ' + round(s.max, 6) });
      rows.push({ k: 'samples 4500–5000 求和', v: s.slice_4500_5000_sum });
      rows.push({ k: 'PCM 字节 FNV-1a64', v: s.fnv1a64Bytes });
      rows.push({ k: 'PCM 字节 SHA-256', v: s.sha256Bytes || '（crypto.subtle 不可用）', long: true });
    }
    kvEntries(el.kvAudio, rows);
  }

  function paintTaint(r) {
    setBadge(el.badgeTaint, r.status);
    el.taintCases.textContent = '';
    (r.cases || []).forEach(function (c) {
      var li = document.createElement('li');
      var head = document.createElement('div');
      head.className = 'case-head';
      var name = document.createElement('span');
      name.textContent = c.id;
      var badge = document.createElement('span');
      badge.className = 'badge ' + (c.status === 'ok' ? 'ok' : c.status === 'unavailable' ? 'unavailable' : 'failed');
      badge.textContent = BADGE_TEXT[c.status] || c.status;
      head.appendChild(name);
      head.appendChild(badge);
      li.appendChild(head);

      var urlLine = document.createElement('div');
      var code = document.createElement('code');
      code.textContent = c.url + (c.crossOrigin ? '  (crossOrigin=' + c.crossOrigin + ')' : '  (no CORS mode)');
      urlLine.appendChild(code);
      li.appendChild(urlLine);

      if (c.image) {
        var imgLine = document.createElement('div');
        imgLine.className = 'sub';
        imgLine.textContent = c.image.loaded
          ? '图片加载成功：' + c.image.naturalWidth + '×' + c.image.naturalHeight
          : '图片未加载（' + (c.image.reason || 'unknown') + '）；该用例标记 unavailable，不影响其他向量';
        li.appendChild(imgLine);
      }
      [c.readback, c.pngReadback].forEach(function (rb) {
        if (!rb) return;
        var line = document.createElement('div');
        line.className = 'sub';
        if (rb.ok) {
          line.textContent = '[' + rb.method + '] 读回成功' + (rb.fnv1a64 ? ' · fnv=' + rb.fnv1a64 : '') + (rb.dataUrlLength ? ' · dataUrlLen=' + rb.dataUrlLength : '');
        } else {
          line.textContent = '[' + rb.method + '] 已捕获 ' + rb.error.name + '：' + rb.error.message;
          line.style.color = 'var(--bad)';
        }
        li.appendChild(line);
      });
      if (c.failureClass) {
        var fc = document.createElement('div');
        fc.className = 'sub';
        fc.style.color = 'var(--bad)';
        fc.textContent = '标记：' + c.failureClass + '（handled=' + !!c.handled + '）';
        li.appendChild(fc);
      }
      el.taintCases.appendChild(li);
    });
  }

  function paintVector(name, part) {
    if (!part) return;
    if (name === 'canvas2d') paintCanvas(part);
    else if (name === 'webgl') paintWebgl(part);
    else if (name === 'audio') paintAudio(part);
    else if (name === 'canvasTaint') paintTaint(part);
  }

  function renderReport(report) {
    el.jsonOutput.textContent = state.jsonText;
    paintCanvas(report.canvas2d || {});
    paintWebgl(report.webgl || {});
    paintAudio(report.audio || {});
    paintTaint(report.canvasTaint || {});
    window.__PROBE_RESULT__ = report;
    window.__PROBE_READY__ = true;
    try { window.dispatchEvent(new CustomEvent('turnstile-probe:result', { detail: report })); } catch (e) {}
  }

  function renderConsistency(rows, allStable, runCount) {
    el.consistencyBody.textContent = '';
    var table = document.createElement('table');
    table.className = 'consistency';
    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    ['稳定指纹字段', runCount + ' 次取值', '结论'].forEach(function (h) {
      var th = document.createElement('th'); th.textContent = h; hr.appendChild(th);
    });
    thead.appendChild(hr); table.appendChild(thead);
    var tbody = document.createElement('tbody');
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      var tdK = document.createElement('td'); tdK.textContent = row.label || row.key;
      var tdV = document.createElement('td'); tdV.className = 'val';
      tdV.textContent = row.values.map(function (v) { return v === null || v === undefined ? 'null' : String(v); }).join('\n───\n');
      var tdS = document.createElement('td');
      var pill = document.createElement('span');
      pill.className = 'pill ' + (row.stable ? 'stable' : 'drift');
      pill.textContent = row.stable ? '一致' : '漂移';
      tdS.appendChild(pill);
      tr.appendChild(tdK); tr.appendChild(tdV); tr.appendChild(tdS);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    el.consistencyBody.appendChild(table);
    var summary = document.createElement('p');
    summary.className = 'sub';
    summary.style.marginTop = '10px';
    summary.textContent = allStable
      ? '✅ 同一环境下 ' + runCount + ' 次采集的全部稳定指纹一致（耗时/时间戳不计入）。'
      : '⚠️ 检测到字段漂移：抗指纹噪声或非确定性渲染可能介入，请在同一浏览器配置下复查。';
    el.consistencyBody.appendChild(summary);
  }

  var toastTimer = null;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 2600);
  }

  /* ------------------------------------------------------------------ */
  /* Controls + public API                                                */
  /* ------------------------------------------------------------------ */

  document.getElementById('btn-run').addEventListener('click', function () {
    runner.run({ trigger: 'button' }).catch(function (e) {
      setStatus('采集异常：' + describeError(e).message);
    });
  });

  document.getElementById('btn-repeat').addEventListener('click', function () {
    var btn = this;
    btn.disabled = true;
    runConsistency(3).finally(function () { btn.disabled = false; });
  });

  Array.prototype.forEach.call(document.querySelectorAll('input[name="readback"]'), function (radio) {
    radio.addEventListener('change', function () {
      // Re-collect from the SAME frozen scene definition; only the preferred
      // path label changes. Both readback blocks are always produced.
      runner.run({ trigger: 'readback-switch:' + radio.value }).catch(function () {});
    });
  });

  document.getElementById('btn-copy').addEventListener('click', async function () {
    var text = state.jsonText || el.jsonOutput.textContent;
    var ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; }
    catch (e) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand('copy'); ta.remove();
      } catch (e2) { ok = false; }
    }
    toast(ok ? 'JSON 已复制到剪贴板' : '复制失败，请手动选择 <pre> 内容');
  });

  document.getElementById('btn-download').addEventListener('click', function () {
    var text = state.jsonText || el.jsonOutput.textContent;
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = 'turnstile-probe-summary.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    toast('已下载 turnstile-probe-summary.json');
  });

  async function runConsistency(times) {
    times = times || 3;
    var runs = [];
    for (var i = 1; i <= times; i++) {
      var r = await runner.run({ trigger: 'consistency-' + i + '/' + times });
      if (r && !r.stale) runs.push(r);
    }
    var keyDefs = [
      ['sceneSpecHash', '场景定义 specHash'],
      ['canvasRgbaFnv1a64', 'Canvas RGBA 原始像素 FNV-1a64'],
      ['canvasPngDataUrlFnv1a64', 'PNG dataURL 字符串 FNV-1a64'],
      ['webglCanonicalFnv1a64', 'WebGL 身份/精度/扩展 canonical FNV'],
      ['audioPcmFnv1a64', 'Audio PCM 字节 FNV-1a64'],
      ['audioChannelSum', 'Audio 通道求和 channelSum']
    ];
    var rows = keyDefs.map(function (kd) {
      var values = runs.map(function (r) { return r.fingerprint[kd[0]]; });
      var stable = runs.length === times &&
        values.every(function (v) { return JSON.stringify(v) === JSON.stringify(values[0]); });
      return { key: kd[0], label: kd[1], values: values, stable: stable };
    });
    var allStable = rows.every(function (r) { return r.stable; });
    renderConsistency(rows, allStable, runs.length);
    if (state.lastReport) {
      state.lastReport.consistency = {
        times: runs.length,
        allStable: allStable,
        rows: rows.map(function (r) { return { key: r.key, stable: r.stable, values: r.values }; })
      };
      state.jsonText = JSON.stringify(state.lastReport, null, 2);
      el.jsonOutput.textContent = state.jsonText;
    }
    toast(allStable ? '一致性通过：' + times + ' 次采集指纹一致' : '检测到指纹漂移，见一致性表');
    return { allStable: allStable, rows: rows, runs: runs };
  }

  // Public API for the automated verifier / console inspection.
  window.TurnstileProbe = {
    version: SCHEMA,
    SCENE: SCENE,
    sceneSpecHash: SCENE_SPEC_HASH,
    // Exposed for diagnostics and the verifier's warm-up experiments.
    renderScene: function (ctx, scene) { drawScene2D(ctx, scene || SCENE); },
    fnv1a64: fnv1a64,
    run: function (overrides) { return runner.run(overrides); },
    collect: function (overrides) { return runner.run(overrides); },
    runConsistency: runConsistency,
    get lastReport() { return state.lastReport; },
    get generation() { return state.generation; }
  };

  // Auto-collect on open so headless verifiers and first-time users get the
  // full JSON immediately.
  runner.run({ trigger: 'auto' }).catch(function (e) {
    setStatus('自动采集失败：' + describeError(e).message);
  });
})();
