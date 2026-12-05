import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RF_MAX_BATCH_APS,
  RF_MAX_BLE_DEVICES,
  RF_MAX_LINE_LEN,
  RF_MAX_RSSI_HISTORY,
  RF_MAX_WIFI_APS,
  RF_NOISE_FLOOR_DBM,
  analyzeWifiChannels,
  applyRfBatch,
  buildRfAutoCommand,
  buildRfModeCommand,
  buildRfScanBleCommand,
  buildRfScanWifiCommand,
  channelOverlapWeight,
  createInitialRfDataState,
  escapeRfCsvCell,
  evaluateWifiSpectralMaskDbm,
  exportBleDevicesToCsv,
  exportWifiApsToCsv,
  normalizeMacAddress,
  occupiedChannelCenter,
  parseRfEvent,
  pruneStaleRfState,
  sanitizeRfString,
  wifiChannelToFreqMhz,
  type RfEvent,
} from '../src/lib/rf.ts';
import { parseSerialPayloadDetailed } from '../src/lib/parser.ts';
import { parseWorkspaceProfile, serializeWorkspaceProfile } from '../src/lib/workspace.ts';
import { VirtualMcuSimulator } from '../bridge/virtualMcu.ts';
import { SerialMultiplexer } from '../bridge/serialMux.ts';
import {
  escapeEsp32JsonBytes,
  generateEsp32WirelessRfCode,
} from '../src/lib/codegen/index.ts';

describe('v3.4 Task 1: RF sanitizer, parser, and non-pollution', () => {
  it('strips C0, DEL, C1, bidi controls, and zero-width chars while preserving U+FFFD', () => {
    const raw =
      'Lab\x00\x1f\x7f\u0080\u009f\u202eEvil\u2066\u2069\u200b\u200d\u2060\ufeff\ufffd_AP';
    const cleaned = sanitizeRfString(raw, 32);
    assert.equal(cleaned, 'LabEvil\ufffd_AP');
  });

  it('caps SSID at 32 visible characters and BLE names at 64 without splitting surrogate pairs', () => {
    const longSsid = 'A'.repeat(40);
    assert.equal(sanitizeRfString(longSsid, 32).length, 32);
    const emojiSsid = '🚀'.repeat(40);
    assert.equal(Array.from(sanitizeRfString(emojiSsid, 32)).length, 32);
  });

  it('normalizes valid MAC addresses and rejects malformed ones', () => {
    assert.equal(normalizeMacAddress('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF');
    assert.equal(normalizeMacAddress(' 01:23:45:67:89:ab '), '01:23:45:67:89:AB');
    assert.equal(normalizeMacAddress('GG:BB:CC:DD:EE:FF'), null);
    assert.equal(normalizeMacAddress('AA:BB:CC:DD:EE'), null);
    assert.equal(normalizeMacAddress(12345), null);
  });

  it('parses valid Wi-Fi AP, scan framing, batch, BLE adv, and rf_status envelopes', () => {
    const start = parseRfEvent('{"rf":"wifi_scan_start","scan":4,"t_ms":1200}');
    assert.deepEqual(start, { type: 'wifi_scan_start', scan: 4, tMs: 1200 });

    const ap = parseRfEvent(
      '{"rf":"wifi_ap","scan":4,"ssid":"Lab_2G","bssid":"aa:bb:cc:dd:ee:01","ch":1,"sec":"above","bw":20,"rssi":-54,"auth":"WPA2","t_ms":1210}',
    );
    assert.ok(ap && ap.type === 'wifi_ap');
    // sec wins over inconsistent explicit bw
    assert.equal(ap.ap.sec, 'above');
    assert.equal(ap.ap.bw, 40);
    assert.equal(ap.ap.bssid, 'AA:BB:CC:DD:EE:01');
    assert.equal(ap.ap.rssi, -54);

    // Ch 14 rejected
    assert.equal(
      parseRfEvent('{"rf":"wifi_ap","ssid":"JP","bssid":"AA:BB:CC:DD:EE:02","ch":14,"sec":"none","rssi":-60}'),
      null,
    );

    // Physically invalid HT40- on Ch 1 degrades to HT20 none
    const degraded = parseRfEvent(
      '{"rf":"wifi_ap","ssid":"Odd","bssid":"AA:BB:CC:DD:EE:03","ch":1,"sec":"below","rssi":-60}',
    );
    assert.ok(degraded && degraded.type === 'wifi_ap');
    assert.equal(degraded.ap.sec, 'none');
    assert.equal(degraded.ap.bw, 20);

    // BLE without tx_pwr keeps txPwr === null (never 0)
    const ble = parseRfEvent(
      '{"rf":"ble_adv","mac":"11-22-33-44-55-66","addr_type":"random","name":"Node_A","rssi":-67,"adv_type":"ADV_IND","svc":["180f","6e400001"],"mfg":"02e5"}',
    );
    assert.ok(ble && ble.type === 'ble_adv');
    assert.equal(ble.adv.mac, '11:22:33:44:55:66');
    assert.equal(ble.adv.addrType, 'random');
    assert.equal(ble.adv.txPwr, null);
    assert.deepEqual(ble.adv.svc, ['180F', '6E400001']);
    assert.equal(ble.adv.mfg, '02E5');

    const bleWithTx = parseRfEvent(
      '{"rf":"ble_adv","mac":"11:22:33:44:55:67","name":"Node_B","rssi":-55,"tx_pwr":0}',
    );
    assert.ok(bleWithTx && bleWithTx.type === 'ble_adv');
    assert.equal(bleWithTx.adv.txPwr, 0);

    const status = parseRfEvent('{"rf":"rf_status","mode":"coex","scanning":true,"auto":false,"dropped":2}');
    assert.deepEqual(status, {
      type: 'rf_status',
      mode: 'coex',
      scanning: true,
      auto: false,
      dropped: 2,
    });
  });

  it('caps wifi_scan batch at 32 APs, rejects oversized lines, and blocks __proto__ keys', () => {
    const oversized = `{"rf":"rf_status","mode":"wifi","scanning":false,"pad":"${'x'.repeat(RF_MAX_LINE_LEN)}"}`;
    assert.equal(parseRfEvent(oversized), null);

    const protoLine =
      '{"rf":"wifi_ap","__proto__":{"polluted":true},"ssid":"Bad","bssid":"AA:BB:CC:DD:EE:FF","ch":6,"sec":"none","rssi":-50}';
    assert.equal(parseRfEvent(protoLine), null);
    assert.equal(parseSerialPayloadDetailed(protoLine), null);

    const aps = Array.from({ length: 40 }, (_, i) => ({
      ssid: `AP_${i}`,
      bssid: `AA:BB:CC:DD:00:${i.toString(16).padStart(2, '0').toUpperCase()}`,
      ch: (i % 13) + 1,
      sec: 'none',
      rssi: -60,
    }));
    const batch = parseRfEvent(JSON.stringify({ rf: 'wifi_scan', scan: 9, aps }));
    assert.ok(batch && batch.type === 'wifi_scan');
    assert.equal(batch.aps.length, RF_MAX_BATCH_APS);
  });

  it('prevents Tab 1 telemetry pollution on all 6 RF tags while preserving numeric {"rf":433.92}', () => {
    const rfSamples = [
      '{"rf":"wifi_scan_start","scan":1,"t_ms":100}',
      '{"rf":"wifi_ap","scan":1,"ssid":"Lab","bssid":"AA:BB:CC:DD:EE:FF","ch":6,"sec":"none","rssi":-54}',
      '{"rf":"wifi_scan_end","scan":1,"count":1,"t_ms":200}',
      '{"rf":"wifi_scan","scan":1,"aps":[]}',
      '{"rf":"ble_adv","mac":"11:22:33:44:55:66","name":"Tag","rssi":-65}',
      '{"rf":"rf_status","mode":"wifi","scanning":true}',
    ];
    for (const line of rfSamples) {
      assert.equal(parseSerialPayloadDetailed(line), null, `Expected null for ${line}`);
    }

    const userTelemetry = parseSerialPayloadDetailed('{"rf":433.92,"rssi":-72}');
    assert.ok(userTelemetry !== null);
    assert.equal(userTelemetry.protocol, 'json');
    assert.equal(userTelemetry.values.rf, 433.92);
    assert.equal(userTelemetry.values.rssi, -72);
  });

  it('persists and restores "wireless" tab in workspace profiles', () => {
    const json = serializeWorkspaceProfile({
      baudRate: 115200,
      controls: [],
      widgetPrefs: {},
      activeTab: 'wireless',
    });
    const parsed = parseWorkspaceProfile(json);
    assert.ok(parsed);
    assert.equal(parsed.activeTab, 'wireless');
  });
});

describe('v3.4 Task 1: 2.4 GHz spectral model and channel analysis', () => {
  it('maps channels 1..13 to IEEE 802.11 center frequencies and occupied centers', () => {
    assert.equal(wifiChannelToFreqMhz(1), 2412);
    assert.equal(wifiChannelToFreqMhz(6), 2437);
    assert.equal(wifiChannelToFreqMhz(11), 2462);
    assert.equal(wifiChannelToFreqMhz(13), 2472);
    assert.ok(Number.isNaN(wifiChannelToFreqMhz(14)));

    assert.equal(occupiedChannelCenter(1, 'none'), 1);
    assert.equal(occupiedChannelCenter(1, 'above'), 3);
    assert.equal(occupiedChannelCenter(11, 'below'), 9);
  });

  it('satisfies HT20 orthogonality (1/6/11) and HT40 occupied-center asymmetry', () => {
    assert.equal(channelOverlapWeight(1, 6, 'none'), 0);
    assert.equal(channelOverlapWeight(6, 11, 'none'), 0);
    assert.equal(channelOverlapWeight(1, 11, 'none'), 0);
    assert.equal(channelOverlapWeight(6, 6, 'none'), 1);
    assert.ok(channelOverlapWeight(1, 5, 'none') > 0 && channelOverlapWeight(1, 5, 'none') < 0.15);

    // HT40+ on primary Ch 1 -> occupied center Ch 3: weight > 0 on Ch 1..9, exact 0 on Ch 10..13
    for (let ch = 1; ch <= 9; ch++) {
      assert.ok(channelOverlapWeight(ch, 1, 'above') > 0, `Expected overlap on Ch ${ch}`);
    }
    for (let ch = 10; ch <= 13; ch++) {
      assert.equal(channelOverlapWeight(ch, 1, 'above'), 0, `Expected zero overlap on Ch ${ch}`);
    }

    // HT40- on primary Ch 11 -> occupied center Ch 9: mirrors HT40+ on Ch 1
    for (let ch = 3; ch <= 13; ch++) {
      assert.ok(channelOverlapWeight(ch, 11, 'below') > 0, `Expected overlap on Ch ${ch}`);
    }
    for (let ch = 1; ch <= 2; ch++) {
      assert.equal(channelOverlapWeight(ch, 11, 'below'), 0, `Expected zero overlap on Ch ${ch}`);
    }
  });

  it('evaluates smooth raised-cosine spectral masks at occupied center', () => {
    // HT40+ on Ch 1 centers at 2422 MHz (flat 2403..2441, zero outside 2401..2443)
    assert.equal(evaluateWifiSpectralMaskDbm(2422, 1, 'above', -50), -50);
    assert.equal(evaluateWifiSpectralMaskDbm(2440, 1, 'above', -50), -50);
    assert.equal(evaluateWifiSpectralMaskDbm(2444, 1, 'above', -50), RF_NOISE_FLOOR_DBM);
    const edgeMid = evaluateWifiSpectralMaskDbm(2442, 1, 'above', -50);
    assert.ok(Math.abs(edgeMid - -75) < 0.01);
  });

  it('enforces linear-mW power dominance and recommends cleanest plan channel', () => {
    let state = createInitialRfDataState();
    const events: RfEvent[] = [
      // One loud -40 dBm AP on Ch 1
      {
        type: 'wifi_ap',
        ap: { ssid: 'LoudCh1', bssid: 'AA:00:00:00:00:01', ch: 1, sec: 'none', bw: 20, rssi: -40, auth: 'WPA2' },
      },
      // Ten weak -90 dBm APs on Ch 6 (total power = -80 dBm << -40 dBm)
      ...Array.from({ length: 10 }, (_, i) => ({
        type: 'wifi_ap' as const,
        ap: {
          ssid: `WeakCh6_${i}`,
          bssid: `BB:00:00:00:00:${i.toString(16).padStart(2, '0').toUpperCase()}`,
          ch: 6,
          sec: 'none' as const,
          bw: 20 as const,
          rssi: -90,
          auth: 'WPA2',
        },
      })),
    ];
    state = applyRfBatch(state, events, 1000);
    const analysis = analyzeWifiChannels(Object.values(state.wifiAps), '1_6_11');

    const ch1 = analysis.channels[0];
    const ch6 = analysis.channels[5];
    const ch11 = analysis.channels[10];
    assert.ok(ch1.interferenceMw > ch6.interferenceMw * 1000);
    assert.equal(ch1.score, 0);
    assert.ok(ch6.score > 60);
    assert.equal(ch11.score, 100);
    assert.equal(analysis.bestChannel, 11);
    assert.equal(analysis.strongestAp?.ssid, 'LoudCh1');

    // ETSI 1/5/9/13 plan selects Ch 13 (or Ch 9) with clean score 100
    const etsi = analyzeWifiChannels(Object.values(state.wifiAps), '1_5_9_13');
    assert.equal(etsi.bestChannel, 13);
  });
});

describe('v3.4 Task 1: Pure state reducer (LRU, history, freeze, staleness) and CSV safety', () => {
  it('caps Wi-Fi APs and BLE devices at 256 by evicting oldest host lastSeenMs', () => {
    let state = createInitialRfDataState();
    for (let i = 0; i < 300; i++) {
      const hexHi = ((i >> 8) & 0xff).toString(16).padStart(2, '0').toUpperCase();
      const hexLo = (i & 0xff).toString(16).padStart(2, '0').toUpperCase();
      state = applyRfBatch(
        state,
        [
          {
            type: 'wifi_ap',
            ap: {
              ssid: `AP_${i}`,
              bssid: `AA:BB:CC:DD:${hexHi}:${hexLo}`,
              ch: 6,
              sec: 'none',
              bw: 20,
              rssi: -60,
              auth: 'WPA2',
            },
          },
          {
            type: 'ble_adv',
            adv: {
              mac: `11:22:33:44:${hexHi}:${hexLo}`,
              addrType: 'public',
              name: `BLE_${i}`,
              rssi: -65,
              txPwr: null,
              advType: 'ADV_IND',
              svc: [],
              mfg: '',
            },
          },
        ],
        10_000 + i * 10,
      );
    }

    assert.equal(Object.keys(state.wifiAps).length, RF_MAX_WIFI_APS);
    assert.equal(Object.keys(state.bleDevices).length, RF_MAX_BLE_DEVICES);
    // Oldest (index 0) evicted, newest (index 299 = 01:2B) retained
    assert.equal(state.wifiAps['AA:BB:CC:DD:00:00'], undefined);
    assert.ok(state.wifiAps['AA:BB:CC:DD:01:2B']);
    assert.equal(state.bleDevices['11:22:33:44:00:00'], undefined);
    assert.ok(state.bleDevices['11:22:33:44:01:2B']);
  });

  it('caps RSSI history at 30 samples and freezes without losing captured rows', () => {
    let state = createInitialRfDataState();
    for (let i = 0; i < 45; i++) {
      state = applyRfBatch(
        state,
        [
          {
            type: 'wifi_ap',
            ap: {
              ssid: 'Steady',
              bssid: 'AA:BB:CC:DD:EE:01',
              ch: 6,
              sec: 'none',
              bw: 20,
              rssi: -80 + (i % 20),
              auth: 'WPA2',
            },
          },
        ],
        1000 + i * 100,
      );
    }
    assert.equal(state.wifiAps['AA:BB:CC:DD:EE:01'].rssiHistory.length, RF_MAX_RSSI_HISTORY);

    const frozen = { ...state, isFrozen: true };
    const afterFreeze = applyRfBatch(
      frozen,
      [
        {
          type: 'wifi_ap',
          ap: {
            ssid: 'NewWhileFrozen',
            bssid: 'AA:BB:CC:DD:EE:99',
            ch: 11,
            sec: 'none',
            bw: 20,
            rssi: -45,
            auth: 'WPA3',
          },
        },
      ],
      999_999,
    );
    assert.equal(afterFreeze.wifiAps['AA:BB:CC:DD:EE:99'], undefined);
    assert.ok(afterFreeze.wifiAps['AA:BB:CC:DD:EE:01']);
  });

  it('marks AP stale after 3 missed completed scans and removes after 6', () => {
    let state = createInitialRfDataState();
    state = applyRfBatch(
      state,
      [
        { type: 'wifi_scan_start', scan: 1 },
        {
          type: 'wifi_ap',
          ap: { ssid: 'Ghost', bssid: 'AA:BB:CC:DD:EE:10', ch: 1, sec: 'none', bw: 20, rssi: -60, auth: 'WPA2' },
        },
        { type: 'wifi_scan_end', scan: 1, count: 1 },
      ],
      1000,
    );
    assert.equal(state.wifiAps['AA:BB:CC:DD:EE:10'].stale, false);

    // 3 empty scans -> stale
    for (let s = 2; s <= 4; s++) {
      state = applyRfBatch(
        state,
        [
          { type: 'wifi_scan_start', scan: s },
          { type: 'wifi_scan_end', scan: s, count: 0 },
        ],
        s * 1000,
      );
    }
    assert.equal(state.wifiAps['AA:BB:CC:DD:EE:10'].stale, true);

    // 3 more empty scans (total 6 missed) -> removed
    for (let s = 5; s <= 7; s++) {
      state = applyRfBatch(
        state,
        [
          { type: 'wifi_scan_start', scan: s },
          { type: 'wifi_scan_end', scan: s, count: 0 },
        ],
        s * 1000,
      );
    }
    assert.equal(state.wifiAps['AA:BB:CC:DD:EE:10'], undefined);
  });

  it('uses host time for BLE staleness and fallback Wi-Fi staleness', () => {
    let state = createInitialRfDataState();
    state = applyRfBatch(
      state,
      [
        {
          type: 'wifi_ap',
          ap: {
            ssid: 'NoEnd',
            bssid: 'AA:BB:CC:DD:EE:20',
            ch: 6,
            sec: 'none',
            bw: 20,
            rssi: -62,
            auth: 'WPA2',
            tMs: 999_999, // device uptime must not control host freshness
          },
        },
        {
          type: 'ble_adv',
          adv: {
            mac: '11:22:33:44:55:20',
            addrType: 'random',
            name: 'Sensor',
            rssi: -70,
            txPwr: null,
            advType: 'ADV_IND',
            svc: [],
            mfg: '',
            tMs: 999_999,
          },
        },
      ],
      10_000,
    );

    const at26s = pruneStaleRfState(state, 26_000);
    assert.equal(at26s.wifiAps['AA:BB:CC:DD:EE:20'].stale, true);
    assert.equal(at26s.bleDevices['11:22:33:44:55:20'].stale, true);

    const at75s = pruneStaleRfState(at26s, 75_000);
    assert.equal(at75s.wifiAps['AA:BB:CC:DD:EE:20'], undefined);
    assert.ok(at75s.bleDevices['11:22:33:44:55:20']);

    const at140s = pruneStaleRfState(at75s, 140_000);
    assert.equal(at140s.bleDevices['11:22:33:44:55:20'], undefined);
  });

  it('neutralizes CSV formula triggers and clamps command builders', () => {
    assert.equal(escapeRfCsvCell("=CMD|' /C calc'!A0"), `"'=CMD|' /C calc'!A0"`.replace(/^"|"$/g, ''));
    assert.equal(escapeRfCsvCell('+1+1'), "'+1+1");
    assert.equal(escapeRfCsvCell('-cmd'), "'-cmd");
    assert.equal(escapeRfCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(escapeRfCsvCell('\t=1'), "'\t=1");
    assert.equal(escapeRfCsvCell(-54), '-54');

    let state = createInitialRfDataState();
    state = applyRfBatch(
      state,
      [
        {
          type: 'wifi_ap',
          ap: {
            ssid: "=CMD|' /C calc'!A0",
            bssid: 'AA:BB:CC:DD:EE:30',
            ch: 6,
            sec: 'none',
            bw: 20,
            rssi: -52,
            auth: 'WPA2',
          },
        },
        {
          type: 'ble_adv',
          adv: {
            mac: '11:22:33:44:55:30',
            addrType: 'random',
            name: '+EVIL',
            rssi: -68,
            txPwr: null,
            advType: 'ADV_IND',
            svc: ['180F'],
            mfg: '02E5',
          },
        },
      ],
      5000,
    );

    const wifiCsv = exportWifiApsToCsv(Object.values(state.wifiAps));
    assert.ok(wifiCsv.includes("'=CMD|' /C calc'!A0"));
    const bleCsv = exportBleDevicesToCsv(Object.values(state.bleDevices));
    assert.ok(bleCsv.includes("'+EVIL"));

    assert.deepEqual(buildRfScanWifiCommand(), { cmd: 'rf_scan_wifi' });
    assert.deepEqual(buildRfScanBleCommand(100), { cmd: 'rf_scan_ble', duration_ms: 500 });
    assert.deepEqual(buildRfScanBleCommand(99_999), { cmd: 'rf_scan_ble', duration_ms: 10_000 });
    assert.deepEqual(buildRfModeCommand('coex'), { cmd: 'rf_mode', mode: 'coex' });
    assert.deepEqual(buildRfAutoCommand(true, 100), { cmd: 'rf_auto', enabled: true, interval_ms: 2000 });
    assert.deepEqual(buildRfAutoCommand(false, 999_999), { cmd: 'rf_auto', enabled: false, interval_ms: 60_000 });
  });
});

describe('v3.4 Task 3: sim://wireless_rf virtual simulator & bridge allowlist', () => {
  it('emits valid NDJSON lines <= 8192 chars that all round-trip through parseRfEvent', () => {
    const lines: string[] = [];
    const sim = new VirtualMcuSimulator({
      scenario: 'wireless_rf',
      onTxData: (line) => lines.push(line.trim()),
    });
    sim.step();
    sim.step();
    sim.step();

    assert.ok(lines.length >= 14, `Expected >= 14 RF lines, got ${lines.length}`);
    let wifiAps = 0;
    let bleAdvs = 0;
    let sawHidden = false;
    let sawHt40Above = false;
    let sawHt40Below = false;
    let sawAdversarialSanitized = false;
    let sawNullTxPwr = false;

    for (const line of lines) {
      assert.ok(line.length <= RF_MAX_LINE_LEN, `Line exceeded 8192 chars: ${line.length}`);
      const ev = parseRfEvent(line);
      assert.ok(ev !== null, `Simulator line failed parseRfEvent: ${line}`);
      // Ensure telemetry parser ignores every simulator RF line
      assert.equal(parseSerialPayloadDetailed(line), null);

      if (ev.type === 'wifi_ap') {
        wifiAps++;
        if (ev.ap.ssid === '') sawHidden = true;
        if (ev.ap.sec === 'above' && ev.ap.bw === 40) sawHt40Above = true;
        if (ev.ap.sec === 'below' && ev.ap.bw === 40) sawHt40Below = true;
        if (ev.ap.ssid.startsWith('=CMD|')) sawAdversarialSanitized = true;
      } else if (ev.type === 'ble_adv') {
        bleAdvs++;
        if (ev.adv.txPwr === null) sawNullTxPwr = true;
      }
    }

    assert.ok(wifiAps >= 12);
    assert.ok(bleAdvs >= 2);
    assert.ok(sawHidden, 'Expected hidden SSID AP');
    assert.ok(sawHt40Above, 'Expected HT40+ AP');
    assert.ok(sawHt40Below, 'Expected HT40- AP');
    assert.ok(sawAdversarialSanitized, 'Expected adversarial SSID AP');

    // Trigger full BLE scan to ensure null tx_pwr node is emitted
    lines.length = 0;
    sim.receiveCommand(JSON.stringify({ cmd: 'rf_scan_ble', duration_ms: 2000 }));
    for (const line of lines) {
      const ev = parseRfEvent(line);
      if (ev && ev.type === 'ble_adv' && ev.adv.txPwr === null) sawNullTxPwr = true;
    }
    assert.ok(sawNullTxPwr, 'Expected BLE advertiser with omitted tx_pwr -> null');
  });

  it('handles bidirectional rf_mode and rf_scan_wifi commands immediately', () => {
    const lines: string[] = [];
    const sim = new VirtualMcuSimulator({
      scenario: 'wireless_rf',
      onTxData: (line) => lines.push(line.trim()),
    });

    sim.receiveCommand(JSON.stringify({ cmd: 'rf_mode', mode: 'ble' }));
    const modeEvents = lines.map((l) => parseRfEvent(l)).filter(Boolean);
    assert.ok(modeEvents.some((e) => e!.type === 'rf_status' && e!.mode === 'ble'));
    assert.ok(modeEvents.some((e) => e!.type === 'ble_adv'));

    lines.length = 0;
    sim.receiveCommand(JSON.stringify({ cmd: 'rf_scan_wifi' }));
    const wifiEvents = lines.map((l) => parseRfEvent(l)).filter(Boolean);
    assert.ok(wifiEvents.some((e) => e!.type === 'wifi_scan_start'));
    assert.ok(wifiEvents.some((e) => e!.type === 'wifi_ap'));
    assert.ok(wifiEvents.some((e) => e!.type === 'wifi_scan_end'));
  });

  it('allows sim://wireless_rf in SerialMultiplexer while rejecting unknown scenarios', async () => {
    const mux = new SerialMultiplexer({ wsPort: 0 });
    try {
      const ports = await mux.listPorts();
      assert.ok(
        ports.some((p) => p.path === 'sim://wireless_rf' && p.isVirtual),
        'sim://wireless_rf should be listed by SerialMultiplexer.listPorts()',
      );

      const ok = await mux.connect('sim://wireless_rf', 115200);
      assert.equal(ok, true);
      mux.disconnect();

      const bad = await mux.connect('sim://not_a_real_sim', 115200);
      assert.equal(bad, false);
    } finally {
      mux.disconnect();
      await mux.stopServer();
    }
  });
});

describe('v3.4 Task 4: ESP32-S3 Wireless & RF firmware codegen', () => {
  it('generates queue-backed, async, String-free ESP32-S3 RF sketch with Huge APP note', () => {
    const code = generateEsp32WirelessRfCode();
    assert.ok(code.includes('115200'), 'Must document 115200 baudrate');
    assert.ok(code.includes('Huge APP'), 'Must warn to select Huge APP partition scheme');
    assert.ok(code.includes('xQueueSend'), 'BLE callback must push into FreeRTOS queue');
    assert.ok(code.includes('xQueueReceive'), 'loop() must drain BLE queue as single Serial writer');
    assert.ok(code.includes('WiFi.scanNetworks(true'), 'Wi-Fi scan must be async');
    assert.ok(code.includes('WiFi.scanComplete()'), 'Must poll scanComplete()');
    assert.ok(code.includes('writeJsonEscaped'), 'Must include static char JSON escaper');
    assert.ok(code.includes('WIFI_SECOND_CHAN_ABOVE'), 'Must derive HT40+ sec from wifi_ap_record_t.second');
    assert.ok(code.includes('WIFI_SECOND_CHAN_BELOW'), 'Must derive HT40- sec from wifi_ap_record_t.second');
    assert.ok(code.includes('rf_scan_wifi'), 'Must handle rf_scan_wifi command');
    assert.ok(code.includes('rf_scan_ble'), 'Must handle rf_scan_ble command');
    assert.ok(code.includes('rf_mode'), 'Must handle rf_mode command');
    assert.ok(code.includes('rf_auto'), 'Must handle rf_auto command');

    // No Arduino String variable declarations or heap concatenation in sketch body
    const nonCommentLines = code
      .split('\n')
      .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'));
    for (const line of nonCommentLines) {
      assert.equal(/\bString\s+[A-Za-z_]/.test(line), false, `Found String declaration: ${line}`);
    }
  });

  it('escapes quotes, backslashes, control bytes, and >=0x80 bytes cleanly', () => {
    const sample = new Uint8Array([
      0x41, // 'A'
      0x22, // '"'
      0x5c, // '\'
      0x01, // C0 control
      0xc3, // non-ASCII raw SSID octet
      0x7f, // DEL
      0x5a, // 'Z'
    ]);
    assert.equal(escapeEsp32JsonBytes(sample), 'A\\"\\\\\\u0001\\u00C3\\u007FZ');
  });
});


