import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLE_DEFAULT_ATT_MTU,
  BLE_DEFAULT_MAX_PAYLOAD,
  BLE_MAX_GATT_PAYLOAD,
  BLE_NUS_RX_CHAR_UUID,
  BLE_NUS_SERVICE_UUID,
  BLE_NUS_TX_CHAR_UUID,
  RF_BENCH_MAX_SAMPLES,
  RF_BENCH_MIN_PEARSON_N,
  RF_BENCH_MIN_PEARSON_RSSI_STD_DB,
  RF_BENCH_TAGS,
  applyRfBenchEvent,
  appendBleBenchSample,
  buildRfBenchStopCommand,
  buildRfBenchWifiCommand,
  clampChunkToNegotiatedMtu,
  computePercentile,
  computeRssiThroughputCorrelation,
  createInitialRfBenchState,
  decodeBleBenchFrame,
  encodeBleEchoFrame,
  encodeBleMtuQuery,
  encodeBleMtuReport,
  encodeBleRxNotifyFrame,
  encodeBleRxStartFrame,
  encodeBleRxStopFrame,
  encodeBleTxEndFrame,
  encodeBleTxFrame,
  encodeBleTxReportFrame,
  exportBleBenchToCsv,
  exportWifiBenchToCsv,
  mtuToMaxPayload,
  parseRfBenchEvent,
  sanitizeRfBenchHost,
  updateRfc3550Jitter,
} from '../src/lib/rfBench.ts';
import { parseSerialPayloadDetailed } from '../src/lib/parser.ts';

describe('v3.5.0 Task 1 — RF Bench Domain & Parser Isolation', () => {
  it('isolates rf_bench_* envelopes from Tab 1 scalar telemetry parser', () => {
    const statusLine = JSON.stringify({
      rf: 'rf_bench_status',
      state: 'running',
      proto: 'tcp_tx',
      host: '192.168.1.50',
      port: 8766,
      wifi_ip: '192.168.1.88',
      rssi: -54,
      coex: false,
      err: '',
      t_ms: 1200,
    });
    const sampleLine = JSON.stringify({
      rf: 'rf_bench_sample',
      proto: 'udp_echo',
      seq: 5,
      mbps: 4.2,
      rssi: -61,
      rtt_ms: 3.4,
      rtt_min_ms: 2.1,
      rtt_p95_ms: 6.2,
      jitter_ms: 0.7,
      loss_pct: 0.5,
      bytes: 12000,
      coex: true,
      t_ms: 2500,
    });
    const summaryLine = JSON.stringify({
      rf: 'rf_bench_summary',
      proto: 'tcp_tx',
      duration_ms: 10000,
      avg_mbps: 21.3,
      peak_mbps: 24.8,
      avg_rssi: -57,
      rtt_min_ms: 0,
      rtt_avg_ms: 0,
      rtt_p95_ms: 0,
      jitter_ms: 0,
      loss_pct: 0,
      total_bytes: 26625000,
      coex: false,
      t_ms: 11200,
    });

    assert.equal(parseSerialPayloadDetailed(statusLine), null);
    assert.equal(parseSerialPayloadDetailed(sampleLine), null);
    assert.equal(parseSerialPayloadDetailed(summaryLine), null);

    // Regular telemetry still parses normally
    const regular = parseSerialPayloadDetailed('{"temp":24.5,"volt":3.31}');
    assert.ok(regular);
    assert.equal(regular.values.temp, 24.5);

    assert.ok(RF_BENCH_TAGS.has('rf_bench_status'));
    assert.ok(RF_BENCH_TAGS.has('rf_bench_sample'));
    assert.ok(RF_BENCH_TAGS.has('rf_bench_summary'));
  });

  it('parses and clamps rf_bench_* telemetry envelopes safely', () => {
    const ev = parseRfBenchEvent(
      JSON.stringify({
        rf: 'rf_bench_sample',
        proto: 'udp_echo',
        seq: 7,
        mbps: -5,
        rssi: -150,
        rtt_ms: 4.25,
        rtt_min_ms: 2.1,
        rtt_p95_ms: 9.8,
        jitter_ms: 1.2,
        loss_pct: 145,
        bytes: 8192,
        coex: true,
        t_ms: 3500,
      }),
    );

    assert.ok(ev && ev.type === 'rf_bench_sample');
    assert.equal(ev.mbps, 0);
    assert.equal(ev.rssi, -120);
    assert.equal(ev.lossPct, 100);
    assert.equal(ev.coex, true);
    assert.equal(ev.rttP95Ms, 9.8);

    // Rejects oversized or non-bench lines
    assert.equal(parseRfBenchEvent('{"rf":"wifi_ap","ssid":"x"}'), null);
    assert.equal(parseRfBenchEvent('not json'), null);
    assert.equal(parseRfBenchEvent('{' + 'a'.repeat(9000) + '}'), null);
  });

  it('sanitizes hostnames and clamps Wi-Fi bench command arguments', () => {
    assert.equal(sanitizeRfBenchHost('192.168.1.42'), '192.168.1.42');
    assert.equal(sanitizeRfBenchHost('homelab.local'), 'homelab.local');
    assert.equal(sanitizeRfBenchHost('192.168.1.1; rm -rf /'), null);
    assert.equal(sanitizeRfBenchHost('192.168.1.1\n{"cmd":"x"}'), null);
    assert.equal(sanitizeRfBenchHost('-bad-leading-dash'), null);
    assert.equal(sanitizeRfBenchHost('a..b'), null);
    assert.equal(sanitizeRfBenchHost(''), null);

    const cmd = buildRfBenchWifiCommand({
      proto: 'udp_echo',
      host: '192.168.1.50',
      port: 99999,
      durationMs: 120_000,
      chunkBytes: 4096,
      pps: 99_999,
      coex: true,
    });
    assert.ok(cmd);
    const parsed = JSON.parse(cmd);
    assert.equal(parsed.cmd, 'rf_bench_wifi');
    assert.equal(parsed.proto, 'udp_echo');
    assert.equal(parsed.host, '192.168.1.50');
    assert.equal(parsed.port, 65535);
    assert.equal(parsed.duration_ms, 30_000);
    assert.equal(parsed.chunk_bytes, 1472); // clamped to UDP MTU
    assert.equal(parsed.pps, 4000);
    assert.equal(parsed.coex, true);

    assert.equal(
      buildRfBenchWifiCommand({
        proto: 'tcp_tx',
        host: 'evil host with spaces',
        port: 8766,
        durationMs: 5000,
        chunkBytes: 1460,
        pps: 50,
        coex: false,
      }),
      null,
    );
    assert.equal(buildRfBenchStopCommand(), '{"cmd":"rf_bench_stop"}');
  });

  it('encodes & decodes BLE NUS GATT binary frames and enforces negotiated MTU clamp', () => {
    assert.equal(BLE_NUS_SERVICE_UUID, '6e400001-b5a3-f393-e0a9-e50e24dcca9e');
    assert.equal(BLE_NUS_RX_CHAR_UUID, '6e400002-b5a3-f393-e0a9-e50e24dcca9e');
    assert.equal(BLE_NUS_TX_CHAR_UUID, '6e400003-b5a3-f393-e0a9-e50e24dcca9e');
    assert.equal(BLE_DEFAULT_ATT_MTU, 23);
    assert.equal(BLE_DEFAULT_MAX_PAYLOAD, 20);
    assert.equal(mtuToMaxPayload(23), 20);
    assert.equal(mtuToMaxPayload(247), 244);
    assert.equal(mtuToMaxPayload(517), BLE_MAX_GATT_PAYLOAD);
    assert.equal(mtuToMaxPayload(10), 20);

    assert.equal(clampChunkToNegotiatedMtu(240, 20), 20);
    assert.equal(clampChunkToNegotiatedMtu(240, 182), 182);
    assert.equal(clampChunkToNegotiatedMtu(4, 244, 12), 12);
    assert.equal(clampChunkToNegotiatedMtu(128, 244), 128);

    // OSBQ
    const q = encodeBleMtuQuery();
    assert.equal(Buffer.from(q).toString('ascii'), 'OSBQ');

    // OSBM
    const mtuBuf = encodeBleMtuReport(247, 244);
    const decodedMtu = decodeBleBenchFrame(mtuBuf);
    assert.deepEqual(decodedMtu, { kind: 'mtu', mtu: 247, maxPayload: 244 });

    // Oversized maxPayload claimed by peer is still clamped to min(244, mtu - 3)
    const bogusMtu = encodeBleMtuReport(100, 500);
    const decodedBogus = decodeBleBenchFrame(bogusMtu);
    assert.deepEqual(decodedBogus, { kind: 'mtu', mtu: 100, maxPayload: 97 });

    // Raw-bytes untrusted peer OSBM frame claiming oversized maxPayload=500 with mtu=100
    const rawUntrustedOsbm = new Uint8Array(8);
    rawUntrustedOsbm.set([0x4f, 0x53, 0x42, 0x4d]); // "OSBM"
    const rawView = new DataView(rawUntrustedOsbm.buffer);
    rawView.setUint16(4, 100, true);
    rawView.setUint16(6, 500, true);
    assert.deepEqual(decodeBleBenchFrame(rawUntrustedOsbm), {
      kind: 'mtu',
      mtu: 100,
      maxPayload: 97,
    });

    // Raw-bytes untrusted peer OSBM claiming mtu=517, maxPayload=514 -> clamped to 244
    rawView.setUint16(4, 517, true);
    rawView.setUint16(6, 514, true);
    assert.deepEqual(decodeBleBenchFrame(rawUntrustedOsbm), {
      kind: 'mtu',
      mtu: 517,
      maxPayload: 244,
    });

    // Raw-bytes untrusted peer OSBM claiming mtu=10, maxPayload=5 -> floored safely to 23 / 20
    rawView.setUint16(4, 10, true);
    rawView.setUint16(6, 5, true);
    assert.deepEqual(decodeBleBenchFrame(rawUntrustedOsbm), {
      kind: 'mtu',
      mtu: 23,
      maxPayload: 20,
    });

    // OSBG Echo clamped to 20 B when negotiated MTU is default
    const echo = encodeBleEchoFrame(42, 123456, 200, 20);
    assert.equal(echo.byteLength, 20);
    assert.deepEqual(decodeBleBenchFrame(echo), {
      kind: 'echo',
      seq: 42,
      tUs: 123456,
      byteLength: 20,
    });

    // OSBT / OSBE / OSBR
    const tx = encodeBleTxFrame(9, 180, 180);
    assert.equal(tx.byteLength, 180);
    assert.equal(Buffer.from(tx.subarray(0, 4)).toString('ascii'), 'OSBT');

    const txEnd = encodeBleTxEndFrame(500);
    assert.equal(txEnd.byteLength, 8);
    assert.equal(Buffer.from(txEnd.subarray(0, 4)).toString('ascii'), 'OSBE');

    const txReport = encodeBleTxReportFrame(498, 89640, 2, 5000);
    assert.deepEqual(decodeBleBenchFrame(txReport), {
      kind: 'tx_report',
      rxPkts: 498,
      rxBytes: 89640,
      lostPkts: 2,
      durationMs: 5000,
    });

    // OSBS / OSBN / OSBX
    const rxStart = encodeBleRxStartFrame(240, 10000, 15, 180);
    assert.equal(rxStart.byteLength, 10);
    const rxView = new DataView(rxStart.buffer, rxStart.byteOffset, rxStart.byteLength);
    assert.equal(rxView.getUint16(4, true), 180); // clamped to negotiated maxPayload
    assert.equal(rxView.getUint16(6, true), 10000);
    assert.equal(rxView.getUint16(8, true), 15);

    const rxNotify = encodeBleRxNotifyFrame(12, 987654, 180, 180);
    assert.deepEqual(decodeBleBenchFrame(rxNotify), {
      kind: 'rx_notify',
      seq: 12,
      tUs: 987654,
      byteLength: 180,
    });

    const rxStop = encodeBleRxStopFrame();
    assert.deepEqual(decodeBleBenchFrame(rxStop), { kind: 'rx_stop' });

    // Truncated / unknown frames return null
    assert.equal(decodeBleBenchFrame(new Uint8Array([0x4f, 0x53])), null);
    assert.equal(decodeBleBenchFrame(new Uint8Array([0x00, 0x00, 0x00, 0x00, 1, 2, 3, 4])), null);
  });

  it('computes P95 percentiles, RFC 3550 jitter, and guarded Pearson r accurately', () => {
    assert.equal(computePercentile([], 0.95), null);
    assert.equal(computePercentile([10], 0.95), 10);
    const p95 = computePercentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 0.95);
    assert.ok(p95 !== null && Math.abs(p95 - 19.05) < 1e-6);

    // RFC 3550 EWMA jitter: J += (|D| - J) / 16
    const step1 = updateRfc3550Jitter(0, null, 10);
    assert.equal(step1.jitterMs, 0);
    const step2 = updateRfc3550Jitter(step1.jitterMs, step1.transitMs, 18); // |D| = 8 -> J = 0.5
    assert.ok(Math.abs(step2.jitterMs - 0.5) < 1e-9);
    const step3 = updateRfc3550Jitter(step2.jitterMs, step2.transitMs, 18); // |D| = 0 -> J = 0.5 * 15/16
    assert.ok(Math.abs(step3.jitterMs - 0.46875) < 1e-9);

    // Pearson r guard 1: N < 20
    const tooFew = Array.from({ length: RF_BENCH_MIN_PEARSON_N - 1 }, (_, i) => ({
      rssi: -80 + i * 2,
      mbps: 5 + i,
    }));
    const resFew = computeRssiThroughputCorrelation(tooFew);
    assert.equal(resFew.r, null);
    assert.equal(resFew.reason, 'insufficient_samples');

    // Pearson r guard 2: N >= 20 but stationary RSSI (stdDev < 3.0 dB)
    const flatRssi = Array.from({ length: 24 }, (_, i) => ({
      rssi: -55 + (i % 2 === 0 ? 1 : -1), // stdDev = 1.0 dB < 3.0 dB
      mbps: 18 + (i % 5) * 0.5,
    }));
    const resFlat = computeRssiThroughputCorrelation(flatRssi);
    assert.equal(resFlat.r, null);
    assert.equal(resFlat.reason, 'low_rssi_variance');
    assert.ok(resFlat.rssiStdDb < RF_BENCH_MIN_PEARSON_RSSI_STD_DB);

    // Pearson r guard 3: valid N >= 20 and stdDev(RSSI) >= 3.0 dB -> strong positive correlation
    const validSweep = Array.from({ length: 25 }, (_, i) => ({
      rssi: -85 + i * 1.5, // range -85..-49 dBm, stdDev ~10.8 dB
      mbps: 4 + i * 0.9,
    }));
    const resValid = computeRssiThroughputCorrelation(validSweep);
    assert.equal(resValid.reason, 'ok');
    assert.ok(resValid.r !== null && resValid.r > 0.999);
    assert.equal(resValid.n, 25);
  });

  it('bounds sample ring buffers to 120 points and neutralizes CSV formula injection', () => {
    let state = createInitialRfBenchState();
    for (let i = 0; i < RF_BENCH_MAX_SAMPLES + 35; i++) {
      state = applyRfBenchEvent(
        state,
        {
          type: 'rf_bench_sample',
          proto: 'tcp_tx',
          seq: i + 1,
          mbps: 15 + (i % 10),
          rssi: -65 + (i % 15),
          rttMs: 2.5,
          rttMinMs: 1.8,
          rttP95Ms: 4.1,
          jitterMs: 0.4,
          lossPct: 0,
          bytes: 500_000,
          coex: false,
          tMs: i * 500,
        },
        1_700_000_000_000 + i * 500,
      );
    }
    assert.equal(state.wifi.samples.length, RF_BENCH_MAX_SAMPLES);
    assert.equal(state.wifi.samples[0].seq, 36);

    for (let i = 0; i < RF_BENCH_MAX_SAMPLES + 10; i++) {
      state = appendBleBenchSample(
        state,
        {
          seq: i + 1,
          mode: 'echo',
          kbps: 12.4,
          rttMs: 15.2,
          rttMinMs: 14.0,
          rttP95Ms: 22.1,
          jitterMs: 1.1,
          lossPct: 0,
          bytes: 20,
          chunkBytes: 20,
          mtu: 23,
          timestampMs: 1_700_000_000_000 + i * 100,
        },
        1_700_000_000_000 + i * 100,
      );
    }
    assert.equal(state.ble.samples.length, RF_BENCH_MAX_SAMPLES);

    const wifiCsv = exportWifiBenchToCsv(state.wifi.samples.slice(0, 1), {
      host: '=HYPERLINK("http://evil")',
    });
    assert.ok(wifiCsv.includes("'=HYPERLINK("));

    const bleCsv = exportBleBenchToCsv(state.ble.samples.slice(0, 1), {
      deviceName: '+CMD|evil',
    });
    assert.ok(bleCsv.includes("'+CMD|evil"));
  });
});

import net from 'node:net';
import dgram from 'node:dgram';
import {
  RF_BENCH_DEFAULT_MAX_SESSION_BYTES,
  RfBenchServer,
  isAllowedRfBenchClientIp,
} from '../bridge/rfBenchServer.ts';
import { SerialMultiplexer } from '../bridge/serialMux.ts';
import { VirtualMcuSimulator } from '../bridge/virtualMcu.ts';

function buildOsb2TcpHeader(mode: 'TX' | 'RX', durationMs: number, chunkBytes: number): Buffer {
  const buf = Buffer.alloc(16);
  buf.write('OSB2', 0, 'ascii');
  buf.write(mode, 4, 'ascii');
  buf.writeUInt16LE(0, 6);
  buf.writeUInt32LE(durationMs, 8);
  buf.writeUInt32LE(chunkBytes, 12);
  return buf;
}

describe('v3.5.0 Task 2 — Opt-in LAN iperf-mini Server & Simulator Physics', () => {
  it('enforces strict loopback + RFC 1918 + link-local/ULA allowlist and rejects Tailscale CGNAT & public IPs', () => {
    // Allowed
    assert.equal(isAllowedRfBenchClientIp('127.0.0.1'), true);
    assert.equal(isAllowedRfBenchClientIp('127.255.0.1'), true);
    assert.equal(isAllowedRfBenchClientIp('::1'), true);
    assert.equal(isAllowedRfBenchClientIp('::ffff:127.0.0.1'), true);
    assert.equal(isAllowedRfBenchClientIp('10.0.0.5'), true);
    assert.equal(isAllowedRfBenchClientIp('172.16.0.1'), true);
    assert.equal(isAllowedRfBenchClientIp('172.31.255.254'), true);
    assert.equal(isAllowedRfBenchClientIp('192.168.1.42'), true);
    assert.equal(isAllowedRfBenchClientIp('::ffff:192.168.1.42'), true);
    assert.equal(isAllowedRfBenchClientIp('fe80::1%eth0'), true);
    assert.equal(isAllowedRfBenchClientIp('fd12:3456:789a::1'), true);

    // Rejected: Tailscale CGNAT 100.64.0.0/10, public IPs, malformed, link-local IPv4
    assert.equal(isAllowedRfBenchClientIp('100.64.0.1'), false);
    assert.equal(isAllowedRfBenchClientIp('100.100.100.100'), false);
    assert.equal(isAllowedRfBenchClientIp('100.127.255.254'), false);
    assert.equal(isAllowedRfBenchClientIp('::ffff:100.80.12.34'), false);
    // Tailscale IPv6 ULA (fd7a:115c:a1e0::/48) must also be rejected
    assert.equal(isAllowedRfBenchClientIp('fd7a:115c:a1e0::1'), false);
    assert.equal(isAllowedRfBenchClientIp('fd7a:115c:a1e0:ab12::4843:cd96:6251'), false);
    assert.equal(isAllowedRfBenchClientIp('8.8.8.8'), false);
    assert.equal(isAllowedRfBenchClientIp('1.1.1.1'), false);
    assert.equal(isAllowedRfBenchClientIp('172.15.255.255'), false);
    assert.equal(isAllowedRfBenchClientIp('172.32.0.1'), false);
    assert.equal(isAllowedRfBenchClientIp('169.254.1.1'), false);
    assert.equal(isAllowedRfBenchClientIp('2001:4860:4860::8888'), false);
    assert.equal(isAllowedRfBenchClientIp(''), false);
    assert.equal(isAllowedRfBenchClientIp(undefined), false);

    // Default cap must be 64 MB
    assert.equal(RF_BENCH_DEFAULT_MAX_SESSION_BYTES, 64 * 1024 * 1024);
  });

  it('keeps rfBench disabled by default on SerialMultiplexer and hides rfBench on unauthenticated /api/health', async () => {
    const muxDefault = new SerialMultiplexer({ wsPort: 0 });
    await muxDefault.startServer();
    try {
      assert.equal(muxDefault.getStatus().rfBench?.enabled, false);
    } finally {
      await muxDefault.stopServer();
    }

    const muxAuthed = new SerialMultiplexer({
      wsPort: 0,
      authToken: 'secret-test-token-1234',
      rfBenchEnabled: true,
      rfBenchHost: '127.0.0.1',
      rfBenchTcpPort: 0,
      rfBenchUdpPort: 0,
    });
    await muxAuthed.startServer();
    try {
      const unauthRes = await fetch(`http://127.0.0.1:${muxAuthed.wsPort}/api/health`);
      const unauthBody = (await unauthRes.json()) as Record<string, unknown>;
      assert.deepEqual(unauthBody, { ok: true });
      assert.equal('rfBench' in unauthBody, false);

      const authRes = await fetch(`http://127.0.0.1:${muxAuthed.wsPort}/api/health`, {
        headers: { Authorization: 'Bearer secret-test-token-1234' },
      });
      const authBody = (await authRes.json()) as Record<string, unknown>;
      assert.equal(authBody.ok, true);
      const rfBench = authBody.rfBench as Record<string, unknown>;
      assert.equal(rfBench.enabled, true);
      assert.ok(typeof rfBench.tcpPort === 'number' && rfBench.tcpPort > 0);
      assert.ok(typeof rfBench.udpPort === 'number' && rfBench.udpPort > 0);
    } finally {
      await muxAuthed.stopServer();
    }
  });

  it('handles TCP TX sink + OSB2OK ack, TCP RX bounded burst + byte cap, and maxTcpClients=2', async () => {
    const server = new RfBenchServer({
      host: '127.0.0.1',
      tcpPort: 0,
      udpPort: 0,
      maxSessionBytes: 64 * 1024, // 64 KB test cap
      maxTcpClients: 2,
    });
    await server.start();
    try {
      // 1. TCP TX sink -> returns 16-byte OSB2OK ack with exact rxBytes
      const txPayload = Buffer.alloc(16_384, 0x42);
      const ack = await new Promise<Buffer>((resolve, reject) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: server.tcpPort }, () => {
          sock.write(buildOsb2TcpHeader('TX', 5000, 1460));
          sock.write(txPayload);
          sock.end(); // TCP FIN half-close
        });
        const chunks: Buffer[] = [];
        sock.on('data', (c) => chunks.push(c));
        sock.on('close', () => resolve(Buffer.concat(chunks)));
        sock.on('error', reject);
      });
      assert.equal(ack.length, 16);
      assert.equal(ack.subarray(0, 6).toString('ascii'), 'OSB2OK');
      assert.equal(ack.readUInt32LE(8), 16_384);

      // 2. TCP RX generator -> capped cleanly at maxSessionBytes (64 KB)
      const rxTotal = await new Promise<number>((resolve, reject) => {
        let total = 0;
        const sock = net.createConnection({ host: '127.0.0.1', port: server.tcpPort }, () => {
          sock.write(buildOsb2TcpHeader('RX', 5000, 4096));
        });
        sock.on('data', (c) => {
          total += c.length;
        });
        sock.on('close', () => resolve(total));
        sock.on('error', reject);
      });
      assert.equal(rxTotal, 64 * 1024);

      // Wait briefly so server finishes cleaning up closed step-2 socket
      await new Promise((r) => setTimeout(r, 25));

      // 3. Concurrency cap: 2 idle sockets held open -> 3rd gets reset/closed immediately
      const hold1 = net.createConnection({ host: '127.0.0.1', port: server.tcpPort });
      const hold2 = net.createConnection({ host: '127.0.0.1', port: server.tcpPort });
      hold1.on('error', () => {});
      hold2.on('error', () => {});
      await Promise.all([
        new Promise<void>((r) => hold1.once('connect', () => r())),
        new Promise<void>((r) => hold2.once('connect', () => r())),
      ]);
      // Small delay so server accepts both
      await new Promise((r) => setTimeout(r, 30));

      const thirdClosedQuickly = await new Promise<boolean>((resolve) => {
        const hold3 = net.createConnection({ host: '127.0.0.1', port: server.tcpPort });
        hold3.resume();
        const timer = setTimeout(() => {
          hold3.destroy();
          resolve(false);
        }, 500);
        hold3.on('close', () => {
          clearTimeout(timer);
          resolve(true);
        });
        hold3.on('error', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      hold1.destroy();
      hold2.destroy();
      assert.equal(thirdClosedQuickly, true);
    } finally {
      await server.stop();
    }
  });

  it('echoes valid OSB2 UDP datagrams 1:1 and silently drops malformed/oversized datagrams', async () => {
    const server = new RfBenchServer({ host: '127.0.0.1', tcpPort: 0, udpPort: 0 });
    await server.start();
    const client = dgram.createSocket('udp4');
    try {
      // Valid OSB2 datagram
      const req = Buffer.alloc(64);
      req.write('OSB2', 0, 'ascii');
      req.writeUInt32LE(77, 4);
      req.writeUInt32LE(123456, 8);
      req.fill(0xab, 12);

      const echoed = await new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('UDP echo timeout')), 1000);
        client.once('message', (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        client.send(req, server.udpPort, '127.0.0.1');
      });
      assert.equal(echoed.length, req.length);
      assert.deepEqual(echoed, req);

      // Invalid magic -> must produce 0 bytes sent
      let gotReply = false;
      client.once('message', () => {
        gotReply = true;
      });
      client.send(Buffer.from('BAD!123456789012'), server.udpPort, '127.0.0.1');
      client.send(Buffer.from('OSB2short'), server.udpPort, '127.0.0.1');
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(gotReply, false);
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('simulates Wi-Fi iperf-mini throughput, Coex degradation, RSSI variance (Pearson r valid), and stop on sim://wireless_rf', () => {
    const lines: string[] = [];
    const sim = new VirtualMcuSimulator({
      scenario: 'wireless_rf',
      sampleRateHz: 4,
      onTxData: (line) => lines.push(line.trim()),
    });

    // Run Wi-Fi Only TCP TX for 6000 ms (24 ticks @ 4 Hz -> >= 20 samples)
    sim.receiveCommand(
      JSON.stringify({
        cmd: 'rf_bench_wifi',
        proto: 'tcp_tx',
        host: '192.168.1.50',
        port: 8766,
        duration_ms: 6000,
        chunk_bytes: 1460,
        pps: 50,
        coex: false,
      }),
    );
    for (let i = 0; i < 28; i++) sim.step();

    const soloEvents = lines.map(parseRfBenchEvent).filter((e) => e !== null);
    const soloSamples = soloEvents.filter((e) => e.type === 'rf_bench_sample');
    const soloSummary = soloEvents.find((e) => e.type === 'rf_bench_summary');
    assert.ok(soloSamples.length >= 20, `Expected >=20 samples, got ${soloSamples.length}`);
    assert.ok(soloSummary && soloSummary.type === 'rf_bench_summary');

    // Verify RSSI sweep satisfies Pearson r guard
    const corr = computeRssiThroughputCorrelation(
      soloSamples.map((s) => ({ rssi: s.rssi, mbps: s.mbps })),
    );
    assert.equal(corr.reason, 'ok');
    assert.ok(corr.r !== null && corr.r > 0.5, `Expected positive RSSI/Mbps r, got ${corr.r}`);

    // Now run BLE Coex Stress TCP TX and confirm throughput penalty
    lines.length = 0;
    sim.receiveCommand(
      JSON.stringify({
        cmd: 'rf_bench_wifi',
        proto: 'tcp_tx',
        host: '192.168.1.50',
        port: 8766,
        duration_ms: 6000,
        chunk_bytes: 1460,
        pps: 50,
        coex: true,
      }),
    );
    for (let i = 0; i < 28; i++) sim.step();

    const coexSummary = lines
      .map(parseRfBenchEvent)
      .find((e) => e !== null && e.type === 'rf_bench_summary');
    assert.ok(coexSummary && coexSummary.type === 'rf_bench_summary');
    assert.ok(
      coexSummary.avgMbps < soloSummary.avgMbps,
      `Expected Coex avgMbps (${coexSummary.avgMbps}) < Wi-Fi-only (${soloSummary.avgMbps})`,
    );

    // Verify rf_bench_stop interrupts cleanly
    lines.length = 0;
    sim.receiveCommand(
      JSON.stringify({
        cmd: 'rf_bench_wifi',
        proto: 'udp_echo',
        host: '192.168.1.50',
        port: 8767,
        duration_ms: 10000,
        chunk_bytes: 256,
        pps: 50,
        coex: false,
      }),
    );
    sim.step();
    sim.step();
    sim.receiveCommand('{"cmd":"rf_bench_stop"}');
    const stopStatus = lines
      .map(parseRfBenchEvent)
      .filter((e) => e !== null && e.type === 'rf_bench_status')
      .pop();
    assert.ok(stopStatus && stopStatus.type === 'rf_bench_status');
    assert.equal(stopStatus.state, 'idle');
  });
});

import {
  generateArduinoCode,
  generateArduinoPlotterCode,
  generateEsp32WirelessRfCode,
  generateMicroPythonCode,
  generateSTM32Code,
} from '../src/lib/codegen/index.ts';

describe('v3.5.0 Task 5 — Unified ESP32-S3 Wireless & RF Lab Firmware Codegen', () => {
  it('uses version-agnostic OpenSerial Studio headers across all 5 firmware templates', () => {
    const templates = [
      generateArduinoCode(['Temp'], []),
      generateArduinoPlotterCode(['Temp'], []),
      generateSTM32Code(['Temp'], []),
      generateMicroPythonCode(['Temp'], []),
      generateEsp32WirelessRfCode(),
    ];
    for (const tpl of templates) {
      assert.ok(tpl.includes('OpenSerial Studio —'), 'Expected version-agnostic header banner');
      assert.ok(!/OpenSerial Studio v\d/i.test(tpl), 'Generated firmware must not hardcode OpenSerial Studio version');
    }
  });

  it('generates unified Core 2.x/3.x-safe ESP32-S3 Scanner + BLE NUS GATT + Wi-Fi OSB2 firmware', () => {
    const code = generateEsp32WirelessRfCode();

    // Compile switches & zero hardcoded credentials
    assert.ok(code.includes('#define ENABLE_WIFI_BENCH 1'));
    assert.ok(code.includes('#define ENABLE_BLE_GATT   1'));
    assert.ok(code.includes('static const char* WIFI_STA_SSID = "";'));
    assert.ok(code.includes('static const char* WIFI_STA_PASS = "";'));

    // Partition & NimBLE notes
    assert.ok(code.includes('Huge APP'));
    assert.ok(code.includes('NimBLE-Arduino'));

    // Dual-API BLE GATT compatibility:
    // - Core 4.x (`OS_BLE_V4`): <BLE.h>, BLE.setMTU(247), chr.getValue(&len)
    // - Core 2.x/3.x: <BLEDevice.h>, BLEDevice::setMTU(247), getData()/getLength()
    // - Never call zero-arg getValue() (deprecated std::string/String trap in Core 2/3)
    const nonCommentLines = code
      .split('\n')
      .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'));
    const codeOnly = nonCommentLines.join('\n');
    assert.ok(code.includes('#include <BLE.h>'));
    assert.ok(code.includes('#include <BLEDevice.h>'));
    assert.ok(code.includes('BLE.setMTU(247)'));
    assert.ok(code.includes('chr.getValue(&len)'));
    assert.ok(code.includes('BLEDevice::setMTU(247)'));
    assert.ok(code.includes('pCharacteristic->getData()'));
    assert.ok(code.includes('pCharacteristic->getLength()'));
    assert.ok(code.includes('wbTcpClient.setConnectionTimeout(3000)'));
    assert.equal(/\bgetValue\s*\(\s*\)/.test(codeOnly), false, 'Must never call zero-arg getValue() in code');

    // NUS UUIDs & all BLE binary frames
    assert.ok(code.includes('6e400001-b5a3-f393-e0a9-e50e24dcca9e'));
    assert.ok(code.includes('6e400002-b5a3-f393-e0a9-e50e24dcca9e'));
    assert.ok(code.includes('6e400003-b5a3-f393-e0a9-e50e24dcca9e'));
    for (const tag of ['OSBQ', 'OSBG', 'OSBT', 'OSBE', 'OSBS', 'OSBX']) {
      assert.ok(code.includes(`"${tag}"`), `Missing BLE command tag ${tag}`);
    }
    assert.ok(code.includes("frame[3] = 'M'"), 'Missing OSBM MTU report frame');
    assert.ok(code.includes("report[3] = 'R'"), 'Missing OSBR TX burst report frame');
    assert.ok(code.includes("buf[3] = 'N'"), 'Missing OSBN RX notify stream frame');

    // Never call notify() directly inside RX write handler or onWrite() callbacks (Bluedroid deadlock guard)
    const stripComments = (s: string) =>
      s
        .split('\n')
        .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
        .join('\n');

    const handlerStart = code.indexOf('static void handleNusRxWrite(const uint8_t* data, size_t len)');
    const handlerEnd = code.indexOf('#if !OS_BLE_V4', handlerStart);
    assert.ok(handlerStart > 0 && handlerEnd > handlerStart);
    assert.equal(
      /notify\s*\(/.test(stripComments(code.slice(handlerStart, handlerEnd))),
      false,
      'Must not call notify() inside handleNusRxWrite()',
    );

    const onWriteStart = code.indexOf('void onWrite(BLECharacteristic* pCharacteristic)');
    const onWriteEnd = code.indexOf('static RfGattServerCallbacks', onWriteStart);
    assert.ok(onWriteStart > 0 && onWriteEnd > onWriteStart);
    assert.equal(
      /notify\s*\(/.test(stripComments(code.slice(onWriteStart, onWriteEnd))),
      false,
      'Must not call notify() inside Core 2/3 onWrite()',
    );

    const v4OnWriteStart = code.indexOf('nusRxChar.onWrite(');
    const v4OnWriteEnd = code.indexOf('bleServerHandle.start()', v4OnWriteStart);
    assert.ok(v4OnWriteStart > 0 && v4OnWriteEnd > v4OnWriteStart);
    assert.equal(
      /notify\s*\(/.test(stripComments(code.slice(v4OnWriteStart, v4OnWriteEnd))),
      false,
      'Must not call notify() inside Core 4 onWrite()',
    );

    assert.ok(code.includes('drainBleTxQueue()'), 'loop() must drain bleTxQueue for notify()');

    // Wi-Fi OSB2 protocol, radio scan auto-pause/restore, and JSON telemetry
    assert.ok(code.includes('rf_bench_wifi'));
    assert.ok(code.includes('rf_bench_stop'));
    assert.ok(code.includes('rf_bench_status'));
    assert.ok(code.includes('rf_bench_sample'));
    assert.ok(code.includes('rf_bench_summary'));
    assert.ok(code.includes('"OSB2OK"'));
    assert.ok(code.includes('"OSB2"'));
    assert.ok(code.includes('wbSavedAutoEnabled = autoEnabled'));
    assert.ok(code.includes('autoEnabled = wbSavedAutoEnabled'));
    assert.ok(code.includes('blePauseScanPending'));

    // Zero Arduino String variable declarations in non-comment code lines
    for (const line of nonCommentLines) {
      assert.equal(/\bString\s+[A-Za-z_]/.test(line), false, `Found String declaration: ${line}`);
    }
  });

  it('scopes Permissions-Policy bluetooth=(self) in both Cloudflare _headers and Bridge HTTP headers', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { BRIDGE_SECURITY_HEADERS } = await import('../bridge/httpServer.ts');
    const headersFile = fs.readFileSync(
      path.join(process.cwd(), 'public', '_headers'),
      'utf8',
    );
    assert.match(headersFile, /Permissions-Policy:.*serial=\(self\).*bluetooth=\(self\)/);
    assert.match(
      BRIDGE_SECURITY_HEADERS['Permissions-Policy'],
      /serial=\(self\).*bluetooth=\(self\)/,
    );
  });
});
