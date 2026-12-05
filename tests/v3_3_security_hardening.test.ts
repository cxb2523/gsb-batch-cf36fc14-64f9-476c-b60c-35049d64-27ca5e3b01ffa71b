import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { SerialMultiplexer } from '../bridge/serialMux.ts';
import {
  isAllowedLinuxRealDevicePath,
  isHostAllowed,
  isOriginAllowed,
  isValidBaudRate,
} from '../bridge/httpServer.ts';
import {
  MAX_PARSE_LINE_LEN,
  MAX_WIDGET_CHANNELS,
  extractWidgetsFromBatch,
  parseSerialPayloadDetailed,
  type WidgetConfig,
} from '../src/lib/parser.ts';
import { escapeCsvCell } from '../src/hooks/useDataLogger.ts';
import {
  generateArduinoCode,
  generateArduinoPlotterCode,
  generateMicroPythonCode,
  generateSTM32Code,
} from '../src/lib/codegen/index.ts';
import { parseWorkspaceProfile } from '../src/lib/workspace.ts';
import { extractPixelsFromJson } from '../src/lib/framebuffer.ts';
import {
  appendBridgeToken,
  describeBridgeConnectionError,
  isValidBridgeWsUrl,
} from '../src/lib/bridgeUrl.ts';

function httpGetWithHeaders(
  port: number,
  reqPath: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString();
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('OpenSerial Studio v3.3 — Security Hardening Regression Suite', () => {
  describe('[H-01 / M-02] Bridge Port Allowlist, Baud Validation & CSWSH / DNS Rebinding Guard', () => {
    it('rejects arbitrary device paths (/dev/pts/0, /etc/passwd), unknown sim://, and invalid baud rates', async () => {
      assert.equal(isValidBaudRate(115200), true);
      assert.equal(isValidBaudRate(921600), true);
      assert.equal(isValidBaudRate(0), false);
      assert.equal(isValidBaudRate(-1), false);
      assert.equal(isValidBaudRate(NaN), false);
      assert.equal(isValidBaudRate(10_000_000), false);
      assert.equal(isValidBaudRate('115200'), false);

      assert.equal(isAllowedLinuxRealDevicePath('/dev/ttyUSB0'), true);
      assert.equal(isAllowedLinuxRealDevicePath('/dev/ttyACM0'), true);
      assert.equal(isAllowedLinuxRealDevicePath('/dev/ttyS0'), true);
      assert.equal(isAllowedLinuxRealDevicePath('/dev/pts/0'), false);
      assert.equal(isAllowedLinuxRealDevicePath('/dev/sda'), false);
      assert.equal(isAllowedLinuxRealDevicePath('/etc/passwd'), false);

      const mux = new SerialMultiplexer({ wsPort: 0 });
      assert.equal(await mux.connectPort('/dev/pts/0', 115200), false);
      assert.equal(await mux.connectPort('/etc/passwd', 115200), false);
      assert.equal(await mux.connectPort('sim://unknown_evil', 115200), false);
      assert.equal(await mux.connectPort('sim://dsp_harmonics', -9600), false);
      assert.equal(await mux.connectPort('sim://dsp_harmonics', 115200), true);
      mux.disconnect();
    });

    it('blocks DNS rebinding Host self-reference, http://*.ts.net spoofing, and production loopback origins', () => {
      // DNS rebinding: attacker.example resolves to 127.0.0.1 and matches Host === Origin
      assert.equal(isHostAllowed('evil.example:8765'), false);
      assert.equal(isOriginAllowed('http://evil.example:8765', ['evil.example:8765'], []), false);
      assert.equal(isOriginAllowed('https://evil.example', ['evil.example'], []), false);

      // Tailscale Serve terminates HTTPS; plaintext http://*.ts.net must be rejected
      assert.equal(
        isOriginAllowed('http://homelab.example.ts.net', ['homelab.example.ts.net'], []),
        false,
      );
      assert.equal(
        isOriginAllowed('https://homelab.example.ts.net', ['homelab.example.ts.net'], []),
        true,
      );

      // In production / behind proxy, arbitrary localhost origins must be blocked
      assert.equal(
        isOriginAllowed('http://localhost:3000', ['127.0.0.1:8765', 'homelab.example.ts.net'], [], {
          allowLoopbackOrigins: false,
        }),
        false,
      );
      // Explicit --allow-origin still passes in production
      assert.equal(
        isOriginAllowed(
          'https://openserial-studio.pages.dev',
          ['127.0.0.1:8765'],
          ['https://openserial-studio.pages.dev'],
          { allowLoopbackOrigins: false },
        ),
        true,
      );
    });
  });

  describe('[H-02 / M-03 / L-02 / L-03] Bridge Daemon Resilience, Headers & Auth Health', () => {
    let tmpDist: string;
    let mux: SerialMultiplexer;
    const TOKEN = 'audit-token-99';

    before(async () => {
      tmpDist = mkdtempSync(path.join(tmpdir(), 'oss-sec-dist-'));
      writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body>ok</body></html>');
      mux = new SerialMultiplexer({
        wsHost: '127.0.0.1',
        wsPort: 0,
        staticDir: tmpDist,
        authToken: TOKEN,
        allowedOrigins: ['https://openserial-studio.pages.dev'],
        maxWsClients: 2,
        maxWsPayloadBytes: 4096,
      });
      await mux.startServer();
    });

    after(async () => {
      await mux.stopServer();
      rmSync(tmpDist, { recursive: true, force: true });
    });

    it('emits CSP/X-Frame-Options/Permissions-Policy headers, blocks untrusted Host, and hides activePort on unauth /api/health', async () => {
      const staticRes = await httpGetWithHeaders(mux.wsPort, '/');
      assert.equal(staticRes.status, 200);
      assert.equal(staticRes.headers['x-frame-options'], 'DENY');
      assert.equal(staticRes.headers['x-content-type-options'], 'nosniff');
      assert.match(String(staticRes.headers['content-security-policy']), /frame-ancestors 'none'/);
      assert.match(String(staticRes.headers['permissions-policy']), /serial=\(self\)/);

      // DNS rebinding Host rejected
      const badHost = await httpGetWithHeaders(mux.wsPort, '/api/health', {
        Host: 'rebind.evil.example:8765',
      });
      assert.equal(badHost.status, 403);

      // Unauthenticated /api/health hides hardware metadata when authToken is configured
      const unauthHealth = await httpGetWithHeaders(mux.wsPort, '/api/health');
      assert.equal(unauthHealth.status, 200);
      const unauthBody = JSON.parse(unauthHealth.body);
      assert.deepEqual(unauthBody, { ok: true });

      // Authenticated /api/health returns full bridge metadata
      const authHealth = await httpGetWithHeaders(mux.wsPort, '/api/health', {
        Authorization: `Bearer ${TOKEN}`,
      });
      assert.equal(authHealth.status, 200);
      const authBody = JSON.parse(authHealth.body);
      assert.equal(authBody.ok, true);
      assert.equal('activePort' in authBody, true);
    });

    it('survives malformed WebSocket frames (no unhandled error crash) and enforces maxPayload & TX caps', async () => {
      // Open raw TCP upgrade and inject a malformed WS frame (RSV1 set without compression)
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: mux.wsPort }, () => {
          const key = Buffer.from('0123456789abcdef').toString('base64');
          sock.write(
            `GET /ws?token=${TOKEN} HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${mux.wsPort}\r\n` +
              `Upgrade: websocket\r\n` +
              `Connection: Upgrade\r\n` +
              `Sec-WebSocket-Key: ${key}\r\n` +
              `Sec-WebSocket-Version: 13\r\n\r\n`,
          );
        });
        let upgraded = false;
        sock.on('data', (chunk) => {
          if (!upgraded && chunk.toString().includes('101 Switching Protocols')) {
            upgraded = true;
            // Masked frame with invalid RSV1 bit (0xC1) triggers ws Receiver error
            sock.write(Buffer.from([0xc1, 0x82, 0x11, 0x22, 0x33, 0x44, 0x00, 0x00]));
          }
        });
        sock.on('close', () => resolve());
        sock.on('error', () => resolve());
        setTimeout(() => {
          sock.destroy();
          reject(new Error('Expected server to close malformed WS socket'));
        }, 2000);
      });

      // Server MUST still be alive and responsive!
      const stillAlive = await httpGetWithHeaders(mux.wsPort, '/api/health');
      assert.equal(stillAlive.status, 200);

      // Oversized TX commands and raw hex frames are rejected
      assert.equal(mux.sendCommand('A'.repeat(5000)), false);
      assert.equal(mux.sendRawBytes(new Uint8Array(5000)), false);

      // Verify ws client cap (maxWsClients = 2) rejects 3rd client with 503
      const ws1 = new WebSocket(`ws://127.0.0.1:${mux.wsPort}/ws?token=${TOKEN}`);
      const ws2 = new WebSocket(`ws://127.0.0.1:${mux.wsPort}/ws?token=${TOKEN}`);
      await Promise.all([
        new Promise<void>((r) => ws1.once('open', () => r())),
        new Promise<void>((r) => ws2.once('open', () => r())),
      ]);
      const thirdStatus = await new Promise<number>((resolve) => {
        const ws3 = new WebSocket(`ws://127.0.0.1:${mux.wsPort}/ws?token=${TOKEN}`);
        ws3.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws3.once('open', () => {
          ws3.close();
          resolve(101);
        });
      });
      assert.equal(thirdStatus, 503);
      ws1.close();
      ws2.close();
    });
  });

  describe('[M-01] CSV Formula Injection Neutralization', () => {
    it('neutralizes formula prefixes (=, +, -, @, tab, CR, leading spaces) while keeping finite numbers numeric', () => {
      assert.equal(escapeCsvCell(-37.5), '-37.5');
      assert.equal(escapeCsvCell(0), '0');
      assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
      assert.equal(escapeCsvCell('+1+1'), "'+1+1");
      assert.equal(escapeCsvCell('-1+1'), "'-1+1");
      assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
      assert.equal(escapeCsvCell('  =HYPERLINK("https://evil")'), '"\'  =HYPERLINK(""https://evil"")"');
      assert.equal(escapeCsvCell('\t=1+1'), "'\t=1+1");
      assert.equal(escapeCsvCell('line1\rline2'), '"line1\rline2"');
      assert.equal(escapeCsvCell('Temp_C'), 'Temp_C');
    });
  });

  describe('[M-04 / M-05] Linear-Time Parser (No ReDoS), Channel Caps & Prototype-Key Safety', () => {
    it('rejects oversized lines and parses crafted adversarial plotter input in O(N) (< 50ms)', () => {
      const overCap = 'a=1,' + 'b=2,'.repeat(MAX_PARSE_LINE_LEN);
      assert.equal(parseSerialPayloadDetailed(overCap), null);

      const adversarial = 'a=1 ' + ' '.repeat(3000) + 'a'.repeat(3000);
      const t0 = performance.now();
      const res = parseSerialPayloadDetailed(adversarial);
      const elapsedMs = performance.now() - t0;
      assert.equal(res, null);
      assert.ok(elapsedMs < 50, `Expected linear O(N) < 50ms, got ${elapsedMs.toFixed(2)}ms`);
    });

    it('drops __proto__/constructor/prototype keys, ignores inherited unit methods, and enforces MAX_WIDGET_CHANNELS', () => {
      const frame = parseSerialPayloadDetailed('{"__proto__": 1, "constructor": 2, "toString": 42, "Temp": 25.4}');
      assert.ok(frame);
      assert.equal(Object.prototype.hasOwnProperty.call(frame.values, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(frame.values, 'constructor'), false);
      assert.equal(frame.values['Temp'], 25.4);

      const widgets = extractWidgetsFromBatch([frame], new Map<string, WidgetConfig>());
      const toStringWidget = widgets.get('toString');
      if (toStringWidget) {
        assert.notEqual(typeof toStringWidget.unit, 'function');
      }

      // Channel cardinality cap
      let capped = new Map<string, WidgetConfig>();
      const manyFrames = Array.from({ length: MAX_WIDGET_CHANNELS + 20 }, (_, i) =>
        parseSerialPayloadDetailed(`{"ch_${i}": ${i}}`)!,
      );
      capped = extractWidgetsFromBatch(manyFrames, capped);
      assert.equal(capped.size, MAX_WIDGET_CHANNELS);

      // Workspace import strips dangerous prototype keys
      const parsed = parseWorkspaceProfile(
        JSON.stringify({
          controls: [
            { id: '__proto__', type: 'button', group: 'toString' },
            { id: 'LED_1', type: 'button', group: 'toString' },
          ],
          widgetPrefs: { __proto__: 'bar', constructor: 'gauge', Temp: 'fft' },
        }),
      );
      assert.ok(parsed);
      assert.equal(parsed.controls.length, 1);
      assert.equal(parsed.controls[0].id, 'LED_1');
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.widgetPrefs, 'constructor'), false);
      assert.equal(parsed.widgetPrefs['Temp'], 'fft');

      // Framebuffer coreId clamped to 0..63
      const px = extractPixelsFromJson({ x: 1, y: 2, r: 10, g: 20, b: 30, core: 99999 });
      assert.equal(px[0].coreId, 63);
    });
  });

  describe('[M-06] Auto Code Generator Escaping & STM32 snprintf Clamping', () => {
    it('neutralizes quote/newline/format-string payloads across all 4 firmware targets', () => {
      const evilWidgets = ['Temp"] = 0; evil();\n//%s%n'];
      const evilControls = [{ id: 'ctrl"\n#include "/etc/passwd"', type: 'button' as const }];

      const arduino = generateArduinoCode(evilWidgets, evilControls);
      assert.doesNotMatch(arduino, /\nevil\(\);/);
      assert.doesNotMatch(arduino, /\n#include "\/etc\/passwd"/);

      const plotter = generateArduinoPlotterCode(evilWidgets, evilControls);
      assert.doesNotMatch(plotter, /\n#include "\/etc\/passwd"/);

      const stm32 = generateSTM32Code(evilWidgets, evilControls);
      assert.match(stm32, /%%s%%n/);
      assert.match(stm32, /\(\(size_t\)len >= sizeof\(txBuf\)\)/);
      assert.doesNotMatch(stm32, /\n#include "\/etc\/passwd"/);

      const py = generateMicroPythonCode(evilWidgets, evilControls);
      assert.doesNotMatch(py, /\n#include "\/etc\/passwd"/);
    });
  });

  describe('[L-02 / L-03] Bridge WS URL Scheme Validation & public/_headers Policy', () => {
    it('rejects non-ws/wss schemes and refuses to append tokens to http:// or javascript: URLs', () => {
      assert.equal(isValidBridgeWsUrl('ws://127.0.0.1:8765/ws'), true);
      assert.equal(isValidBridgeWsUrl('wss://homelab.example.ts.net/ws'), true);
      assert.equal(isValidBridgeWsUrl('http://evil.example/ws'), false);
      assert.equal(isValidBridgeWsUrl('javascript:alert(1)'), false);

      assert.equal(appendBridgeToken('http://evil.example/ws', 'secret'), 'http://evil.example/ws');
      assert.match(
        describeBridgeConnectionError('http://evil.example/ws', 'https:', true),
        /ws:\/\/ or wss:\/\//i,
      );
    });

    it('ships full Cloudflare Pages security headers and root no-cache in public/_headers', () => {
      const headersContent = readFileSync(path.resolve('public/_headers'), 'utf8');
      assert.match(headersContent, /Content-Security-Policy:/);
      assert.match(headersContent, /frame-ancestors 'none'/);
      assert.match(headersContent, /Strict-Transport-Security:/);
      assert.match(headersContent, /X-Frame-Options:\s*DENY/);
      assert.match(headersContent, /X-Content-Type-Options:\s*nosniff/);
      assert.match(headersContent, /Permissions-Policy:.*serial=\(self\)/);
      assert.match(headersContent, /^\/\r?\n\s+Cache-Control:\s*no-cache/m);
    });
  });
});
