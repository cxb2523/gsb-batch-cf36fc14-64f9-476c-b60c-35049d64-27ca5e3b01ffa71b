/**
 * Pure Wireless & RF Benchmark domain module (v3.5.0 Slice 2).
 *
 * Strictly zero React/DOM/Node-Buffer imports so both browser bundles and
 * Node's native `--test` runner execute identically without shims.
 */

import { escapeRfCsvCell, sanitizeRfString } from './rf.ts';

export const RF_BENCH_MAX_LINE_LEN = 8192;
export const RF_BENCH_MAX_SAMPLES = 120;
export const RF_BENCH_MAX_SCATTER_HISTORY = 240;
export const RF_BENCH_MAX_RTT_SAMPLES = 256;

export const RF_BENCH_DEFAULT_TCP_PORT = 8766;
export const RF_BENCH_DEFAULT_UDP_PORT = 8767;
export const RF_BENCH_MIN_DURATION_MS = 1000;
export const RF_BENCH_MAX_DURATION_MS = 30_000;
export const RF_BENCH_MIN_TCP_CHUNK_BYTES = 256;
export const RF_BENCH_MAX_TCP_CHUNK_BYTES = 16_384;
export const RF_BENCH_MIN_UDP_CHUNK_BYTES = 12;
export const RF_BENCH_MAX_UDP_CHUNK_BYTES = 1472;
export const RF_BENCH_MIN_PPS = 1;
export const RF_BENCH_MAX_PPS = 4000;

export const RF_BENCH_MIN_PEARSON_N = 20;
export const RF_BENCH_MIN_PEARSON_RSSI_STD_DB = 3.0;

export const BLE_NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const BLE_NUS_RX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const BLE_NUS_TX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export const BLE_DEFAULT_ATT_MTU = 23;
export const BLE_DEFAULT_MAX_PAYLOAD = 20;
export const BLE_MIN_GATT_PAYLOAD = 12;
export const BLE_MAX_GATT_PAYLOAD = 244;
export const BLE_MAX_ATT_MTU = 517;

export type RfBenchTag =
  | 'rf_bench_status'
  | 'rf_bench_sample'
  | 'rf_bench_summary';

export const RF_BENCH_TAGS: ReadonlySet<string> = new Set<RfBenchTag>([
  'rf_bench_status',
  'rf_bench_sample',
  'rf_bench_summary',
]);

export type RfBenchProto = 'tcp_tx' | 'tcp_rx' | 'udp_echo';
export type RfBenchRunState = 'idle' | 'connecting' | 'running' | 'done' | 'error';
export type BleBenchMode = 'echo' | 'tx_burst' | 'rx_stream';
export type BleConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export type RfBenchEvent =
  | {
      type: 'rf_bench_status';
      state: RfBenchRunState;
      proto: RfBenchProto;
      host: string;
      port: number;
      wifiIp: string;
      rssi: number | null;
      coex: boolean;
      err: string;
      tMs?: number;
    }
  | {
      type: 'rf_bench_sample';
      proto: RfBenchProto;
      seq: number;
      mbps: number;
      rssi: number | null;
      rttMs: number | null;
      rttMinMs: number | null;
      rttP95Ms: number | null;
      jitterMs: number | null;
      lossPct: number;
      bytes: number;
      coex: boolean;
      tMs?: number;
    }
  | {
      type: 'rf_bench_summary';
      proto: RfBenchProto;
      durationMs: number;
      avgMbps: number;
      peakMbps: number;
      avgRssi: number | null;
      rttMinMs: number | null;
      rttAvgMs: number | null;
      rttP95Ms: number | null;
      jitterMs: number | null;
      lossPct: number;
      totalBytes: number;
      coex: boolean;
      tMs?: number;
    };

export interface WifiBenchSampleRecord {
  seq: number;
  proto: RfBenchProto;
  mbps: number;
  rssi: number | null;
  rttMs: number | null;
  rttMinMs: number | null;
  rttP95Ms: number | null;
  jitterMs: number | null;
  lossPct: number;
  bytes: number;
  coex: boolean;
  deviceTimeMs?: number;
  timestampMs: number;
}

export interface WifiScatterPoint {
  rssi: number;
  mbps: number;
  coex: boolean;
  proto: RfBenchProto;
  timestampMs: number;
}

export interface WifiBenchSummary {
  proto: RfBenchProto;
  durationMs: number;
  avgMbps: number;
  peakMbps: number;
  avgRssi: number | null;
  rttMinMs: number | null;
  rttAvgMs: number | null;
  rttP95Ms: number | null;
  jitterMs: number | null;
  lossPct: number;
  totalBytes: number;
  coex: boolean;
  deviceTimeMs?: number;
  completedAtMs: number;
}

export interface BleBenchSampleRecord {
  seq: number;
  mode: BleBenchMode;
  kbps: number;
  rttMs: number | null;
  rttMinMs: number | null;
  rttP95Ms: number | null;
  jitterMs: number | null;
  lossPct: number;
  bytes: number;
  chunkBytes: number;
  mtu: number;
  timestampMs: number;
}

export interface BleBenchSummary {
  mode: BleBenchMode;
  durationMs: number;
  avgKbps: number;
  peakKbps: number;
  rttMinMs: number | null;
  rttAvgMs: number | null;
  rttP95Ms: number | null;
  rttMaxMs: number | null;
  jitterMs: number | null;
  lossPct: number;
  rxPkts: number;
  lostPkts: number;
  totalBytes: number;
  chunkBytes: number;
  mtu: number;
  completedAtMs: number;
}

export interface BridgeRfBenchMeta {
  enabled: boolean;
  host: string;
  tcpPort: number;
  udpPort: number;
  lanHosts: string[];
}

export interface RfBenchDataState {
  wifi: {
    state: RfBenchRunState;
    proto: RfBenchProto;
    host: string;
    port: number;
    wifiIp: string;
    lastRssi: number | null;
    coex: boolean;
    err: string;
    samples: WifiBenchSampleRecord[];
    scatterHistory: WifiScatterPoint[];
    summary: WifiBenchSummary | null;
    updatedAtMs: number;
  };
  ble: {
    connectionState: BleConnectionState;
    deviceName: string;
    deviceId: string;
    mtu: number;
    maxPayload: number;
    mtuConfirmed: boolean;
    mode: BleBenchMode;
    running: boolean;
    err: string;
    samples: BleBenchSampleRecord[];
    summary: BleBenchSummary | null;
    updatedAtMs: number;
  };
  bridgeInfo: BridgeRfBenchMeta | null;
}

export type BleBenchDecodedFrame =
  | { kind: 'mtu'; mtu: number; maxPayload: number }
  | { kind: 'echo'; seq: number; tUs: number; byteLength: number }
  | { kind: 'tx_report'; rxPkts: number; rxBytes: number; lostPkts: number; durationMs: number }
  | { kind: 'rx_notify'; seq: number; tUs: number; byteLength: number }
  | { kind: 'rx_stop' };

export type RssiCorrelationReason =
  | 'ok'
  | 'insufficient_samples'
  | 'low_rssi_variance'
  | 'zero_throughput_variance';

export interface RssiCorrelationResult {
  r: number | null;
  n: number;
  rssiStdDb: number;
  mbpsStd: number;
  reason: RssiCorrelationReason;
}

export interface RfBenchWifiCommandOptions {
  proto: RfBenchProto;
  host: string;
  port?: number;
  durationMs?: number;
  chunkBytes?: number;
  pps?: number;
  coex?: boolean;
}

const RF_BENCH_HOST_REGEX = /^[a-zA-Z0-9.-]{1,63}$/;

function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

function asFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return null;
}

function asNonNegNumber(val: unknown, fallback = 0): number {
  const n = asFiniteNumber(val);
  if (n === null || n < 0) return fallback;
  return n;
}

function asOptionalNonNegNumber(val: unknown): number | null {
  const n = asFiniteNumber(val);
  if (n === null || n < 0) return null;
  return n;
}

function asOptionalRssi(val: unknown): number | null {
  const n = asFiniteNumber(val);
  if (n === null) return null;
  if (n === 0) return null; // firmware often uses 0 for unavailable RSSI
  return Math.round(clampNum(n, -120, 0));
}

function normalizeBenchProto(val: unknown): RfBenchProto {
  if (val === 'tcp_rx' || val === 'udp_echo') return val;
  return 'tcp_tx';
}

function normalizeRunState(val: unknown): RfBenchRunState {
  if (
    val === 'idle' ||
    val === 'connecting' ||
    val === 'running' ||
    val === 'done' ||
    val === 'error'
  ) {
    return val;
  }
  return 'idle';
}

/**
 * Strictly validates target hostnames / IPv4 literals for Wi-Fi benchmark commands.
 * Rejects whitespace, control chars, shell metacharacters, leading '-', and '..'.
 */
export function sanitizeRfBenchHost(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 63) return null;
  if (trimmed.startsWith('-') || trimmed.startsWith('.') || trimmed.endsWith('.')) return null;
  if (trimmed.includes('..')) return null;
  if (!RF_BENCH_HOST_REGEX.test(trimmed)) return null;
  return trimmed;
}

export function buildRfBenchWifiCommand(opts: RfBenchWifiCommandOptions): string | null {
  const host = sanitizeRfBenchHost(opts.host);
  if (!host) return null;

  const proto = normalizeBenchProto(opts.proto);
  const defaultPort = proto === 'udp_echo' ? RF_BENCH_DEFAULT_UDP_PORT : RF_BENCH_DEFAULT_TCP_PORT;
  const port = Math.round(clampNum(opts.port ?? defaultPort, 1, 65535));
  const durationMs = Math.round(
    clampNum(opts.durationMs ?? 10_000, RF_BENCH_MIN_DURATION_MS, RF_BENCH_MAX_DURATION_MS),
  );
  const minChunk = proto === 'udp_echo' ? RF_BENCH_MIN_UDP_CHUNK_BYTES : RF_BENCH_MIN_TCP_CHUNK_BYTES;
  const maxChunk = proto === 'udp_echo' ? RF_BENCH_MAX_UDP_CHUNK_BYTES : RF_BENCH_MAX_TCP_CHUNK_BYTES;
  const defaultChunk = proto === 'udp_echo' ? 256 : 1460;
  const chunkBytes = Math.round(clampNum(opts.chunkBytes ?? defaultChunk, minChunk, maxChunk));
  const pps = Math.round(clampNum(opts.pps ?? 50, RF_BENCH_MIN_PPS, RF_BENCH_MAX_PPS));
  const coex = Boolean(opts.coex);

  return JSON.stringify({
    cmd: 'rf_bench_wifi',
    proto,
    host,
    port,
    duration_ms: durationMs,
    chunk_bytes: chunkBytes,
    pps,
    coex,
  });
}

export function buildRfBenchStopCommand(): string {
  return '{"cmd":"rf_bench_stop"}';
}

export function parseRfBenchEvent(rawLine: string): RfBenchEvent | null {
  if (!rawLine || rawLine.length > RF_BENCH_MAX_LINE_LEN) return null;
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const tag = obj.rf;
  if (typeof tag !== 'string' || !RF_BENCH_TAGS.has(tag)) return null;

  const tMsRaw = asFiniteNumber(obj.t_ms);
  const tMs = tMsRaw !== null && tMsRaw >= 0 ? Math.round(tMsRaw) : undefined;

  if (tag === 'rf_bench_status') {
    return {
      type: 'rf_bench_status',
      state: normalizeRunState(obj.state),
      proto: normalizeBenchProto(obj.proto),
      host: sanitizeRfString(obj.host, 63),
      port: Math.round(clampNum(asFiniteNumber(obj.port) ?? RF_BENCH_DEFAULT_TCP_PORT, 1, 65535)),
      wifiIp: sanitizeRfString(obj.wifi_ip, 45),
      rssi: asOptionalRssi(obj.rssi),
      coex: Boolean(obj.coex),
      err: sanitizeRfString(obj.err, 160),
      ...(tMs !== undefined ? { tMs } : {}),
    };
  }

  if (tag === 'rf_bench_sample') {
    return {
      type: 'rf_bench_sample',
      proto: normalizeBenchProto(obj.proto),
      seq: Math.round(asNonNegNumber(obj.seq, 0)),
      mbps: asNonNegNumber(obj.mbps, 0),
      rssi: asOptionalRssi(obj.rssi),
      rttMs: asOptionalNonNegNumber(obj.rtt_ms),
      rttMinMs: asOptionalNonNegNumber(obj.rtt_min_ms),
      rttP95Ms: asOptionalNonNegNumber(obj.rtt_p95_ms),
      jitterMs: asOptionalNonNegNumber(obj.jitter_ms),
      lossPct: clampNum(asFiniteNumber(obj.loss_pct) ?? 0, 0, 100),
      bytes: Math.round(asNonNegNumber(obj.bytes, 0)),
      coex: Boolean(obj.coex),
      ...(tMs !== undefined ? { tMs } : {}),
    };
  }

  if (tag === 'rf_bench_summary') {
    return {
      type: 'rf_bench_summary',
      proto: normalizeBenchProto(obj.proto),
      durationMs: Math.round(asNonNegNumber(obj.duration_ms, 0)),
      avgMbps: asNonNegNumber(obj.avg_mbps, 0),
      peakMbps: asNonNegNumber(obj.peak_mbps, 0),
      avgRssi: asOptionalRssi(obj.avg_rssi),
      rttMinMs: asOptionalNonNegNumber(obj.rtt_min_ms),
      rttAvgMs: asOptionalNonNegNumber(obj.rtt_avg_ms),
      rttP95Ms: asOptionalNonNegNumber(obj.rtt_p95_ms),
      jitterMs: asOptionalNonNegNumber(obj.jitter_ms),
      lossPct: clampNum(asFiniteNumber(obj.loss_pct) ?? 0, 0, 100),
      totalBytes: Math.round(asNonNegNumber(obj.total_bytes, 0)),
      coex: Boolean(obj.coex),
      ...(tMs !== undefined ? { tMs } : {}),
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// BLE NUS GATT MTU clamping & compact binary framing (OSB* Little-Endian)
// ---------------------------------------------------------------------------

export function mtuToMaxPayload(attMtu: number): number {
  if (!Number.isFinite(attMtu) || attMtu < BLE_DEFAULT_ATT_MTU) {
    return BLE_DEFAULT_MAX_PAYLOAD;
  }
  const effectiveMtu = Math.min(BLE_MAX_ATT_MTU, Math.floor(attMtu));
  return Math.max(BLE_DEFAULT_MAX_PAYLOAD, Math.min(BLE_MAX_GATT_PAYLOAD, effectiveMtu - 3));
}

export function clampChunkToNegotiatedMtu(
  requestedBytes: number,
  negotiatedMaxPayload: number,
  minBytes = BLE_MIN_GATT_PAYLOAD,
): number {
  const safeMin = Math.max(4, Math.floor(minBytes));
  const safeCap =
    Number.isFinite(negotiatedMaxPayload) && negotiatedMaxPayload >= safeMin
      ? Math.min(BLE_MAX_GATT_PAYLOAD, Math.floor(negotiatedMaxPayload))
      : Math.max(safeMin, BLE_DEFAULT_MAX_PAYLOAD);
  if (!Number.isFinite(requestedBytes)) return Math.min(BLE_DEFAULT_MAX_PAYLOAD, safeCap);
  return Math.max(safeMin, Math.min(safeCap, Math.floor(requestedBytes)));
}

function writeAscii4(out: Uint8Array, tag: string): void {
  out[0] = tag.charCodeAt(0) & 0xff;
  out[1] = tag.charCodeAt(1) & 0xff;
  out[2] = tag.charCodeAt(2) & 0xff;
  out[3] = tag.charCodeAt(3) & 0xff;
}

function readAscii4(bytes: Uint8Array): string {
  return String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
}

function fillPattern(out: Uint8Array, startIndex: number): void {
  for (let i = startIndex; i < out.length; i++) {
    out[i] = (0x55 ^ i) & 0xff;
  }
}

export function encodeBleMtuQuery(): Uint8Array {
  const buf = new Uint8Array(4);
  writeAscii4(buf, 'OSBQ');
  return buf;
}

export function encodeBleMtuReport(mtu: number, maxPayload?: number): Uint8Array {
  const clampedMtu = Math.round(clampNum(mtu, BLE_DEFAULT_ATT_MTU, BLE_MAX_ATT_MTU));
  const derivedMax = mtuToMaxPayload(clampedMtu);
  const finalMaxPayload =
    maxPayload !== undefined && Number.isFinite(maxPayload)
      ? Math.round(clampNum(maxPayload, BLE_DEFAULT_MAX_PAYLOAD, derivedMax))
      : derivedMax;
  const buf = new Uint8Array(8);
  writeAscii4(buf, 'OSBM');
  const view = new DataView(buf.buffer);
  view.setUint16(4, clampedMtu, true);
  view.setUint16(6, finalMaxPayload, true);
  return buf;
}

export function encodeBleEchoFrame(
  seq: number,
  tUs: number,
  payloadLen: number,
  maxPayload = BLE_DEFAULT_MAX_PAYLOAD,
): Uint8Array {
  const len = clampChunkToNegotiatedMtu(payloadLen, maxPayload, 12);
  const buf = new Uint8Array(len);
  writeAscii4(buf, 'OSBG');
  const view = new DataView(buf.buffer);
  view.setUint32(4, seq >>> 0, true);
  view.setUint32(8, tUs >>> 0, true);
  fillPattern(buf, 12);
  return buf;
}

export function encodeBleTxFrame(
  seq: number,
  payloadLen: number,
  maxPayload = BLE_DEFAULT_MAX_PAYLOAD,
): Uint8Array {
  const len = clampChunkToNegotiatedMtu(payloadLen, maxPayload, 8);
  const buf = new Uint8Array(len);
  writeAscii4(buf, 'OSBT');
  const view = new DataView(buf.buffer);
  view.setUint32(4, seq >>> 0, true);
  fillPattern(buf, 8);
  return buf;
}

export function encodeBleTxEndFrame(totalSent: number): Uint8Array {
  const buf = new Uint8Array(8);
  writeAscii4(buf, 'OSBE');
  const view = new DataView(buf.buffer);
  view.setUint32(4, Math.max(0, Math.floor(totalSent)) >>> 0, true);
  return buf;
}

export function encodeBleTxReportFrame(
  rxPkts: number,
  rxBytes: number,
  lostPkts: number,
  durationMs: number,
): Uint8Array {
  const buf = new Uint8Array(20);
  writeAscii4(buf, 'OSBR');
  const view = new DataView(buf.buffer);
  view.setUint32(4, Math.max(0, Math.floor(rxPkts)) >>> 0, true);
  view.setUint32(8, Math.max(0, Math.floor(rxBytes)) >>> 0, true);
  view.setUint32(12, Math.max(0, Math.floor(lostPkts)) >>> 0, true);
  view.setUint32(16, Math.max(0, Math.floor(durationMs)) >>> 0, true);
  return buf;
}

export function encodeBleRxStartFrame(
  payloadLen: number,
  durationMs: number,
  paceMs: number,
  maxPayload = BLE_DEFAULT_MAX_PAYLOAD,
): Uint8Array {
  const clampedLen = clampChunkToNegotiatedMtu(payloadLen, maxPayload, 12);
  const clampedDuration = Math.round(clampNum(durationMs, 500, RF_BENCH_MAX_DURATION_MS));
  const clampedPace = Math.round(clampNum(paceMs, 0, 1000));
  const buf = new Uint8Array(10);
  writeAscii4(buf, 'OSBS');
  const view = new DataView(buf.buffer);
  view.setUint16(4, clampedLen, true);
  view.setUint16(6, clampedDuration, true);
  view.setUint16(8, clampedPace, true);
  return buf;
}

export function encodeBleRxNotifyFrame(
  seq: number,
  tUs: number,
  payloadLen: number,
  maxPayload = BLE_DEFAULT_MAX_PAYLOAD,
): Uint8Array {
  const len = clampChunkToNegotiatedMtu(payloadLen, maxPayload, 12);
  const buf = new Uint8Array(len);
  writeAscii4(buf, 'OSBN');
  const view = new DataView(buf.buffer);
  view.setUint32(4, seq >>> 0, true);
  view.setUint32(8, tUs >>> 0, true);
  fillPattern(buf, 12);
  return buf;
}

export function encodeBleRxStopFrame(): Uint8Array {
  const buf = new Uint8Array(4);
  writeAscii4(buf, 'OSBX');
  return buf;
}

export function decodeBleBenchFrame(
  input: Uint8Array | ArrayBuffer | DataView,
): BleBenchDecodedFrame | null {
  let bytes: Uint8Array;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof DataView) {
    bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    return null;
  }

  if (bytes.byteLength < 4) return null;
  const magic = readAscii4(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (magic === 'OSBM') {
    if (bytes.byteLength < 8) return null;
    const rawMtu = view.getUint16(4, true);
    const rawMax = view.getUint16(6, true);
    const mtu = Math.round(clampNum(rawMtu, BLE_DEFAULT_ATT_MTU, BLE_MAX_ATT_MTU));
    const derivedMax = mtuToMaxPayload(mtu);
    const maxPayload = Math.round(clampNum(rawMax, BLE_DEFAULT_MAX_PAYLOAD, derivedMax));
    return { kind: 'mtu', mtu, maxPayload };
  }

  if (magic === 'OSBG') {
    if (bytes.byteLength < 12) return null;
    return {
      kind: 'echo',
      seq: view.getUint32(4, true),
      tUs: view.getUint32(8, true),
      byteLength: bytes.byteLength,
    };
  }

  if (magic === 'OSBR') {
    if (bytes.byteLength < 20) return null;
    return {
      kind: 'tx_report',
      rxPkts: view.getUint32(4, true),
      rxBytes: view.getUint32(8, true),
      lostPkts: view.getUint32(12, true),
      durationMs: view.getUint32(16, true),
    };
  }

  if (magic === 'OSBN') {
    if (bytes.byteLength < 12) return null;
    return {
      kind: 'rx_notify',
      seq: view.getUint32(4, true),
      tUs: view.getUint32(8, true),
      byteLength: bytes.byteLength,
    };
  }

  if (magic === 'OSBX') {
    return { kind: 'rx_stop' };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Statistical & Numerical Helpers
// ---------------------------------------------------------------------------

/**
 * Computes linear-interpolated percentile p in [0, 1] over finite values.
 * Complexity: O(K log K) with K <= 256.
 */
export function computePercentile(values: readonly number[], p: number): number | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  finite.sort((a, b) => a - b);
  const clampedP = clampNum(p, 0, 1);
  if (finite.length === 1) return finite[0];
  const idx = (finite.length - 1) * clampedP;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return finite[lo];
  const frac = idx - lo;
  return finite[lo] + (finite[hi] - finite[lo]) * frac;
}

/**
 * RFC 3550 §6.4.1 / A.8 EWMA jitter update: J += (|D| - J) / 16.
 * Complexity: O(1) time, O(1) space.
 */
export function updateRfc3550Jitter(
  prevJitterMs: number,
  prevTransitMs: number | null,
  currentRttMs: number,
): { jitterMs: number; transitMs: number } {
  const safePrevJ = Number.isFinite(prevJitterMs) && prevJitterMs >= 0 ? prevJitterMs : 0;
  const safeRtt = Number.isFinite(currentRttMs) && currentRttMs >= 0 ? currentRttMs : 0;
  if (prevTransitMs === null || !Number.isFinite(prevTransitMs)) {
    return { jitterMs: safePrevJ, transitMs: safeRtt };
  }
  const delta = Math.abs(safeRtt - prevTransitMs);
  const nextJitter = safePrevJ + (delta - safePrevJ) / 16;
  return { jitterMs: Math.max(0, nextJitter), transitMs: safeRtt };
}

/**
 * Guarded Pearson correlation between RSSI (dBm) and Throughput (Mbps).
 * Returns numeric r ONLY when N >= 20, stdDev(RSSI) >= 3.0 dB, and stdDev(Mbps) > 0.
 * Complexity: O(N) time, O(1) extra space.
 */
export function computeRssiThroughputCorrelation(
  points: readonly { rssi: number | null; mbps: number }[],
): RssiCorrelationResult {
  const valid: { rssi: number; mbps: number }[] = [];
  for (const pt of points) {
    if (
      pt.rssi !== null &&
      Number.isFinite(pt.rssi) &&
      pt.rssi >= -120 &&
      pt.rssi <= 0 &&
      Number.isFinite(pt.mbps) &&
      pt.mbps >= 0
    ) {
      valid.push({ rssi: pt.rssi, mbps: pt.mbps });
    }
  }

  const n = valid.length;
  if (n === 0) {
    return { r: null, n: 0, rssiStdDb: 0, mbpsStd: 0, reason: 'insufficient_samples' };
  }

  let sumX = 0;
  let sumY = 0;
  for (const pt of valid) {
    sumX += pt.rssi;
    sumY += pt.mbps;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let varX = 0;
  let varY = 0;
  let cov = 0;
  for (const pt of valid) {
    const dx = pt.rssi - meanX;
    const dy = pt.mbps - meanY;
    varX += dx * dx;
    varY += dy * dy;
    cov += dx * dy;
  }

  const rssiStdDb = Math.sqrt(varX / n);
  const mbpsStd = Math.sqrt(varY / n);

  if (n < RF_BENCH_MIN_PEARSON_N) {
    return { r: null, n, rssiStdDb, mbpsStd, reason: 'insufficient_samples' };
  }
  if (rssiStdDb < RF_BENCH_MIN_PEARSON_RSSI_STD_DB) {
    return { r: null, n, rssiStdDb, mbpsStd, reason: 'low_rssi_variance' };
  }
  if (mbpsStd <= 1e-9) {
    return { r: null, n, rssiStdDb, mbpsStd, reason: 'zero_throughput_variance' };
  }

  const denom = Math.sqrt(varX * varY);
  if (denom <= 1e-12) {
    return { r: null, n, rssiStdDb, mbpsStd, reason: 'zero_throughput_variance' };
  }

  const r = clampNum(cov / denom, -1, 1);
  return { r, n, rssiStdDb, mbpsStd, reason: 'ok' };
}

export function formatPearsonBadge(corr: RssiCorrelationResult): {
  text: string;
  tone: 'ok' | 'warn';
} {
  if (corr.reason === 'ok' && corr.r !== null) {
    const sign = corr.r >= 0 ? '+' : '';
    return {
      text: `Pearson r = ${sign}${corr.r.toFixed(2)} (N=${corr.n}, σ=${corr.rssiStdDb.toFixed(1)} dB)`,
      tone: 'ok',
    };
  }
  if (corr.reason === 'insufficient_samples') {
    return {
      text: `Pearson r: Need ≥ 20 samples (N=${corr.n})`,
      tone: 'warn',
    };
  }
  if (corr.reason === 'low_rssi_variance') {
    return {
      text: `Pearson r: Insufficient RSSI variance (σ=${corr.rssiStdDb.toFixed(1)} < 3.0 dB)`,
      tone: 'warn',
    };
  }
  return {
    text: `Pearson r: Zero throughput variance (N=${corr.n})`,
    tone: 'warn',
  };
}

// ---------------------------------------------------------------------------
// Bounded State Reducers
// ---------------------------------------------------------------------------

export function createInitialRfBenchState(): RfBenchDataState {
  return {
    wifi: {
      state: 'idle',
      proto: 'tcp_tx',
      host: '',
      port: RF_BENCH_DEFAULT_TCP_PORT,
      wifiIp: '',
      lastRssi: null,
      coex: false,
      err: '',
      samples: [],
      scatterHistory: [],
      summary: null,
      updatedAtMs: 0,
    },
    ble: {
      connectionState: 'disconnected',
      deviceName: '',
      deviceId: '',
      mtu: BLE_DEFAULT_ATT_MTU,
      maxPayload: BLE_DEFAULT_MAX_PAYLOAD,
      mtuConfirmed: false,
      mode: 'echo',
      running: false,
      err: '',
      samples: [],
      summary: null,
      updatedAtMs: 0,
    },
    bridgeInfo: null,
  };
}

export function applyRfBenchEvent(
  state: RfBenchDataState,
  event: RfBenchEvent,
  nowMs = Date.now(),
): RfBenchDataState {
  if (event.type === 'rf_bench_status') {
    const isFreshStart = event.state === 'connecting';
    return {
      ...state,
      wifi: {
        ...state.wifi,
        state: event.state,
        proto: event.proto,
        host: event.host || state.wifi.host,
        port: event.port || state.wifi.port,
        wifiIp: event.wifiIp || state.wifi.wifiIp,
        lastRssi: event.rssi !== null ? event.rssi : state.wifi.lastRssi,
        coex: event.coex,
        err: event.err,
        samples: isFreshStart ? [] : state.wifi.samples,
        summary: isFreshStart ? null : state.wifi.summary,
        updatedAtMs: nowMs,
      },
    };
  }

  if (event.type === 'rf_bench_sample') {
    const sample: WifiBenchSampleRecord = {
      seq: event.seq,
      proto: event.proto,
      mbps: event.mbps,
      rssi: event.rssi,
      rttMs: event.rttMs,
      rttMinMs: event.rttMinMs,
      rttP95Ms: event.rttP95Ms,
      jitterMs: event.jitterMs,
      lossPct: event.lossPct,
      bytes: event.bytes,
      coex: event.coex,
      ...(event.tMs !== undefined ? { deviceTimeMs: event.tMs } : {}),
      timestampMs: nowMs,
    };

    const nextSamples =
      state.wifi.samples.length >= RF_BENCH_MAX_SAMPLES
        ? [...state.wifi.samples.slice(-(RF_BENCH_MAX_SAMPLES - 1)), sample]
        : [...state.wifi.samples, sample];

    let nextScatter = state.wifi.scatterHistory;
    if (event.rssi !== null) {
      const point: WifiScatterPoint = {
        rssi: event.rssi,
        mbps: event.mbps,
        coex: event.coex,
        proto: event.proto,
        timestampMs: nowMs,
      };
      nextScatter =
        state.wifi.scatterHistory.length >= RF_BENCH_MAX_SCATTER_HISTORY
          ? [...state.wifi.scatterHistory.slice(-(RF_BENCH_MAX_SCATTER_HISTORY - 1)), point]
          : [...state.wifi.scatterHistory, point];
    }

    return {
      ...state,
      wifi: {
        ...state.wifi,
        state: 'running',
        proto: event.proto,
        lastRssi: event.rssi !== null ? event.rssi : state.wifi.lastRssi,
        coex: event.coex,
        err: '',
        samples: nextSamples,
        scatterHistory: nextScatter,
        updatedAtMs: nowMs,
      },
    };
  }

  if (event.type === 'rf_bench_summary') {
    const summary: WifiBenchSummary = {
      proto: event.proto,
      durationMs: event.durationMs,
      avgMbps: event.avgMbps,
      peakMbps: event.peakMbps,
      avgRssi: event.avgRssi,
      rttMinMs: event.rttMinMs,
      rttAvgMs: event.rttAvgMs,
      rttP95Ms: event.rttP95Ms,
      jitterMs: event.jitterMs,
      lossPct: event.lossPct,
      totalBytes: event.totalBytes,
      coex: event.coex,
      ...(event.tMs !== undefined ? { deviceTimeMs: event.tMs } : {}),
      completedAtMs: nowMs,
    };

    return {
      ...state,
      wifi: {
        ...state.wifi,
        state: 'done',
        proto: event.proto,
        lastRssi: event.avgRssi !== null ? event.avgRssi : state.wifi.lastRssi,
        coex: event.coex,
        summary,
        updatedAtMs: nowMs,
      },
    };
  }

  return state;
}

export function appendBleBenchSample(
  state: RfBenchDataState,
  sample: BleBenchSampleRecord,
  nowMs = Date.now(),
): RfBenchDataState {
  const nextSamples =
    state.ble.samples.length >= RF_BENCH_MAX_SAMPLES
      ? [...state.ble.samples.slice(-(RF_BENCH_MAX_SAMPLES - 1)), sample]
      : [...state.ble.samples, sample];
  return {
    ...state,
    ble: {
      ...state.ble,
      samples: nextSamples,
      updatedAtMs: nowMs,
    },
  };
}

// ---------------------------------------------------------------------------
// Formula-Safe CSV Exporters
// ---------------------------------------------------------------------------

export function exportWifiBenchToCsv(
  samples: readonly WifiBenchSampleRecord[],
  meta?: { host?: string },
): string {
  const header = [
    'Timestamp_ISO',
    'Seq',
    'Proto',
    'Host',
    'Coex',
    'Throughput_Mbps',
    'RSSI_dBm',
    'RTT_ms',
    'RTT_Min_ms',
    'RTT_P95_ms',
    'Jitter_ms',
    'Loss_Pct',
    'Bytes',
  ].join(',');

  const hostVal = meta?.host ?? '';
  const rows = samples.map((s) =>
    [
      escapeRfCsvCell(new Date(s.timestampMs).toISOString()),
      escapeRfCsvCell(s.seq),
      escapeRfCsvCell(s.proto),
      escapeRfCsvCell(hostVal),
      escapeRfCsvCell(s.coex),
      escapeRfCsvCell(Number(s.mbps.toFixed(3))),
      escapeRfCsvCell(s.rssi === null ? '' : s.rssi),
      escapeRfCsvCell(s.rttMs === null ? '' : Number(s.rttMs.toFixed(3))),
      escapeRfCsvCell(s.rttMinMs === null ? '' : Number(s.rttMinMs.toFixed(3))),
      escapeRfCsvCell(s.rttP95Ms === null ? '' : Number(s.rttP95Ms.toFixed(3))),
      escapeRfCsvCell(s.jitterMs === null ? '' : Number(s.jitterMs.toFixed(3))),
      escapeRfCsvCell(Number(s.lossPct.toFixed(2))),
      escapeRfCsvCell(s.bytes),
    ].join(','),
  );

  return [header, ...rows].join('\n');
}

export function exportBleBenchToCsv(
  samples: readonly BleBenchSampleRecord[],
  meta?: { deviceName?: string },
): string {
  const header = [
    'Timestamp_ISO',
    'Seq',
    'Mode',
    'Device',
    'ATT_MTU',
    'Chunk_Bytes',
    'Throughput_kBps',
    'RTT_ms',
    'RTT_Min_ms',
    'RTT_P95_ms',
    'Jitter_ms',
    'Loss_Pct',
    'Bytes',
  ].join(',');

  const deviceVal = meta?.deviceName ?? '';
  const rows = samples.map((s) =>
    [
      escapeRfCsvCell(new Date(s.timestampMs).toISOString()),
      escapeRfCsvCell(s.seq),
      escapeRfCsvCell(s.mode),
      escapeRfCsvCell(deviceVal),
      escapeRfCsvCell(s.mtu),
      escapeRfCsvCell(s.chunkBytes),
      escapeRfCsvCell(Number(s.kbps.toFixed(3))),
      escapeRfCsvCell(s.rttMs === null ? '' : Number(s.rttMs.toFixed(3))),
      escapeRfCsvCell(s.rttMinMs === null ? '' : Number(s.rttMinMs.toFixed(3))),
      escapeRfCsvCell(s.rttP95Ms === null ? '' : Number(s.rttP95Ms.toFixed(3))),
      escapeRfCsvCell(s.jitterMs === null ? '' : Number(s.jitterMs.toFixed(3))),
      escapeRfCsvCell(Number(s.lossPct.toFixed(2))),
      escapeRfCsvCell(s.bytes),
    ].join(','),
  );

  return [header, ...rows].join('\n');
}
