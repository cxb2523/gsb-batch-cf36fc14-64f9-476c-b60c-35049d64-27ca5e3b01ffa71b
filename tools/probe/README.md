# Turnstile 指纹文档 · 可运行采集探针（Canvas / WebGL / Audio）

本目录是 `docs/fingerprinting/` 下三篇指纹面文档（[`canvas.md`](../../docs/fingerprinting/canvas.md)、
[`webgl.md`](../../docs/fingerprinting/webgl.md)、[`audio.md`](../../docs/fingerprinting/audio.md)）的
**可复现本地样例**：把文档描述的采集面实现为一个零依赖、无需构建、可直接双击打开的网页探针。

> 范围声明：本探针只测量浏览器自身的渲染/音频输出与环境字符串，用于教学与本地自检。
> 它不请求 Turnstile、不生成或伪造令牌、不绕过任何服务端校验；所有数据只留在当前页面。

## 文件

| 文件 | 作用 |
|---|---|
| `index.html` | 样例页面（结构、控件、JSON 输出区），双击即可在浏览器打开 |
| `probe.js` | 全部采集逻辑：固定场景、双读回路径、污染处理、WebGL、音频、并发代次守卫、UI 渲染 |
| `probe.css` | 页面样式（无外部字体/图片/CDN 依赖） |
| `assets/taint-sample.png` | 固定 32×32 PNG，用于“本地相对图片污染画布”用例 |
| `verify-probe.mjs` | 可选的零依赖自动化校验器（Node ≥ 22，内置 WebSocket/CDP，自动启动本机 Chrome/Edge） |
| `sample-output.json` | 作者环境的一次真实输出样例（Headless Chrome 158 / Windows 11 / SwiftShader） |

## 方式一：直接在浏览器打开（推荐，最贴近任务描述）

1. 在文件管理器中双击 `tools/probe/index.html`（或把路径拖进 Chrome / Edge / Firefox）。
   使用 `file://` 协议打开时**不需要**任何本地服务器。
2. 页面加载后会自动执行一次采集，约 0.2–1 秒（含可选的远程污染图片加载），
   四张卡片与底部 `<pre>` 会渲染完整 JSON 摘要；也可点 **“▶ 立即采集”** 重跑。
3. 页面同时暴露：
   - `window.__PROBE_RESULT__`：最近一次提交的 JSON 摘要对象；
   - `window.TurnstileProbe`：`run({...})` / `collect({...})`、`runConsistency(3)`、`SCENE`、`sceneSpecHash`。
4. 点 **“复制 JSON”** 或 **“下载 .json”** 可保存摘要。

> 远程污染用例默认访问 `https://www.gstatic.com/webp/gallery/1.jpg`（仅一张公开测试图，
> 以**无 CORS 模式**加载，用于稳定复现画布污染）。离线环境可取消勾选
> “联网污染用例”；本地 `assets/taint-sample.png` 用例仍可在 `file://` 下复现 `SecurityError`。

## 方式二：本地静态服务器（验证同源行为差异）

```bash
# 在仓库根目录或 tools/probe 目录均可
python -m http.server 8123 --directory tools/probe
# 浏览器打开 http://127.0.0.1:8123/index.html
```

在 `http://127.0.0.1` 下，`assets/taint-sample.png` 与页面同源，该用例读回成功（`status: ok`）；
远程跨域图片用例仍会污染画布并被捕获 `SecurityError`。这正好对照文档
“`toDataURL`/`getImageData` 要求 origin-clean，跨域图片 taint 抛 `SecurityError`”的说明。

## 方式三：自动化校验（CI / 自检）

需要 Node.js ≥ 22（用到全局 `WebSocket`）和本机 Chrome 或 Edge；无需 `npm install`：

```bash
# 默认打开 tools/probe/index.html（file://），跑完 34 项断言
node tools/probe/verify-probe.mjs

# 校验一个已在运行的静态服务器地址
node tools/probe/verify-probe.mjs http://127.0.0.1:8123/index.html

# 额外把首次自动采集的 JSON 落盘
node tools/probe/verify-probe.mjs --dump /tmp/probe-summary.json

# 也可指定浏览器
CHROME_PATH="/path/to/chrome" node tools/probe/verify-probe.mjs
```

校验器会：等待自动采集 → 检查 JSON 结构/各向量值/可用性标记/耗时 →
用两种 `preferredReadback` 各跑一次并比对稳定指纹 → 并发触发两次采集验证旧结果被丢弃 →
检查污染用例的 `SecurityError` 捕获 → 校验 WebGL 精度矩阵/排序扩展列表与音频图参数。
全部通过时退出码为 0 并打印 `34/34 checks passed / VERIFY OK`。

## 如何人工验证需求点

| 需求 | 操作与预期 |
|---|---|
| 固定场景（字体/文本/矩形/弧线/旋转文本） | 左上卡片可见 560×220 画布：Arial 字体的 Pangram `Cwm fjordbank glyphs vext quiz 😃`、7 个矩形（含 multiply 叠加对）、4 条弧线、-18° 中文旋转文本；JSON `canvas2d.scene` 回显全部固定参数与 `specHash` |
| 两条读回路径来自同一场景 | JSON 中 `canvas2d.rgba`（`getImageData`，RGBA 原始字节，含 FNV-1a64/CRC32/SHA-256/通道求和）与 `canvas2d.png`（`toDataURL('image/png')`，含 dataURL/PNG 字节哈希、PNG 块与 IDAT CRC）并存，`readback/source` 标注来源；切换单选框只改变 `run.preferredReadback` 高亮，`scene.specHash` 与 RGBA 哈希不变 |
| 重复采集一致 | 点 **“连续采集 3 次比对一致性”**：表格 6 个稳定指纹字段全部显示“一致”；JSON `consistency` 含逐次取值。耗时/时间戳不参与比较 |
| 切换读回不改变场景 | 选择 “getImageData RGBA” 或 “toDataURL PNG” 会触发一次带 `readback-switch:` 标记的采集；三次（auto/rgba/png）`fingerprint.canvasRgbaFnv1a64` 相同 |
| 跨域污染捕获 `SecurityError` | `file://` 打开时，污染卡片两个用例都显示红色“失败（已捕获）”，JSON `canvasTaint.status:"failed"`、`caught:true`、`cases[*].handled:true`、`readback.error.name:"SecurityError"`；页面无未处理异常（JSON `runtimeErrors: []`） |
| WebGL 字符串/精度/扩展 | 右上卡片与 JSON `webgl`：`debugRendererInfo.unmaskedVendor/unmaskedRenderer`（无扩展时记 `available:false` 并回退 masked 字符串，不中断）、`shaderPrecision` 为 vertex/fragment × low/medium/high × float/int 矩阵、`extensions.list` 为排序数组并带 `count`；固定三角形场景的 `readPixels` 摘要在 `webgl.pixel` |
| 扩展缺失不中断 | 隐私模式（如 Firefox `privacy.resistFingerprinting`）或禁用 `WEBGL_debug_renderer_info` 时，该块记录 `available:false` 与原因，其余向量照常输出；整个 `webgl.status` 为 `ok`（上下文仍在） |
| 音频图与求和 | JSON `audio.config` 精确为 1 声道 / 44100 Hz / 44100 samples / `triangle` / 1000 Hz / compressor `(-50, 40, 12, 0, 0.2)`；`audio.samples` 含 `count:44100`、`channelSum`（浮点累加）、`absSum`、RMS、4500–5000 切片和、PCM 字节 FNV/SHA |
| 异步旧结果丢弃 | 快速连点“立即采集”或自动化并发两次 `TurnstileProbe.collect()`：旧调用返回 `{stale:true}`，只有最新一次提交到页面与 `window.__PROBE_RESULT__`；`pagehide` 时代次自增并 best-effort 关闭 `OfflineAudioContext` |
| JSON 含值/可用性/耗时 | 顶层 `status`、每个向量的 `status` 与 `availability`、`timingsMs`（含 `total` 与各向量毫秒）、每块 `durationMs` |

## 关于“冷启动光栅预热”的说明（实测现象）

在 Headless Chrome 158 + SwiftShader（Windows 11）下观察到：同一个全新 2D 上下文，
前两次固定场景渲染+读回得到同一“冷路径”哈希 `635f5982…`，从第 3 次渲染起切换到
稳定的“热路径”哈希 `bc5bbccd…`，之后任意次重复完全一致（见 `sample-output.json` 的
`canvas2d.warmup.trace`）。这是浏览器光栅后端初始化的一次性状态变化，与文档所述
“同一机器稳定、跨机器不同”的光栅差异同源。探针在每次正式采集前执行**有界收敛预热**
（重复同一固定场景直到连续哈希一致，最多 8 轮），并把轨迹写入 `canvas2d.warmup`，
确保首次自动采集与后续按钮/API 采集都落在稳态光栅上；预热只重复相同绘制调用，
不改变场景内容，也不篡改任何像素。

不同环境（真实 GPU 的 Chrome、Firefox、Safari、不同 OS）的具体哈希、GPU 字符串与
音频求和必然不同——这正是指纹面的设计预期；本探针保证的是**同一环境内可复现**，
以及两条读回路径各自的来源可标注、字节差异可解释。

## 输出摘要的稳定指纹字段

`fingerprint` 对象是跨次比对的锚点：

- `sceneSpecHash`：冻结场景定义的 canonical JSON FNV-1a64；
- `canvasRgbaFnv1a64` / `canvasRgbaSha256`：`getImageData` RGBA 原始字节；
- `canvasPngDataUrlFnv1a64` / `canvasPngBytesFnv1a64`：PNG 路径（与 RGBA 字节不同，属预期）；
- `webglCanonicalFnv1a64`：厂商/渲染器 + 精度矩阵 + 排序扩展列表 + 关键参数的 canonical 哈希；
- `webglUnmaskedRenderer`、`webglPixelFnv1a64`；
- `audioPcmFnv1a64`、`audioChannelSum`：44100 个 Float32 采样的固定顺序求和。

`collectedAt`、`timingsMs`、`run.runId` 每次不同，不参与一致性比较。

## 故障排查

- **双击打开后 JSON 一直“等待采集结果…”**：打开浏览器控制台查看报错；本页无外部依赖，
  正常情况下脚本会在加载后自动运行。可在控制台执行 `await TurnstileProbe.collect()` 手动触发。
- **自动化校验找不到浏览器**：设置 `CHROME_PATH`（或 `BROWSER_PATH`）指向 Chrome/Edge 可执行文件。
- **远程污染用例显示 `unavailable`**：当前网络无法访问 gstatic 测试图或超时；取消勾选该用例即可，
  本地 `file://` 污染用例不受影响。
- **WebGL 显示 `unavailable`**：浏览器/系统禁用了 WebGL 或软件 GL；这是被设计为可记录、
  可继续的可用性分支，不是探针崩溃。
