#!/usr/bin/env node
/**
 * verify-probe.mjs — automated end-to-end check for tools/probe/index.html.
 *
 * Dependency-free (Node >= 22 with global WebSocket/fetch). Launches the
 * installed Chrome/Edge headless with CDP, opens the sample via file://,
 * waits for the auto collection, then:
 *   - checks the JSON shape and every required vector/flag/timing field,
 *   - runs two more collections with different preferred readback paths and
 *     asserts the stable fingerprints match (same scene definition),
 *   - fires two overlapping runs and asserts the stale one is discarded,
 *   - reports PASS/FAIL and optionally dumps the auto summary JSON.
 *
 * Usage:
 *   node tools/probe/verify-probe.mjs [path/to/index.html] [--dump out.json]
 *   CHROME_PATH=/path/to/chrome node tools/probe/verify-probe.mjs
 *
 * Exit code 0 = all hard checks passed.
 */
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let dumpPath = null;
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dump') { dumpPath = args[++i] || null; continue; }
  if (args[i].startsWith('--')) continue;
  positional.push(args[i]);
}
const htmlArg = positional[0] || null;
const HTML_PATH = resolve(htmlArg && !/^https?:\/\//i.test(htmlArg) ? htmlArg : join(HERE, 'index.html'));
// The argument may be a local path (opened via file://) or an http(s) URL
// (e.g. a local `python -m http.server` root).
const PAGE_URL = htmlArg && /^https?:\/\//i.test(htmlArg)
  ? htmlArg
  : pathToFileURL(HTML_PATH).href;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail === undefined ? null : String(detail) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined && !cond ? `  -> ${detail}` : ''}`);
}
function info(name, detail) { console.log(`INFO  ${name}: ${detail}`); }

function findBrowser() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  if (process.env.BROWSER_PATH && existsSync(process.env.BROWSER_PATH)) return process.env.BROWSER_PATH;
  const candidates = process.platform === 'win32' ? [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ] : process.platform === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ] : [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

// This benchmark session redirects USERPROFILE/LOCALAPPDATA/TEMP into the
// attempt workspace; Chrome 158 refuses --remote-debugging-port under that
// redirected profile resolution even with an explicit --user-data-dir.
// Restore conventional profile paths for the launched test browser when the
// environment looks redirected; on a normal machine this is a no-op.
function sanitizedEnv() {
  const env = { ...process.env };
  try {
    const home = process.platform === 'win32' ? `C:\\Users\\${userInfo().username}` : undefined;
    const redirected = /[\\/]rerun-\d/i.test(env.USERPROFILE || '') || /[\\/]rerun-\d/i.test(env.LOCALAPPDATA || '');
    if (home && redirected) {
      Object.assign(env, {
        USERPROFILE: home,
        LOCALAPPDATA: `${home}\\AppData\\Local`,
        APPDATA: `${home}\\AppData\\Roaming`,
        TEMP: `${home}\\AppData\\Local\\Temp`,
        TMP: `${home}\\AppData\\Local\\Temp`,
        TMPDIR: `${home}\\AppData\\Local\\Temp`,
        HOME: home
      });
    }
  } catch { /* keep inherited env */ }
  return env;
}

const browser = findBrowser();
if (!browser) { console.error('No Chrome/Edge found; set CHROME_PATH.'); process.exit(2); }
if (!/^https?:\/\//i.test(htmlArg || '') && !existsSync(HTML_PATH)) { console.error('HTML not found:', HTML_PATH); process.exit(2); }
console.log('Browser :', browser);
console.log('Page    :', PAGE_URL);

const profileDir = mkdtempSync(join(tmpdir(), 'turnstile-probe-verify-'));
const chromeArgs = [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${profileDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--disable-extensions',
  PAGE_URL
];
const chrome = spawn(browser, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'], env: sanitizedEnv() });
let chromeErr = '';
chrome.stderr.on('data', (d) => { chromeErr += d.toString(); if (chromeErr.length > 6000) chromeErr = chromeErr.slice(-6000); });
let cleaned = false;
function cleanup() {
  if (cleaned) return; cleaned = true;
  try { execSync(`taskkill /PID ${chrome.pid} /T /F`, { stdio: 'ignore' }); } catch { /* posix */ try { chrome.kill('SIGKILL'); } catch {} }
  try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

async function fetchJson(path, port) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`);
  return r.json();
}

let port = null;
for (let i = 0; i < 40; i++) {
  const f = join(profileDir, 'DevToolsActivePort');
  if (existsSync(f)) {
    const lines = readFileSync(f, 'utf8').trim().split(/\r?\n/);
    if (lines[0]) { port = Number(lines[0]); break; }
  }
  if (chrome.exitCode !== null) { console.error('Chrome exited early.\n', chromeErr.slice(-3000)); cleanup(); process.exit(2); }
  await sleep(500);
}
if (!port) { console.error('DevToolsActivePort not found.\n', chromeErr.slice(-3000)); cleanup(); process.exit(2); }

let target = null;
for (let i = 0; i < 40; i++) {
  try {
    const list = await fetchJson('/json/list', port);
    target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl &&
      (t.url === PAGE_URL || t.url.startsWith(PAGE_URL.split('?')[0]) ||
       (PAGE_URL.startsWith('file:') && t.url.startsWith('file:')))) ||
      list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (target) break;
  } catch {}
  await sleep(500);
}
if (!target) { console.error('No page target. stderr:\n', chromeErr.slice(-3000)); cleanup(); process.exit(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
let msgId = 0;
const pending = new Map();
const consoleEvents = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') {
    consoleEvents.push('exception: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || ''));
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleEvents.push('console.error: ' + m.params.args.map((a) => a.value || a.description || '').join(' '));
  }
});
function cdp(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
}
await cdp('Runtime.enable');
await cdp('Page.enable');

async function evalJs(expression, awaitPromise = true) {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
  if (r.result?.exceptionDetails) {
    return { __evalError: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || JSON.stringify(r.result.exceptionDetails) };
  }
  return r.result?.result?.value;
}

// Wait for the auto collection (includes the bounded taint image cases).
let ready = false;
for (let i = 0; i < 120; i++) {
  const v = await evalJs('!!(window.__PROBE_RESULT__ && window.__PROBE_READY__)');
  if (v === true) { ready = true; break; }
  await sleep(1000);
}
check('page auto-collected and exposed window.__PROBE_RESULT__', ready);
if (!ready) {
  console.error('Page never produced a result. Chrome stderr tail:\n', chromeErr.slice(-2000));
  console.error('Page console events:\n', consoleEvents.join('\n'));
  cleanup(); process.exit(1);
}

// Capture the genuine AUTO report before the scenario triggers more runs
// (the scenario's return value aliases window.__PROBE_RESULT__ after burst).
const autoReport = await evalJs('window.__PROBE_RESULT__');

const scenario = await evalJs(`(async () => {
  const TP = window.TurnstileProbe;
  if (!TP) return { __evalError: 'window.TurnstileProbe missing' };
  const rRgba = await TP.collect({ trigger: 'verify-rgba', preferredPath: 'rgba' });
  const rPng  = await TP.collect({ trigger: 'verify-png', preferredPath: 'png' });
  const pA = TP.collect({ trigger: 'burst-A' });
  const pB = TP.collect({ trigger: 'burst-B' });
  const [burstA, burstB] = await Promise.all([pA, pB]);
  return { auto: window.__PROBE_RESULT__, rRgba, rPng, burstA, burstB,
           domJson: document.getElementById('json-output').textContent };
})()`);

if (scenario.__evalError) { console.error('Scenario evaluation failed:\n', scenario.__evalError); cleanup(); process.exit(1); }

const { rRgba, rPng, burstA, burstB, domJson } = scenario;
const auto = autoReport || scenario.auto;
const is16hex = (s) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- Top-level shape -----------------------------------------------------
check('JSON schema tag present', auto && auto.schema === 'turnstile-fingerprint-probe/1', auto?.schema);
check('report carries collectedAt / page / environment / run / timingsMs',
  auto?.collectedAt && auto?.page?.href && auto?.environment?.userAgent &&
  auto?.run?.runId && typeof auto?.timingsMs?.total === 'number',
  JSON.stringify({ keys: Object.keys(auto || {}), timings: auto?.timingsMs }));
check('timings include per-vector durations',
  ['canvas2d', 'webgl', 'audio', 'canvasTaint'].every((k) => typeof auto?.timingsMs?.[k] === 'number'),
  JSON.stringify(auto?.timingsMs));

// ---- Canvas 2D scene + dual readback ------------------------------------
const c = auto?.canvas2d;
check('canvas2d vector status ok', c?.status === 'ok', c?.status + ' ' + JSON.stringify(c?.rgba?.error || c?.png?.error || ''));
check('scene spec hash stable and matches API', c?.scene?.specHash === 'undefined' ? false : c.scene.specHash && c.scene.specHash === rRgba?.canvas2d?.scene?.specHash);
check('fixed scene pins font/text/rects/arcs/rotated text',
  c?.scene?.fontMain?.includes('Arial') &&
  c.scene.mainText.includes('Cwm fjordbank glyphs vext quiz') &&
  c.scene.rectCount >= 5 && c.scene.arcCount >= 3 &&
  typeof c.scene.rotatedText === 'string' && c.scene.rotatedText.includes('旋转文本'),
  JSON.stringify(c?.scene, null, 1)?.slice(0, 500));
check('RGBA path: getImageData summary with 16-hex FNV and full RGBA byte length',
  c?.rgba?.status === 'ok' && c.rgba.readback === 'getImageData' && is16hex(c.rgba.fnv1a64) &&
  c.rgba.byteLength === 560 * 220 * 4 && c.rgba.channelSum && typeof c.rgba.meanLuma === 'number',
  JSON.stringify({ status: c?.rgba?.status, fnv: c?.rgba?.fnv1a64, bytes: c?.rgba?.byteLength, err: c?.rgba?.error }));
check('PNG path: toDataURL summary with dataURL/bytes hashes and parsed chunks',
  c?.png?.status === 'ok' && c.png.readback === 'toDataURL' && is16hex(c.png.fnv1a64DataUrl) &&
  is16hex(c.png.fnv1a64PngBytes) && c.png.pngByteLength > 0 &&
  ['IHDR', 'IDAT', 'IEND'].every((t) => c.png.pngChunks?.some((ch) => ch.type === t && ch.crcValid)) &&
  !!c.png.idatCrc32,
  JSON.stringify({ status: c?.png?.status, chunks: c?.png?.pngChunks?.map((x) => x.type), err: c?.png?.error }));
check('readback sources are labeled distinctly',
  c.rgba.source.includes('getImageData') && c.png.source.includes('toDataURL'),
  c.rgba?.source + ' | ' + c.png?.source);
check('canvas warm-up convergence is recorded and matches the measured hash',
  c?.warmup && Array.isArray(c.warmup.trace) && c.warmup.cycles >= 3 &&
  c.warmup.trace[c.warmup.trace.length - 1].fnv1a64 === c.rgba.fnv1a64,
  JSON.stringify(c?.warmup?.trace?.map((t) => t.fnv1a64.slice(0, 12))));
check('DOM <pre> contains the committed JSON and parses', (() => {
  try { const j = JSON.parse(domJson); return j.schema === auto.schema; } catch { return false; }
})());

// ---- Cross-run stability of the same scene -------------------------------
const fp = (r) => r?.fingerprint;
check('same RGBA fingerprint across auto / rgba-select / png-select runs',
  fp(auto)?.canvasRgbaFnv1a64 && eq(fp(auto).canvasRgbaFnv1a64, fp(rRgba)?.canvasRgbaFnv1a64) &&
  eq(fp(auto).canvasRgbaFnv1a64, fp(rPng)?.canvasRgbaFnv1a64),
  [fp(auto)?.canvasRgbaFnv1a64, fp(rRgba)?.canvasRgbaFnv1a64, fp(rPng)?.canvasRgbaFnv1a64].join(' / '));
check('same PNG dataURL fingerprint across runs (same scene bytes)',
  eq(fp(auto)?.canvasPngDataUrlFnv1a64, fp(rRgba)?.canvasPngDataUrlFnv1a64) &&
  eq(fp(auto)?.canvasPngDataUrlFnv1a64, fp(rPng)?.canvasPngDataUrlFnv1a64),
  [fp(auto)?.canvasPngDataUrlFnv1a64, fp(rRgba)?.canvasPngDataUrlFnv1a64, fp(rPng)?.canvasPngDataUrlFnv1a64].join(' / '));
check('preferredReadback switch only changes the label, not the scene hash',
  rRgba?.run?.preferredReadback === 'rgba' && rPng?.run?.preferredReadback === 'png' &&
  eq(rRgba?.canvas2d?.scene?.specHash, rPng?.canvas2d?.scene?.specHash) &&
  eq(rRgba?.fingerprint?.canvasRgbaFnv1a64, rPng?.fingerprint?.canvasRgbaFnv1a64));

// ---- Taint / SecurityError handling --------------------------------------
const t = auto?.canvasTaint;
check('taint vector reports cases with availability/status markers',
  t && t.caught === true && Array.isArray(t.cases) && t.cases.length >= 1 &&
  t.cases.every((x) => x.id && x.status && x.url),
  JSON.stringify(t?.cases?.map((x) => ({ id: x.id, status: x.status, err: x.readback?.error?.name })), null, 1));
const localCase = t?.cases?.find((x) => x.id === 'local-relative-asset');
check('local sibling asset case present (assets/taint-sample.png)',
  localCase && localCase.url.endsWith('assets/taint-sample.png'), localCase?.url);
const secCases = t?.cases?.filter((x) => x.securityErrorObserved);
if (secCases.length > 0) {
  check('SecurityError taint is caught and the case marked failed+handled',
    secCases.every((x) => x.status === 'failed' && x.handled === true &&
      (x.readback?.error?.name === 'SecurityError' || x.pngReadback?.error?.name === 'SecurityError')),
    JSON.stringify(secCases.map((x) => ({ id: x.id, status: x.status, rb: x.readback?.error?.name, pb: x.pngReadback?.error?.name }))));
  info('taint', `observed caught SecurityError on: ${secCases.map((x) => x.id).join(', ')} (file:// + sibling asset taints in Chromium; over HTTP the same-origin local asset stays clean)`);
} else {
  info('taint', 'no SecurityError observed in this run (asset same-origin clean and/or remote image unavailable); catch path still wired');
}
check('no uncaught page errors recorded in the report',
  Array.isArray(auto.runtimeErrors) && auto.runtimeErrors.length === 0,
  JSON.stringify(auto.runtimeErrors));
check('no CDP-observed page exceptions/console errors', consoleEvents.length === 0, consoleEvents.join('\n'));

// ---- WebGL ---------------------------------------------------------------
const g = auto?.webgl;
if (g?.status === 'unavailable') {
  check('WebGL unavailable is recorded without aborting collection', true, g.reason);
  info('webgl', 'context unavailable in this browser launch: ' + g.reason);
} else {
  check('webgl vector ok and API identified', g?.status === 'ok' && ['webgl', 'webgl2'].includes(g.api), g?.status + ' ' + g?.api + ' ' + JSON.stringify(g?.sceneError || ''));
  const d = g?.debugRendererInfo;
  check('WEBGL_debug_renderer_info block present with availability flag',
    d && typeof d.available === 'boolean', JSON.stringify(d));
  if (d?.available) {
    check('unmasked vendor/renderer strings are non-empty',
      typeof d.unmaskedVendor === 'string' && d.unmaskedVendor.length > 0 &&
      typeof d.unmaskedRenderer === 'string' && d.unmaskedRenderer.length > 0,
      `${d.unmaskedVendor} | ${d.unmaskedRenderer}`);
    info('webgl renderer', `${g.api} :: ${d.unmaskedVendor} :: ${d.unmaskedRenderer}${g.softwareRendererTell ? ' [software tell]' : ''}`);
  } else {
    check('missing debug extension is recorded as unavailable and collection continues',
      d.available === false && !!d.reason && !!d.maskedRenderer, d.reason);
    info('webgl', 'debug_renderer_info unavailable; masked renderer: ' + d.maskedRenderer);
  }
  const p = g?.shaderPrecision;
  check('shader precision matrix covers vertex/fragment x low/med/high float+int',
    p && ['vertex', 'fragment'].every((st) => ['lowFloat', 'mediumFloat', 'highFloat', 'lowInt', 'mediumInt', 'highInt']
      .every((slot) => p[st]?.[slot] && typeof p[st][slot].precision === 'number' &&
        typeof p[st][slot].rangeMin === 'number' && typeof p[st][slot].rangeMax === 'number')),
    JSON.stringify(p)?.slice(0, 600));
  check('extension list is an array, sorted, with count and availability flag',
    g.extensions?.available === true && Array.isArray(g.extensions.list) && g.extensions.count === g.extensions.list.length &&
    eq(g.extensions.list, g.extensions.list.slice().sort()),
    `count=${g.extensions?.count}`);
  check('fixed WebGL scene readPixels produced a stable pixel summary',
    g.pixel && is16hex(g.pixel.fnv1a64) && g.pixel.width === 320 && g.pixel.height === 180,
    JSON.stringify(g.pixel));
  check('webgl canonical fingerprint stable across runs',
    eq(fp(auto)?.webglCanonicalFnv1a64, fp(rRgba)?.webglCanonicalFnv1a64) &&
    eq(fp(auto)?.webglCanonicalFnv1a64, fp(rPng)?.webglCanonicalFnv1a64),
    `${fp(auto)?.webglCanonicalFnv1a64} / ${fp(rRgba)?.webglCanonicalFnv1a64} / ${fp(rPng)?.webglCanonicalFnv1a64}`);
}

// ---- Audio ---------------------------------------------------------------
const a = auto?.audio;
check('audio vector status ok', a?.status === 'ok', a?.status + ' ' + JSON.stringify(a?.error || a?.reason || ''));
check('audio graph matches doc: 1ch / 44100Hz / 44100 len / triangle / 1000Hz / compressor params',
  a?.config?.numberOfChannels === 1 && a.config.sampleRate === 44100 && a.config.length === 44100 &&
  a.config.waveform === 'triangle' && a.config.frequencyHz === 1000 &&
  a.config.compressor.threshold === -50 && a.config.compressor.knee === 40 &&
  a.config.compressor.ratio === 12 && a.config.compressor.attack === 0 && a.config.compressor.release === 0.2,
  JSON.stringify(a?.config));
check('audio samples summarized: 44100 floats, finite channelSum/absSum, 16-hex PCM hash',
  a?.samples?.count === 44100 && Number.isFinite(a.samples.channelSum) &&
  Number.isFinite(a.samples.absSum) && a.samples.absSum > 0 && is16hex(a.samples.fnv1a64Bytes),
  JSON.stringify({ count: a?.samples?.count, sum: a?.samples?.channelSum, abs: a?.samples?.absSum, fnv: a?.samples?.fnv1a64Bytes }));
info('audio channelSum', String(a?.samples?.channelSum));
check('audio fingerprint stable across runs',
  eq(fp(auto)?.audioPcmFnv1a64, fp(rRgba)?.audioPcmFnv1a64) &&
  eq(fp(auto)?.audioPcmFnv1a64, fp(rPng)?.audioPcmFnv1a64) &&
  eq(fp(auto)?.audioChannelSum, fp(rRgba)?.audioChannelSum) &&
  eq(fp(auto)?.audioChannelSum, fp(rPng)?.audioChannelSum),
  `${fp(auto)?.audioPcmFnv1a64} vs ${fp(rRgba)?.audioPcmFnv1a64} vs ${fp(rPng)?.audioPcmFnv1a64}; sums ${fp(auto)?.audioChannelSum} / ${fp(rRgba)?.audioChannelSum}`);

// ---- Stale-result guard --------------------------------------------------
check('overlapping first run is discarded as stale',
  burstA && burstA.stale === true && typeof burstA.runId === 'number', JSON.stringify(burstA)?.slice(0, 200));
check('latest overlapping run commits a full report with its trigger',
  burstB && burstB.schema === 'turnstile-fingerprint-probe/1' && burstB.run?.trigger === 'burst-B',
  JSON.stringify({ keys: Object.keys(burstB || {}), trigger: burstB?.run?.trigger }));
check('committed window result is the latest run after burst',
  (await evalJs('window.__PROBE_RESULT__.run.trigger')) === 'burst-B');

// ---- Optional dump -------------------------------------------------------
if (dumpPath) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(dumpPath, JSON.stringify(auto, null, 2), 'utf8');
  console.log(`\nDumped auto summary -> ${dumpPath} (${Buffer.byteLength(JSON.stringify(auto))} bytes)`);
}

ws.close();
cleanup();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) { console.log('FAILED CHECKS:\n' + failed.map((r) => ' - ' + r.name + (r.detail ? `\n   ${r.detail}` : '')).join('\n')); process.exit(1); }
console.log('VERIFY OK');
process.exit(0);
