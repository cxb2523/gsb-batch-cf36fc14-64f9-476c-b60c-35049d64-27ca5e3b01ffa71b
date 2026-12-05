import { create } from 'zustand';
import { RingBuffer } from './ringBuffer';
import { RateMeter } from './rateMeter';
import {
  type WorkspaceTab,
  type ChartType,
  type ControlConfig,
  type AutoOrManual,
  DEFAULT_BUFFER_SIZE,
  loadWorkspaceFromStorage,
  saveWorkspaceToStorage,
} from '../lib/workspace';
import type { ConnectionStatus } from '../hooks/useWebSerial';
import type { WidgetConfig, SerialProtocol } from '../lib/parser';
import {
  resolveStudioDeviceOnStatus,
  type StudioDeviceState,
  type StudioModeOverride,
} from '../lib/studioSync';
import type { TerminalLogEntry } from '../components/widgets/TerminalLog';

export type SourceMode = 'usb' | 'bridge';
export type UiFontScale = 'compact' | 'default' | 'large';

export const UI_FONT_SCALE_PX: Record<UiFontScale, number> = {
  compact: 15,
  default: 17,
  large: 18,
};

const BRIDGE_CONFIG_STORAGE_KEY = 'openserial_studio_bridge_v1';
const UI_PREFS_STORAGE_KEY = 'openserial_studio_ui_v1';

interface PersistedBridgeConfig {
  bridgeWsUrl: string;
  bridgeToken: string;
}

interface PersistedUiPrefs {
  uiFontScale: UiFontScale;
}

function loadBridgeConfigFromStorage(): PersistedBridgeConfig {
  try {
    if (typeof localStorage === 'undefined') return { bridgeWsUrl: '', bridgeToken: '' };
    const raw = localStorage.getItem(BRIDGE_CONFIG_STORAGE_KEY);
    if (!raw) return { bridgeWsUrl: '', bridgeToken: '' };
    const parsed = JSON.parse(raw) as Partial<PersistedBridgeConfig>;
    return {
      bridgeWsUrl: typeof parsed.bridgeWsUrl === 'string' ? parsed.bridgeWsUrl : '',
      bridgeToken: typeof parsed.bridgeToken === 'string' ? parsed.bridgeToken : '',
    };
  } catch {
    return { bridgeWsUrl: '', bridgeToken: '' };
  }
}

function saveBridgeConfigToStorage(config: PersistedBridgeConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(BRIDGE_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

function loadUiPrefsFromStorage(): PersistedUiPrefs {
  try {
    if (typeof localStorage === 'undefined') return { uiFontScale: 'default' };
    const raw = localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (!raw) return { uiFontScale: 'default' };
    const parsed = JSON.parse(raw) as Partial<PersistedUiPrefs>;
    const scale = parsed.uiFontScale;
    if (scale === 'compact' || scale === 'default' || scale === 'large') {
      return { uiFontScale: scale };
    }
    return { uiFontScale: 'default' };
  } catch {
    return { uiFontScale: 'default' };
  }
}

function saveUiPrefsToStorage(prefs: PersistedUiPrefs): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export interface StudioState {
  // Navigation & Shell
  activeTab: WorkspaceTab;
  inspectorOpen: boolean;
  sourceMode: SourceMode;
  uiFontScale: UiFontScale;
  baudRate: number;
  baudMode: AutoOrManual;
  bufferSize: number;
  bufferMode: AutoOrManual;
  bridgeWsUrl: string;
  bridgeToken: string;
  status: ConnectionStatus;
  error: string | null;
  bridgeStatus: any | null;
  usbDeviceLabel: string | null;
  activeProtocol: SerialProtocol | null;

  // Telemetry & Widgets
  widgets: Map<string, WidgetConfig>;
  widgetPrefs: Record<string, ChartType>;
  controls: ControlConfig[];

  // Streaming Data & Buffers
  logBuffer: RingBuffer<TerminalLogEntry>;
  rateMeter: RateMeter;
  unreadLogsCount: number;
  hasNewPixels: boolean;
  hasNewRf: boolean;
  hasNewShield: boolean;
  lastRxLine: string;

  // Modals & UI State
  isCodeGenOpen: boolean;
  isSettingsOpen: boolean;
  studioDevice: StudioDeviceState | null;
  studioModeOverride: StudioModeOverride;

  // Actions
  setActiveTab: (tab: WorkspaceTab) => void;
  toggleInspector: () => void;
  setInspectorOpen: (open: boolean) => void;
  setSourceMode: (mode: SourceMode) => void;
  setUiFontScale: (scale: UiFontScale) => void;
  setBaudRate: (rate: number) => void;
  setBaudMode: (mode: AutoOrManual) => void;
  setBufferSize: (size: number) => void;
  setBufferSizeAuto: (size: number) => void;
  setBufferMode: (mode: AutoOrManual) => void;
  setBridgeConfig: (wsUrl: string, token: string) => void;
  setStatus: (status: ConnectionStatus) => void;
  setError: (err: string | null) => void;
  setBridgeStatus: (status: any) => void;
  setUsbDeviceLabel: (label: string | null) => void;
  setActiveProtocol: (proto: SerialProtocol | null) => void;
  setStudioDevice: (device: StudioDeviceState | null) => void;
  setStudioModeOverride: (mode: StudioModeOverride) => void;
  setWidgets: (updater: (prev: Map<string, WidgetConfig>) => Map<string, WidgetConfig>) => void;
  setWidgetPref: (id: string, type: ChartType) => void;
  setControls: (controls: ControlConfig[]) => void;
  addControl: (ctrl: ControlConfig) => void;
  updateControl: (id: string, patch: Partial<ControlConfig>) => void;
  deleteControl: (id: string) => void;
  pushLog: (log: TerminalLogEntry) => void;
  clearLogs: () => void;
  resetUnreadLogs: () => void;
  markNewPixels: (val: boolean) => void;
  markNewRf: (val: boolean) => void;
  markNewShield: (val: boolean) => void;
  openCodeGen: (open: boolean) => void;
  openSettings: (open: boolean) => void;
  saveWorkspace: () => void;
}

const initialProfile = loadWorkspaceFromStorage();
const initialBridgeConfig = loadBridgeConfigFromStorage();
const initialUiPrefs = loadUiPrefsFromStorage();

export const useStudioStore = create<StudioState>((set, get) => ({
  activeTab: initialProfile?.activeTab ?? 'telemetry',
  inspectorOpen: initialProfile?.inspectorOpen ?? true,
  sourceMode: initialProfile?.sourceMode ?? 'usb',
  uiFontScale: initialUiPrefs.uiFontScale,
  baudRate: initialProfile?.baudRate ?? 115200,
  baudMode: initialProfile?.baudMode ?? 'auto',
  bufferSize: initialProfile?.bufferSize ?? DEFAULT_BUFFER_SIZE,
  bufferMode: initialProfile?.bufferMode ?? 'auto',
  bridgeWsUrl: initialBridgeConfig.bridgeWsUrl,
  bridgeToken: initialBridgeConfig.bridgeToken,
  status: 'disconnected',
  error: null,
  bridgeStatus: null,
  usbDeviceLabel: null,
  activeProtocol: null,

  widgets: new Map<string, WidgetConfig>(),
  widgetPrefs: initialProfile?.widgetPrefs ?? {},
  controls: initialProfile?.controls ?? [],

  logBuffer: new RingBuffer<TerminalLogEntry>(10000),
  rateMeter: new RateMeter(1000),
  unreadLogsCount: 0,
  hasNewPixels: false,
  hasNewRf: false,
  hasNewShield: false,
  lastRxLine: '',

  isCodeGenOpen: false,
  isSettingsOpen: false,
  studioDevice: null,
  studioModeOverride: 'auto',

  setActiveTab: (tab) => {
    set((s) => ({
      activeTab: tab,
      unreadLogsCount: tab === 'console' ? 0 : s.unreadLogsCount,
      hasNewPixels: tab === 'framebuffer' ? false : s.hasNewPixels,
      hasNewRf: tab === 'wireless' ? false : s.hasNewRf,
      hasNewShield: tab === 'shield' ? false : s.hasNewShield,
    }));
    get().saveWorkspace();
  },

  toggleInspector: () => {
    set((s) => ({ inspectorOpen: !s.inspectorOpen }));
    get().saveWorkspace();
  },

  setInspectorOpen: (open) => {
    set({ inspectorOpen: open });
    get().saveWorkspace();
  },

  setSourceMode: (mode) => {
    set({ sourceMode: mode });
    get().saveWorkspace();
  },

  setUiFontScale: (uiFontScale) => {
    set({ uiFontScale });
    saveUiPrefsToStorage({ uiFontScale });
  },

  setBaudRate: (rate) => {
    set({ baudRate: rate });
    get().saveWorkspace();
  },

  setBaudMode: (baudMode) => {
    set({ baudMode });
    get().saveWorkspace();
  },

  setBufferSize: (size) => {
    set({ bufferSize: size });
    get().saveWorkspace();
  },

  // Updates active N from Auto FFT without overwriting workspace or forcing manual mode
  setBufferSizeAuto: (size) => {
    if (get().bufferSize !== size) {
      set({ bufferSize: size });
    }
  },

  setBufferMode: (bufferMode) => {
    set({ bufferMode });
    get().saveWorkspace();
  },

  setBridgeConfig: (bridgeWsUrl, bridgeToken) => {
    const cleanUrl = bridgeWsUrl.trim();
    const cleanToken = bridgeToken.trim();
    set({ bridgeWsUrl: cleanUrl, bridgeToken: cleanToken });
    saveBridgeConfigToStorage({ bridgeWsUrl: cleanUrl, bridgeToken: cleanToken });
  },

  setStatus: (status) =>
    set((s) => ({
      status,
      studioDevice: resolveStudioDeviceOnStatus(status, s.studioDevice),
    })),

  setError: (error) => set({ error }),

  setBridgeStatus: (bridgeStatus) => set({ bridgeStatus }),

  setUsbDeviceLabel: (usbDeviceLabel) => set({ usbDeviceLabel }),

  setActiveProtocol: (activeProtocol) => set({ activeProtocol }),

  setStudioDevice: (studioDevice) => set({ studioDevice }),

  setStudioModeOverride: (studioModeOverride) => set({ studioModeOverride }),

  setWidgets: (updater) => {
    set((s) => ({ widgets: updater(s.widgets) }));
  },

  setWidgetPref: (id, type) => {
    set((s) => ({ widgetPrefs: { ...s.widgetPrefs, [id]: type } }));
    get().saveWorkspace();
  },

  setControls: (controls) => {
    set({ controls });
    get().saveWorkspace();
  },

  addControl: (ctrl) => {
    set((s) => ({ controls: [...s.controls, ctrl] }));
    get().saveWorkspace();
  },

  updateControl: (id, patch) => {
    set((s) => ({
      controls: s.controls.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
    get().saveWorkspace();
  },

  deleteControl: (id) => {
    set((s) => ({ controls: s.controls.filter((c) => c.id !== id) }));
    get().saveWorkspace();
  },

  pushLog: (log) => {
    const { logBuffer, rateMeter, activeTab } = get();
    logBuffer.push(log);
    const byteLen = log.rawBytes?.length ?? (log.text.length + 1);
    rateMeter.record(1, byteLen);

    const isBackground = activeTab !== 'console';
    set((s) => ({
      unreadLogsCount: isBackground && !log.isTx ? s.unreadLogsCount + 1 : s.unreadLogsCount,
      lastRxLine: !log.isTx ? log.text : s.lastRxLine,
    }));
  },

  clearLogs: () => {
    get().logBuffer.clear();
    set({ unreadLogsCount: 0, lastRxLine: '' });
  },

  resetUnreadLogs: () => set({ unreadLogsCount: 0 }),

  markNewPixels: (val) => {
    if (get().hasNewPixels !== val) {
      set({ hasNewPixels: val });
    }
  },

  markNewRf: (val) => {
    if (get().hasNewRf !== val) {
      set({ hasNewRf: val });
    }
  },

  markNewShield: (val) => {
    if (get().hasNewShield !== val) {
      set({ hasNewShield: val });
    }
  },

  openCodeGen: (isCodeGenOpen) => set({ isCodeGenOpen }),

  openSettings: (isSettingsOpen) => set({ isSettingsOpen }),

  saveWorkspace: () => {
    const s = get();
    saveWorkspaceToStorage({
      baudRate: s.baudRate,
      baudMode: s.baudMode,
      bufferSize: s.bufferSize,
      bufferMode: s.bufferMode,
      sourceMode: s.sourceMode,
      controls: s.controls,
      widgetPrefs: s.widgetPrefs,
      activeTab: s.activeTab,
      inspectorOpen: s.inspectorOpen,
    });
  },
}));
