import { create } from 'zustand';
import {
  type RfDataState,
  type RfEvent,
  type WifiChannelPlan,
  applyRfBatch,
  createInitialRfDataState,
  pruneStaleRfState,
} from '../lib/rf.ts';

export type RfViewMode = 'wifi' | 'ble' | 'coex' | 'bench';

export interface RfStoreState extends RfDataState {
  viewMode: RfViewMode;
  channelPlan: WifiChannelPlan;
  selectedBssid: string | null;
  selectedBleMac: string | null;

  ingestBatch: (events: readonly RfEvent[], nowMs?: number) => void;
  pruneStale: (nowMs?: number) => void;
  setFrozen: (frozen: boolean) => void;
  toggleFrozen: () => void;
  setViewMode: (viewMode: RfViewMode) => void;
  setChannelPlan: (plan: WifiChannelPlan) => void;
  setSelectedBssid: (bssid: string | null) => void;
  setSelectedBleMac: (mac: string | null) => void;
  clearRf: () => void;
}

function extractRfData(s: RfStoreState): RfDataState {
  return {
    wifiAps: s.wifiAps,
    bleDevices: s.bleDevices,
    mode: s.mode,
    scanning: s.scanning,
    autoScan: s.autoScan,
    wifiSaved: s.wifiSaved,
    savedSsid: s.savedSsid,
    lastScanId: s.lastScanId,
    completedScans: s.completedScans,
    activeScanSeenBssids: s.activeScanSeenBssids,
    totalRfEvents: s.totalRfEvents,
    droppedDeviceEvents: s.droppedDeviceEvents,
    lastEventAtMs: s.lastEventAtMs,
    isFrozen: s.isFrozen,
  };
}

export const useRfStore = create<RfStoreState>((set) => ({
  ...createInitialRfDataState(),
  viewMode: 'coex',
  channelPlan: '1_6_11',
  selectedBssid: null,
  selectedBleMac: null,

  ingestBatch: (events, nowMs = Date.now()) => {
    if (events.length === 0) return;
    set((s) => {
      if (s.isFrozen) return s;
      const next = applyRfBatch(extractRfData(s), events, nowMs);
      const selectedBssid =
        s.selectedBssid && next.wifiAps[s.selectedBssid] ? s.selectedBssid : null;
      const selectedBleMac =
        s.selectedBleMac && next.bleDevices[s.selectedBleMac] ? s.selectedBleMac : null;
      return { ...next, selectedBssid, selectedBleMac };
    });
  },

  pruneStale: (nowMs = Date.now()) => {
    set((s) => {
      if (s.isFrozen) return s;
      const current = extractRfData(s);
      const next = pruneStaleRfState(current, nowMs);
      if (next === current) return s;
      const selectedBssid =
        s.selectedBssid && next.wifiAps[s.selectedBssid] ? s.selectedBssid : null;
      const selectedBleMac =
        s.selectedBleMac && next.bleDevices[s.selectedBleMac] ? s.selectedBleMac : null;
      return { ...next, selectedBssid, selectedBleMac };
    });
  },

  setFrozen: (isFrozen) => set({ isFrozen }),
  toggleFrozen: () => set((s) => ({ isFrozen: !s.isFrozen })),
  setViewMode: (viewMode) => set({ viewMode }),
  setChannelPlan: (channelPlan) => set({ channelPlan }),
  setSelectedBssid: (selectedBssid) => set({ selectedBssid }),
  setSelectedBleMac: (selectedBleMac) => set({ selectedBleMac }),

  clearRf: () =>
    set((s) => ({
      ...createInitialRfDataState(),
      isFrozen: s.isFrozen,
      viewMode: s.viewMode,
      channelPlan: s.channelPlan,
      selectedBssid: null,
      selectedBleMac: null,
    })),
}));
