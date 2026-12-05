import { create } from 'zustand';
import {
  BLE_DEFAULT_ATT_MTU,
  BLE_DEFAULT_MAX_PAYLOAD,
  type BleBenchMode,
  type BleBenchSampleRecord,
  type BleBenchSummary,
  type BleConnectionState,
  type BridgeRfBenchMeta,
  type RfBenchDataState,
  type RfBenchEvent,
  appendBleBenchSample,
  applyRfBenchEvent,
  createInitialRfBenchState,
} from '../lib/rfBench';

export interface RfBenchStoreState extends RfBenchDataState {
  ingestWifiEvents: (events: readonly RfBenchEvent[], nowMs?: number) => void;
  setBridgeInfo: (info: BridgeRfBenchMeta | null) => void;
  clearWifiRun: () => void;
  clearWifiAll: () => void;

  setBleConnection: (patch: {
    connectionState: BleConnectionState;
    deviceName?: string;
    deviceId?: string;
    err?: string;
  }) => void;
  setBleMtu: (mtu: number, maxPayload: number) => void;
  setBleRunState: (opts: {
    mode?: BleBenchMode;
    running: boolean;
    err?: string;
    resetSamples?: boolean;
  }) => void;
  pushBleSample: (sample: BleBenchSampleRecord, nowMs?: number) => void;
  setBleSummary: (summary: BleBenchSummary | null) => void;
  clearBleBench: () => void;
}

function extractData(s: RfBenchStoreState): RfBenchDataState {
  return {
    wifi: s.wifi,
    ble: s.ble,
    bridgeInfo: s.bridgeInfo,
  };
}

export const useRfBenchStore = create<RfBenchStoreState>((set) => ({
  ...createInitialRfBenchState(),

  ingestWifiEvents: (events, nowMs = Date.now()) => {
    if (events.length === 0) return;
    set((s) => {
      let next = extractData(s);
      for (const ev of events) {
        next = applyRfBenchEvent(next, ev, nowMs);
      }
      return next;
    });
  },

  setBridgeInfo: (bridgeInfo) => set({ bridgeInfo }),

  clearWifiRun: () =>
    set((s) => ({
      wifi: {
        ...s.wifi,
        state: 'idle',
        err: '',
        samples: [],
        summary: null,
        updatedAtMs: Date.now(),
      },
    })),

  clearWifiAll: () =>
    set((s) => ({
      wifi: {
        ...s.wifi,
        state: 'idle',
        err: '',
        samples: [],
        scatterHistory: [],
        summary: null,
        updatedAtMs: Date.now(),
      },
    })),

  setBleConnection: ({ connectionState, deviceName, deviceId, err }) =>
    set((s) => {
      const resetMtu = connectionState === 'disconnected' || connectionState === 'connecting';
      return {
        ble: {
          ...s.ble,
          connectionState,
          deviceName: deviceName !== undefined ? deviceName : s.ble.deviceName,
          deviceId: deviceId !== undefined ? deviceId : s.ble.deviceId,
          mtu: resetMtu ? BLE_DEFAULT_ATT_MTU : s.ble.mtu,
          maxPayload: resetMtu ? BLE_DEFAULT_MAX_PAYLOAD : s.ble.maxPayload,
          mtuConfirmed: resetMtu ? false : s.ble.mtuConfirmed,
          running: connectionState === 'disconnected' ? false : s.ble.running,
          err: err !== undefined ? err : connectionState === 'connected' ? '' : s.ble.err,
          updatedAtMs: Date.now(),
        },
      };
    }),

  setBleMtu: (mtu, maxPayload) =>
    set((s) => ({
      ble: {
        ...s.ble,
        mtu,
        maxPayload,
        mtuConfirmed: true,
        updatedAtMs: Date.now(),
      },
    })),

  setBleRunState: ({ mode, running, err, resetSamples }) =>
    set((s) => ({
      ble: {
        ...s.ble,
        mode: mode ?? s.ble.mode,
        running,
        err: err !== undefined ? err : running ? '' : s.ble.err,
        samples: resetSamples ? [] : s.ble.samples,
        summary: resetSamples ? null : s.ble.summary,
        updatedAtMs: Date.now(),
      },
    })),

  pushBleSample: (sample, nowMs = Date.now()) =>
    set((s) => appendBleBenchSample(extractData(s), sample, nowMs)),

  setBleSummary: (summary) =>
    set((s) => ({
      ble: {
        ...s.ble,
        summary,
        updatedAtMs: Date.now(),
      },
    })),

  clearBleBench: () =>
    set((s) => ({
      ble: {
        ...s.ble,
        err: '',
        samples: [],
        summary: null,
        updatedAtMs: Date.now(),
      },
    })),
}));
