import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ESP32_IMAGE_MAGIC_BYTE,
  ESP32_S3_APP_OFFSET,
  ESP32_S3_BOOTLOADER_OFFSET,
  ESP32_S3_BOOT_APP0_OFFSET,
  ESP32_S3_PARTITIONS_OFFSET,
  ESP32_S3_VID,
  buildWifiClearCommand,
  buildWifiSetCommand,
  computeSha256Hex,
  createRedactedTxLogEntry,
  executeRedactedUsbWrite,
  inspectLocalFirmwareBinary,
  isExpectedEsp32Chip,
  parseFirmwareManifest,
  redactSensitiveSerialText,
  suggestEsp32S3UsbVariant,
  uint8ArrayToBinaryString,
  validateFirmwareManifest,
  validateWifiCredentials,
  validateWifiProvisionFormInput,
  verifyFirmwarePartSha256,
} from '../src/lib/firmwareManifest.ts';
import {
  createWebSerialClassicResetStrategy,
  flashLocalBinaryFile,
  flashPrebuiltTarget,
  resolveFlashAcquirePlan,
  resolveFlashReleasePlan,
  type FlashProgress,
} from '../src/lib/espFlasher.ts';
import {
  applyRfBatch,
  createInitialRfDataState,
  parseRfEvent,
} from '../src/lib/rf.ts';
import { toHexString } from '../src/lib/parser.ts';
import { useRfStore } from '../src/store/rfStore.ts';
import {
  generateEsp32WirelessRfCode,
  generateVirtualShieldArduinoCode,
} from '../src/lib/codegen/index.ts';

function makeValidManifest(sha = 'a'.repeat(64)) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-02T00:00:00Z',
    targets: [
      {
        id: 'esp32s3-rf-lab-uart',
        family: 'rf_lab',
        usbVariant: 'uart',
        name: 'ESP32-S3 RF Lab (UART USB)',
        description: 'Unified Scanner + BLE GATT + Wi-Fi NVS',
        version: '3.7.0',
        chip: 'ESP32-S3',
        flashMode: 'dio',
        flashSize: '4M',
        partitionScheme: 'huge_app',
        psram: 'disabled',
        parts: [
          {
            offset: ESP32_S3_BOOTLOADER_OFFSET,
            url: '/firmware/esp32s3-rf-lab-uart-v3.7.0-bootloader.bin',
            sha256: sha,
            size: 18432,
          },
          {
            offset: ESP32_S3_PARTITIONS_OFFSET,
            url: '/firmware/esp32s3-rf-lab-uart-v3.7.0-partitions.bin',
            sha256: sha,
            size: 3072,
          },
          {
            offset: ESP32_S3_BOOT_APP0_OFFSET,
            url: '/firmware/esp32s3-rf-lab-uart-v3.7.0-boot_app0.bin',
            sha256: sha,
            size: 8192,
          },
          {
            offset: ESP32_S3_APP_OFFSET,
            url: '/firmware/esp32s3-rf-lab-uart-v3.7.0-app.bin',
            sha256: sha,
            size: 1245184,
          },
        ],
      },
      {
        id: 'esp32s3-virtual-shield-native-usb',
        family: 'virtual_shield',
        usbVariant: 'native_usb',
        name: 'ESP32-S3 Virtual Shield (Native USB)',
        description: 'Closed-loop Virtual Shield firmware',
        version: '3.7.0',
        chip: 'ESP32-S3',
        flashMode: 'dio',
        flashSize: '4M',
        partitionScheme: 'huge_app',
        psram: 'disabled',
        parts: [
          {
            offset: ESP32_S3_BOOTLOADER_OFFSET,
            url: '/firmware/esp32s3-virtual-shield-native-usb-v3.7.0-bootloader.bin',
            sha256: sha,
            size: 18432,
          },
          {
            offset: ESP32_S3_PARTITIONS_OFFSET,
            url: '/firmware/esp32s3-virtual-shield-native-usb-v3.7.0-partitions.bin',
            sha256: sha,
            size: 3072,
          },
          {
            offset: ESP32_S3_BOOT_APP0_OFFSET,
            url: '/firmware/esp32s3-virtual-shield-native-usb-v3.7.0-boot_app0.bin',
            sha256: sha,
            size: 8192,
          },
          {
            offset: ESP32_S3_APP_OFFSET,
            url: '/firmware/esp32s3-virtual-shield-native-usb-v3.7.0-app.bin',
            sha256: sha,
            size: 980412,
          },
        ],
      },
    ],
  };
}

describe('v3.7.0 Task 1: Firmware Manifest Schema, Security & Multi-Part Guard', () => {
  it('accepts a valid multi-part ESP32-S3 manifest with DIO 4MB huge_app NVS-safe offsets', () => {
    const raw = JSON.stringify(makeValidManifest());
    const parsed = parseFirmwareManifest(raw);
    assert.ok(parsed);
    assert.equal(parsed.targets.length, 2);
    assert.equal(parsed.targets[0].parts.length, 4);
    assert.deepEqual(
      parsed.targets[0].parts.map((p) => p.offset),
      [0x0, 0x8000, 0xe000, 0x10000],
    );
  });

  it('blocks prototype pollution keys (__proto__, constructor, prototype) deeply in manifest.json', () => {
    const evilJson =
      '{"schemaVersion":1,"generatedAt":"2026-12-02T00:00:00Z","targets":[{"id":"t","family":"rf_lab","usbVariant":"uart","name":"x","description":"x","version":"3.7.0","chip":"ESP32-S3","flashMode":"dio","flashSize":"4M","partitionScheme":"huge_app","psram":"disabled","__proto__":{"polluted":true},"parts":[{"offset":65536,"url":"/firmware/a.bin","sha256":"' +
      'a'.repeat(64) +
      '","size":1024}]}]}';
    const res = validateFirmwareManifest(evilJson);
    assert.equal(res.ok, false);
    assert.equal(parseFirmwareManifest(evilJson), null);
  });

  it('accepts valid multi-chip manifests (ESP32-S3, ESP32-C3, ESP8266) and rejects off-origin URLs, traversal, non-ESP chips, and unsafe flashMode', () => {
    const c3Manifest = makeValidManifest();
    c3Manifest.targets[0].chip = 'ESP32-C3';
    assert.equal(parseFirmwareManifest(c3Manifest)?.targets[0].chip, 'ESP32-C3');

    const esp8266Manifest = makeValidManifest();
    esp8266Manifest.targets[0].chip = 'ESP8266';
    esp8266Manifest.targets[0].flashMode = 'dout';
    assert.equal(parseFirmwareManifest(esp8266Manifest)?.targets[0].chip, 'ESP8266');

    const badUrl = makeValidManifest();
    badUrl.targets[0].parts[0].url = 'https://evil.example/payload.bin';
    assert.equal(parseFirmwareManifest(badUrl), null);

    const traversal = makeValidManifest();
    traversal.targets[0].parts[0].url = '/firmware/../secrets.bin';
    assert.equal(parseFirmwareManifest(traversal), null);

    const badChip = makeValidManifest();
    (badChip.targets[0] as Record<string, unknown>).chip = 'STM32F4';
    assert.equal(parseFirmwareManifest(badChip), null);

    const badFlashMode = makeValidManifest();
    (badFlashMode.targets[0] as Record<string, unknown>).flashMode = 'qio';
    assert.equal(parseFirmwareManifest(badFlashMode), null);

    const emptyTargets = makeValidManifest();
    emptyTargets.targets = [];
    assert.equal(validateFirmwareManifest(emptyTargets).ok, false);
    assert.equal(parseFirmwareManifest(emptyTargets), null);
  });

  it('verifies SHA-256 digests accurately and fails on 1-bit tamper', async () => {
    const payload = new Uint8Array([0xe9, 0x04, 0x02, 0x20, 0x10, 0x20, 0x30, 0x40]);
    const digest = await computeSha256Hex(payload);
    assert.equal(digest.length, 64);

    const ok = await verifyFirmwarePartSha256(payload, digest.toUpperCase());
    assert.equal(ok.valid, true);

    const tampered = new Uint8Array(payload);
    tampered[tampered.length - 1] ^= 0x01;
    const fail = await verifyFirmwarePartSha256(tampered, digest);
    assert.equal(fail.valid, false);
    assert.notEqual(fail.actualSha256, digest);
  });

  it('enforces strict boundary-safe chip identity guards across ESP32 / S2 / S3 / C3 / C6 / H2 / ESP8266 / ANY', () => {
    assert.equal(isExpectedEsp32Chip('ESP32-S3'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-S3 (QFN56) (revision v0.2)', 'ESP32-S3'), true);
    assert.equal(isExpectedEsp32Chip('esp32s3', 'ESP32-S3'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-S31', 'ESP32-S3'), false);
    assert.equal(isExpectedEsp32Chip('ESP32', 'ESP32-S3'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-D0WD-V3', 'ESP32-S3'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-C3', 'ESP32-S3'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-S2', 'ESP32-S3'), false);
    assert.equal(isExpectedEsp32Chip('', 'ESP32-S3'), false);

    // Classic ESP32 must match classic silicon revisions and reject S2/S3/C3/C6/H2/ESP8266
    assert.equal(isExpectedEsp32Chip('ESP32', 'ESP32'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-D0WD-V3 (revision v3.1)', 'ESP32'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-PICO-D4', 'ESP32'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-U4WDH', 'ESP32'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-S0WD', 'ESP32'), true);
    assert.equal(isExpectedEsp32Chip('Unknown ESP32 (revision v3.0)', 'ESP32'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-S3 (QFN56) (revision v0.2)', 'ESP32'), false);
    assert.equal(isExpectedEsp32Chip('esp32s3', 'ESP32'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-C3', 'ESP32'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-C6', 'ESP32'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-S2', 'ESP32'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-H2', 'ESP32'), false);
    assert.equal(isExpectedEsp32Chip('ESP8266EX', 'ESP32'), false);

    // C3 / C6 / H2 / S2 / ESP8266 guards
    assert.equal(isExpectedEsp32Chip('ESP32-C3 (QFN32) (revision v0.4)', 'ESP32-C3'), true);
    assert.equal(isExpectedEsp32Chip('esp32c3', 'ESP32-C3'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-S3', 'ESP32-C3'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-C6 (QFN40)', 'ESP32-C6'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-C61', 'ESP32-C6'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-H2 (revision v0.1)', 'ESP32-H2'), true);
    assert.equal(isExpectedEsp32Chip('ESP32-H21', 'ESP32-H2'), false);
    assert.equal(isExpectedEsp32Chip('ESP32-S2', 'ESP32-S2'), true);
    assert.equal(isExpectedEsp32Chip('ESP8266', 'ESP8266'), true);
    assert.equal(isExpectedEsp32Chip('ESP8266EX', 'ESP8266'), true);
    assert.equal(isExpectedEsp32Chip('ESP8285', 'ESP8266'), true);
    assert.equal(isExpectedEsp32Chip('ESP32', 'ESP8266'), false);

    // ANY auto-detect accepts Espressif chips and rejects unrelated strings
    for (const chipDesc of [
      'ESP32',
      'ESP32-D0WD-V3',
      'ESP32-S3 (QFN56) (revision v0.2)',
      'esp32s3',
      'ESP32-C3 (QFN32)',
      'ESP32-C6',
      'ESP32-H2',
      'ESP32-S2',
      'ESP8266EX',
      'ESP8285',
    ]) {
      assert.equal(isExpectedEsp32Chip(chipDesc, 'ANY'), true, `Expected ANY to accept ${chipDesc}`);
    }
    assert.equal(isExpectedEsp32Chip('STM32F407VG', 'ANY'), false);
    assert.equal(isExpectedEsp32Chip('RP2040', 'ANY'), false);
    assert.equal(isExpectedEsp32Chip('', 'ANY'), false);
  });

  it('suggests native_usb for Espressif VID 0x303A and uart for CH343 / CP210x / unknown', () => {
    const nativeHint = suggestEsp32S3UsbVariant({ usbVendorId: ESP32_S3_VID, usbProductId: 0x1001 });
    assert.equal(nativeHint.variant, 'native_usb');
    assert.equal(nativeHint.autoDetected, true);

    const ch343Hint = suggestEsp32S3UsbVariant({ usbVendorId: 0x1a86, usbProductId: 0x55d3 });
    assert.equal(ch343Hint.variant, 'uart');
    assert.equal(ch343Hint.autoDetected, false);

    assert.equal(suggestEsp32S3UsbVariant(null).variant, 'uart');
  });

  it('validates Local .bin magic byte 0xE9 and emits chip/offset warnings for 0x0, 0x1000, and 0x10000', () => {
    const validApp = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x05, 0x02, 0x2f, 0x00, 0x00]);
    const appOk = inspectLocalFirmwareBinary(validApp, 'esp32_rf.ino.bin', 0x10000);
    assert.equal(appOk.valid, true);
    assert.equal(appOk.hasMagicByte, true);
    assert.equal(appOk.warnings.length, 0);

    // Selecting 0x0 or 0x1000 for an ESP32 app-only .ino.bin must warn loudly
    const appAtZero = inspectLocalFirmwareBinary(validApp, 'my_sketch.ino.bin', 0x0);
    assert.equal(appAtZero.valid, true);
    assert.ok(appAtZero.warnings.some((w) => w.includes('0x10000')));
    assert.equal(appAtZero.suggestedOffset, 0x10000);

    const appAtClassicBoot = inspectLocalFirmwareBinary(validApp, 'my_sketch.ino.bin', 0x1000, 'ESP32');
    assert.equal(appAtClassicBoot.valid, true);
    assert.ok(appAtClassicBoot.warnings.some((w) => w.includes('0x10000')));

    // Classic ESP32 bootloader belongs at 0x1000; ESP8266 sketches belong at 0x0
    const classicBootOk = inspectLocalFirmwareBinary(validApp, 'bootloader.bin', 0x1000, 'ESP32');
    assert.equal(classicBootOk.valid, true);
    assert.equal(classicBootOk.suggestedOffset, 0x1000);
    assert.equal(classicBootOk.warnings.length, 0);

    const esp8266Ok = inspectLocalFirmwareBinary(validApp, 'esp8266_blink.ino.bin', 0x0, 'ESP8266');
    assert.equal(esp8266Ok.valid, true);
    assert.equal(esp8266Ok.suggestedOffset, 0);
    assert.equal(esp8266Ok.warnings.length, 0);

    const esp8266AtApp = inspectLocalFirmwareBinary(validApp, 'esp8266_blink.ino.bin', 0x10000, 'ESP8266');
    assert.equal(esp8266AtApp.valid, true);
    assert.ok(esp8266AtApp.warnings.some((w) => w.includes('0x0')));

    // Selecting 0x10000 for a merged binary must warn
    const mergedAtApp = inspectLocalFirmwareBinary(validApp, 'firmware.ino.merged.bin', 0x10000);
    assert.equal(mergedAtApp.valid, true);
    assert.ok(mergedAtApp.warnings.some((w) => w.includes('0x0')));
    assert.equal(mergedAtApp.suggestedOffset, 0);

    // Non-ESP image file must fail
    const notEsp32 = new Uint8Array([0x50, 0x4b, 0x03, 0x04]); // ZIP header
    const badMagic = inspectLocalFirmwareBinary(notEsp32, 'firmware.zip', 0x10000);
    assert.equal(badMagic.valid, false);
    assert.equal(badMagic.hasMagicByte, false);
    assert.ok(badMagic.error);
  });

  it('preserves high bytes >= 0x80 and handles 1.5MB buffers without stack overflow in uint8ArrayToBinaryString', () => {
    const binary = new Uint8Array(1_600_000);
    for (let i = 0; i < 256; i++) {
      binary[i] = i;
    }
    binary[binary.length - 1] = 0xff;
    const str = uint8ArrayToBinaryString(binary);
    assert.equal(str.length, binary.length);
    for (let i = 0; i < 256; i++) {
      assert.equal(str.charCodeAt(i), i);
    }
    assert.equal(str.charCodeAt(binary.length - 1), 0xff);
  });
});

describe('v3.7.0 Task 1 & 2: NVS Wi-Fi Provisioning, Redaction, HEX Leak Guard & rf_status', () => {
  it('validates IEEE 802.11 SSID (1..32 UTF-8 bytes) and password (0 or 8..63 bytes), rejecting control chars', () => {
    assert.equal(validateWifiCredentials('LabWiFi', 'Secret1234').valid, true);
    const open = validateWifiCredentials('GuestOpen', '');
    assert.equal(open.valid, true);
    if (open.valid) assert.equal(open.isOpenNetwork, true);

    assert.equal(validateWifiCredentials('', 'Secret1234').valid, false);
    assert.equal(validateWifiCredentials('A'.repeat(33), 'Secret1234').valid, false);
    // Multi-byte UTF-8 > 32 bytes must fail
    assert.equal(validateWifiCredentials('🚀'.repeat(9), 'Secret1234').valid, false);
    // 1..7 char password invalid per WPA2 spec
    assert.equal(validateWifiCredentials('LabWiFi', 'short').valid, false);
    assert.equal(validateWifiCredentials('LabWiFi', 'a'.repeat(64)).valid, false);
    // Newline / CR injection must be rejected
    assert.equal(validateWifiCredentials('Lab\nWiFi', 'Secret1234').valid, false);
    assert.equal(validateWifiCredentials('LabWiFi', 'Secret\r\n1234').valid, false);

    // Form input validator must trim consistently so whitespace-only SSID never enables Submit
    assert.equal(validateWifiProvisionFormInput('   ', 'Secret1234').valid, false);
    const trimmedOk = validateWifiProvisionFormInput('  LabWiFi  ', 'Secret1234');
    assert.equal(trimmedOk.valid, true);
    if (trimmedOk.valid) {
      assert.equal(trimmedOk.trimmedSsid, 'LabWiFi');
    }
  });

  it('escapes quotes/backslashes on wireLine while redacting both text and rawBytes in Console/HEX log entries', () => {
    const secretPass = 'P@ss"w\\ord!99';
    const cmd = buildWifiSetCommand('Lab"Net\\1', secretPass);
    assert.ok(cmd.wireLine.endsWith('\n'));
    const parsedWire = JSON.parse(cmd.wireLine.trim());
    assert.equal(parsedWire.cmd, 'wifi_set');
    assert.equal(parsedWire.ssid, 'Lab"Net\\1');
    assert.equal(parsedWire.pass, secretPass);

    assert.equal(cmd.redactedDisplay.includes(secretPass), false);
    assert.equal(cmd.redactedDisplay.includes('"***"'), true);

    const logEntry = createRedactedTxLogEntry(cmd.redactedDisplay);
    assert.equal(logEntry.isTx, true);
    assert.equal(logEntry.text.includes(secretPass), false);
    const hexRepresentation = toHexString(logEntry.rawBytes);
    const decodedFromHex = Buffer.from(hexRepresentation.replace(/\s+/g, ''), 'hex').toString('utf8');
    assert.equal(decodedFromHex.includes(secretPass), false);
    assert.equal(decodedFromHex.includes('"***"'), true);

    const clear = buildWifiClearCommand();
    assert.equal(clear.wireLine, '{"cmd":"wifi_clear"}\n');
  });

  it('hard-blocks wifi_set over Bridge transport and only transmits via USB Web Serial', async () => {
    const cmd = buildWifiSetCommand('Lab_5G_Failover', 'SuperSecretKey_99');
    let sentOverWire = '';

    const bridgeAttempt = await executeRedactedUsbWrite({
      transportMode: 'bridge',
      sourceMode: 'bridge',
      isConnected: true,
      wireLine: cmd.wireLine,
      redactedDisplay: cmd.redactedDisplay,
      sendRaw: (line) => {
        sentOverWire = line;
        return true;
      },
    });
    assert.equal(bridgeAttempt.ok, false);
    assert.equal(sentOverWire, '');

    const usbAttempt = await executeRedactedUsbWrite({
      transportMode: 'usb',
      sourceMode: 'usb',
      isConnected: true,
      wireLine: cmd.wireLine,
      redactedDisplay: cmd.redactedDisplay,
      sendRaw: (line) => {
        sentOverWire = line;
        return true;
      },
    });
    assert.equal(usbAttempt.ok, true);
    assert.equal(sentOverWire, cmd.wireLine);
    if (usbAttempt.ok) {
      assert.equal(usbAttempt.entry.text.includes('SuperSecretKey_99'), false);
      const hexDecoded = Buffer.from(usbAttempt.entry.rawBytes).toString('utf8');
      assert.equal(hexDecoded.includes('SuperSecretKey_99'), false);
    }
  });

  it('parses wifi_saved and sanitized ssid from rf_status into rf state & in-memory rfStore without persisting pass', () => {
    const ev = parseRfEvent(
      '{"rf":"rf_status","mode":"coex","scanning":false,"auto":true,"wifi_saved":true,"ssid":"Lab\u202eWiFi","t_ms":1234}',
    );
    assert.ok(ev && ev.type === 'rf_status');
    assert.equal(ev.wifiSaved, true);
    assert.equal(ev.ssid, 'LabWiFi');

    let state = createInitialRfDataState();
    assert.equal(state.wifiSaved, null);
    assert.equal(state.savedSsid, '');

    state = applyRfBatch(state, [ev], 1000);
    assert.equal(state.wifiSaved, true);
    assert.equal(state.savedSsid, 'LabWiFi');

    const clearedEv = parseRfEvent(
      '{"rf":"rf_status","mode":"wifi","scanning":false,"wifi_saved":false,"ssid":""}',
    );
    assert.ok(clearedEv);
    state = applyRfBatch(state, [clearedEv], 2000);
    assert.equal(state.wifiSaved, false);
    assert.equal(state.savedSsid, '');

    // Verify Zustand rfStore tracks wifiSaved/savedSsid across subsequent scan batches
    useRfStore.getState().clearRf();
    useRfStore.getState().ingestBatch([ev], 1000);
    assert.equal(useRfStore.getState().wifiSaved, true);
    assert.equal(useRfStore.getState().savedSsid, 'LabWiFi');
  });
});

describe('v3.7.0 Task 3: ESP32-S3 Firmware NVS Wi-Fi Provisioning & Safety', () => {
  it('upgrades ESP32-S3 RF Lab sketch with Preferences NVS "os_wifi", wifi_set/wifi_clear, unescape, and RAM zeroization', () => {
    const code = generateEsp32WirelessRfCode();

    // Version-agnostic banner & blank compile-time fallback constants
    assert.ok(code.includes('OpenSerial Studio —'));
    assert.ok(!/OpenSerial Studio v\d/i.test(code));
    assert.ok(code.includes('static const char* WIFI_STA_SSID = "";'));
    assert.ok(code.includes('static const char* WIFI_STA_PASS = "";'));

    // NVS Preferences integration & boot priority
    assert.ok(code.includes('#include <Preferences.h>'));
    assert.ok(code.includes('"os_wifi"'));
    assert.ok(code.includes('loadWifiCredentialsFromNvs()'));
    assert.ok(code.includes('prefs.getString("ssid"'));
    assert.ok(code.includes('prefs.getString("pass"'));
    assert.ok(code.includes('prefs.putString("ssid"'));
    assert.ok(code.includes('prefs.putString("pass"'));
    assert.ok(code.includes('prefs.clear()'));

    // Command handlers & RX buffer capacity (>= 256)
    const rxBufMatch = code.match(/static\s+char\s+rxLineBuf\[(\d+)\]/);
    assert.ok(rxBufMatch && Number(rxBufMatch[1]) >= 256, 'rxLineBuf must be >= 256 bytes');
    assert.ok(code.includes('\\"wifi_set\\"'));
    assert.ok(code.includes('\\"wifi_clear\\"'));
    assert.ok(code.includes('bool allowEmpty'));
    assert.ok(code.includes('ssidLen >= 1 && ssidLen <= 32'));
    assert.ok(code.includes('passLen >= 8 && passLen <= 63'));

    // Escaped quotes/backslashes unescape & compiler-safe volatile RAM zeroization
    assert.ok(code.includes("esc == '\\\"'") || code.includes('esc == \'"\''));
    assert.ok(code.includes('volatile uint8_t*'));
    assert.ok(code.includes('secureZeroMemory(passBuf, sizeof(passBuf))'));
    assert.ok(code.includes('secureZeroMemory(ssidBuf, sizeof(ssidBuf))'));
    assert.ok(code.includes('secureZeroMemory(rxLineBuf, sizeof(rxLineBuf))'));

    // Telemetry reports wifi_saved & ssid without ever echoing pass
    assert.ok(code.includes('\\"wifi_saved\\":'));
    assert.ok(code.includes('\\"ssid\\":'));
    assert.equal(code.includes('\\"pass\\":\\"%s\\"'), false);

    // Zero Arduino String variable declarations in non-comment lines
    const nonCommentLines = code
      .split('\n')
      .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'));
    for (const line of nonCommentLines) {
      assert.equal(/\bString\s+[A-Za-z_]/.test(line), false, `Found String declaration: ${line}`);
    }
  });

  it('keeps Virtual Shield Arduino/ESP32 sketch non-blocking for Native USB CDC boot', () => {
    const code = generateVirtualShieldArduinoCode();
    assert.ok(code.includes('Serial.begin(115200);'));
    assert.equal(code.includes('while (!Serial) { ; }'), false, 'Native USB CDC should not block infinitely on !Serial');
    assert.equal(/\bString\b/.test(code), false);
  });
});

describe('v3.7 real firmware manifest, caching headers, and PWA exclusions', () => {
  const repoRoot = process.cwd();

  it('excludes firmware artifacts from Workbox precaching and SPA navigation fallback', () => {
    const viteConfig = fs.readFileSync(path.join(repoRoot, 'vite.config.ts'), 'utf8');
    assert.ok(viteConfig.includes('**/firmware/**'), 'vite.config.ts must ignore **/firmware/** in Workbox globIgnores');
    assert.ok(viteConfig.includes('firmware'), 'vite.config.ts must exclude /firmware/ from navigateFallbackDenylist');

    const headers = fs.readFileSync(path.join(repoRoot, 'public', '_headers'), 'utf8');
    assert.ok(headers.includes('/firmware/manifest.json'));
    assert.ok(headers.includes('/firmware/*.bin'));
    assert.ok(headers.includes('serial=(self)'));

    const gitignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('public/firmware/*.bin'));
    assert.ok(gitignore.includes('public/firmware/manifest.json'));
  });

  it('validates generated public/firmware/manifest.json and every 4-part .bin SHA-256 when built', async (t) => {
    const manifestPath = path.join(repoRoot, 'public', 'firmware', 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      t.skip('public/firmware/manifest.json not generated yet (run npm run firmware:build)');
      return;
    }

    const raw = fs.readFileSync(manifestPath, 'utf8');
    const validation = validateFirmwareManifest(raw);
    assert.equal(
      validation.ok,
      true,
      `Manifest validation error: ${validation.ok ? '' : validation.error}`,
    );

    const parsed = parseFirmwareManifest(raw);
    assert.ok(parsed, 'Real manifest.json must parse cleanly');

    const legacyIds = parsed.targets
      .filter((t) => t.family === 'rf_lab' || t.family === 'virtual_shield')
      .map((target) => target.id)
      .sort();
    assert.deepEqual(legacyIds, [
      'esp32s3-rf-lab-native-usb',
      'esp32s3-rf-lab-uart',
      'esp32s3-virtual-shield-native-usb',
      'esp32s3-virtual-shield-uart',
    ]);

    const expectedOffsets = [
      ESP32_S3_BOOTLOADER_OFFSET,
      ESP32_S3_PARTITIONS_OFFSET,
      ESP32_S3_BOOT_APP0_OFFSET,
      ESP32_S3_APP_OFFSET,
    ];

    for (const target of parsed.targets) {
      if (target.family === 'rf_lab' || target.family === 'virtual_shield') {
        assert.equal(target.chip, 'ESP32-S3');
        assert.equal(target.parts.length, 4);
        assert.deepEqual(
          target.parts.map((part) => part.offset),
          expectedOffsets,
        );
      }

      for (const part of target.parts) {
        assert.ok(part.url.startsWith('/firmware/'), `Unexpected part URL: ${part.url}`);
        const binPath = path.join(repoRoot, 'public', part.url.replace(/^\/+/, ''));
        assert.ok(fs.existsSync(binPath), `Missing binary file: ${binPath}`);
        const bytes = new Uint8Array(fs.readFileSync(binPath));
        assert.equal(bytes.byteLength, part.size, `Size mismatch for ${part.url}`);

        const shaResult = await verifyFirmwarePartSha256(bytes, part.sha256);
        assert.equal(shaResult.valid, true, `SHA-256 mismatch for ${part.url}`);

        if (part.offset === ESP32_S3_APP_OFFSET || (target.chip === 'ESP8266' && part.offset === 0)) {
          const inspection = inspectLocalFirmwareBinary(
            bytes,
            path.basename(binPath),
            part.offset,
            target.chip,
          );
          assert.equal(inspection.valid, true, `App binary inspection error: ${inspection.error ?? ''}`);
          assert.equal(inspection.hasMagicByte, true);
        }
      }
    }
  });
});

describe('v3.7 Task 5 Regression Guards: Serial Handover, Explicit Erase & Pre-Write Abort', () => {
  it('prevents stale USB port lock-in on disconnect/failure and handles Bridge release once', () => {
    const staleDisconnected = resolveFlashAcquirePlan({
      transportMode: 'usb',
      status: 'disconnected',
      hasExistingPort: true,
      hasActiveBridgePort: false,
    });
    assert.equal(staleDisconnected.reuseExistingUsbPort, false);

    const activeConnected = resolveFlashAcquirePlan({
      transportMode: 'usb',
      status: 'connected',
      hasExistingPort: true,
      hasActiveBridgePort: false,
    });
    assert.equal(activeConnected.reuseExistingUsbPort, true);

    const bridgeAcquire = resolveFlashAcquirePlan({
      transportMode: 'bridge',
      status: 'connected',
      hasExistingPort: false,
      hasActiveBridgePort: true,
    });
    assert.equal(bridgeAcquire.reuseExistingUsbPort, false);
    assert.equal(bridgeAcquire.shouldSendBridgeRelease, true);

    const failedOrNoReopen = resolveFlashReleasePlan({
      transportMode: 'usb',
      hasTargetPort: true,
      didReenumerate: false,
      reopenRequested: false,
    });
    assert.equal(failedOrNoReopen.action, 'close_and_clear');
    assert.equal(failedOrNoReopen.clearPortRef, true);
    assert.equal(failedOrNoReopen.needsUserReconnect, false);

    const reenumeratedNativeUsb = resolveFlashReleasePlan({
      transportMode: 'usb',
      hasTargetPort: true,
      didReenumerate: true,
      reopenRequested: true,
    });
    assert.equal(reenumeratedNativeUsb.action, 'close_and_clear');
    assert.equal(reenumeratedNativeUsb.clearPortRef, true);
    assert.equal(reenumeratedNativeUsb.needsUserReconnect, true);

    const happyUartReopen = resolveFlashReleasePlan({
      transportMode: 'usb',
      hasTargetPort: true,
      didReenumerate: false,
      reopenRequested: true,
    });
    assert.equal(happyUartReopen.action, 'reopen_usb');
    assert.equal(happyUartReopen.clearPortRef, false);

    const bridgeRelease = resolveFlashReleasePlan({
      transportMode: 'bridge',
      hasTargetPort: false,
      didReenumerate: false,
      reopenRequested: true,
    });
    assert.equal(bridgeRelease.action, 'bridge_cleanup');
    assert.equal(bridgeRelease.clearPortRef, true);
    assert.equal(bridgeRelease.needsUserReconnect, false);
  });

  it('keeps erasing progress phase active until eraseFlash completes and passes eraseAll=false to writeFlash', async () => {
    const phases: string[] = [];
    const sequence: string[] = [];
    let writeFlashEraseAllFlag: boolean | undefined;
    let passedUint8Array = false;
    const releaseCalls: boolean[] = [];

    const fakeApp = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x05, 0x02, 0x2f, 0xaa, 0xbb]);

    const res = await flashLocalBinaryFile({
      fileName: 'esp32_rf.ino.bin',
      bytes: fakeApp,
      offset: ESP32_S3_APP_OFFSET,
      port: { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x55d3 }) },
      uploadBaud: 921600,
      eraseAll: true,
      reopenAfter: false,
      releasePortFromFlash: async (opts) => {
        releaseCalls.push(Boolean(opts?.reopen));
        return { reconnected: false, needsUserReconnect: false };
      },
      onProgress: (p: FlashProgress) => {
        phases.push(p.phase);
        if (p.phase === 'erasing' || p.phase === 'writing') {
          if (sequence[sequence.length - 1] !== `phase:${p.phase}`) {
            sequence.push(`phase:${p.phase}`);
          }
        }
      },
      onLog: () => {},
      loadEsptool: async () => ({
        Transport: class {
          async disconnect() {
            sequence.push('transport:disconnect');
          }
        },
        ESPLoader: class {
          IS_STUB = true;
          async main() {
            sequence.push('loader:main');
            return 'ESP32-S3 (revision v0.2)';
          }
          async eraseFlash() {
            sequence.push('loader:eraseFlash');
            return 0;
          }
          async writeFlash(opts: { fileArray: Array<{ data: Uint8Array; address: number }>; eraseAll: boolean }) {
            sequence.push('loader:writeFlash');
            writeFlashEraseAllFlag = opts.eraseAll;
            passedUint8Array = opts.fileArray[0]?.data instanceof Uint8Array;
          }
          async after() {
            sequence.push('loader:after');
          }
        },
      }),
    });

    assert.equal(res.ok, true);
    assert.equal(passedUint8Array, true);
    assert.equal(writeFlashEraseAllFlag, false);
    assert.deepEqual(releaseCalls, [false]);
    const erasingIdx = sequence.indexOf('phase:erasing');
    const eraseCallIdx = sequence.indexOf('loader:eraseFlash');
    const writingIdx = sequence.indexOf('phase:writing');
    assert.ok(erasingIdx >= 0 && eraseCallIdx > erasingIdx && writingIdx > eraseCallIdx, `Bad erase ordering: ${sequence.join(' -> ')}`);
    assert.ok(phases.includes('done'));
  });

  it('aborts safely before eraseFlash or writeFlash when AbortSignal triggers during connecting', async () => {
    const controller = new AbortController();
    let eraseCalled = false;
    let writeCalled = false;
    let disconnectCalled = false;
    const releaseCalls: boolean[] = [];
    const logs: string[] = [];

    const fakeApp = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x05, 0x02, 0x2f, 0xaa, 0xbb]);

    const res = await flashLocalBinaryFile({
      fileName: 'esp32_rf.ino.bin',
      bytes: fakeApp,
      offset: ESP32_S3_APP_OFFSET,
      port: {},
      eraseAll: true,
      reopenAfter: true,
      signal: controller.signal,
      releasePortFromFlash: async (opts) => {
        releaseCalls.push(Boolean(opts?.reopen));
        return { reconnected: false, needsUserReconnect: false };
      },
      onProgress: () => {},
      onLog: (line) => logs.push(line),
      loadEsptool: async () => ({
        Transport: class {
          async disconnect() {
            disconnectCalled = true;
          }
        },
        ESPLoader: class {
          IS_STUB = true;
          async main(): Promise<string> {
            controller.abort();
            throw new Error('Port closed by abort');
          }
          async eraseFlash() {
            eraseCalled = true;
            return 0;
          }
          async writeFlash() {
            writeCalled = true;
          }
          async after() {}
        },
      }),
    });

    assert.equal(res.ok, false);
    assert.equal(res.aborted, true);
    assert.equal(eraseCalled, false);
    assert.equal(writeCalled, false);
    assert.equal(disconnectCalled, true);
    assert.deepEqual(releaseCalls, [false]);
    assert.ok(logs.some((l) => l.includes('Flash cancelled before writing to flash')));
  });

  it('redacts wifi_set passphrases in Bridge tx_echo while preserving non-secret commands', () => {
    const secret = 'SuperSecret_S3_Key!';
    const redactedValid = redactSensitiveSerialText(
      JSON.stringify({ cmd: 'wifi_set', ssid: 'MyLabNet', pass: secret }),
    );
    assert.equal(redactedValid.includes(secret), false);
    assert.equal(JSON.parse(redactedValid).pass, '***');
    assert.equal(JSON.parse(redactedValid).ssid, 'MyLabNet');

    const truncatedRaw = `{"cmd":"wifi_set","ssid":"MyLabNet","pass":"${secret}`;
    const redactedPartial = redactSensitiveSerialText(truncatedRaw);
    assert.equal(redactedPartial.includes(secret), false);

    const openNetwork = JSON.stringify({ cmd: 'wifi_set', ssid: 'OpenAP', pass: '' });
    assert.equal(redactSensitiveSerialText(openNetwork), openNetwork);

    const normalCmd = '{"cmd":"wifi_clear"}';
    assert.equal(redactSensitiveSerialText(normalCmd), normalCmd);
  });

  it('orders RTS before DTR without transient (DTR=1,RTS=1) glitch for Windows usbser.sys ClassicReset', async () => {
    const rawCalls: Array<Record<string, boolean | undefined>> = [];
    const combinedCalls: Array<[boolean, boolean]> = [];
    const mockTransport = {
      _DTR_state: true,
      device: {
        setSignals: async (sig: { dataTerminalReady?: boolean; requestToSend?: boolean }) => {
          rawCalls.push({ ...sig });
        },
      },
      setSignals: async (dtr: boolean, rts: boolean) => {
        combinedCalls.push([dtr, rts]);
      },
      disconnect: async () => {},
    };

    const primary = createWebSerialClassicResetStrategy(mockTransport, 10, {
      preferRtsBeforeDtr: true,
      rtsToDtrGapMs: 0,
    });
    await primary.reset();
    assert.deepEqual(rawCalls, [
      { requestToSend: true },
      { dataTerminalReady: false },
      { requestToSend: false },
      { dataTerminalReady: true },
      { dataTerminalReady: false },
    ]);
    assert.equal(mockTransport._DTR_state, false);
    assert.equal(combinedCalls.length, 0);

    // Secondary attempt (resetDelay > 100) falls back to simultaneous ClassicReset
    const fallback = createWebSerialClassicResetStrategy(mockTransport, 120, {
      preferRtsBeforeDtr: true,
      rtsToDtrGapMs: 0,
    });
    await fallback.reset();
    assert.deepEqual(combinedCalls, [
      [false, true],
      [true, false],
      [false, false],
    ]);

    // Non-Windows keeps simultaneous ClassicReset on primary (resetDelay <= 100)
    combinedCalls.length = 0;
    rawCalls.length = 0;
    const linuxPrimary = createWebSerialClassicResetStrategy(mockTransport, 10, {
      preferRtsBeforeDtr: false,
      rtsToDtrGapMs: 0,
    });
    await linuxPrimary.reset();
    assert.deepEqual(combinedCalls, [
      [false, true],
      [true, false],
      [false, false],
    ]);
    assert.equal(rawCalls.length, 0);
  });

  it('captures esptool Debug lines on connect failure while suppressing Debug noise on success', async () => {
    const fakeApp = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x05, 0x02, 0x2f, 0xaa, 0xbb]);

    const failLogs: string[] = [];
    const failRes = await flashLocalBinaryFile({
      fileName: 'esp32_rf.ino.bin',
      bytes: fakeApp,
      offset: ESP32_S3_APP_OFFSET,
      port: { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x55d3 }) },
      uploadBaud: 115200,
      eraseAll: false,
      reopenAfter: false,
      releasePortFromFlash: async () => ({ reconnected: false, needsUserReconnect: false }),
      onProgress: () => {},
      onLog: (line) => failLogs.push(line),
      loadEsptool: async () => ({
        Transport: class {
          async disconnect() {}
        },
        ESPLoader: class {
          IS_STUB = false;
          private readonly terminal?: { write: (s: string) => void; writeLine: (s: string) => void };
          constructor(opts: { terminal?: { write: (s: string) => void; writeLine: (s: string) => void } }) {
            this.terminal = opts.terminal;
          }
          async main(): Promise<string> {
            this.terminal?.write('Connecting...');
            this.terminal?.writeLine('Debug: bootMode:0x8 downloadMode:false');
            throw new Error('Failed to connect with the device');
          }
          async eraseFlash() {
            return 0;
          }
          async writeFlash() {}
          async after() {}
        },
      }),
    });

    assert.equal(failRes.ok, false);
    assert.ok(failLogs.includes('Connecting...'));
    assert.ok(failLogs.includes('[diag] Debug: bootMode:0x8 downloadMode:false'));
    assert.ok(failLogs.includes('[error] Failed to connect with the device'));
    assert.ok(failLogs.some((line) => line.startsWith('[hint]')));

    const okLogs: string[] = [];
    const okRes = await flashLocalBinaryFile({
      fileName: 'esp32_rf.ino.bin',
      bytes: fakeApp,
      offset: ESP32_S3_APP_OFFSET,
      port: { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x55d3 }) },
      uploadBaud: 115200,
      eraseAll: false,
      reopenAfter: false,
      releasePortFromFlash: async () => ({ reconnected: false, needsUserReconnect: false }),
      onProgress: () => {},
      onLog: (line) => okLogs.push(line),
      loadEsptool: async () => ({
        Transport: class {
          async disconnect() {}
        },
        ESPLoader: class {
          IS_STUB = true;
          private readonly terminal?: { writeLine: (s: string) => void };
          constructor(opts: { terminal?: { writeLine: (s: string) => void } }) {
            this.terminal = opts.terminal;
          }
          async main(): Promise<string> {
            this.terminal?.writeLine('Debug: Sync connect attempt 0');
            return 'ESP32-S3 (QFN56) (revision v0.2)';
          }
          async eraseFlash() {
            return 0;
          }
          async writeFlash() {}
          async after() {}
        },
      }),
    });

    assert.equal(okRes.ok, true);
    assert.equal(okLogs.some((line) => line.includes('[diag]') || line.includes('Debug:')), false);
  });
});


describe('v3.7 Option 1: Board-Agnostic ESP Web Flasher & Multi-Chip Guards', () => {
  const noopReleasePort = async () => ({
    reconnected: false,
    needsUserReconnect: false,
  });

  function makeMockLoaderFactory(
    detectedChip: string,
    onErase?: () => void,
    onWrite?: () => void,
  ) {
    return async () => ({
      Transport: class {
        device = mockPort;
        constructor(device?: typeof mockPort) {
          this.device = device ?? mockPort;
        }
        async setDTR() {}
        async setRTS() {}
        async disconnect() {}
      },
      ESPLoader: class {
        IS_STUB = true;
        async main() {
          return detectedChip;
        }
        async eraseFlash() {
          onErase?.();
        }
        async writeFlash(opts: { reportProgress?: (i: number, w: number, t: number) => void }) {
          onWrite?.();
          opts.reportProgress?.(0, 100, 100);
        }
        async after() {}
      },
    });
  }

  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x55d3 }),
    setSignals: async () => {},
  };

  it('allows flashLocalBinaryFile to flash ESP32-C3 and ESP8266 when expectedChip defaults to ANY', async () => {
    const validBin = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x05, 0x02, 0x2f, 0x00, 0x00]);

    for (const [chipDesc, offset] of [
      ['ESP32-C3 (QFN32) (revision v0.4)', 0x10000],
      ['ESP8266EX', 0x0],
    ] as const) {
      let wrote = 0;
      const res = await flashLocalBinaryFile({
        fileName: 'custom.ino.bin',
        bytes: validBin,
        offset,
        port: mockPort,
        uploadBaud: 460800,
        eraseAll: false,
        reopenAfter: false,
        releasePortFromFlash: noopReleasePort,
        onProgress: () => {},
        onLog: () => {},
        loadEsptool: makeMockLoaderFactory(chipDesc, undefined, () => {
          wrote++;
        }),
      });
      assert.equal(res.ok, true, `Expected flashLocalBinaryFile to succeed for ${chipDesc}: ${res.error ?? ''}`);
      assert.equal(res.chipName, chipDesc);
      assert.equal(wrote, 1);
    }
  });

  it('aborts flashLocalBinaryFile without touching flash when explicit expectedChip mismatches hardware', async () => {
    const validBin = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x05, 0x02, 0x2f, 0x00, 0x00]);
    let eraseCalls = 0;
    let writeCalls = 0;

    const res = await flashLocalBinaryFile({
      fileName: 'esp32_classic.ino.bin',
      bytes: validBin,
      offset: 0x10000,
      expectedChip: 'ESP32',
      port: mockPort,
      uploadBaud: 921600,
      eraseAll: true,
      reopenAfter: false,
      releasePortFromFlash: noopReleasePort,
      onProgress: () => {},
      onLog: () => {},
      loadEsptool: makeMockLoaderFactory(
        'ESP32-S3 (QFN56) (revision v0.2)',
        () => {
          eraseCalls++;
        },
        () => {
          writeCalls++;
        },
      ),
    });

    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /expected ESP32, detected "ESP32-S3/i);
    assert.equal(eraseCalls, 0);
    assert.equal(writeCalls, 0);
  });

  it('enforces target.chip strictly in flashPrebuiltTarget even when Local mode defaults to ANY', async () => {
    const payload = new Uint8Array([ESP32_IMAGE_MAGIC_BYTE, 0x04, 0x02, 0x20]);
    const sha = await computeSha256Hex(payload);
    const target = parseFirmwareManifest({
      schemaVersion: 1,
      generatedAt: '2026-12-02T00:00:00Z',
      targets: [
        {
          id: 'esp32s3-rf-lab-uart',
          family: 'rf_lab',
          usbVariant: 'uart',
          name: 'ESP32-S3 RF Lab (UART USB)',
          description: 'Test target',
          version: '3.7.0',
          chip: 'ESP32-S3',
          flashMode: 'dio',
          flashSize: '4M',
          partitionScheme: 'huge_app',
          psram: 'disabled',
          parts: [
            {
              offset: ESP32_S3_APP_OFFSET,
              url: '/firmware/test-app.bin',
              sha256: sha,
              size: payload.byteLength,
            },
          ],
        },
      ],
    })?.targets[0];
    assert.ok(target);

    const origFetch = globalThis.fetch;
    let writeCalls = 0;
    globalThis.fetch = (async () =>
      new Response(payload, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      })) as typeof fetch;

    try {
      const res = await flashPrebuiltTarget({
        target,
        port: mockPort,
        uploadBaud: 921600,
        eraseAll: false,
        reopenAfter: false,
        releasePortFromFlash: noopReleasePort,
        onProgress: () => {},
        onLog: () => {},
        loadEsptool: makeMockLoaderFactory('ESP32-C3 (QFN32)', undefined, () => {
          writeCalls++;
        }),
      });

      assert.equal(res.ok, false);
      assert.match(res.error ?? '', /expected ESP32-S3, detected "ESP32-C3/i);
      assert.equal(writeCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
