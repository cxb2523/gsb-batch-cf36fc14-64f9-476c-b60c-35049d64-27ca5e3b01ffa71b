import type { WorkspaceTab } from './workspace.ts';

export type StudioCapability =
  | 'telemetry'
  | 'rf_wifi'
  | 'rf_ble'
  | 'shield'
  | 'framebuffer';

export type StudioTabMode =
  | 'telemetry'
  | 'wireless'
  | 'shield'
  | 'framebuffer'
  | 'all';

export type StudioModeOverride = 'auto' | 'all' | 'off';

export interface StudioDeviceState {
  proto: number;
  board: string;
  mode: StudioTabMode;
  caps: StudioCapability[];
  version?: string;
  detectedAt: number;
}

export interface TabSupportResult {
  supported: boolean;
  reason?: string;
}

export const STUDIO_CAPABILITIES: readonly StudioCapability[] = [
  'telemetry',
  'rf_wifi',
  'rf_ble',
  'shield',
  'framebuffer',
] as const;

export const STUDIO_TAB_MODES: readonly StudioTabMode[] = [
  'telemetry',
  'wireless',
  'shield',
  'framebuffer',
  'all',
] as const;

const VALID_CAPABILITIES = new Set<StudioCapability>(STUDIO_CAPABILITIES);
const VALID_MODES = new Set<StudioTabMode>(STUDIO_TAB_MODES);
const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_ANNOUNCEMENT_LINE_LEN = 2048;
const MAX_BOARD_NAME_LEN = 48;
const MAX_VERSION_LEN = 24;
const MAX_CAPS_COUNT = 8;

function sanitizeAsciiText(raw: string, maxLen: number): string {
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out.trim();
}

function isSafePlainObject(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const keys = Object.getOwnPropertyNames(val);
  for (let i = 0; i < keys.length; i++) {
    if (DANGEROUS_OBJECT_KEYS.has(keys[i])) return false;
  }
  return true;
}

/**
 * Parses an incoming `{"os_studio":{...}}` runtime announcement frame emitted by
 * All-in-One MCU firmware. Returns null for unrelated lines or malformed/unsafe JSON.
 */
export function parseStudioAnnouncement(rawLine: string, now = Date.now()): StudioDeviceState | null {
  if (!rawLine || rawLine.length > MAX_ANNOUNCEMENT_LINE_LEN) return null;
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}') || !trimmed.includes('"os_studio"')) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isSafePlainObject(parsed)) return null;
  const envelope = parsed.os_studio;
  if (!isSafePlainObject(envelope)) return null;

  let proto = 1;
  if (envelope.proto !== undefined) {
    if (typeof envelope.proto !== 'number' || !Number.isInteger(envelope.proto) || envelope.proto < 1 || envelope.proto > 100) {
      return null;
    }
    proto = envelope.proto;
  }

  const board =
    typeof envelope.board === 'string'
      ? sanitizeAsciiText(envelope.board, MAX_BOARD_NAME_LEN) || 'Unknown MCU'
      : 'Unknown MCU';

  let mode: StudioTabMode = 'telemetry';
  if (typeof envelope.mode === 'string' && VALID_MODES.has(envelope.mode as StudioTabMode)) {
    mode = envelope.mode as StudioTabMode;
  }

  const caps: StudioCapability[] = [];
  const seenCaps = new Set<StudioCapability>();
  if (Array.isArray(envelope.caps)) {
    const limit = Math.min(envelope.caps.length, MAX_CAPS_COUNT);
    for (let i = 0; i < limit; i++) {
      const cap = envelope.caps[i];
      if (typeof cap === 'string' && VALID_CAPABILITIES.has(cap as StudioCapability)) {
        const validCap = cap as StudioCapability;
        if (!seenCaps.has(validCap)) {
          seenCaps.add(validCap);
          caps.push(validCap);
        }
      }
    }
  } else if (envelope.caps === undefined) {
    caps.push('telemetry');
  }

  const version =
    typeof envelope.version === 'string'
      ? sanitizeAsciiText(envelope.version, MAX_VERSION_LEN) || undefined
      : undefined;

  return {
    proto,
    board,
    mode,
    caps,
    ...(version ? { version } : {}),
    detectedAt: now,
  };
}

export function mapWorkspaceTabToMode(tab: WorkspaceTab): StudioTabMode | null {
  switch (tab) {
    case 'telemetry':
      return 'telemetry';
    case 'wireless':
      return 'wireless';
    case 'shield':
      return 'shield';
    case 'framebuffer':
      return 'framebuffer';
    case 'console':
    case 'controls':
      return null;
  }
}

export function isTabSupportedByCaps(tab: WorkspaceTab, caps: readonly StudioCapability[]): TabSupportResult {
  switch (tab) {
    case 'telemetry':
      return caps.includes('telemetry')
        ? { supported: true }
        : { supported: false, reason: 'Connected firmware did not advertise Telemetry streaming.' };
    case 'wireless':
      return caps.includes('rf_wifi') || caps.includes('rf_ble')
        ? { supported: true }
        : { supported: false, reason: 'Connected board/firmware has no Wi-Fi or BLE radio support.' };
    case 'shield':
      return caps.includes('shield')
        ? { supported: true }
        : { supported: false, reason: 'Connected firmware did not advertise Virtual Shield support.' };
    case 'framebuffer':
      return caps.includes('framebuffer')
        ? { supported: true }
        : { supported: false, reason: 'Connected firmware did not advertise Framebuffer pixel streaming.' };
    case 'console':
    case 'controls':
      return { supported: true };
  }
}

export function describePartialCapabilities(tab: WorkspaceTab, caps: readonly StudioCapability[]): string | null {
  if (tab !== 'wireless') return null;
  const hasWifi = caps.includes('rf_wifi');
  const hasBle = caps.includes('rf_ble');
  if (hasWifi && !hasBle) {
    return 'Hardware note: 2.4 GHz Wi-Fi is supported on this chip; BLE radio is unavailable.';
  }
  if (!hasWifi && hasBle) {
    return 'Hardware note: BLE is supported on this chip; Wi-Fi radio is unavailable.';
  }
  return null;
}

export function buildTabModeCommand(mode: StudioTabMode): string {
  return `${JSON.stringify({ cmd: 'tab_mode', tab: mode })}\n`;
}

export function buildStudioHelloCommand(): string {
  return '{"cmd":"studio_hello"}\n';
}

export function resolveDesiredStudioMode(
  activeTab: WorkspaceTab,
  override: StudioModeOverride,
): StudioTabMode | null {
  if (override === 'off') return null;
  if (override === 'all') return 'all';
  return mapWorkspaceTabToMode(activeTab);
}

/**
 * True when switching into this Studio mode activates MCU Wi-Fi/BLE radios.
 */
export function isRadioStudioMode(mode: StudioTabMode): boolean {
  return mode === 'wireless' || mode === 'all';
}

/**
 * Circuit breaker predicate preventing infinite `E BOD -> reboot -> Auto-Sync`
 * boot loops when a weak USB cable/port cannot sustain radio startup.
 */
export function shouldBlockRadioAutoSync(
  desiredMode: StudioTabMode | null,
  radioBrownoutTripped: boolean,
): boolean {
  return Boolean(radioBrownoutTripped && desiredMode !== null && isRadioStudioMode(desiredMode));
}

export interface RadioBreakerViewInput {
  radioBrownoutTripped: boolean;
  studioDevice: StudioDeviceState | null;
  activeTab: WorkspaceTab;
  studioModeOverride: StudioModeOverride;
}

/**
 * Canonical view predicate for whether the Radio Auto-Sync circuit breaker
 * is currently blocking the active tab/override configuration.
 */
export function isRadioBreakerActiveForView({
  radioBrownoutTripped,
  studioDevice,
  activeTab,
  studioModeOverride,
}: RadioBreakerViewInput): boolean {
  if (!radioBrownoutTripped || !studioDevice) return false;
  const desiredMode = resolveDesiredStudioMode(activeTab, studioModeOverride);
  if (!shouldBlockRadioAutoSync(desiredMode, radioBrownoutTripped)) return false;
  if (studioModeOverride === 'auto' && !isTabSupportedByCaps(activeTab, studioDevice.caps).supported) {
    return false;
  }
  return true;
}

export function resolveStudioDeviceOnStatus(
  status: string,
  current: StudioDeviceState | null,
): StudioDeviceState | null {
  return status === 'disconnected' ? null : current;
}
