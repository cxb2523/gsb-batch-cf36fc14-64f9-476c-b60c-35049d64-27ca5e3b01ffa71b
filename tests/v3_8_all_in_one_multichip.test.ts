import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildStudioHelloCommand,
  buildTabModeCommand,
  describePartialCapabilities,
  isTabSupportedByCaps,
  mapWorkspaceTabToMode,
  parseStudioAnnouncement,
  resolveDesiredStudioMode,
  resolveStudioDeviceOnStatus,
} from '../src/lib/studioSync.ts';
import { parseSerialPayloadDetailed } from '../src/lib/parser.ts';
import {
  generateArduinoAvrAllInOneCode,
  generateEsp32AllInOneCode,
  generateEsp8266AllInOneCode,
  generateMicroPythonAllInOneCode,
  generateStm32AllInOneCode,
} from '../src/lib/codegen/index.ts';
import {
  ESP32_IMAGE_MAGIC_BYTE,
  ESP32_S3_APP_OFFSET,
  ESP32_S3_BOOTLOADER_OFFSET,
  ESP32_S3_BOOT_APP0_OFFSET,
  ESP32_S3_PARTITIONS_OFFSET,
  ESP_CLASSIC_BOOTLOADER_OFFSET,
  SUPPORTED_ESP_CHIPS,
  computeSha256Hex,
  detectSupportedEspChip,
  inspectLocalFirmwareBinary,
  resolvePrebuiltTargetForChip,
  validateFirmwareManifest,
  verifyFirmwarePartSha256,
  type FirmwareManifest,
} from '../src/lib/firmwareManifest.ts';
import { flashAutoDetectPrebuilt } from '../src/lib/espFlasher.ts';

async function makeFakePart(byteFill: number, offset: number, url: string) {
  const bytes = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x04, 0x02, 0x1f, byteFill, byteFill ^ 0x5a]);
  const sha256 = await computeSha256Hex(bytes);
  return {
    bytes,
    part: {
      offset,
      url,
      sha256,
      size: bytes.byteLength,
    },
  };
}

describe('v3.8.0 Phase 1: Universal Runtime Sync Domain & Parser Isolation', () => {
  it('parses valid os_studio announcements and isolates them from telemetry parsing', () => {
    const raw = JSON.stringify({
      os_studio: {
        proto: 1,
        board: 'ESP32-S3',
        caps: ['telemetry', 'rf_wifi', 'rf_ble', 'shield', 'framebuffer', 'rf_wifi', 'unknown_cap'],
        mode: 'wireless',
        version: 'custom-1',
      },
    });

    const parsed = parseStudioAnnouncement(raw, 12345);
    assert.ok(parsed);
    assert.equal(parsed.proto, 1);
    assert.equal(parsed.board, 'ESP32-S3');
    assert.equal(parsed.mode, 'wireless');
    assert.equal(parsed.version, 'custom-1');
    assert.deepEqual(parsed.caps, ['telemetry', 'rf_wifi', 'rf_ble', 'shield', 'framebuffer']);
    assert.equal(parsed.detectedAt, 12345);

    const telemetryOutcome = parseSerialPayloadDetailed(raw, 12345);
    assert.equal(telemetryOutcome, null, 'os_studio frame must not pollute Tab 1 telemetry widgets');
  });

  it('rejects prototype pollution keys and malformed os_studio payloads safely', () => {
    const evilJson =
      '{"os_studio":{"proto":1,"board":"ESP32","caps":["telemetry"],"__proto__":{"polluted":true}}}';
    const parsed = parseStudioAnnouncement(evilJson, 100);
    assert.equal(parsed, null, 'payload containing __proto__ must be rejected cleanly');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    assert.equal(parseStudioAnnouncement('{"os_studio":{"proto":0,"board":"X","caps":[]}}'), null);
    assert.equal(parseStudioAnnouncement('{"os_studio":{"proto":999,"board":"X","caps":[]}}'), null);
    assert.equal(parseStudioAnnouncement('{"os_studio":{"proto":1,"board":"","caps":[]}}')?.board, 'Unknown MCU');
    assert.equal(parseStudioAnnouncement('{"os_studio":"invalid"}'), null);
    assert.equal(parseStudioAnnouncement('not json'), null);
  });

  it('evaluates tab capabilities, partial radio warnings, and store reset on disconnect', () => {
    assert.equal(isTabSupportedByCaps('wireless', ['telemetry', 'shield']).supported, false);
    assert.equal(isTabSupportedByCaps('wireless', ['telemetry', 'rf_wifi']).supported, true);
    assert.match(
      describePartialCapabilities('wireless', ['telemetry', 'rf_wifi']) ?? '',
      /BLE radio is unavailable/i,
    );
    assert.match(
      describePartialCapabilities('wireless', ['telemetry', 'rf_ble']) ?? '',
      /Wi-Fi radio is unavailable/i,
    );
    assert.equal(describePartialCapabilities('wireless', ['rf_wifi', 'rf_ble']), null);

    assert.equal(mapWorkspaceTabToMode('telemetry'), 'telemetry');
    assert.equal(mapWorkspaceTabToMode('console'), null);
    assert.equal(resolveDesiredStudioMode('shield', 'auto'), 'shield');
    assert.equal(resolveDesiredStudioMode('shield', 'all'), 'all');
    assert.equal(resolveDesiredStudioMode('shield', 'off'), null);
    assert.equal(buildTabModeCommand('framebuffer'), '{"cmd":"tab_mode","tab":"framebuffer"}\n');
    assert.equal(buildStudioHelloCommand(), '{"cmd":"studio_hello"}\n');

    const activeDevice = parseStudioAnnouncement(
      '{"os_studio":{"proto":1,"board":"ESP8266","caps":["telemetry","rf_wifi","shield","framebuffer"],"mode":"telemetry"}}',
      500,
    );
    assert.ok(activeDevice);
    assert.equal(resolveStudioDeviceOnStatus('connected', activeDevice), activeDevice);
    assert.equal(resolveStudioDeviceOnStatus('released_for_flash', activeDevice), activeDevice);
    assert.equal(resolveStudioDeviceOnStatus('disconnected', activeDevice), null);

    const storeSource = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'store', 'useStudioStore.ts'),
      'utf8',
    );
    assert.ok(storeSource.includes('resolveStudioDeviceOnStatus'));
  });
});

describe('v3.8.0 Phase 2: Multi-Platform All-in-One Codegen Templates', () => {
  const stripCComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

  it('generates zero-String ESP32 multi-SoC All-in-One sketch without blocking CDC wait or hardcoded versions', () => {
    const code = generateEsp32AllInOneCode();
    assert.ok(code.includes('SOC_WIFI_SUPPORTED'));
    assert.ok(code.includes('CONFIG_BT_ENABLED'));
    assert.ok(code.includes('os_studio'));
    assert.ok(code.includes('tab_mode'));
    assert.ok(code.includes('studio_hello'));
    assert.ok(code.includes('"os_wifi"'));
    assert.ok(code.includes('OSBQ') && code.includes('OSBM') && code.includes('OSB2'));
    assert.ok(code.includes('0xAA') && code.includes('0x55'));
    assert.equal(/while\s*\(\s*!Serial\s*\)/.test(stripCComments(code)), false, 'must not block Native USB CDC');
    assert.equal(/\bString\s+[A-Za-z_]\w*/.test(stripCComments(code)), false, 'must avoid Arduino String heap churn');
    assert.equal(/OpenSerial Studio v3\./i.test(code), false, 'must avoid hardcoded release tag');
    assert.equal(/WiFi\.disconnect\s*\(\s*true\b/.test(stripCComments(code)), false, 'must not disable Wi-Fi PHY on clear/boot (E BOD fix)');
    assert.ok(code.includes('WiFi.disconnect(false, false)'));
    assert.ok(code.includes('WiFi.scanNetworks(true /* async */, true /* show_hidden */, false /* passive */, 120 /* max_ms_per_chan */)'));
    assert.ok(code.includes('coexBlePending') && code.includes('maybeStartPendingCoexBle') && code.includes('triggerScheduledRfCycle'));
    assert.ok(code.includes('ensureWifiStaReady') && code.includes('ensureBleReady') && code.includes('xQueueReset(bleQueue)'));
    assert.ok(code.includes('beginLowInrushRfWindow') && code.includes('WIFI_POWER_11dBm') && code.includes('BLE.setPower(3)'));
    assert.ok(code.includes('if (studioIsWirelessActive())') && code.includes('if (studioIsWirelessActive() && !busyBench && autoEnabled'));
  });

  it('generates ESP8266, Arduino AVR, STM32 HAL, and MicroPython All-in-One templates cleanly', () => {
    const esp8266 = generateEsp8266AllInOneCode();
    assert.ok(esp8266.includes('<ESP8266WiFi.h>'));
    assert.ok(esp8266.includes('<EEPROM.h>'));
    assert.ok(esp8266.includes('ensureEsp8266WifiReady') && esp8266.includes('WiFi.mode(WIFI_OFF)'));
    assert.ok(esp8266.includes('tab_mode'));
    assert.ok(esp8266.includes('studioMode == STUDIO_MODE_WIRELESS || studioMode == STUDIO_MODE_ALL'));
    assert.ok(esp8266.includes('\\"adc12\\"') && esp8266.includes('\\"adc10\\"'));
    assert.equal(/WiFi\.disconnect\s*\(\s*true\b/.test(stripCComments(esp8266)), false);
    assert.equal(/\bString\s+[A-Za-z_]\w*/.test(stripCComments(esp8266)), false);
    assert.equal(/OpenSerial Studio v3\./i.test(esp8266), false);

    const avr = generateArduinoAvrAllInOneCode();
    assert.ok(avr.includes('Arduino AVR'));
    assert.ok(avr.includes('tab_mode'));
    assert.ok(avr.includes('0xAA') && avr.includes('0x55'));
    assert.ok(avr.includes('extractAvrNum') && avr.includes('vsBtnPressed') && avr.includes('\\"adc12\\"') && avr.includes('\\"amp\\"'));
    assert.equal(/\bString\s+[A-Za-z_]\w*/.test(stripCComments(avr)), false);
    assert.equal(/OpenSerial Studio v3\./i.test(avr), false);

    const stm32 = generateStm32AllInOneCode();
    assert.ok(stm32.includes('HAL_UARTEx_ReceiveToIdle_DMA'));
    assert.ok(stm32.includes('os_studio'));
    assert.ok(stm32.includes('tab_mode'));
    assert.ok(stm32.includes('os_extract_f') && stm32.includes('g_vsBtnPressed') && stm32.includes('\\"adc12\\"') && stm32.includes('\\"amp\\"'));
    assert.equal(
      /\b(?:malloc|calloc|realloc|cJSON)\b/.test(stripCComments(stm32)),
      false,
      'STM32 HAL must remain zero-heap',
    );
    assert.equal(/%f/.test(stripCComments(stm32)), false, 'STM32 template avoids printf float formatting');
    assert.equal(/OpenSerial Studio v3\./i.test(stm32), false);

    const mpy = generateMicroPythonAllInOneCode();
    assert.ok(mpy.includes('select.poll()'));
    assert.ok(mpy.includes('os_studio'));
    assert.ok(mpy.includes('tab_mode'));
    assert.ok(mpy.includes('network.WLAN'));
    assert.ok(mpy.includes('emit_rf_status') && mpy.includes('AUTH_MAP') && mpy.includes('"adc12"') && mpy.includes('("wireless", "all")'));
    assert.equal(/OpenSerial Studio v3\./i.test(mpy), false);

    const flasherSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'features', 'flasher', 'WebFlasherPanel.tsx'),
      'utf8',
    );
    assert.ok(flasherSrc.includes('isBleOnlyH2Target') && flasherSrc.includes('ESP32-H2 Notice:'));
  });
});

describe('v3.8.0 Phase 3: 7-Chip Manifest Validation & Auto-Detect Web Flasher', () => {
  it('accurately detects all 7 ESP chips without ESP32 vs ESP32-S3/C3/C6 collisions', () => {
    assert.equal(detectSupportedEspChip('ESP32-S3 (QFN56) (revision v0.2)'), 'ESP32-S3');
    assert.equal(detectSupportedEspChip('ESP32-C3 (QFN32) (revision v0.4)'), 'ESP32-C3');
    assert.equal(detectSupportedEspChip('ESP32-C6 (QFN40) (revision v0.0)'), 'ESP32-C6');
    assert.equal(detectSupportedEspChip('ESP32-S2FNR2'), 'ESP32-S2');
    assert.equal(detectSupportedEspChip('ESP32-H2 (revision v0.2)'), 'ESP32-H2');
    assert.equal(detectSupportedEspChip('ESP32-D0WD-V3 (revision v3.1)'), 'ESP32');
    assert.equal(detectSupportedEspChip('ESP8266EX'), 'ESP8266');
    assert.equal(detectSupportedEspChip('RP2040-UNKNOWN'), null);
  });

  it('rejects manifest targets with invalid capabilities array', () => {
    const res = validateFirmwareManifest({
      schemaVersion: 1,
      generatedAt: '2026-12-02T00:00:00Z',
      targets: [
        {
          id: 'bad-caps-target',
          family: 'all_in_one',
          usbVariant: 'uart',
          name: 'Bad Caps',
          description: 'Invalid cap test',
          version: '3.8.0',
          chip: 'ESP32-S3',
          flashMode: 'dio',
          flashSize: '4M',
          partitionScheme: 'huge_app',
          psram: 'disabled',
          caps: ['telemetry', 'invalid_exec_cap'],
          parts: [
            {
              offset: 0x10000,
              url: '/firmware/app.bin',
              sha256: 'b'.repeat(64),
              size: 128,
            },
          ],
        },
      ],
    });
    assert.equal(res.ok, false);
  });

  it('resolves chip targets with native_usb -> uart fallback and flashes via Auto-Detect', async () => {
    const c3Boot = await makeFakePart(0x11, 0x0, '/firmware/esp32c3-boot.bin');
    const c3App = await makeFakePart(0x22, 0x10000, '/firmware/esp32c3-app.bin');
    const esp8266App = await makeFakePart(0x33, 0x0, '/firmware/esp8266-app.bin');

    const manifest: FirmwareManifest = {
      schemaVersion: 1,
      generatedAt: '2026-12-02T00:00:00Z',
      targets: [
        {
          id: 'esp32c3-all-in-one-native-usb',
          family: 'all_in_one',
          usbVariant: 'native_usb',
          name: 'ESP32-C3 All-in-One (Native USB)',
          description: 'C3 Native USB',
          version: '3.8.0',
          chip: 'ESP32-C3',
          flashMode: 'dio',
          flashSize: '4M',
          partitionScheme: 'huge_app',
          psram: 'disabled',
          caps: ['telemetry', 'rf_wifi', 'rf_ble', 'shield', 'framebuffer'],
          parts: [c3Boot.part, c3App.part],
        },
        {
          id: 'esp8266-all-in-one-uart',
          family: 'all_in_one',
          usbVariant: 'uart',
          name: 'ESP8266 All-in-One (UART)',
          description: 'ESP8266 single image',
          version: '3.8.0',
          chip: 'ESP8266',
          flashMode: 'dio',
          flashSize: '4M',
          partitionScheme: '4M2M',
          psram: 'disabled',
          caps: ['telemetry', 'rf_wifi', 'shield', 'framebuffer'],
          parts: [esp8266App.part],
        },
      ],
    };

    // Fallback check: ESP8266 only has UART even if native_usb is preferred
    const esp8266Match = resolvePrebuiltTargetForChip(manifest, 'all_in_one', 'ESP8266EX', 'native_usb');
    assert.equal(esp8266Match.ok, true);
    assert.equal(esp8266Match.detectedChip, 'ESP8266');
    assert.equal(esp8266Match.target?.id, 'esp8266-all-in-one-uart');
    assert.equal(esp8266Match.usedFallbackUsbVariant, true);

    // Exact match check for ESP32-C3 Native USB
    const c3Match = resolvePrebuiltTargetForChip(manifest, 'all_in_one', 'ESP32-C3 (QFN32)', 'native_usb');
    assert.equal(c3Match.ok, true);
    assert.equal(c3Match.detectedChip, 'ESP32-C3');
    assert.equal(c3Match.target?.id, 'esp32c3-all-in-one-native-usb');
    assert.equal(c3Match.usedFallbackUsbVariant, false);

    const byteLookup = new Map<string, Uint8Array>([
      ['/firmware/esp32c3-boot.bin', c3Boot.bytes],
      ['/firmware/esp32c3-app.bin', c3App.bytes],
      ['/firmware/esp8266-app.bin', esp8266App.bytes],
    ]);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
      const body = byteLookup.get(url);
      if (!body) {
        return new Response('not found', { status: 404 });
      }
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    }) as typeof fetch;

    try {
      const callOrder: string[] = [];
      let writtenAddresses: number[] = [];
      const res8266 = await flashAutoDetectPrebuilt({
        manifest,
        family: 'all_in_one',
        preferredUsbVariant: 'native_usb',
        port: {},
        eraseAll: true,
        reopenAfter: true,
        releasePortFromFlash: async () => ({ reconnected: true, needsUserReconnect: false }),
        onProgress: () => {},
        onLog: () => {},
        loadEsptool: async () => ({
          Transport: class {
            async disconnect() {}
          },
          ESPLoader: class {
            IS_STUB = true;
            async main() {
              callOrder.push('main');
              return 'ESP8266EX';
            }
            async eraseFlash() {
              callOrder.push('erase');
              return 0;
            }
            async writeFlash(opts: { fileArray: Array<{ data: Uint8Array; address: number }> }) {
              callOrder.push('write');
              writtenAddresses = opts.fileArray.map((item) => item.address);
            }
            async after() {
              callOrder.push('reset');
            }
          },
        }),
      });

      assert.equal(res8266.ok, true);
      assert.equal(res8266.resolvedChip, 'ESP8266');
      assert.equal(res8266.resolvedTargetId, 'esp8266-all-in-one-uart');
      assert.deepEqual(callOrder, ['main', 'erase', 'write', 'reset']);
      assert.deepEqual(writtenAddresses, [0x0]);

      // Unsupported chip must abort cleanly before touching eraseFlash or writeFlash
      let touchedFlashOnUnknown = false;
      const badChipRes = await flashAutoDetectPrebuilt({
        manifest,
        family: 'all_in_one',
        port: {},
        eraseAll: true,
        reopenAfter: false,
        releasePortFromFlash: async () => ({ reconnected: false, needsUserReconnect: false }),
        onProgress: () => {},
        onLog: () => {},
        loadEsptool: async () => ({
          Transport: class {
            async disconnect() {}
          },
          ESPLoader: class {
            IS_STUB = true;
            async main() {
              return 'UNSUPPORTED-SILICON-X9';
            }
            async eraseFlash() {
              touchedFlashOnUnknown = true;
              return 0;
            }
            async writeFlash() {
              touchedFlashOnUnknown = true;
            }
            async after() {}
          },
        }),
      });
      assert.equal(badChipRes.ok, false);
      assert.equal(touchedFlashOnUnknown, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('v3.8.0 Phase 4: Compiled 7-Chip Prebuilt Firmware Manifest Integrity', () => {
  it('validates all 7 ESP chips, per-chip flash offsets, capabilities, and SHA-256 digests in public/firmware/manifest.json', async (t) => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const manifestPath = path.join(repoRoot, 'public', 'firmware', 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      t.skip('public/firmware/manifest.json not generated yet (run npm run firmware:build)');
      return;
    }

    const raw = fs.readFileSync(manifestPath, 'utf8');
    const validation = validateFirmwareManifest(raw);
    assert.equal(validation.ok, true, validation.ok ? '' : validation.error);
    if (!validation.ok) return;

    const allInOneTargets = validation.manifest.targets.filter((target) => target.family === 'all_in_one');
    const presentChips = new Set(allInOneTargets.map((target) => target.chip));
    for (const chip of SUPPORTED_ESP_CHIPS) {
      assert.ok(presentChips.has(chip), `Missing All-in-One firmware target for chip ${chip}`);
    }

    for (const target of allInOneTargets) {
      assert.ok(Array.isArray(target.caps) && target.caps.includes('telemetry'));
      assert.ok(target.caps.includes('shield'));
      assert.ok(target.caps.includes('framebuffer'));

      if (target.chip === 'ESP32-S2' || target.chip === 'ESP8266') {
        assert.equal(target.caps.includes('rf_ble'), false);
        assert.equal(target.caps.includes('rf_wifi'), true);
      } else if (target.chip === 'ESP32-H2') {
        assert.equal(target.caps.includes('rf_wifi'), false);
        assert.equal(target.caps.includes('rf_ble'), true);
      } else {
        assert.equal(target.caps.includes('rf_wifi'), true);
        assert.equal(target.caps.includes('rf_ble'), true);
      }

      if (target.chip === 'ESP8266') {
        assert.deepEqual(
          target.parts.map((p) => p.offset),
          [0x0],
        );
      } else {
        const expectedBootOffset =
          target.chip === 'ESP32' || target.chip === 'ESP32-S2'
            ? ESP_CLASSIC_BOOTLOADER_OFFSET
            : ESP32_S3_BOOTLOADER_OFFSET;
        assert.deepEqual(
          target.parts.map((p) => p.offset),
          [expectedBootOffset, ESP32_S3_PARTITIONS_OFFSET, ESP32_S3_BOOT_APP0_OFFSET, ESP32_S3_APP_OFFSET],
        );
      }

      for (const part of target.parts) {
        const binPath = path.join(repoRoot, 'public', part.url.replace(/^\/+/, ''));
        assert.ok(fs.existsSync(binPath), `Missing binary ${binPath}`);
        const bytes = new Uint8Array(fs.readFileSync(binPath));
        assert.equal(bytes.byteLength, part.size);
        const shaCheck = await verifyFirmwarePartSha256(bytes, part.sha256);
        assert.equal(shaCheck.valid, true, `SHA mismatch for ${part.url}`);

        if (part.offset === ESP32_S3_APP_OFFSET || target.chip === 'ESP8266') {
          const check = inspectLocalFirmwareBinary(bytes, path.basename(binPath), part.offset, target.chip);
          assert.equal(check.valid, true, check.error ?? '');
        }
      }
    }
  });
});
