import { useCallback, useEffect, useRef } from 'react';
import {
  BLE_DEFAULT_ATT_MTU,
  BLE_DEFAULT_MAX_PAYLOAD,
  BLE_NUS_RX_CHAR_UUID,
  BLE_NUS_SERVICE_UUID,
  BLE_NUS_TX_CHAR_UUID,
  RF_BENCH_MAX_RTT_SAMPLES,
  clampChunkToNegotiatedMtu,
  computePercentile,
  decodeBleBenchFrame,
  encodeBleEchoFrame,
  encodeBleMtuQuery,
  encodeBleRxStartFrame,
  encodeBleRxStopFrame,
  encodeBleTxEndFrame,
  encodeBleTxFrame,
  updateRfc3550Jitter,
} from '../lib/rfBench';
import { useRfBenchStore } from '../store/rfBenchStore';

interface WebBluetoothCharacteristicLike extends EventTarget {
  value?: DataView | null;
  properties?: {
    write?: boolean;
    writeWithoutResponse?: boolean;
    notify?: boolean;
  };
  startNotifications(): Promise<WebBluetoothCharacteristicLike>;
  stopNotifications(): Promise<WebBluetoothCharacteristicLike>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValue?: (value: BufferSource) => Promise<void>;
}

interface WebBluetoothServiceLike {
  getCharacteristic(uuid: string): Promise<WebBluetoothCharacteristicLike>;
}

interface WebBluetoothGattServerLike {
  connected: boolean;
  connect(): Promise<WebBluetoothGattServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<WebBluetoothServiceLike>;
}

interface WebBluetoothDeviceLike extends EventTarget {
  id: string;
  name?: string;
  gatt?: WebBluetoothGattServerLike;
}

interface WebBluetoothApiLike {
  requestDevice(options: {
    filters: Array<{ services?: string[]; namePrefix?: string }>;
    optionalServices?: string[];
  }): Promise<WebBluetoothDeviceLike>;
}

function getWebBluetoothApi(): WebBluetoothApiLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { bluetooth?: WebBluetoothApiLike };
  if (!nav.bluetooth || typeof nav.bluetooth.requestDevice !== 'function') {
    return null;
  }
  return nav.bluetooth;
}

async function writeCharacteristic(
  char: WebBluetoothCharacteristicLike,
  payload: Uint8Array,
  preferWithoutResponse: boolean,
): Promise<void> {
  const buf = payload.buffer.slice(
    payload.byteOffset,
    payload.byteOffset + payload.byteLength,
  ) as ArrayBuffer;

  if (
    preferWithoutResponse &&
    typeof char.writeValueWithoutResponse === 'function' &&
    char.properties?.writeWithoutResponse !== false
  ) {
    await char.writeValueWithoutResponse(buf);
    return;
  }
  if (typeof char.writeValueWithResponse === 'function') {
    await char.writeValueWithResponse(buf);
    return;
  }
  if (typeof char.writeValue === 'function') {
    await char.writeValue(buf);
    return;
  }
  throw new Error('GATT characteristic does not support writes');
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface BleEchoBenchOptions {
  count: number;
  payloadBytes: number;
  intervalMs: number;
}

export interface BleTxBurstOptions {
  durationMs: number;
  payloadBytes: number;
  paceMs: number;
}

export interface BleRxStreamOptions {
  durationMs: number;
  payloadBytes: number;
  paceMs: number;
}

export function useWebBluetooth() {
  const isSupported = getWebBluetoothApi() !== null;

  const deviceRef = useRef<WebBluetoothDeviceLike | null>(null);
  const rxCharRef = useRef<WebBluetoothCharacteristicLike | null>(null);
  const txCharRef = useRef<WebBluetoothCharacteristicLike | null>(null);
  const abortRef = useRef<boolean>(false);

  const mtuRef = useRef<number>(BLE_DEFAULT_ATT_MTU);
  const maxPayloadRef = useRef<number>(BLE_DEFAULT_MAX_PAYLOAD);

  const echoResolverRef = useRef<Map<number, (rxAtMs: number) => void>>(new Map());
  const txReportResolverRef = useRef<
    ((report: { rxPkts: number; rxBytes: number; lostPkts: number; durationMs: number }) => void) | null
  >(null);
  const rxStreamStateRef = useRef<{
    active: boolean;
    rxPkts: number;
    lostPkts: number;
    lastSeq: number | null;
    totalBytes: number;
    windowBytes: number;
    windowStartMs: number;
    startedAtMs: number;
    chunkBytes: number;
    doneResolve: (() => void) | null;
  }>({
    active: false,
    rxPkts: 0,
    lostPkts: 0,
    lastSeq: null,
    totalBytes: 0,
    windowBytes: 0,
    windowStartMs: 0,
    startedAtMs: 0,
    chunkBytes: BLE_DEFAULT_MAX_PAYLOAD,
    doneResolve: null,
  });

  const handleNotification = useCallback((event: Event) => {
    const target = event.target as WebBluetoothCharacteristicLike | null;
    const val = target?.value;
    if (!val) return;
    const frame = decodeBleBenchFrame(val);
    if (!frame) return;

    if (frame.kind === 'mtu') {
      mtuRef.current = frame.mtu;
      maxPayloadRef.current = frame.maxPayload;
      useRfBenchStore.getState().setBleMtu(frame.mtu, frame.maxPayload);
      return;
    }

    if (frame.kind === 'echo') {
      const resolver = echoResolverRef.current.get(frame.seq);
      if (resolver) {
        echoResolverRef.current.delete(frame.seq);
        resolver(performance.now());
      }
      return;
    }

    if (frame.kind === 'tx_report') {
      const resolver = txReportResolverRef.current;
      if (resolver) {
        txReportResolverRef.current = null;
        resolver({
          rxPkts: frame.rxPkts,
          rxBytes: frame.rxBytes,
          lostPkts: frame.lostPkts,
          durationMs: frame.durationMs,
        });
      }
      return;
    }

    if (frame.kind === 'rx_notify') {
      const st = rxStreamStateRef.current;
      if (!st.active) return;
      if (st.lastSeq !== null && frame.seq > st.lastSeq + 1) {
        st.lostPkts += frame.seq - st.lastSeq - 1;
      }
      st.lastSeq = frame.seq;
      st.rxPkts += 1;
      st.totalBytes += frame.byteLength;
      st.windowBytes += frame.byteLength;
      st.chunkBytes = frame.byteLength;
      return;
    }

    if (frame.kind === 'rx_stop') {
      const st = rxStreamStateRef.current;
      if (st.doneResolve) {
        const resolve = st.doneResolve;
        st.doneResolve = null;
        resolve();
      }
    }
  }, []);

  const handleDisconnected = useCallback(() => {
    abortRef.current = true;
    echoResolverRef.current.clear();
    txReportResolverRef.current = null;
    rxStreamStateRef.current.active = false;
    rxStreamStateRef.current.doneResolve?.();
    rxStreamStateRef.current.doneResolve = null;
    rxCharRef.current = null;
    txCharRef.current = null;
    mtuRef.current = BLE_DEFAULT_ATT_MTU;
    maxPayloadRef.current = BLE_DEFAULT_MAX_PAYLOAD;
    useRfBenchStore.getState().setBleConnection({
      connectionState: 'disconnected',
      err: '',
    });
  }, []);

  const disconnect = useCallback(() => {
    abortRef.current = true;
    const tx = txCharRef.current;
    if (tx) {
      tx.removeEventListener('characteristicvaluechanged', handleNotification);
      tx.stopNotifications().catch(() => {});
    }
    const dev = deviceRef.current;
    if (dev) {
      dev.removeEventListener('gattserverdisconnected', handleDisconnected);
      if (dev.gatt?.connected) {
        try {
          dev.gatt.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    }
    deviceRef.current = null;
    handleDisconnected();
  }, [handleDisconnected, handleNotification]);

  const connect = useCallback(async () => {
    const bt = getWebBluetoothApi();
    if (!bt) {
      useRfBenchStore.getState().setBleConnection({
        connectionState: 'error',
        err: 'Web Bluetooth is unavailable. Use Chrome or Edge over HTTPS (or localhost).',
      });
      return;
    }

    disconnect();
    useRfBenchStore.getState().setBleConnection({
      connectionState: 'connecting',
      err: '',
    });

    try {
      const device = await bt.requestDevice({
        filters: [{ services: [BLE_NUS_SERVICE_UUID] }],
        optionalServices: [BLE_NUS_SERVICE_UUID],
      });
      deviceRef.current = device;
      device.addEventListener('gattserverdisconnected', handleDisconnected);

      if (!device.gatt) {
        throw new Error('Selected BLE device has no GATT server');
      }
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(BLE_NUS_SERVICE_UUID);
      const rxChar = await service.getCharacteristic(BLE_NUS_RX_CHAR_UUID);
      const txChar = await service.getCharacteristic(BLE_NUS_TX_CHAR_UUID);

      rxCharRef.current = rxChar;
      txCharRef.current = txChar;
      mtuRef.current = BLE_DEFAULT_ATT_MTU;
      maxPayloadRef.current = BLE_DEFAULT_MAX_PAYLOAD;

      txChar.addEventListener('characteristicvaluechanged', handleNotification);
      await txChar.startNotifications();

      useRfBenchStore.getState().setBleConnection({
        connectionState: 'connected',
        deviceName: device.name || 'ESP32-S3 NUS',
        deviceId: device.id,
        err: '',
      });

      // Query ESP32 negotiated ATT MTU (OSBQ -> OSBM); keep safe 20 B default until OSBM arrives
      try {
        await writeCharacteristic(rxChar, encodeBleMtuQuery(), true);
      } catch {
        // Non-fatal: device keeps safe 20 B payload cap
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // User cancelling the Web Bluetooth picker should cleanly return to disconnected
      if (msg.toLowerCase().includes('cancel')) {
        useRfBenchStore.getState().setBleConnection({
          connectionState: 'disconnected',
          err: '',
        });
        return;
      }
      useRfBenchStore.getState().setBleConnection({
        connectionState: 'error',
        err: msg,
      });
    }
  }, [disconnect, handleDisconnected, handleNotification]);

  const stopBench = useCallback(async () => {
    abortRef.current = true;
    const rxChar = rxCharRef.current;
    if (rxChar && deviceRef.current?.gatt?.connected) {
      try {
        await writeCharacteristic(rxChar, encodeBleRxStopFrame(), true);
      } catch {
        // Ignore stop errors during teardown
      }
    }
    rxStreamStateRef.current.active = false;
    rxStreamStateRef.current.doneResolve?.();
    rxStreamStateRef.current.doneResolve = null;
    useRfBenchStore.getState().setBleRunState({ running: false });
  }, []);

  const runEcho = useCallback(async (opts: BleEchoBenchOptions) => {
    const rxChar = rxCharRef.current;
    if (!rxChar || !deviceRef.current?.gatt?.connected) return;

    abortRef.current = false;
    const store = useRfBenchStore.getState();
    store.setBleRunState({ mode: 'echo', running: true, resetSamples: true });

    const count = Math.max(5, Math.min(200, Math.round(opts.count)));
    const intervalMs = Math.max(15, Math.min(500, Math.round(opts.intervalMs)));
    const chunkBytes = clampChunkToNegotiatedMtu(opts.payloadBytes, maxPayloadRef.current, 12);

    const rtts: number[] = [];
    let jitterMs = 0;
    let prevRttMs: number | null = null;
    let rxPkts = 0;
    let lostPkts = 0;
    let totalBytes = 0;
    let peakKbps = 0;
    const startedAtMs = performance.now();

    try {
      for (let seq = 1; seq <= count; seq++) {
        if (abortRef.current || !deviceRef.current?.gatt?.connected) break;
        const effectiveChunk = clampChunkToNegotiatedMtu(chunkBytes, maxPayloadRef.current, 12);
        const sentAtMs = performance.now();
        const frame = encodeBleEchoFrame(seq, Math.floor(sentAtMs * 1000) >>> 0, effectiveChunk, maxPayloadRef.current);

        const rttPromise = new Promise<number | null>((resolve) => {
          const timer = setTimeout(() => {
            echoResolverRef.current.delete(seq);
            resolve(null);
          }, 500);
          echoResolverRef.current.set(seq, (rxAtMs) => {
            clearTimeout(timer);
            resolve(Math.max(0.1, rxAtMs - sentAtMs));
          });
        });

        await writeCharacteristic(rxChar, frame, true);
        const rttMs = await rttPromise;

        if (rttMs !== null) {
          rxPkts += 1;
          totalBytes += effectiveChunk * 2;
          rtts.push(rttMs);
          if (rtts.length > RF_BENCH_MAX_RTT_SAMPLES) rtts.shift();
          const j = updateRfc3550Jitter(jitterMs, prevRttMs, rttMs);
          jitterMs = j.jitterMs;
          prevRttMs = j.transitMs;
        } else {
          lostPkts += 1;
        }

        const elapsedSec = Math.max(0.05, (performance.now() - startedAtMs) / 1000);
        const kbps = totalBytes / 1000 / elapsedSec;
        if (kbps > peakKbps) peakKbps = kbps;
        const lossPct = (lostPkts / seq) * 100;

        useRfBenchStore.getState().pushBleSample({
          seq,
          mode: 'echo',
          kbps: Number(kbps.toFixed(2)),
          rttMs: rttMs !== null ? Number(rttMs.toFixed(2)) : null,
          rttMinMs: rtts.length > 0 ? Number(Math.min(...rtts).toFixed(2)) : null,
          rttP95Ms: computePercentile(rtts, 0.95),
          jitterMs: Number(jitterMs.toFixed(2)),
          lossPct: Number(lossPct.toFixed(2)),
          bytes: effectiveChunk * 2,
          chunkBytes: effectiveChunk,
          mtu: mtuRef.current,
          timestampMs: Date.now(),
        });

        const remainWait = intervalMs - (performance.now() - sentAtMs);
        if (remainWait > 4 && seq < count && !abortRef.current) {
          await sleepMs(remainWait);
        }
      }

      const durationMs = Math.max(1, Math.round(performance.now() - startedAtMs));
      const totalTried = rxPkts + lostPkts;
      const avgKbps = totalBytes / 1000 / (durationMs / 1000);
      const rttAvg = rtts.length > 0 ? rtts.reduce((a, b) => a + b, 0) / rtts.length : null;
      useRfBenchStore.getState().setBleSummary({
        mode: 'echo',
        durationMs,
        avgKbps: Number(avgKbps.toFixed(2)),
        peakKbps: Number(peakKbps.toFixed(2)),
        rttMinMs: rtts.length > 0 ? Number(Math.min(...rtts).toFixed(2)) : null,
        rttAvgMs: rttAvg !== null ? Number(rttAvg.toFixed(2)) : null,
        rttP95Ms: computePercentile(rtts, 0.95),
        rttMaxMs: rtts.length > 0 ? Number(Math.max(...rtts).toFixed(2)) : null,
        jitterMs: Number(jitterMs.toFixed(2)),
        lossPct: totalTried > 0 ? Number(((lostPkts / totalTried) * 100).toFixed(2)) : 0,
        rxPkts,
        lostPkts,
        totalBytes,
        chunkBytes,
        mtu: mtuRef.current,
        completedAtMs: Date.now(),
      });
    } catch (err) {
      useRfBenchStore.getState().setBleRunState({
        running: false,
        err: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    useRfBenchStore.getState().setBleRunState({ running: false });
  }, []);

  const runTxBurst = useCallback(async (opts: BleTxBurstOptions) => {
    const rxChar = rxCharRef.current;
    if (!rxChar || !deviceRef.current?.gatt?.connected) return;

    abortRef.current = false;
    useRfBenchStore.getState().setBleRunState({ mode: 'tx_burst', running: true, resetSamples: true });

    const durationMs = Math.max(1000, Math.min(30_000, Math.round(opts.durationMs)));
    const paceMs = Math.max(0, Math.min(200, Math.round(opts.paceMs)));
    const chunkBytes = clampChunkToNegotiatedMtu(opts.payloadBytes, maxPayloadRef.current, 8);

    const startedAtMs = performance.now();
    const deadlineMs = startedAtMs + durationMs;
    let seq = 0;
    let sentBytes = 0;
    let windowBytes = 0;
    let windowStartMs = startedAtMs;
    let sampleIdx = 0;
    let peakKbps = 0;

    try {
      while (!abortRef.current && performance.now() < deadlineMs && deviceRef.current?.gatt?.connected) {
        seq += 1;
        const effectiveChunk = clampChunkToNegotiatedMtu(chunkBytes, maxPayloadRef.current, 8);
        const pkt = encodeBleTxFrame(seq, effectiveChunk, maxPayloadRef.current);
        await writeCharacteristic(rxChar, pkt, true);
        sentBytes += effectiveChunk;
        windowBytes += effectiveChunk;

        const now = performance.now();
        if (now - windowStartMs >= 250) {
          sampleIdx += 1;
          const kbps = windowBytes / 1000 / ((now - windowStartMs) / 1000);
          if (kbps > peakKbps) peakKbps = kbps;
          useRfBenchStore.getState().pushBleSample({
            seq: sampleIdx,
            mode: 'tx_burst',
            kbps: Number(kbps.toFixed(2)),
            rttMs: null,
            rttMinMs: null,
            rttP95Ms: null,
            jitterMs: null,
            lossPct: 0,
            bytes: windowBytes,
            chunkBytes: effectiveChunk,
            mtu: mtuRef.current,
            timestampMs: Date.now(),
          });
          windowBytes = 0;
          windowStartMs = now;
        }

        if (paceMs > 0) {
          await sleepMs(paceMs);
        }
      }

      // Send OSBE end marker and wait up to 1500 ms for ESP32 receiver-confirmed OSBR report
      const reportPromise = new Promise<{
        rxPkts: number;
        rxBytes: number;
        lostPkts: number;
        durationMs: number;
      } | null>((resolve) => {
        const timer = setTimeout(() => {
          txReportResolverRef.current = null;
          resolve(null);
        }, 1500);
        txReportResolverRef.current = (rep) => {
          clearTimeout(timer);
          resolve(rep);
        };
      });

      if (deviceRef.current?.gatt?.connected) {
        await writeCharacteristic(rxChar, encodeBleTxEndFrame(seq), false).catch(() =>
          writeCharacteristic(rxChar, encodeBleTxEndFrame(seq), true),
        );
      }
      const report = await reportPromise;
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAtMs));

      const confirmedBytes = report ? report.rxBytes : sentBytes;
      const confirmedDurMs = report && report.durationMs > 0 ? report.durationMs : elapsedMs;
      const confirmedRxPkts = report ? report.rxPkts : seq;
      const confirmedLost = report ? report.lostPkts : 0;
      const avgKbps = confirmedBytes / 1000 / (confirmedDurMs / 1000);
      const lossPct = seq > 0 ? (confirmedLost / seq) * 100 : 0;

      useRfBenchStore.getState().setBleSummary({
        mode: 'tx_burst',
        durationMs: confirmedDurMs,
        avgKbps: Number(avgKbps.toFixed(2)),
        peakKbps: Number(Math.max(peakKbps, avgKbps).toFixed(2)),
        rttMinMs: null,
        rttAvgMs: null,
        rttP95Ms: null,
        rttMaxMs: null,
        jitterMs: null,
        lossPct: Number(Math.max(0, Math.min(100, lossPct)).toFixed(2)),
        rxPkts: confirmedRxPkts,
        lostPkts: confirmedLost,
        totalBytes: confirmedBytes,
        chunkBytes,
        mtu: mtuRef.current,
        completedAtMs: Date.now(),
      });
    } catch (err) {
      useRfBenchStore.getState().setBleRunState({
        running: false,
        err: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    useRfBenchStore.getState().setBleRunState({ running: false });
  }, []);

  const runRxStream = useCallback(async (opts: BleRxStreamOptions) => {
    const rxChar = rxCharRef.current;
    if (!rxChar || !deviceRef.current?.gatt?.connected) return;

    abortRef.current = false;
    useRfBenchStore.getState().setBleRunState({ mode: 'rx_stream', running: true, resetSamples: true });

    const durationMs = Math.max(1000, Math.min(30_000, Math.round(opts.durationMs)));
    const paceMs = Math.max(0, Math.min(200, Math.round(opts.paceMs)));
    const chunkBytes = clampChunkToNegotiatedMtu(opts.payloadBytes, maxPayloadRef.current, 12);

    const nowMs = performance.now();
    const st = rxStreamStateRef.current;
    st.active = true;
    st.rxPkts = 0;
    st.lostPkts = 0;
    st.lastSeq = null;
    st.totalBytes = 0;
    st.windowBytes = 0;
    st.windowStartMs = nowMs;
    st.startedAtMs = nowMs;
    st.chunkBytes = chunkBytes;

    let sampleIdx = 0;
    let peakKbps = 0;
    const sampler = setInterval(() => {
      if (!st.active) return;
      const t = performance.now();
      const dtSec = Math.max(0.05, (t - st.windowStartMs) / 1000);
      const kbps = st.windowBytes / 1000 / dtSec;
      if (kbps > peakKbps) peakKbps = kbps;
      const totalExpected = st.rxPkts + st.lostPkts;
      const lossPct = totalExpected > 0 ? (st.lostPkts / totalExpected) * 100 : 0;
      sampleIdx += 1;
      useRfBenchStore.getState().pushBleSample({
        seq: sampleIdx,
        mode: 'rx_stream',
        kbps: Number(kbps.toFixed(2)),
        rttMs: null,
        rttMinMs: null,
        rttP95Ms: null,
        jitterMs: null,
        lossPct: Number(lossPct.toFixed(2)),
        bytes: st.windowBytes,
        chunkBytes: st.chunkBytes,
        mtu: mtuRef.current,
        timestampMs: Date.now(),
      });
      st.windowBytes = 0;
      st.windowStartMs = t;
    }, 250);

    try {
      const donePromise = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, durationMs + 1500);
        st.doneResolve = () => {
          clearTimeout(timer);
          resolve();
        };
      });

      const startFrame = encodeBleRxStartFrame(chunkBytes, durationMs, paceMs, maxPayloadRef.current);
      await writeCharacteristic(rxChar, startFrame, false).catch(() =>
        writeCharacteristic(rxChar, startFrame, true),
      );
      await donePromise;

      const elapsedMs = Math.max(1, Math.round(performance.now() - st.startedAtMs));
      const totalExpected = st.rxPkts + st.lostPkts;
      const avgKbps = st.totalBytes / 1000 / (elapsedMs / 1000);
      const lossPct = totalExpected > 0 ? (st.lostPkts / totalExpected) * 100 : 0;

      useRfBenchStore.getState().setBleSummary({
        mode: 'rx_stream',
        durationMs: elapsedMs,
        avgKbps: Number(avgKbps.toFixed(2)),
        peakKbps: Number(Math.max(peakKbps, avgKbps).toFixed(2)),
        rttMinMs: null,
        rttAvgMs: null,
        rttP95Ms: null,
        rttMaxMs: null,
        jitterMs: null,
        lossPct: Number(lossPct.toFixed(2)),
        rxPkts: st.rxPkts,
        lostPkts: st.lostPkts,
        totalBytes: st.totalBytes,
        chunkBytes: st.chunkBytes,
        mtu: mtuRef.current,
        completedAtMs: Date.now(),
      });
    } catch (err) {
      clearInterval(sampler);
      st.active = false;
      st.doneResolve = null;
      useRfBenchStore.getState().setBleRunState({
        running: false,
        err: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    clearInterval(sampler);
    st.active = false;
    st.doneResolve = null;
    useRfBenchStore.getState().setBleRunState({ running: false });
  }, []);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  return {
    isSupported,
    connect,
    disconnect,
    stopBench,
    runEcho,
    runTxBurst,
    runRxStream,
  };
}
