import { create } from 'zustand';
import {
  DEFAULT_SENSOR_VALUES,
  VS_MAX_BUTTONS,
  VS_STORAGE_KEY,
  type SensorChannelId,
  type SensorWaveform,
  type ShieldLayoutConfig,
  type ShieldModuleId,
  type ShieldPresetId,
  type ShieldSensorValues,
  type VirtualShieldOutputState,
  type VirtualShieldPatch,
  applyVirtualShieldBatch,
  clampSensorValues,
  createInitialShieldOutputState,
  getPresetLayout,
  parseShieldLayoutJson,
  resizeLcdRows,
  serializeShieldLayoutJson,
} from '../lib/virtualShield.ts';

function loadLayoutFromStorage(): ShieldLayoutConfig {
  try {
    if (typeof localStorage === 'undefined') {
      return getPresetLayout('lab_starter');
    }
    const raw = localStorage.getItem(VS_STORAGE_KEY);
    if (!raw) return getPresetLayout('lab_starter');
    return parseShieldLayoutJson(raw) ?? getPresetLayout('lab_starter');
  } catch {
    return getPresetLayout('lab_starter');
  }
}

function saveLayoutToStorage(layout: ShieldLayoutConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VS_STORAGE_KEY, serializeShieldLayoutJson(layout));
  } catch {
    // Ignore storage quota errors
  }
}

const DEFAULT_WAVEFORMS: Record<SensorChannelId, SensorWaveform> = {
  temp: 'manual',
  hum: 'manual',
  lux: 'manual',
  dist: 'manual',
  p0: 'manual',
  p1: 'manual',
};

export interface VirtualShieldStoreState {
  layout: ShieldLayoutConfig;
  output: VirtualShieldOutputState;
  buttonStates: boolean[];
  sensors: ShieldSensorValues;
  sensorWaveforms: Record<SensorChannelId, SensorWaveform>;
  sensorAutoStream: boolean;
  buzzerMuted: boolean;
  txPacketCount: number;
  lastTxAtMs: number | null;
  lastTxLine: string;

  ingestBatch: (patches: readonly VirtualShieldPatch[], nowMs?: number) => void;
  applyPreset: (presetId: ShieldPresetId) => void;
  importLayoutJson: (rawJson: string) => boolean;
  exportLayoutJson: () => string;
  toggleModule: (moduleId: ShieldModuleId, enabled?: boolean) => void;
  updateLayout: (patch: Partial<ShieldLayoutConfig>) => void;
  setButtonState: (index: number, pressed: boolean) => boolean[];
  releaseAllButtons: () => number[];
  setSensorValue: (channel: SensorChannelId, value: number) => void;
  setSensors: (patch: Partial<ShieldSensorValues>) => void;
  setSensorWaveform: (channel: SensorChannelId, waveform: SensorWaveform) => void;
  setSensorAutoStream: (enabled: boolean) => void;
  setBuzzerMuted: (muted: boolean) => void;
  silenceBuzzer: () => void;
  recordTx: (line: string, nowMs?: number) => void;
  resetOutputState: () => void;
}

const initialLayout = loadLayoutFromStorage();

export const useVirtualShieldStore = create<VirtualShieldStoreState>((set, get) => ({
  layout: initialLayout,
  output: createInitialShieldOutputState(initialLayout.lcdSize),
  buttonStates: Array<boolean>(VS_MAX_BUTTONS).fill(false),
  sensors: { ...DEFAULT_SENSOR_VALUES },
  sensorWaveforms: { ...DEFAULT_WAVEFORMS },
  sensorAutoStream: false,
  buzzerMuted: true,
  txPacketCount: 0,
  lastTxAtMs: null,
  lastTxLine: '',

  ingestBatch: (patches, nowMs = Date.now()) => {
    if (patches.length === 0) return;
    set((s) => ({
      output: applyVirtualShieldBatch(s.output, patches, s.layout.lcdSize, nowMs),
    }));
  },

  applyPreset: (presetId) => {
    const nextLayout = getPresetLayout(presetId);
    saveLayoutToStorage(nextLayout);
    set((s) => ({
      layout: nextLayout,
      output: {
        ...s.output,
        lcdRows: resizeLcdRows(s.output.lcdRows, nextLayout.lcdSize),
      },
    }));
  },

  importLayoutJson: (rawJson) => {
    const parsed = parseShieldLayoutJson(rawJson);
    if (!parsed) return false;
    saveLayoutToStorage(parsed);
    set((s) => ({
      layout: parsed,
      output: {
        ...s.output,
        lcdRows: resizeLcdRows(s.output.lcdRows, parsed.lcdSize),
      },
    }));
    return true;
  },

  exportLayoutJson: () => serializeShieldLayoutJson(get().layout),

  toggleModule: (moduleId, enabled) => {
    set((s) => {
      const nextEnabled = enabled ?? !s.layout.enabledModules[moduleId];
      const nextLayout: ShieldLayoutConfig = {
        ...s.layout,
        enabledModules: {
          ...s.layout.enabledModules,
          [moduleId]: nextEnabled,
        },
      };
      saveLayoutToStorage(nextLayout);
      return { layout: nextLayout };
    });
  },

  updateLayout: (patch) => {
    set((s) => {
      const nextRate =
        typeof patch.sensorRateHz === 'number' && Number.isFinite(patch.sensorRateHz)
          ? Math.max(1, Math.min(20, Math.round(patch.sensorRateHz)))
          : s.layout.sensorRateHz;
      const nextLayout: ShieldLayoutConfig = {
        ...s.layout,
        ...patch,
        version: 1,
        enabledModules: patch.enabledModules
          ? { ...s.layout.enabledModules, ...patch.enabledModules }
          : s.layout.enabledModules,
        sensorRateHz: nextRate,
      };
      saveLayoutToStorage(nextLayout);
      const nextRows =
        nextLayout.lcdSize !== s.layout.lcdSize
          ? resizeLcdRows(s.output.lcdRows, nextLayout.lcdSize)
          : s.output.lcdRows;
      return {
        layout: nextLayout,
        output: nextRows === s.output.lcdRows ? s.output : { ...s.output, lcdRows: nextRows },
      };
    });
  },

  setButtonState: (index, pressed) => {
    const safeIdx = Math.max(0, Math.min(VS_MAX_BUTTONS - 1, Math.trunc(index)));
    const next = [...get().buttonStates];
    next[safeIdx] = pressed;
    set({ buttonStates: next });
    return next;
  },

  releaseAllButtons: () => {
    const prev = get().buttonStates;
    const count = get().layout.buttonCount;
    const releasedIndices: number[] = [];
    for (let i = 0; i < count; i++) {
      if (prev[i]) releasedIndices.push(i);
    }
    if (releasedIndices.length > 0 || prev.some(Boolean)) {
      set({ buttonStates: Array<boolean>(VS_MAX_BUTTONS).fill(false) });
    }
    return releasedIndices;
  },

  setSensorValue: (channel, value) => {
    set((s) => ({
      sensors: clampSensorValues({ ...s.sensors, [channel]: value }),
    }));
  },

  setSensors: (patch) => {
    set((s) => ({
      sensors: clampSensorValues({ ...s.sensors, ...patch }),
    }));
  },

  setSensorWaveform: (channel, waveform) => {
    set((s) => ({
      sensorWaveforms: { ...s.sensorWaveforms, [channel]: waveform },
    }));
  },

  setSensorAutoStream: (sensorAutoStream) => set({ sensorAutoStream }),

  setBuzzerMuted: (buzzerMuted) => set({ buzzerMuted }),

  silenceBuzzer: () => {
    set((s) =>
      s.output.buzzer.on
        ? { output: { ...s.output, buzzer: { ...s.output.buzzer, on: false } } }
        : s,
    );
  },

  recordTx: (line, nowMs = Date.now()) => {
    const clean = line.replace(/\r?\n$/, '');
    set((s) => ({
      txPacketCount: s.txPacketCount + 1,
      lastTxAtMs: nowMs,
      lastTxLine: clean,
    }));
  },

  resetOutputState: () => {
    set((s) => ({
      output: createInitialShieldOutputState(s.layout.lcdSize),
      txPacketCount: 0,
      lastTxAtMs: null,
      lastTxLine: '',
    }));
  },
}));
