export type ChartType = 'line' | 'bar' | 'gauge' | 'fft';
/** @deprecated Legacy v2/v3.2 field retained only for importing older profile JSON files. */
export type DemoPreset = 'dsp_harmonics' | 'pid_motor' | 'iot_env' | 'raymarcher_gpu';
export type WorkspaceTab =
  | 'telemetry'
  | 'wireless'
  | 'shield'
  | 'framebuffer'
  | 'console'
  | 'controls';

export const WORKSPACE_TAB_ORDER: readonly WorkspaceTab[] = [
  'telemetry',
  'wireless',
  'shield',
  'framebuffer',
  'console',
  'controls',
] as const;

export const WORKSPACE_TAB_LABELS: Record<WorkspaceTab, string> = {
  telemetry: 'Telemetry & DSP',
  wireless: 'Wireless & RF',
  shield: 'Virtual Shield',
  framebuffer: 'Framebuffer',
  console: 'Console & Sniffer',
  controls: 'Control Panel',
};

export const HOTKEY_TO_TAB: Record<string, WorkspaceTab> = {
  '1': 'telemetry',
  '2': 'wireless',
  '3': 'shield',
  '4': 'framebuffer',
  '5': 'console',
  '6': 'controls',
};

export const VALID_WORKSPACE_TABS = new Set<WorkspaceTab>(WORKSPACE_TAB_ORDER);
export type AutoOrManual = 'auto' | 'manual';
export type PersistedSourceMode = 'usb' | 'bridge';

export interface ControlConfig {
  id: string;
  type: 'button' | 'slider' | 'toggle' | 'numeric';
  label: string;
  group?: string;
  pinTo?: WorkspaceTab[];
  min?: number;
  max?: number;
  step?: number;
  value?: number | boolean | string;
  unit?: string;
}

export const VALID_BUFFER_SIZES = [64, 128, 256, 512, 1024] as const;
export type ValidBufferSize = (typeof VALID_BUFFER_SIZES)[number];
export const DEFAULT_BUFFER_SIZE: ValidBufferSize = 128;

export interface WorkspaceProfile {
  version: '2.2' | '3.2' | '3.3';
  name: string;
  exportedAt: string;
  baudRate: number;
  baudMode?: AutoOrManual;
  bufferSize?: number;
  bufferMode?: AutoOrManual;
  sourceMode?: PersistedSourceMode;
  controls: ControlConfig[];
  widgetPrefs: Record<string, ChartType>;
  /** Legacy field accepted on import; omitted from newly serialized profiles. */
  demoPreset?: DemoPreset;
  activeTab?: WorkspaceTab;
  inspectorOpen?: boolean;
}

export const WORKSPACE_STORAGE_KEY = 'openserial_studio_workspace_v2';

const VALID_CHART_TYPES = new Set<ChartType>(['line', 'bar', 'gauge', 'fft']);
const VALID_TABS = VALID_WORKSPACE_TABS;

function parseAutoOrManual(raw: unknown): AutoOrManual | undefined {
  return raw === 'auto' || raw === 'manual' ? raw : undefined;
}

export function serializeWorkspaceProfile(
  state: {
    baudRate: number;
    baudMode?: AutoOrManual;
    bufferSize?: number;
    bufferMode?: AutoOrManual;
    sourceMode?: PersistedSourceMode;
    controls: ControlConfig[];
    widgetPrefs: Record<string, ChartType>;
    /** Ignored on serialize (legacy callers remain source-compatible). */
    demoPreset?: DemoPreset;
    activeTab?: WorkspaceTab;
    inspectorOpen?: boolean;
  },
  name = 'OpenSerial Studio Profile'
): string {
  const profile: WorkspaceProfile = {
    version: '3.3',
    name,
    exportedAt: new Date().toISOString(),
    baudRate: state.baudRate,
    baudMode: state.baudMode ?? 'auto',
    bufferSize: state.bufferSize ?? DEFAULT_BUFFER_SIZE,
    bufferMode: state.bufferMode ?? 'auto',
    sourceMode: state.sourceMode,
    controls: state.controls,
    widgetPrefs: state.widgetPrefs,
    activeTab: state.activeTab,
    inspectorOpen: state.inspectorOpen,
  };
  return JSON.stringify(profile, null, 2);
}

export function parseWorkspaceProfile(rawJson: string): WorkspaceProfile | null {
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const obj = parsed as Record<string, unknown>;
    const baudRate =
      typeof obj.baudRate === 'number' && Number.isFinite(obj.baudRate) && obj.baudRate > 0
        ? Math.floor(obj.baudRate)
        : 115200;

    const hasValidBufferSize =
      typeof obj.bufferSize === 'number' &&
      VALID_BUFFER_SIZES.includes(obj.bufferSize as ValidBufferSize);

    const bufferSize: ValidBufferSize = hasValidBufferSize
      ? (obj.bufferSize as ValidBufferSize)
      : DEFAULT_BUFFER_SIZE;

    const explicitBaudMode = parseAutoOrManual(obj.baudMode);
    const baudMode: AutoOrManual = explicitBaudMode ?? 'auto';

    // Respect explicit bufferSize on legacy profiles that did not carry bufferMode
    const explicitBufferMode = parseAutoOrManual(obj.bufferMode);
    const bufferMode: AutoOrManual =
      explicitBufferMode ?? (hasValidBufferSize ? 'manual' : 'auto');

    // Normalize legacy sourceMode: 'demo' -> 'usb'
    let sourceMode: PersistedSourceMode | undefined;
    if (obj.sourceMode === 'bridge') {
      sourceMode = 'bridge';
    } else if (obj.sourceMode === 'usb' || obj.sourceMode === 'demo') {
      sourceMode = 'usb';
    }

    const controls: ControlConfig[] = [];
    if (Array.isArray(obj.controls)) {
      const seenIds = new Set<string>();
      for (const item of obj.controls) {
        if (!item || typeof item !== 'object') continue;
        const c = item as Record<string, unknown>;
        const rawId = typeof c.id === 'string' ? c.id.trim() : '';
        let id = '';
        for (let i = 0; i < rawId.length && id.length < 64; i++) {
          const code = rawId.charCodeAt(i);
          if (code >= 0x20 && code !== 0x7f) id += rawId[i];
        }
        const rawType = c.type;
        const type: ControlConfig['type'] | null =
          rawType === 'button' || rawType === 'slider' || rawType === 'toggle' || rawType === 'numeric'
            ? rawType
            : null;
        if (!id || !type || seenIds.has(id) || id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
        seenIds.add(id);

        const rawGroup = typeof c.group === 'string' ? c.group.trim() : '';
        let cleanGroup = '';
        for (let i = 0; i < rawGroup.length && cleanGroup.length < 64; i++) {
          const code = rawGroup.charCodeAt(i);
          if (code >= 0x20 && code !== 0x7f) cleanGroup += rawGroup[i];
        }
        const group = cleanGroup || 'General';
        const pinTo: WorkspaceTab[] = [];
        if (Array.isArray(c.pinTo)) {
          for (const tab of c.pinTo) {
            if (typeof tab === 'string' && VALID_TABS.has(tab as WorkspaceTab)) {
              pinTo.push(tab as WorkspaceTab);
            }
          }
        }

        controls.push({
          id,
          type,
          label: typeof c.label === 'string' && c.label.trim() ? c.label.trim() : id,
          group,
          pinTo: pinTo.length > 0 ? pinTo : undefined,
          min: typeof c.min === 'number' && Number.isFinite(c.min) ? c.min : undefined,
          max: typeof c.max === 'number' && Number.isFinite(c.max) ? c.max : undefined,
          step: typeof c.step === 'number' && Number.isFinite(c.step) && c.step > 0 ? c.step : undefined,
          value: c.value as any,
          unit: typeof c.unit === 'string' ? c.unit : undefined,
        });
      }
    }

    const widgetPrefs: Record<string, ChartType> = {};
    if (obj.widgetPrefs && typeof obj.widgetPrefs === 'object' && !Array.isArray(obj.widgetPrefs)) {
      for (const [k, v] of Object.entries(obj.widgetPrefs as Record<string, unknown>)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (typeof v === 'string' && VALID_CHART_TYPES.has(v as ChartType)) {
          widgetPrefs[k] = v as ChartType;
        }
      }
    }

    const demoPreset =
      obj.demoPreset === 'dsp_harmonics' ||
      obj.demoPreset === 'pid_motor' ||
      obj.demoPreset === 'iot_env' ||
      obj.demoPreset === 'raymarcher_gpu'
        ? obj.demoPreset
        : undefined;

    const activeTab = typeof obj.activeTab === 'string' && VALID_TABS.has(obj.activeTab as WorkspaceTab)
      ? (obj.activeTab as WorkspaceTab)
      : undefined;

    const inspectorOpen = typeof obj.inspectorOpen === 'boolean' ? obj.inspectorOpen : undefined;

    return {
      version: '3.3',
      name: typeof obj.name === 'string' ? obj.name : 'Imported Profile',
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
      baudRate,
      baudMode,
      bufferSize,
      bufferMode,
      sourceMode,
      controls,
      widgetPrefs,
      demoPreset,
      activeTab,
      inspectorOpen,
    };
  } catch {
    return null;
  }
}

export function loadWorkspaceFromStorage(): WorkspaceProfile | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return null;
    return parseWorkspaceProfile(raw);
  } catch {
    return null;
  }
}

export function saveWorkspaceToStorage(state: {
  baudRate: number;
  baudMode?: AutoOrManual;
  bufferSize?: number;
  bufferMode?: AutoOrManual;
  sourceMode?: PersistedSourceMode;
  controls: ControlConfig[];
  widgetPrefs: Record<string, ChartType>;
  activeTab?: WorkspaceTab;
  inspectorOpen?: boolean;
}): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(WORKSPACE_STORAGE_KEY, serializeWorkspaceProfile(state));
  } catch {
    // Ignore storage quota errors
  }
}
