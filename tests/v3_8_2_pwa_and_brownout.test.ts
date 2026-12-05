import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createPwaUpdateController,
  isHardwareSessionBusy,
  type PwaRegisterCallbacks,
} from '../src/lib/pwaUpdate.ts';
import { isBrownoutLogLine } from '../src/lib/autoSerial.ts';
import {
  isRadioBreakerActiveForView,
  isRadioStudioMode,
  shouldBlockRadioAutoSync,
  type StudioDeviceState,
} from '../src/lib/studioSync.ts';
import {
  generateArduinoAvrAllInOneCode,
  generateEsp32AllInOneCode,
  generateEsp32WirelessRfCode,
  generateEsp8266AllInOneCode,
} from '../src/lib/codegen/index.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');

function extractCppFunctionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `Expected function signature "${signature}" in generated sketch`);
  const braceOpen = source.indexOf('{', start);
  assert.ok(braceOpen >= 0, `Expected opening brace for "${signature}"`);
  let depth = 0;
  for (let i = braceOpen; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(braceOpen, i + 1);
      }
    }
  }
  throw new Error(`Unmatched braces in "${signature}"`);
}

describe('v3.8.2 Bug A: Prompt-Only PWA Update & Multi-Tab Reload Guard', () => {
  it('enforces prompt-only VitePWA config without autoUpdate or auto script injection', () => {
    const viteConfig = fs.readFileSync(path.join(repoRoot, 'vite.config.ts'), 'utf8');
    assert.match(viteConfig, /registerType:\s*'prompt'/);
    assert.match(viteConfig, /injectRegister:\s*false/);
    assert.doesNotMatch(viteConfig, /registerType:\s*'autoUpdate'/);
  });

  it('never reloads automatically on onNeedRefresh and runs disconnect before reload on explicit applyUpdate', async () => {
    let capturedOpts: PwaRegisterCallbacks | undefined;
    const events: string[] = [];

    const controller = createPwaUpdateController(
      {
        onUpdateReady: () => events.push('ui:update_ready'),
        onOfflineReady: () => events.push('ui:offline_ready'),
      },
      (opts) => {
        capturedOpts = opts;
        return async () => {
          events.push('sw:skip_waiting');
          // Simulate Workbox firing controlling -> onNeedReload once SW takes over
          capturedOpts?.onNeedReload?.();
        };
      },
      () => {
        events.push('window:reload');
      },
    );

    assert.equal(capturedOpts?.immediate, false);
    assert.equal(controller.isUpdateReady, false);

    // Background update finishes caching while user is connected to COM7
    capturedOpts?.onNeedRefresh?.();
    assert.equal(controller.isUpdateReady, true);
    assert.deepEqual(events, ['ui:update_ready']);

    // User clicks "Disconnect & Reload"
    const applied = await controller.applyUpdate(async () => {
      events.push('serial:disconnect');
    });
    assert.equal(applied, true);
    assert.deepEqual(events, [
      'ui:update_ready',
      'serial:disconnect',
      'sw:skip_waiting',
      'window:reload',
    ]);
  });

  it('blocks forced reload when another tab activates a new SW (controlling/onNeedReload)', async () => {
    let capturedOpts: PwaRegisterCallbacks | undefined;
    const events: string[] = [];

    const controller = createPwaUpdateController(
      {
        onUpdateReady: () => events.push('ui:update_ready'),
      },
      (opts) => {
        capturedOpts = opts;
        return async () => {
          events.push('sw:skip_waiting');
        };
      },
      () => {
        events.push('window:reload');
      },
    );

    // Tab B clicks reload -> Workbox fires controlling/onNeedReload in Tab A
    capturedOpts?.onNeedReload?.();
    assert.equal(controller.isUpdateReady, true);
    assert.deepEqual(events, ['ui:update_ready'], 'Tab A must NOT auto-reload when Tab B activates SW');

    // Later, Tab A user explicitly clicks Reload -> disconnects and reloads directly without waiting for skipWaiting
    const applied = await controller.applyUpdate(async () => {
      events.push('serial:disconnect');
    });
    assert.equal(applied, true);
    assert.deepEqual(events, ['ui:update_ready', 'serial:disconnect', 'window:reload']);
  });

  it('proceeds with user-requested reload if disconnect throws, guards double-click, and respects dismiss()', async () => {
    let capturedOpts: PwaRegisterCallbacks | undefined;
    let reloads = 0;

    const controller = createPwaUpdateController(
      { onUpdateReady: () => {} },
      (opts) => {
        capturedOpts = opts;
        return async () => {
          capturedOpts?.onNeedReload?.();
        };
      },
      () => {
        reloads++;
      },
    );

    assert.equal(await controller.applyUpdate(), false, 'no-op when no update is ready');

    capturedOpts?.onNeedRefresh?.();
    controller.dismiss();
    assert.equal(controller.isUpdateReady, false);
    assert.equal(await controller.applyUpdate(), false, 'dismissed banner must not reload');

    capturedOpts?.onNeedRefresh?.();
    const ok = await controller.applyUpdate(async () => {
      throw new Error('simulated port close failure');
    });
    assert.equal(ok, true);
    assert.equal(reloads, 1);
  });

  it('accurately detects busy hardware sessions for banner copy and safety guards', () => {
    assert.equal(isHardwareSessionBusy({ status: 'connected', isRecording: false, isFlasherOpen: false }), true);
    assert.equal(isHardwareSessionBusy({ status: 'connecting', isRecording: false, isFlasherOpen: false }), true);
    assert.equal(isHardwareSessionBusy({ status: 'released_for_flash', isRecording: false, isFlasherOpen: false }), true);
    assert.equal(isHardwareSessionBusy({ status: 'disconnected', isRecording: true, isFlasherOpen: false }), true);
    assert.equal(isHardwareSessionBusy({ status: 'disconnected', isRecording: false, isFlasherOpen: true }), true);
    assert.equal(isHardwareSessionBusy({ status: 'disconnected', isRecording: false, isFlasherOpen: false }), false);
  });
});

describe('v3.8.2 Layer 2 & 3: Brownout Detection & Auto-Sync Radio Circuit Breaker', () => {
  it('matches ESP32/ESP-IDF hardware brownout console lines and ignores normal telemetry/JSON', () => {
    assert.equal(isBrownoutLogLine('E BOD: Brownout detector was triggered'), true);
    assert.equal(isBrownoutLogLine('Brownout detector was triggered'), true);
    assert.equal(isBrownoutLogLine('E (651) rtc_wdt: brownout reset detected'), true);

    assert.equal(isBrownoutLogLine(''), false);
    assert.equal(isBrownoutLogLine('{"t_us":1234,"Signal_V":1.65,"Temp_C":34.2}'), false);
    assert.equal(isBrownoutLogLine('{"os_studio":{"proto":1,"board":"ESP32-S3","mode":"telemetry"}}'), false);
    assert.equal(isBrownoutLogLine('rst:0x3 (RTC_SW_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)'), false);
  });

  it('blocks only wireless/all auto-sync once brownout circuit breaker trips while keeping telemetry/shield/framebuffer active', () => {
    assert.equal(isRadioStudioMode('wireless'), true);
    assert.equal(isRadioStudioMode('all'), true);
    assert.equal(isRadioStudioMode('telemetry'), false);
    assert.equal(isRadioStudioMode('shield'), false);
    assert.equal(isRadioStudioMode('framebuffer'), false);

    assert.equal(shouldBlockRadioAutoSync('wireless', false), false);
    assert.equal(shouldBlockRadioAutoSync('all', false), false);
    assert.equal(shouldBlockRadioAutoSync('wireless', true), true);
    assert.equal(shouldBlockRadioAutoSync('all', true), true);
    assert.equal(shouldBlockRadioAutoSync('telemetry', true), false);
    assert.equal(shouldBlockRadioAutoSync('shield', true), false);
    assert.equal(shouldBlockRadioAutoSync('framebuffer', true), false);
    assert.equal(shouldBlockRadioAutoSync(null, true), false);
  });
});

describe('v3.8.2 Bug B: Zero-RF Cold Boot & Low-Inrush Firmware Contracts (ESP32 + ESP8266)', () => {
  it('keeps ESP32 All-in-One setup() strictly zero-RF and wraps lazy Wi-Fi/BLE init in low-inrush 80 MHz window', () => {
    const code = generateEsp32AllInOneCode();
    const setupBody = extractCppFunctionBody(code, 'void setup()');
    const bleInitBody = extractCppFunctionBody(code, 'static void ensureBleReady()');
    const wifiInitBody = extractCppFunctionBody(code, 'static void ensureWifiStaReady()');

    // Zero-RF cold boot in setup()
    assert.equal(setupBody.includes('BLE.begin'), false, 'All-in-One setup() must not call BLE.begin');
    assert.equal(setupBody.includes('BLEDevice::init'), false, 'All-in-One setup() must not call BLEDevice::init');
    assert.equal(setupBody.includes('WiFi.mode'), false, 'All-in-One setup() must not call WiFi.mode');
    assert.equal(setupBody.includes('WiFi.begin'), false, 'All-in-One setup() must not call WiFi.begin');
    assert.equal(setupBody.includes('ensureBleReady'), false, 'All-in-One setup() must not call ensureBleReady');
    assert.equal(setupBody.includes('ensureWifiStaReady'), false, 'All-in-One setup() must not call ensureWifiStaReady');
    assert.ok(setupBody.includes('emitStudioAnnouncement();'));

    // Low-inrush window guards 96 MHz ESP32-H2
    assert.ok(code.includes('static uint32_t beginLowInrushRfWindow()'));
    assert.ok(code.includes('if (savedMhz >= 160U)'));
    assert.ok(code.includes('setCpuFrequencyMhz(80);'));

    // BLE.setPower(3) MUST be called AFTER BLE.begin() and BEFORE BLE.startAdvertising()
    const beginIdx = bleInitBody.indexOf('BLE.begin(BLE_DEVICE_NAME);');
    const pwrIdx = bleInitBody.indexOf('BLE.setPower(3);');
    const advIdx = bleInitBody.indexOf('BLE.startAdvertising();');
    assert.ok(beginIdx >= 0 && pwrIdx > beginIdx && advIdx > pwrIdx, 'BLE.setPower(3) must run after BLE.begin and before startAdvertising');
    assert.ok(bleInitBody.includes('BLEDevice::setPower(ESP_PWR_LVL_P3);'));
    assert.ok(bleInitBody.includes('beginLowInrushRfWindow()') && bleInitBody.includes('endLowInrushRfWindow(savedMhz)'));

    // Wi-Fi STA lazy init wrapped in low-inrush window with safe lab TX cap
    assert.ok(wifiInitBody.includes('beginLowInrushRfWindow()'));
    assert.ok(wifiInitBody.includes('WiFi.setTxPower(WIFI_POWER_11dBm);'));
    assert.ok(wifiInitBody.includes('endLowInrushRfWindow(savedMhz)'));

    // Guard WiFi.status() before wifiStaReady across telemetry/status/bench helpers
    assert.ok(code.includes('if (wifiStaReady && WiFi.status() == WL_CONNECTED) rssi = WiFi.RSSI();'));
    assert.ok(code.includes('int rssi = (wifiStaReady && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;'));
    assert.ok(code.includes('if (bleSubsystemReady && bleRestartAdvPending'));

    // Standalone esp32_rf still initializes RF in setup() via the same low-inrush helpers
    const rfStandalone = generateEsp32WirelessRfCode();
    const rfSetupBody = extractCppFunctionBody(rfStandalone, 'void setup()');
    assert.ok(rfSetupBody.includes('ensureWifiStaReady();'));
    assert.ok(rfSetupBody.includes('ensureBleReady();'));
  });

  it('keeps ESP8266 All-in-One Wi-Fi asleep on cold boot and wakes lazily with 14 dBm cap + 80ms settle', () => {
    const esp8266 = generateEsp8266AllInOneCode();
    const setupBody = extractCppFunctionBody(esp8266, 'void setup()');
    const wakeBody = extractCppFunctionBody(esp8266, 'static void ensureEsp8266WifiReady()');

    assert.ok(setupBody.includes('WiFi.mode(WIFI_OFF);'));
    assert.ok(setupBody.includes('WiFi.forceSleepBegin();'));
    assert.equal(setupBody.includes('WiFi.mode(WIFI_STA)'), false, 'ESP8266 setup() must keep Wi-Fi off until Wireless tab');

    assert.ok(wakeBody.includes('WiFi.forceSleepWake();'));
    assert.ok(wakeBody.includes('WiFi.mode(WIFI_STA);'));
    assert.ok(wakeBody.includes('WiFi.setOutputPower(14.0f);'));
    assert.ok(wakeBody.includes('delay(80);'));
    assert.ok(esp8266.includes('int rssi = (wifiReady && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;'));
    assert.ok(esp8266.includes('if (wifiReady) WiFi.disconnect(false);'));
    assert.ok(setupBody.includes("Serial.write('\\n');"));
    assert.ok(setupBody.includes('WiFi.persistent(false);'));
    assert.ok(setupBody.includes('WiFi.setAutoConnect(false);'));
    assert.ok(esp8266.includes('int8_t rc = WiFi.scanNetworks(true, true);'));
    assert.ok(esp8266.includes('WIFI_SCAN_RUNNING'));
  });

  it('removes inline registerSW from index.html and protects PWA async reload, fallback timer, and double-click guard', async () => {
    const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    assert.equal(indexHtml.includes('registerSW'), false, 'index.html must not contain inline registerSW');
    assert.equal(indexHtml.includes('virtual:pwa-register'), false, 'index.html must not import virtual:pwa-register');

    let capturedOpts: PwaRegisterCallbacks | undefined;
    let resolveSkipWaiting!: () => void;
    const skipWaitingGate = new Promise<void>((resolve) => {
      resolveSkipWaiting = resolve;
    });
    let reloads = 0;

    const controller = createPwaUpdateController(
      { onUpdateReady: () => {} },
      (opts) => {
        capturedOpts = opts;
        return () => skipWaitingGate;
      },
      () => {
        reloads++;
      },
      { fallbackReloadMs: 25 },
    );

    capturedOpts?.onNeedRefresh?.();
    const firstPromise = controller.applyUpdate();
    assert.equal(controller.isApplying, true, 'isApplying must be true while applyUpdate is inflight');

    // Concurrent second click while skipWaiting is still pending must be rejected immediately
    const secondApplied = await controller.applyUpdate();
    assert.equal(secondApplied, false);

    // Finish skipWaiting WITHOUT firing onNeedReload (simulates uncontrolled isUpdate===false tab)
    resolveSkipWaiting();
    const firstApplied = await firstPromise;
    assert.equal(firstApplied, true);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(reloads, 1, 'fallback timer must trigger exactly one reload when onNeedReload never arrives');

    // Now test onNeedReload firing BEFORE fallback timer -> no duplicate reload
    let reloadsNoDup = 0;
    let capturedFastOpts: PwaRegisterCallbacks | undefined;
    const fastController = createPwaUpdateController(
      { onUpdateReady: () => {} },
      (opts) => {
        capturedFastOpts = opts;
        return async () => {
          capturedFastOpts?.onNeedReload?.();
        };
      },
      () => {
        reloadsNoDup++;
      },
      { fallbackReloadMs: 25 },
    );
    capturedFastOpts?.onNeedRefresh?.();
    assert.equal(await fastController.applyUpdate(), true);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(reloadsNoDup, 1, 'onNeedReload must cancel fallback timer without double-reloading');
  });

  it('hardens brownout log parser against JSON RF spoofing while catching ANSI/truncated/reset-reason brownouts', () => {
    assert.equal(isBrownoutLogLine('E BOD: '), true);
    assert.equal(isBrownoutLogLine('\x1b[0;31mE (123) esp_brownout: Brownout detector was triggered\x1b[0m'), true);
    assert.equal(isBrownoutLogLine('rst:0xf (BROWNOUT_RST),boot:0x13 (SPI_FAST_FLASH_BOOT)'), true);
    assert.equal(isBrownoutLogLine('rst:0x10 (RTCWDT_BROWN_OUT_RESET)'), true);

    // Must ignore JSON payloads (e.g., spoofed Wi-Fi SSID or BLE device name)
    assert.equal(
      isBrownoutLogLine('{"rf":"wifi_ap","ssid":"Brownout detector was triggered","rssi":-48}'),
      false,
    );
    assert.equal(isBrownoutLogLine('{"rf":"ble_adv","name":"E BOD: ","rssi":-60}'), false);
    assert.equal(isBrownoutLogLine('hello bod: value 42'), false);
  });

  it('evaluates canonical isRadioBreakerActiveForView across overrides and device capabilities', () => {
    const rfDevice: StudioDeviceState = {
      proto: 1,
      board: 'esp32s3',
      mode: 'telemetry',
      caps: ['telemetry', 'rf_wifi', 'rf_ble', 'shield'],
      detectedAt: 1000,
    };
    const avrDevice: StudioDeviceState = {
      proto: 1,
      board: 'avr',
      mode: 'telemetry',
      caps: ['telemetry', 'shield'],
      detectedAt: 1000,
    };

    assert.equal(
      isRadioBreakerActiveForView({
        radioBrownoutTripped: false,
        studioDevice: rfDevice,
        activeTab: 'wireless',
        studioModeOverride: 'auto',
      }),
      false,
    );
    assert.equal(
      isRadioBreakerActiveForView({
        radioBrownoutTripped: true,
        studioDevice: rfDevice,
        activeTab: 'wireless',
        studioModeOverride: 'auto',
      }),
      true,
    );
    assert.equal(
      isRadioBreakerActiveForView({
        radioBrownoutTripped: true,
        studioDevice: rfDevice,
        activeTab: 'telemetry',
        studioModeOverride: 'auto',
      }),
      false,
    );
    assert.equal(
      isRadioBreakerActiveForView({
        radioBrownoutTripped: true,
        studioDevice: rfDevice,
        activeTab: 'wireless',
        studioModeOverride: 'off',
      }),
      false,
    );
    assert.equal(
      isRadioBreakerActiveForView({
        radioBrownoutTripped: true,
        studioDevice: rfDevice,
        activeTab: 'telemetry',
        studioModeOverride: 'all',
      }),
      true,
    );
    assert.equal(
      isRadioBreakerActiveForView({
        radioBrownoutTripped: true,
        studioDevice: avrDevice,
        activeTab: 'wireless',
        studioModeOverride: 'auto',
      }),
      false,
    );
  });

  it('enforces newline cold-boot sync, shared ensureActiveRadiosReady(), and scan cancellation across firmware generators', () => {
    const esp32Studio = generateEsp32AllInOneCode();
    const esp32Rf = generateEsp32WirelessRfCode();
    const esp8266 = generateEsp8266AllInOneCode();
    const avr = generateArduinoAvrAllInOneCode();

    for (const [label, sketch] of [
      ['ESP32 All-in-One', esp32Studio],
      ['ESP32 RF Lab', esp32Rf],
      ['ESP8266 All-in-One', esp8266],
      ['AVR All-in-One', avr],
    ] as const) {
      const setup = extractCppFunctionBody(sketch, 'void setup()');
      assert.ok(setup.includes("Serial.write('\\n');"), `${label} setup() must flush boot noise with Serial.write('\\n')`);
    }

    assert.ok(esp32Studio.includes('static void ensureActiveRadiosReady()'));
    const esp32CmdBody = extractCppFunctionBody(esp32Studio, 'static void handleCommandLine(const char* line)');
    assert.ok(esp32CmdBody.includes('ensureActiveRadiosReady();'));
    const wifiSetIdx = esp32CmdBody.indexOf('\\"wifi_set\\"');
    const wifiClearIdx = esp32CmdBody.indexOf('\\"wifi_clear\\"');
    assert.ok(wifiSetIdx >= 0 && wifiClearIdx > wifiSetIdx);
    const wifiSetSection = esp32CmdBody.slice(wifiSetIdx, wifiClearIdx);
    const wifiClearSection = esp32CmdBody.slice(wifiClearIdx);
    assert.ok(wifiSetSection.includes('WiFi.scanDelete();'), 'ESP32 wifi_set must cancel active WiFi scan');
    assert.ok(wifiClearSection.includes('WiFi.scanDelete();'), 'ESP32 wifi_clear must cancel active WiFi scan');

    const esp8266CmdBody = extractCppFunctionBody(esp8266, 'static void handleCommandLine(const char* line)');
    const e82WifiSetIdx = esp8266CmdBody.indexOf('\\"wifi_set\\"');
    const e82WifiClearIdx = esp8266CmdBody.indexOf('\\"wifi_clear\\"');
    assert.ok(e82WifiSetIdx >= 0 && e82WifiClearIdx > e82WifiSetIdx);
    assert.ok(esp8266CmdBody.slice(e82WifiSetIdx, e82WifiClearIdx).includes('WiFi.scanDelete();'));
    assert.ok(esp8266CmdBody.slice(e82WifiClearIdx).includes('WiFi.scanDelete();'));

    // Standalone RF Lab setup must stagger ensureWifiStaReady() + ensureBleReady() before WiFi.begin()
    const rfSetup = extractCppFunctionBody(esp32Rf, 'void setup()');
    const staIdx = rfSetup.indexOf('ensureWifiStaReady();');
    const bleIdx = rfSetup.indexOf('ensureBleReady();');
    const beginIdx = rfSetup.indexOf('WiFi.begin(');
    assert.ok(staIdx >= 0 && bleIdx > staIdx && beginIdx > bleIdx);
    assert.ok(rfSetup.includes('if (!deferInitialScan)'));
  });
});
