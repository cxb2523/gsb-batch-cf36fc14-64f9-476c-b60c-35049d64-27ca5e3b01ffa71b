import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isExpectedReaderReleaseError,
  isDeviceLostError,
} from '../src/lib/serialErrors.ts';
import {
  BAUD_PROBE_MIN_BYTES,
  BaudProbeEvaluator,
  isBootloaderBannerText,
  isDownloadModeBanner,
  parseUsbHexOrNumber,
  describeUsbDevice,
  estimateBaudDirection,
  scoreBaudSample,
  isProbeSampleLocked,
  getSuggestedBaudCandidates,
  makeUsbDeviceKey,
  loadRememberedUsbBaud,
  saveRememberedUsbBaud,
  resolveAutoBufferSize,
  stepAutoBufferTracker,
  type AutoBufferTracker,
} from '../src/lib/autoSerial.ts';
import {
  formatConsoleAsciiText,
  parseSerialPayloadDetailed,
  shouldFlushUnframedBuffer,
  splitSerialFrames,
} from '../src/lib/parser.ts';
import {
  filterPhysicalLinuxPorts,
  type LinuxSerialPortEntry,
} from '../bridge/httpServer.ts';

describe('OpenSerial Studio v3.3 — Serial Reader Error Classification', () => {
  it('suppresses expected reader release / cancellation errors while preserving genuine runtime failures', () => {
    // Any exception during intentional shutdown (keepReading = false) is expected
    assert.equal(isExpectedReaderReleaseError(new Error('Anything during close'), false), true);

    // AbortError during active loop
    const abortErr = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    assert.equal(isExpectedReaderReleaseError(abortErr, true), true);

    // Web Serial Default reader release messages (Chrome / Edge)
    assert.equal(isExpectedReaderReleaseError(new TypeError('Releasing Default reader'), true), true);
    assert.equal(isExpectedReaderReleaseError(new TypeError('This readable stream reader has been released; reader was released'), true), true);
    assert.equal(
      isExpectedReaderReleaseError(
        new TypeError('ReadableStreamDefaultReader cannot be acquired on a locked stream'),
        true,
      ),
      true,
    );

    // Genuine framing / parity / unexpected runtime errors while actively reading must surface
    assert.equal(isExpectedReaderReleaseError(new Error('Parity error'), true), false);
    assert.equal(
      isExpectedReaderReleaseError(
        Object.assign(new Error('The device has been lost.'), { name: 'NetworkError' }),
        true,
      ),
      false,
    );
  });

  it('identifies USB device-lost errors cleanly', () => {
    const netErr = Object.assign(new Error('Disconnected'), { name: 'NetworkError' });
    assert.equal(isDeviceLostError(netErr), true);
    assert.equal(isDeviceLostError(new Error('The device has been lost.')), true);
    assert.equal(isDeviceLostError(new Error('Releasing Default reader')), false);
    assert.equal(isDeviceLostError(null), false);
  });
});

describe('OpenSerial Studio v3.3 — USB VID/PID Identification & Baud Garbage Heuristic', () => {
  it('parses numeric Web Serial IDs and Bridge hex string IDs safely', () => {
    assert.equal(parseUsbHexOrNumber(0x303a), 0x303a);
    assert.equal(parseUsbHexOrNumber('303a'), 0x303a);
    assert.equal(parseUsbHexOrNumber('0x1A86'), 0x1a86);
    assert.equal(parseUsbHexOrNumber(''), undefined);
    assert.equal(parseUsbHexOrNumber('zzzz'), undefined);
    assert.equal(parseUsbHexOrNumber(-1), undefined);
    assert.equal(parseUsbHexOrNumber(0x10000), undefined);
    assert.equal(parseUsbHexOrNumber(null), undefined);
  });

  it('describes known UART bridges, marks Espressif 0x303A as native USB CDC, and handles unknown VIDs', () => {
    const espNative = describeUsbDevice({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    assert.equal(espNative.chipLabel, 'Espressif Native USB');
    assert.equal(espNative.isNativeUsbCdc, true);
    assert.equal(espNative.suggestedBaud, 115200);

    const ch343 = describeUsbDevice({ vendorId: '1a86', productId: '55d3' });
    assert.equal(ch343.chipLabel, 'WCH CH343');
    assert.equal(ch343.isNativeUsbCdc, false);

    const ch9102 = describeUsbDevice({ vendorId: '0x1a86', productId: '0x55d4' });
    assert.equal(ch9102.chipLabel, 'WCH CH9102');

    const cp210x = describeUsbDevice({ usbVendorId: 0x10c4, usbProductId: 0xea60 });
    assert.equal(cp210x.chipLabel, 'Silicon Labs CP210x');
    assert.equal(cp210x.isNativeUsbCdc, false);

    const ftdi = describeUsbDevice({ usbVendorId: 0x0403 });
    assert.equal(ftdi.chipLabel, 'FTDI UART');

    const stlink = describeUsbDevice({ usbVendorId: 0x0483 });
    assert.equal(stlink.chipLabel, 'STMicroelectronics ST-Link');

    const rp2040 = describeUsbDevice({ usbVendorId: 0x2e8a });
    assert.equal(rp2040.chipLabel, 'Raspberry Pi RP2040');

    const arduino = describeUsbDevice({ usbVendorId: 0x2341 });
    assert.equal(arduino.chipLabel, 'Arduino USB Serial');

    const unknown = describeUsbDevice({ usbVendorId: 0x0cafe & 0xffff });
    assert.equal(unknown.chipLabel, 'USB CAFE');
    assert.equal(unknown.isNativeUsbCdc, false);

    const empty = describeUsbDevice(null);
    assert.equal(empty.chipLabel, null);
    assert.equal(empty.isNativeUsbCdc, false);
  });

  it('classifies clean ASCII/UTF-8, wrong-baud garbage, binary 0xAA 0x55 streams, and short buffers accurately', () => {
    const enc = new TextEncoder();

    // Insufficient sample (< 64 bytes)
    const shortSample = scoreBaudSample(enc.encode('{"Signal_V":1.23}\n'));
    assert.equal(shortSample.verdict, 'insufficient');

    // Clean JSON telemetry & valid UTF-8 text (>= 64 bytes)
    const cleanText = '{"Signal_V":3.1415,"Vibration_g":0.52,"Note":"Nhiệt độ ổn định"}\r\n'.repeat(2);
    const cleanScore = scoreBaudSample(enc.encode(cleanText));
    assert.equal(cleanScore.verdict, 'ok');
    assert.ok(cleanScore.printableRatio > 0.95);

    // Framing garbage (wrong baud rate -> high bytes, C0 controls, invalid UTF-8 sequences)
    const garbage = new Uint8Array(96);
    for (let i = 0; i < garbage.length; i++) {
      garbage[i] = i % 3 === 0 ? 0xff : i % 3 === 1 ? 0x02 : 0xfe;
    }
    const garbageScore = scoreBaudSample(garbage);
    assert.equal(garbageScore.verdict, 'garbage');
    assert.ok(garbageScore.printableRatio < 0.6);

    // Binary pixel stream carrying 0xAA 0x55 header must never be flagged as wrong baud
    const binaryFrame = new Uint8Array(80);
    binaryFrame[0] = 0xaa;
    binaryFrame[1] = 0x55;
    for (let i = 2; i < binaryFrame.length; i++) {
      binaryFrame[i] = 0xff;
    }
    const binaryScore = scoreBaudSample(binaryFrame);
    assert.equal(binaryScore.verdict, 'binary');
  });

  it('builds deduplicated baud suggestion candidates prioritizing 115200 when current baud differs', () => {
    const from9600 = getSuggestedBaudCandidates(9600);
    assert.equal(from9600[0], 115200);
    assert.ok(!from9600.includes(9600));

    const from115200 = getSuggestedBaudCandidates(115200);
    assert.ok(!from115200.includes(115200));
    assert.equal(from115200[0], 9600);
  });
});

describe('OpenSerial Studio v3.3 — Auto FFT Window Size (N) with Hysteresis & Debounce', () => {
  it('maps Fs buckets cleanly and applies ±15% hysteresis around boundaries', () => {
    // Initial cold selection (no currentN)
    assert.equal(resolveAutoBufferSize(10), 64);
    assert.equal(resolveAutoBufferSize(24), 64);
    assert.equal(resolveAutoBufferSize(25), 128);
    assert.equal(resolveAutoBufferSize(55), 128);
    assert.equal(resolveAutoBufferSize(56), 256);
    assert.equal(resolveAutoBufferSize(120), 256);
    assert.equal(resolveAutoBufferSize(121), 512);
    assert.equal(resolveAutoBufferSize(260), 512);
    assert.equal(resolveAutoBufferSize(261), 1024);

    // Zero / NaN preserves currentN (or defaults to 128)
    assert.equal(resolveAutoBufferSize(0, 256), 256);
    assert.equal(resolveAutoBufferSize(Number.NaN, 512), 512);
    assert.equal(resolveAutoBufferSize(-5), 128);

    // Hysteresis around 55 Hz boundary (128 <-> 256):
    // Upper threshold = 55 * 1.15 = 63.25 Hz; Lower threshold = 55 * 0.85 = 46.75 Hz
    assert.equal(resolveAutoBufferSize(60, 128), 128); // inside deadband -> stays 128
    assert.equal(resolveAutoBufferSize(64, 128), 256); // exceeds upper threshold -> upgrades
    assert.equal(resolveAutoBufferSize(50, 256), 256); // inside deadband -> stays 256
    assert.equal(resolveAutoBufferSize(46, 256), 128); // drops below lower threshold -> downgrades
  });

  it('commits Auto FFT N transitions only after the 3-second stability debounce window', () => {
    let tracker: AutoBufferTracker = { activeN: 128, pendingN: null, pendingSinceMs: null };

    // Jump to 200 Hz (target 512) at t = 1000 ms -> pending, not yet committed
    tracker = stepAutoBufferTracker(tracker, 200, 1000, 3000);
    assert.equal(tracker.activeN, 128);
    assert.equal(tracker.pendingN, 512);
    assert.equal(tracker.pendingSinceMs, 1000);

    // Still at 200 Hz after 2.5 s -> still pending
    tracker = stepAutoBufferTracker(tracker, 200, 3500, 3000);
    assert.equal(tracker.activeN, 128);
    assert.equal(tracker.pendingN, 512);

    // Transient drop back to 40 Hz resets pending timer
    tracker = stepAutoBufferTracker(tracker, 40, 3800, 3000);
    assert.equal(tracker.activeN, 128);
    assert.equal(tracker.pendingN, null);
    assert.equal(tracker.pendingSinceMs, null);

    // Sustained 200 Hz from t = 4000 ms -> commits at t = 7000 ms
    tracker = stepAutoBufferTracker(tracker, 200, 4000, 3000);
    assert.equal(tracker.activeN, 128);
    tracker = stepAutoBufferTracker(tracker, 200, 7000, 3000);
    assert.equal(tracker.activeN, 512);
    assert.equal(tracker.pendingN, null);
  });
});

describe('OpenSerial Studio v3.3 — Linux /dev/ttyS* Physical Port Filter', () => {
  it('hides inactive x86 /dev/ttyS* placeholders while keeping simulators, USB/ACM/AMA, by-id, metadata, and real SBC UARTs', () => {
    const dummyPorts: LinuxSerialPortEntry[] = Array.from({ length: 32 }, (_, idx) => ({
      path: `/dev/ttyS${idx}`,
      isVirtual: false,
    }));

    const ports: LinuxSerialPortEntry[] = [
      { path: 'sim://dsp_harmonics', isVirtual: true },
      { path: '/dev/ttyUSB0', manufacturer: 'WCH', vendorId: '1a86', productId: '55d3', isVirtual: false },
      { path: '/dev/ttyACM0', manufacturer: 'Espressif', vendorId: '303a', isVirtual: false },
      { path: '/dev/ttyAMA0', isVirtual: false },
      { path: '/dev/ttyTHS1', isVirtual: false },
      { path: '/dev/ttyS4', vendorId: '1234', isVirtual: false }, // has USB/PCI metadata
      ...dummyPorts,
    ];

    const byIdMap = new Map<string, string>([
      ['/dev/ttyS7', '/dev/serial/by-id/pci-custom-uart-0'],
    ]);

    const filtered = filterPhysicalLinuxPorts(ports, byIdMap, {
      hasRealDriver: (p) => p === '/dev/ttyS0', // simulates Raspberry Pi mini-UART
    });

    const paths = filtered.map((p) => p.path);
    assert.deepEqual(paths, [
      'sim://dsp_harmonics',
      '/dev/ttyUSB0',
      '/dev/ttyACM0',
      '/dev/ttyAMA0',
      '/dev/ttyTHS1',
      '/dev/ttyS4',
      '/dev/ttyS0',
      '/dev/ttyS7',
    ]);

    // Escape hatch (--show-all-ports) keeps all entries intact
    const all = filterPhysicalLinuxPorts(ports, byIdMap, { showAll: true });
    assert.equal(all.length, ports.length);
  });
});

describe('OpenSerial Studio v3.3 — Smart Auto-Baud Direction, USB Memory & Gate1b Telemetry', () => {
  it('estimates UART baud direction from physical bit-smearing signatures (real COM7 921600@115200 capture)', () => {
    // Real bytes captured on COM7 (ESP32-S3 Gate1b transmitting 921600 bps, read at 115200 bps)
    const realHigherBaudBytes = Uint8Array.from([
      0xfe, 0x8c, 0x13, 0xde, 0xf3, 0x57, 0xfe, 0x88, 0xeb, 0x9c, 0xfc, 0xa8,
      0xdd, 0xe7, 0xfe, 0xdb, 0x7a, 0x7e, 0x6e, 0x56, 0x13, 0x63, 0x6e, 0xf7,
      0xf7, 0xac, 0xd6, 0x57, 0xf7, 0xee, 0xff, 0xac, 0xd6, 0x57, 0xf7, 0x6e, 0xff,
    ]);
    assert.equal(estimateBaudDirection(realHigherBaudBytes), 'higher');

    // Slower true baud (e.g. 9600 bps read at 115200 bps) produces zero-byte stretches
    const lowerBaudBytes = Uint8Array.from([
      0x00, 0x00, 0x80, 0x00, 0xe0, 0x00, 0x00, 0xf8,
      0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0xfe, 0x00,
      0x00, 0x80, 0x00, 0x00, 0xe0, 0x00, 0x00, 0x00,
    ]);
    assert.equal(estimateBaudDirection(lowerBaudBytes), 'lower');

    // Too short or balanced random bytes remain unknown
    assert.equal(estimateBaudDirection(new Uint8Array([0xfe, 0xff, 0xfe])), 'unknown');
    assert.equal(
      estimateBaudDirection(Uint8Array.from(Array.from({ length: 32 }, (_, i) => 0x30 + (i % 16)))),
      'unknown',
    );
  });

  it('ranks baud suggestions intelligently using direction estimate and per-device remembered baud', () => {
    // When host is 115200 and garbled bytes indicate higher baud -> 921600 must be #1
    const higherFrom115200 = getSuggestedBaudCandidates(115200, { direction: 'higher' });
    assert.equal(higherFrom115200[0], 921600);
    assert.equal(higherFrom115200[1], 460800);
    assert.equal(higherFrom115200[2], 230400);
    assert.ok(!higherFrom115200.includes(115200));

    // When host is 9600 and bytes indicate higher baud -> 115200 #1, 921600 #2
    const higherFrom9600 = getSuggestedBaudCandidates(9600, { direction: 'higher' });
    assert.equal(higherFrom9600[0], 115200);
    assert.equal(higherFrom9600[1], 921600);

    // When host is 115200 and bytes indicate lower baud -> 9600 #1, 57600 #2
    const lowerFrom115200 = getSuggestedBaudCandidates(115200, { direction: 'lower' });
    assert.equal(lowerFrom115200[0], 9600);
    assert.equal(lowerFrom115200[1], 57600);

    // When host is 921600 and bytes indicate lower baud -> 115200 #1
    const lowerFrom921600 = getSuggestedBaudCandidates(921600, { direction: 'lower' });
    assert.equal(lowerFrom921600[0], 115200);

    // Remembered baud is promoted #1 when direction is unknown or consistent
    const withRemembered = getSuggestedBaudCandidates(115200, { rememberedBaud: 921600 });
    assert.equal(withRemembered[0], 921600);

    // Contradictory remembered baud (e.g. another CH343 board was 9600) must not beat a clear 'higher' signal
    const higherDespiteOld9600 = getSuggestedBaudCandidates(115200, {
      direction: 'higher',
      rememberedBaud: 9600,
    });
    assert.equal(higherDespiteOld9600[0], 921600);
    assert.ok(higherDespiteOld9600.includes(9600));
  });

  it('scores active probe bursts at 24-byte threshold and locks clean Gate1b 921600 frames', () => {
    const enc = new TextEncoder();

    const realGate1bScan = enc.encode(
      '\x04\x02\x02B\x03\x16\x01ESCAN aps=6 chosen=ch11 top=ch3(-34dBm) p1=-37.0 p6=-34.0 p11=-47.0dj\x00',
    );
    const gateScore = scoreBaudSample(realGate1bScan, BAUD_PROBE_MIN_BYTES);
    assert.equal(gateScore.verdict, 'ok');
    assert.equal(isProbeSampleLocked(gateScore), true);

    const shortJson = enc.encode('{"t":25.4,"h":60.2,"v":3.3}\n');
    const jsonScore = scoreBaudSample(shortJson, BAUD_PROBE_MIN_BYTES);
    assert.equal(jsonScore.verdict, 'ok');
    assert.equal(isProbeSampleLocked(jsonScore), true);

    const realGarbled = Uint8Array.from([
      0xfe, 0x8c, 0x13, 0xde, 0xf3, 0x57, 0xfe, 0x88, 0xeb, 0x9c, 0xfc, 0xa8,
      0xdd, 0xe7, 0xfe, 0xdb, 0x7a, 0x7e, 0x6e, 0x56, 0x13, 0x63, 0x6e, 0xf7,
      0xf7, 0xac, 0xd6, 0x57, 0xf7, 0xee, 0xff, 0xac, 0xd6, 0x57, 0xf7, 0x6e, 0xff,
    ]);
    const garbledScore = scoreBaudSample(realGarbled, BAUD_PROBE_MIN_BYTES);
    assert.equal(garbledScore.verdict, 'garbage');
    assert.equal(isProbeSampleLocked(garbledScore), false);
  });

  it('persists and recalls last confirmed baud rate independently per USB VID:PID', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    assert.equal(makeUsbDeviceKey(0x1a86, 0x55d3), '1A86:55D3');
    assert.equal(makeUsbDeviceKey('1a86', '55d3'), '1A86:55D3');
    assert.equal(makeUsbDeviceKey(undefined, 0x55d3), null);

    saveRememberedUsbBaud({ usbVendorId: 0x1a86, usbProductId: 0x55d3 }, 921600, fakeStorage);
    saveRememberedUsbBaud({ usbVendorId: 0x2341, usbProductId: 0x0043 }, 9600, fakeStorage);

    assert.equal(loadRememberedUsbBaud({ vendorId: '1a86', productId: '55d3' }, fakeStorage), 921600);
    assert.equal(loadRememberedUsbBaud({ usbVendorId: 0x2341, usbProductId: 0x0043 }, fakeStorage), 9600);
    assert.equal(loadRememberedUsbBaud({ usbVendorId: 0x10c4, usbProductId: 0xea60 }, fakeStorage), null);
  });

  it('splits both newline-delimited and 0x00-delimited COBS streams without dropping partial remainders', () => {
    const chunk1 = 'SCAN aps=6 p1=-37.0\x00DIAG ch=11 st=1';
    const first = splitSerialFrames(chunk1);
    assert.deepEqual(first.frames, ['SCAN aps=6 p1=-37.0']);
    assert.equal(first.remainder, 'DIAG ch=11 st=1');

    const chunk2 = first.remainder + ' rb=0\x00\x00{"v":3.3}\r\npartial';
    const second = splitSerialFrames(chunk2);
    assert.deepEqual(second.frames, ['DIAG ch=11 st=1 rb=0', '{"v":3.3}']);
    assert.equal(second.remainder, 'partial');
  });

  it('extracts numeric telemetry from tagged key=value and 0x00-framed Gate1b packets while rejecting boot logs', () => {
    const gateScan =
      '\x04\x02\x02B\x03\x16\x01ESCAN aps=6 chosen=ch11 top=ch3(-34dBm) p1=-37.0 p6=-34.0 p11=-47.0dj';
    const parsedScan = parseSerialPayloadDetailed(gateScan, 1700000001000);
    assert.ok(parsedScan);
    assert.equal(parsedScan.protocol, 'plotter');
    assert.equal(parsedScan.values['aps'], 6);
    assert.equal(parsedScan.values['p1'], -37);
    assert.equal(parsedScan.values['p6'], -34);
    assert.equal(parsedScan.values['p11'], -47);
    assert.equal('chosen' in parsedScan.values, false);
    assert.equal('top' in parsedScan.values, false);

    const gateDiag =
      '\x04\x02\x029\x03\x18\x01<DIAG ch=11 st=1 ep=0 lq4=32 cl=0 11g=0 pass=0 drop=0 rb=0\ufffd?';
    const parsedDiag = parseSerialPayloadDetailed(gateDiag, 1700000002000);
    assert.ok(parsedDiag);
    assert.equal(parsedDiag.protocol, 'plotter');
    assert.equal(parsedDiag.values['ch'], 11);
    assert.equal(parsedDiag.values['st'], 1);
    assert.equal(parsedDiag.values['ep'], 0);
    assert.equal(parsedDiag.values['lq4'], 32);
    assert.equal(parsedDiag.values['cl'], 0);
    assert.equal(parsedDiag.values['11g'], 0);
    assert.equal(parsedDiag.values['pass'], 0);
    assert.equal(parsedDiag.values['drop'], 0);
    assert.equal(parsedDiag.values['rb'], 0);

    // Standard tagged log with inline units
    const taggedLog = '[INFO] TELEM rssi=-48dBm snr=12.5 loss=0';
    const parsedTagged = parseSerialPayloadDetailed(taggedLog, 1700000003000);
    assert.ok(parsedTagged);
    assert.equal(parsedTagged.values['rssi'], -48);
    assert.equal(parsedTagged.units['rssi'], 'dBm');
    assert.equal(parsedTagged.values['snr'], 12.5);
    assert.equal(parsedTagged.values['loss'], 0);

    // Boot ROM & plain prose lines must still return null
    assert.equal(parseSerialPayloadDetailed('rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)'), null);
    assert.equal(parseSerialPayloadDetailed('configsip: 0, SPIWP:0xee'), null);
    assert.equal(parseSerialPayloadDetailed('mode:DIO, clock div:1'), null);
    assert.equal(parseSerialPayloadDetailed('hello world from esp32'), null);
    assert.equal(parseSerialPayloadDetailed('Error: timeout=500ms while connecting'), null);
    assert.equal(parseSerialPayloadDetailed('\ufffd\ufffd\ufffd\ufffd\ufffd a=1 b=2 \ufffd\ufffd\ufffd\ufffd\ufffd\ufffd'), null);
  });

  it('BaudProbeEvaluator survives ESP32-S3 115200 ROM bootloader burst when probing 921600 and rejects 115200 after baud switch', () => {
    const enc = new TextEncoder();

    // 1. Probing 921600 on COM7 Gate1b:
    //    t=+100..+250ms: >1000 bytes of 115200 ROM bootloader noise arrive as framing garbage
    //    t=+3000ms: Gate1b sends clean 921600 COBS BOOT+SCAN+DIAG burst (206 bytes)
    const t0 = 10_000;
    const probe921600 = new BaudProbeEvaluator(t0, 6200);
    const romNoise = new Uint8Array(600);
    for (let i = 0; i < romNoise.length; i++) {
      romNoise[i] = i % 2 === 0 ? 0x00 : 0xff;
    }
    const s1 = probe921600.push(romNoise, t0 + 120);
    assert.equal(s1.decision, 'continue');
    assert.equal(s1.nextDeadlineMs, t0 + 6200); // boot-window noise must NOT shrink deadline!

    const s2 = probe921600.push(romNoise, t0 + 260);
    assert.equal(s2.decision, 'continue');
    assert.equal(s2.nextDeadlineMs, t0 + 6200);

    const realGate1b = enc.encode(
      '\x04\x02\x02B\x03\x16\x01ESCAN aps=6 chosen=ch11 top=ch3(-34dBm) p1=-37.0 p6=-34.0 p11=-47.0dj\x00' +
        '\x04\x02\x029\x03\x18\x01<DIAG ch=11 st=1 ep=0 lq4=32 cl=0 11g=0 pass=0 drop=0 rb=0?\x00',
    );
    const s3 = probe921600.push(realGate1b, t0 + 3000);
    assert.equal(s3.decision, 'locked');
    assert.ok(s3.replayBytes && s3.replayBytes.length === realGate1b.length);

    // 2. Probing 115200 on COM7 Gate1b:
    //    t=+120ms: clean ESP-ROM bootloader banner at 115200 -> must NOT falsely lock immediately!
    //    t=+305ms: 11 bytes of post-boot 921600 framing garbage -> must REJECT 115200!
    const probe115200 = new BaudProbeEvaluator(t0, 6200);
    const romBanner = enc.encode(
      'ESP-ROM:esp32s3-20210327\r\nBuild:Mar 27 2021\r\nrst:0x1 (POWERON),boot:0x8 (SPI_FAST_FLASH_BOOT)\r\nentry 0x403c886c\r\n',
    );
    assert.equal(isBootloaderBannerText(new TextDecoder().decode(romBanner)), true);

    const b1 = probe115200.push(romBanner, t0 + 120);
    assert.equal(b1.decision, 'continue');

    const postRomGarbage = Uint8Array.from([0xfe, 0x8c, 0x13, 0xde, 0xf7, 0x57, 0xfe, 0x88, 0xeb, 0x9c, 0xfc]);
    const b2 = probe115200.push(postRomGarbage, t0 + 305);
    assert.equal(b2.decision, 'rejected');

    // 3. Silent 115200 ESP32 sketch (ROM banner + zero post-boot garbage) yields weak_boot_match on timeout
    const probeSilent115200 = new BaudProbeEvaluator(t0, 6200);
    assert.equal(probeSilent115200.push(romBanner, t0 + 120).decision, 'continue');
    assert.equal(probeSilent115200.onTimeout().decision, 'weak_boot_match');

    // 4. Continuously running non-resetting MCU locks immediately (< 50ms)
    const probeFast = new BaudProbeEvaluator(t0, 6200);
    const fastStep = probeFast.push(enc.encode('{"Signal_V":3.31,"Temp_C":25.4}\r\n'), t0 + 40);
    assert.equal(fastStep.decision, 'locked');

    // 5. ROM Download Mode banner triggers download_mode recovery signal
    const dlBanner = enc.encode('ESP-ROM:esp32s3-20210327\r\nboot:0x0 (DOWNLOAD(USB/UART0))\r\nwaiting for download\r\n');
    assert.equal(isDownloadModeBanner(new TextDecoder().decode(dlBanner)), true);
    const probeDl = new BaudProbeEvaluator(t0, 6200);
    assert.equal(probeDl.push(dlBanner, t0 + 110).decision, 'download_mode');
  });

  it('supports includeCurrent for manual Auto-Scan, unframed buffer flush caps, and tofu-free ASCII console formatting', () => {
    const manualCandidates = getSuggestedBaudCandidates(115200, { includeCurrent: true });
    assert.equal(manualCandidates[0], 115200);
    assert.ok(manualCandidates.includes(921600));

    assert.equal(shouldFlushUnframedBuffer('{"partial":123'.repeat(40)), false); // JSON allowed up to 4096
    assert.equal(shouldFlushUnframedBuffer('x'.repeat(512)), true); // non-JSON flushes at 512
    assert.equal(shouldFlushUnframedBuffer('{'.repeat(4096)), true); // hard safety cap at 4096

    // COBS-framed Gate1b ASCII line cleans leading/interior C0 control bytes without losing text
    const rawCobs = '\x04\x02\x029\x03\x18\ufffd\x01<DIAG ch=11 st=1 ep=0 lq4=32 rb=0\ufffd?';
    const cleanAscii = formatConsoleAsciiText(rawCobs);
    assert.equal(cleanAscii, '9 <DIAG ch=11 st=1 ep=0 lq4=32 rb=0 ?');
    assert.ok(!cleanAscii.includes('\x04') && !cleanAscii.includes('\x02') && !cleanAscii.includes('\ufffd'));

    // Predominantly garbled lines keep visible markers instead of returning empty or raw C0 tofu
    const rawGarbage = '\x01\x02\ufffd\x13\ufffd\x05';
    const formattedGarbage = formatConsoleAsciiText(rawGarbage);
    assert.ok(formattedGarbage.includes('·'));
    assert.ok(!formattedGarbage.includes('\x01'));

    // Pure printable JSON returns exact same string
    const pureJson = '{"Signal_V":3.14,"Temp_C":24.8}';
    assert.equal(formatConsoleAsciiText(pureJson), pureJson);
  });
});
