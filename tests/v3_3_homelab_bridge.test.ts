import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { SerialMultiplexer } from '../bridge/serialMux.ts';
import { BRIDGE_VERSION } from '../bridge/version.ts';
import {
  buildSerialByIdMap,
  isOriginAllowed,
  isTokenValid,
  mergeLinuxByIdPorts,
  resolveStaticPath,
} from '../bridge/httpServer.ts';
import {
  appendBridgeToken,
  describeBridgeConnectionError,
  getBrowserContextWarnings,
  redactBridgeUrl,
  resolveDefaultBridgeWsUrl,
  resolveEffectiveBridgeWsUrl,
} from '../src/lib/bridgeUrl.ts';

function rawHttpGet(
  port: number,
  rawPath: string,
  method = 'GET',
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, path: rawPath, method, headers },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function connectWsExpectStatus(
  url: string,
  headers?: Record<string, string>,
): Promise<{ opened: boolean; statusCode?: number; firstMessage?: any }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    let done = false;

    ws.on('open', () => {
      ws.once('message', (data) => {
        if (!done) {
          done = true;
          const parsed = JSON.parse(data.toString());
          ws.close();
          resolve({ opened: true, firstMessage: parsed });
        }
      });
    });

    ws.on('unexpected-response', (_req, res) => {
      if (!done) {
        done = true;
        res.resume();
        resolve({ opened: false, statusCode: res.statusCode });
      }
    });

    ws.on('error', () => {
      if (!done) {
        done = true;
        resolve({ opened: false });
      }
    });
  });
}

describe('OpenSerial Studio v3.3 — Pure Bridge URL, Security & Linux by-id Helpers', () => {
  it('resolves default Bridge WS URL across Tailscale HTTPS, LAN HTTP, Vite dev, localhost, and public static hosts', () => {
    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'https:',
        host: 'homelab.example.ts.net',
        hostname: 'homelab.example.ts.net',
      }),
      'wss://homelab.example.ts.net/ws',
    );

    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'http:',
        host: '192.0.2.219:8765',
        hostname: '192.0.2.219',
      }),
      'ws://192.0.2.219:8765/ws',
    );

    // Vite dev & preview use same-origin /ws proxy
    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'http:',
        host: 'localhost:5173',
        hostname: 'localhost',
      }),
      'ws://localhost:5173/ws',
    );

    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'http:',
        host: '127.0.0.1:8765',
        hostname: '127.0.0.1',
      }),
      'ws://127.0.0.1:8765/ws',
    );

    // Public static showcase hosts fall back to the developer's local bridge
    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'https:',
        host: 'openserial-studio.pages.dev',
        hostname: 'openserial-studio.pages.dev',
      }),
      'ws://127.0.0.1:8765',
    );

    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'https:',
        host: 'app.example.workers.dev',
        hostname: 'app.example.workers.dev',
      }),
      'ws://127.0.0.1:8765',
    );

    assert.equal(
      resolveDefaultBridgeWsUrl({
        protocol: 'https:',
        host: 'ptai-eng.github.io',
        hostname: 'ptai-eng.github.io',
      }),
      'ws://127.0.0.1:8765',
    );
  });

  it('respects custom override URL, appends & redacts tokens cleanly, and distinguishes Mixed Content vs loopback', () => {
    const loc = {
      protocol: 'https:',
      host: 'homelab.example.ts.net',
      hostname: 'homelab.example.ts.net',
    };
    assert.equal(resolveEffectiveBridgeWsUrl('', loc), 'wss://homelab.example.ts.net/ws');
    assert.equal(
      resolveEffectiveBridgeWsUrl('wss://custom.example/ws', loc),
      'wss://custom.example/ws',
    );

    const withToken = appendBridgeToken('wss://homelab.example.ts.net/ws', 'super-secret');
    assert.equal(withToken, 'wss://homelab.example.ts.net/ws?token=super-secret');
    assert.equal(redactBridgeUrl(withToken), 'wss://homelab.example.ts.net/ws');

    const mixedErr = describeBridgeConnectionError('ws://192.0.2.219:8765/ws', 'https:', false);
    assert.match(mixedErr, /Mixed Content/i);

    const loopbackErr = describeBridgeConnectionError('ws://127.0.0.1:8765', 'https:', false);
    assert.doesNotMatch(loopbackErr, /Mixed Content/i);
    assert.match(loopbackErr, /Local Network Access/i);
  });

  it('detects insecure HTTP and non-Chromium browser context warnings accurately', () => {
    const httpWarnings = getBrowserContextWarnings({
      isSecureContext: false,
      hasSerial: false,
      protocol: 'http:',
    });
    assert.equal(httpWarnings.length, 1);
    assert.equal(httpWarnings[0].id, 'insecure_context');

    const firefoxWarnings = getBrowserContextWarnings({
      isSecureContext: true,
      hasSerial: false,
      protocol: 'https:',
    });
    assert.equal(firefoxWarnings.length, 1);
    assert.equal(firefoxWarnings[0].id, 'no_web_serial');

    const okWarnings = getBrowserContextWarnings({
      isSecureContext: true,
      hasSerial: true,
      protocol: 'https:',
    });
    assert.equal(okWarnings.length, 0);
  });

  it('validates WS Origin allowlist and constant-time token checks', () => {
    // Non-browser client without Origin header
    assert.equal(isOriginAllowed(undefined, ['127.0.0.1:8765'], []), true);
    // Same-origin via Tailscale Serve Host / X-Forwarded-Host (with or without :443)
    assert.equal(
      isOriginAllowed('https://homelab.example.ts.net', ['127.0.0.1:8765', 'homelab.example.ts.net'], []),
      true,
    );
    assert.equal(
      isOriginAllowed('https://homelab.example.ts.net', ['homelab.example.ts.net:443'], []),
      true,
    );
    // Loopback Vite dev
    assert.equal(isOriginAllowed('http://localhost:5173', ['127.0.0.1:8765'], []), true);
    // Arbitrary external site (CSWSH blocked)
    assert.equal(isOriginAllowed('https://evil.example', ['127.0.0.1:8765'], []), false);
    // Explicitly allowed static showcase origin
    assert.equal(
      isOriginAllowed('https://openserial-studio.pages.dev', ['127.0.0.1:8765'], ['https://openserial-studio.pages.dev/']),
      true,
    );

    assert.equal(isTokenValid(null, null, undefined), true);
    assert.equal(isTokenValid('secret123', null, undefined), false);
    assert.equal(isTokenValid('secret123', 'wrong', undefined), false);
    assert.equal(isTokenValid('secret123', 'secret123', undefined), true);
    assert.equal(isTokenValid('secret123', null, 'Bearer secret123'), true);
  });

  it('rejects path-traversal segments and builds Linux /dev/serial/by-id mappings', () => {
    const root = path.resolve(tmpdir(), 'oss-static-root');
    assert.equal(resolveStaticPath(root, '/../../etc/passwd').kind, 'forbidden');
    assert.equal(resolveStaticPath(root, '/%2e%2e/package.json').kind, 'forbidden');
    assert.equal(resolveStaticPath(root, '/assets/..\\..\\secret.txt').kind, 'forbidden');
    assert.equal(resolveStaticPath(root, '/index.html\0.png').kind, 'forbidden');
    assert.equal(resolveStaticPath(root, '/assets/app.js').kind, 'ok');

    const byIdMap = buildSerialByIdMap([
      {
        linkPath: '/dev/serial/by-id/usb-Silicon_Labs_CP2102_0001-if00-port0',
        targetPath: '/dev/ttyUSB0',
      },
      {
        linkPath: '/dev/serial/by-id/usb-STMicroelectronics_STLink_1234-if02',
        targetPath: '/dev/ttyACM0',
      },
    ]);

    const merged = mergeLinuxByIdPorts(
      [
        { path: 'sim://dsp_harmonics', isVirtual: true },
        { path: '/dev/ttyUSB0', manufacturer: 'Silicon Labs', isVirtual: false },
      ],
      byIdMap,
    );

    assert.equal(merged.length, 3);
    assert.equal(merged[0].path, 'sim://dsp_harmonics');
    assert.equal(merged[1].path, '/dev/serial/by-id/usb-Silicon_Labs_CP2102_0001-if00-port0');
    assert.equal(merged[1].byIdPath, '/dev/serial/by-id/usb-Silicon_Labs_CP2102_0001-if00-port0');
    assert.match(merged[1].label ?? '', /ttyUSB0/);
    assert.equal(merged[2].path, '/dev/serial/by-id/usb-STMicroelectronics_STLink_1234-if02');
  });
});

describe('OpenSerial Studio v3.3 — Unified Single-Port HTTP + WS Bridge Integration', () => {
  let tmpDist: string;
  let mux: SerialMultiplexer;
  const AUTH_TOKEN = 'lab-token-42';

  before(async () => {
    tmpDist = mkdtempSync(path.join(tmpdir(), 'openserial-dist-'));
    mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
    writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body>OpenSerial SPA</body></html>');
    writeFileSync(path.join(tmpDist, 'manifest.webmanifest'), '{"name":"OpenSerial Studio"}');
    writeFileSync(path.join(tmpDist, 'assets', 'main-abc123.js'), 'console.log("ok");');

    mux = new SerialMultiplexer({
      wsHost: '127.0.0.1',
      wsPort: 0,
      staticDir: tmpDist,
      authToken: AUTH_TOKEN,
      allowedOrigins: ['https://openserial-studio.pages.dev'],
    });
    await mux.startServer();
  });

  after(async () => {
    await mux.stopServer();
    rmSync(tmpDist, { recursive: true, force: true });
  });

  it('serves static dist/ with PWA-safe cache headers, SPA fallback, /api/health, and 403 path traversal guard', async () => {
    const rootRes = await rawHttpGet(mux.wsPort, '/');
    assert.equal(rootRes.status, 200);
    assert.match(String(rootRes.headers['content-type']), /text\/html/);
    assert.equal(rootRes.headers['cache-control'], 'no-cache');
    assert.match(rootRes.body, /OpenSerial SPA/);

    const assetRes = await rawHttpGet(mux.wsPort, '/assets/main-abc123.js');
    assert.equal(assetRes.status, 200);
    assert.match(String(assetRes.headers['content-type']), /text\/javascript/);
    assert.equal(assetRes.headers['cache-control'], 'public, max-age=31536000, immutable');

    const manifestRes = await rawHttpGet(mux.wsPort, '/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.match(String(manifestRes.headers['content-type']), /application\/manifest\+json/);
    assert.equal(manifestRes.headers['cache-control'], 'no-cache');

    // Extensionless route falls back to index.html
    const spaRes = await rawHttpGet(mux.wsPort, '/workspace/bench-1');
    assert.equal(spaRes.status, 200);
    assert.match(spaRes.body, /OpenSerial SPA/);

    // Missing file with extension returns 404
    const missingAssetRes = await rawHttpGet(mux.wsPort, '/assets/does-not-exist.js');
    assert.equal(missingAssetRes.status, 404);

    // Path traversal attempts return 403
    const rawTraversal = await rawHttpGet(mux.wsPort, '/../../package.json');
    assert.equal(rawTraversal.status, 403);
    const encTraversal = await rawHttpGet(mux.wsPort, '/%2e%2e/package.json');
    assert.equal(encTraversal.status, 403);

    // Unauthenticated health endpoint hides hardware metadata when authToken is configured
    const unauthHealthRes = await rawHttpGet(mux.wsPort, '/api/health');
    assert.equal(unauthHealthRes.status, 200);
    assert.deepEqual(JSON.parse(unauthHealthRes.body), { ok: true });

    // Authenticated health endpoint returns live bridge metadata with synced version
    const healthRes = await rawHttpGet(mux.wsPort, '/api/health', 'GET', {
      Authorization: `Bearer ${AUTH_TOKEN}`,
    });
    assert.equal(healthRes.status, 200);
    const health = JSON.parse(healthRes.body);
    assert.equal(health.ok, true);
    assert.equal(health.version, BRIDGE_VERSION);
    assert.equal(health.status, 'disconnected');
    assert.equal(health.activePort, null);
    assert.equal(typeof health.clients, 'number');
  });

  it('enforces WS upgrade path, Origin allowlist (CSWSH), and auth token on both /ws and /', async () => {
    // Reject missing token (401)
    const noToken = await connectWsExpectStatus(`ws://127.0.0.1:${mux.wsPort}/ws`);
    assert.equal(noToken.opened, false);
    assert.equal(noToken.statusCode, 401);

    // Reject wrong token (401)
    const badToken = await connectWsExpectStatus(`ws://127.0.0.1:${mux.wsPort}/ws?token=wrong`);
    assert.equal(badToken.opened, false);
    assert.equal(badToken.statusCode, 401);

    // Reject unknown WS path (404)
    const badPath = await connectWsExpectStatus(
      `ws://127.0.0.1:${mux.wsPort}/unknown?token=${AUTH_TOKEN}`,
    );
    assert.equal(badPath.opened, false);
    assert.equal(badPath.statusCode, 404);

    // Reject untrusted external Origin (403 CSWSH guard)
    const evilOrigin = await connectWsExpectStatus(
      `ws://127.0.0.1:${mux.wsPort}/ws?token=${AUTH_TOKEN}`,
      { Origin: 'https://evil.example' },
    );
    assert.equal(evilOrigin.opened, false);
    assert.equal(evilOrigin.statusCode, 403);

    // Accept /ws with query token & allowed Origin
    const okWs = await connectWsExpectStatus(
      `ws://127.0.0.1:${mux.wsPort}/ws?token=${AUTH_TOKEN}`,
      { Origin: 'https://openserial-studio.pages.dev' },
    );
    assert.equal(okWs.opened, true);
    assert.equal(okWs.firstMessage?.type, 'status');

    // Accept legacy root / with Bearer token & Tailscale X-Forwarded-Host same-origin
    const okLegacy = await connectWsExpectStatus(`ws://127.0.0.1:${mux.wsPort}/`, {
      Authorization: `Bearer ${AUTH_TOKEN}`,
      Origin: 'https://homelab.example.ts.net',
      'X-Forwarded-Host': 'homelab.example.ts.net',
    });
    assert.equal(okLegacy.opened, true);
    assert.equal(okLegacy.firstMessage?.type, 'status');
  });
});
