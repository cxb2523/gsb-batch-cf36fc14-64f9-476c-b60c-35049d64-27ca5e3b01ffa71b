/**
 * Pure Virtual Shield (HIL) domain module (v3.6.0).
 *
 * Strictly zero React/DOM/Node-Buffer imports so both browser bundles and
 * Node's native `--test` runner execute identically without shims.
 */

import { hasForbiddenKeysDeep, sanitizeRfString } from './rf.ts';

export const VS_MAX_LINE_LEN = 4096;
export const VS_MAX_SHIELD_JSON_BYTES = 32_768;
export const VS_MAX_LEDS = 8;
export const VS_MAX_BUTTONS = 8;
export const VS_MAX_SEG7_DIGITS = 8;
export const VS_MIN_SERVO_DEG = 0;
export const VS_MAX_SERVO_DEG = 180;
export const VS_MIN_SERVO_US = 500;
export const VS_MAX_SERVO_US = 2500;
export const VS_MIN_BUZZER_FREQ_HZ = 20;
export const VS_MAX_BUZZER_FREQ_HZ = 20_000;
export const VS_MAX_BUZZER_GAIN = 0.15;
export const VS_STORAGE_KEY = 'openserial_studio_shield_v1';

export type ShieldModuleId =
  | 'lcd'
  | 'leds'
  | 'seg7'
  | 'servo'
  | 'buttons'
  | 'sensors'
  | 'buzzer';

export const SHIELD_MODULE_ORDER: readonly ShieldModuleId[] = [
  'lcd',
  'leds',
  'seg7',
  'servo',
  'buttons',
  'sensors',
  'buzzer',
] as const;

export type ShieldPresetId =
  | 'lab_starter'
  | 'lcd_menu'
  | 'pwm_actuator'
  | 'iot_sensor';

export type LcdSize = '16x2' | '20x4';
export type LcdTheme = 'green' | 'blue' | 'oled';
export type ButtonPolarity = 'high' | 'low';
export type ButtonMode = 'momentary' | 'toggle';
export type SensorEncodingMode = 'phys' | 'adc12' | 'adc10';
export type SensorWaveform = 'manual' | 'sine' | 'ramp' | 'step' | 'noise';
export type SensorChannelId = 'temp' | 'hum' | 'lux' | 'dist' | 'p0' | 'p1';

export interface ShieldLayoutConfig {
  version: 1;
  presetId: ShieldPresetId;
  enabledModules: Record<ShieldModuleId, boolean>;
  lcdSize: LcdSize;
  lcdTheme: LcdTheme;
  ledCount: 4 | 8;
  showRgbLed: boolean;
  seg7Digits: 4 | 8;
  buttonCount: 4 | 8;
  buttonPolarity: ButtonPolarity;
  buttonMode: ButtonMode;
  sensorMode: SensorEncodingMode;
  sensorRateHz: number;
}

export interface ShieldPresetSpec {
  id: ShieldPresetId;
  name: string;
  description: string;
  layout: ShieldLayoutConfig;
}

export type LcdCommand =
  | { kind: 'replace'; lines: string[] }
  | {
      kind: 'op';
      op: 'clear' | 'print' | 'scroll_left' | 'scroll_right' | 'state';
      row?: number;
      col?: number;
      text?: string;
      backlight?: boolean;
      cursor?: boolean;
      blink?: boolean;
    };

export interface VirtualShieldBuzzerState {
  freq: number;
  on: boolean;
}

export interface VirtualShieldPatch {
  lcd?: LcdCommand;
  leds?: boolean[];
  rgb?: [number, number, number];
  seg7?: string;
  servoDeg?: number;
  buzzer?: Partial<VirtualShieldBuzzerState>;
}

export interface VirtualShieldOutputState {
  lcdRows: string[];
  lcdCursorRow: number;
  lcdCursorCol: number;
  lcdCursorVisible: boolean;
  lcdBlink: boolean;
  lcdBacklight: boolean;
  leds: boolean[];
  rgb: [number, number, number];
  seg7: string;
  servoDeg: number;
  buzzer: VirtualShieldBuzzerState;
  rxPacketCount: number;
  lastRxAtMs: number | null;
}

export interface Seg7Cell {
  char: string;
  dp: boolean;
  colon: boolean;
}

export interface ShieldSensorValues {
  temp: number;
  hum: number;
  lux: number;
  dist: number;
  p0: number;
  p1: number;
}

export interface ShieldButtonWirePayload {
  btn: number;
  state: 0 | 1;
  mask: number;
  pol: ButtonPolarity;
}

export interface ShieldSensorWirePayload {
  mode: SensorEncodingMode;
  temp: number;
  hum: number;
  lux: number;
  dist: number;
  echo_us?: number;
  p0: number;
  p1: number;
}

export const SENSOR_BOUNDS: Record<
  SensorChannelId,
  { label: string; unit: string; min: number; max: number; step: number }
> = {
  temp: { label: 'LM35 Temp', unit: '°C', min: -10, max: 150, step: 0.5 },
  hum: { label: 'DHT Humidity', unit: '%RH', min: 0, max: 100, step: 0.5 },
  lux: { label: 'LDR Light', unit: 'lx', min: 0, max: 1000, step: 5 },
  dist: { label: 'HC-SR04 Dist', unit: 'cm', min: 2, max: 400, step: 0.5 },
  p0: { label: 'Potentiometer P0', unit: '%', min: 0, max: 100, step: 1 },
  p1: { label: 'Potentiometer P1', unit: '%', min: 0, max: 100, step: 1 },
};

export const DEFAULT_SENSOR_VALUES: ShieldSensorValues = {
  temp: 25.0,
  hum: 55.0,
  lux: 450,
  dist: 30.0,
  p0: 50,
  p1: 25,
};

const VALID_MODULE_IDS = new Set<string>(SHIELD_MODULE_ORDER);
const VALID_PRESET_IDS = new Set<ShieldPresetId>([
  'lab_starter',
  'lcd_menu',
  'pwm_actuator',
  'iot_sensor',
]);

export const SHIELD_PRESETS: readonly ShieldPresetSpec[] = [
  {
    id: 'lab_starter',
    name: 'Lab Starter Shield',
    description: 'Balanced 16×2 LCD, 4 LEDs + RGB, 4-digit 7-Seg, Servo, Buttons & Sensors',
    layout: {
      version: 1,
      presetId: 'lab_starter',
      enabledModules: {
        lcd: true,
        leds: true,
        seg7: true,
        servo: true,
        buttons: true,
        sensors: true,
        buzzer: true,
      },
      lcdSize: '16x2',
      lcdTheme: 'green',
      ledCount: 4,
      showRgbLed: true,
      seg7Digits: 4,
      buttonCount: 4,
      buttonPolarity: 'high',
      buttonMode: 'momentary',
      sensorMode: 'phys',
      sensorRateHz: 10,
    },
  },
  {
    id: 'lcd_menu',
    name: 'LCD & Menu Console',
    description: '20×4 Blue LCD with Active-Low menu navigation buttons, status LEDs & buzzer',
    layout: {
      version: 1,
      presetId: 'lcd_menu',
      enabledModules: {
        lcd: true,
        leds: true,
        seg7: false,
        servo: false,
        buttons: true,
        sensors: false,
        buzzer: true,
      },
      lcdSize: '20x4',
      lcdTheme: 'blue',
      ledCount: 4,
      showRgbLed: false,
      seg7Digits: 4,
      buttonCount: 4,
      buttonPolarity: 'low',
      buttonMode: 'momentary',
      sensorMode: 'phys',
      sensorRateHz: 10,
    },
  },
  {
    id: 'pwm_actuator',
    name: 'PWM & Actuator Bench',
    description: 'Servo horn, 8 LEDs + RGB PWM, 7-Seg telemetry, 12-bit ADC pots & buzzer',
    layout: {
      version: 1,
      presetId: 'pwm_actuator',
      enabledModules: {
        lcd: false,
        leds: true,
        seg7: true,
        servo: true,
        buttons: true,
        sensors: true,
        buzzer: true,
      },
      lcdSize: '16x2',
      lcdTheme: 'oled',
      ledCount: 8,
      showRgbLed: true,
      seg7Digits: 4,
      buttonCount: 4,
      buttonPolarity: 'high',
      buttonMode: 'momentary',
      sensorMode: 'adc12',
      sensorRateHz: 15,
    },
  },
  {
    id: 'iot_sensor',
    name: 'IoT Sensor Lab',
    description: 'OLED 16×2 monitor, 7-Seg readout, environmental sensors & RGB indicator',
    layout: {
      version: 1,
      presetId: 'iot_sensor',
      enabledModules: {
        lcd: true,
        leds: true,
        seg7: true,
        servo: false,
        buttons: true,
        sensors: true,
        buzzer: false,
      },
      lcdSize: '16x2',
      lcdTheme: 'oled',
      ledCount: 4,
      showRgbLed: true,
      seg7Digits: 4,
      buttonCount: 4,
      buttonPolarity: 'high',
      buttonMode: 'momentary',
      sensorMode: 'phys',
      sensorRateHz: 10,
    },
  },
];

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clampInt(v: number, min: number, max: number): number {
  return Math.round(clampNum(v, min, max));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function getPresetLayout(presetId: ShieldPresetId): ShieldLayoutConfig {
  const found = SHIELD_PRESETS.find((p) => p.id === presetId) ?? SHIELD_PRESETS[0];
  return {
    ...found.layout,
    enabledModules: { ...found.layout.enabledModules },
  };
}

export function getLcdDimensions(size: LcdSize): { rows: number; cols: number } {
  return size === '20x4' ? { rows: 4, cols: 20 } : { rows: 2, cols: 16 };
}

function formatCodePointsToWidth(raw: string, cols: number): string {
  const chars = Array.from(raw);
  if (chars.length >= cols) {
    return chars.slice(0, cols).join('');
  }
  return raw + ' '.repeat(cols - chars.length);
}

export function resizeLcdRows(rows: readonly string[], size: LcdSize): string[] {
  const { rows: rowCount, cols } = getLcdDimensions(size);
  const out: string[] = [];
  for (let r = 0; r < rowCount; r++) {
    out.push(formatCodePointsToWidth(rows[r] ?? '', cols));
  }
  return out;
}

export function createInitialShieldOutputState(lcdSize: LcdSize = '16x2'): VirtualShieldOutputState {
  return {
    lcdRows: resizeLcdRows([], lcdSize),
    lcdCursorRow: 0,
    lcdCursorCol: 0,
    lcdCursorVisible: false,
    lcdBlink: false,
    lcdBacklight: true,
    leds: Array<boolean>(VS_MAX_LEDS).fill(false),
    rgb: [0, 0, 0],
    seg7: '',
    servoDeg: 90,
    buzzer: { freq: 0, on: false },
    rxPacketCount: 0,
    lastRxAtMs: null,
  };
}

function parseLcdCommand(raw: unknown): LcdCommand | null {
  if (Array.isArray(raw)) {
    const lines: string[] = [];
    for (let i = 0; i < Math.min(4, raw.length); i++) {
      const item = raw[i];
      if (typeof item === 'string') {
        lines.push(sanitizeRfString(item, 80));
      } else if (typeof item === 'number' && Number.isFinite(item)) {
        lines.push(String(item));
      } else {
        lines.push('');
      }
    }
    return { kind: 'replace', lines };
  }

  if (!isPlainObject(raw)) return null;

  const rawOp = raw.op;
  let op: Extract<LcdCommand, { kind: 'op' }>['op'] | null = null;
  if (
    rawOp === 'clear' ||
    rawOp === 'print' ||
    rawOp === 'scroll_left' ||
    rawOp === 'scroll_right'
  ) {
    op = rawOp;
  } else if (rawOp === undefined && typeof raw.text === 'string') {
    op = 'print';
  } else if (
    rawOp === undefined &&
    (typeof raw.backlight === 'boolean' ||
      typeof raw.cursor === 'boolean' ||
      typeof raw.blink === 'boolean')
  ) {
    op = 'state';
  }

  if (!op) return null;

  const cmd: Extract<LcdCommand, { kind: 'op' }> = { kind: 'op', op };
  if (op === 'print') {
    if (typeof raw.text !== 'string' && typeof raw.text !== 'number') return null;
    const text =
      typeof raw.text === 'string'
        ? sanitizeRfString(raw.text, 80)
        : Number.isFinite(raw.text)
          ? String(raw.text)
          : '';
    const row =
      typeof raw.row === 'number' && Number.isFinite(raw.row) ? Math.trunc(raw.row) : 0;
    const col =
      typeof raw.col === 'number' && Number.isFinite(raw.col) ? Math.trunc(raw.col) : 0;
    cmd.row = row;
    cmd.col = col;
    cmd.text = text;
  }

  if (typeof raw.backlight === 'boolean') cmd.backlight = raw.backlight;
  if (typeof raw.cursor === 'boolean') cmd.cursor = raw.cursor;
  if (typeof raw.blink === 'boolean') cmd.blink = raw.blink;
  return cmd;
}

function parseLedsPatch(vs: Record<string, unknown>): boolean[] | undefined {
  if (Array.isArray(vs.leds)) {
    const leds = Array<boolean>(VS_MAX_LEDS).fill(false);
    let anyValid = false;
    for (let i = 0; i < Math.min(VS_MAX_LEDS, vs.leds.length); i++) {
      const item = vs.leds[i];
      if (typeof item === 'boolean') {
        leds[i] = item;
        anyValid = true;
      } else if (typeof item === 'number' && Number.isFinite(item)) {
        leds[i] = item !== 0;
        anyValid = true;
      }
    }
    return anyValid || vs.leds.length === 0 ? leds : undefined;
  }

  if (
    typeof vs.led_mask === 'number' &&
    Number.isFinite(vs.led_mask) &&
    vs.led_mask >= 0
  ) {
    const mask = Math.trunc(vs.led_mask) & 0xff;
    const leds = Array<boolean>(VS_MAX_LEDS).fill(false);
    for (let i = 0; i < VS_MAX_LEDS; i++) {
      leds[i] = Boolean((mask >> i) & 1);
    }
    return leds;
  }

  return undefined;
}

function parseRgbPatch(raw: unknown): [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 3) return undefined;
  const [r, g, b] = raw;
  if (
    typeof r !== 'number' ||
    !Number.isFinite(r) ||
    typeof g !== 'number' ||
    !Number.isFinite(g) ||
    typeof b !== 'number' ||
    !Number.isFinite(b)
  ) {
    return undefined;
  }
  return [clampInt(r, 0, 255), clampInt(g, 0, 255), clampInt(b, 0, 255)];
}

function parseSeg7Patch(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return sanitizeRfString(raw, 24);
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(Object.is(raw, -0) ? 0 : raw);
  }
  return undefined;
}

function parseBuzzerPatch(raw: unknown): Partial<VirtualShieldBuzzerState> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Partial<VirtualShieldBuzzerState> = {};
  let hasField = false;

  if (typeof raw.freq === 'number' && Number.isFinite(raw.freq)) {
    if (raw.freq <= 0) {
      out.freq = 0;
      out.on = false;
    } else {
      out.freq = clampInt(raw.freq, VS_MIN_BUZZER_FREQ_HZ, VS_MAX_BUZZER_FREQ_HZ);
    }
    hasField = true;
  }

  if (typeof raw.on === 'boolean') {
    out.on = raw.on && out.freq !== 0;
    hasField = true;
  }

  return hasField ? out : undefined;
}

/**
 * Parses and validates an incoming MCU `{"vs": ...}` NDJSON line.
 * Rejects oversized lines, `__proto__` / `constructor` / `prototype` keys, and non-finite numbers.
 */
export function parseVirtualShieldEvent(rawLine: string): VirtualShieldPatch | null {
  if (!rawLine || rawLine.length > VS_MAX_LINE_LEN) return null;
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}') || !trimmed.includes('"vs"')) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;
  if (hasForbiddenKeysDeep(parsed)) return null;

  const vs = parsed.vs;
  if (!isPlainObject(vs)) return null;

  const patch: VirtualShieldPatch = {};
  let hasAny = false;

  if (vs.lcd !== undefined) {
    const lcd = parseLcdCommand(vs.lcd);
    if (lcd) {
      patch.lcd = lcd;
      hasAny = true;
    }
  }

  const leds = parseLedsPatch(vs);
  if (leds) {
    patch.leds = leds;
    hasAny = true;
  }

  if (vs.rgb !== undefined) {
    const rgb = parseRgbPatch(vs.rgb);
    if (rgb) {
      patch.rgb = rgb;
      hasAny = true;
    }
  }

  if (vs.seg7 !== undefined) {
    const seg7 = parseSeg7Patch(vs.seg7);
    if (seg7 !== undefined) {
      patch.seg7 = seg7;
      hasAny = true;
    }
  }

  if (typeof vs.servo === 'number' && Number.isFinite(vs.servo)) {
    patch.servoDeg = clampNum(vs.servo, VS_MIN_SERVO_DEG, VS_MAX_SERVO_DEG);
    hasAny = true;
  }

  if (vs.buzzer !== undefined) {
    const buzzer = parseBuzzerPatch(vs.buzzer);
    if (buzzer) {
      patch.buzzer = buzzer;
      hasAny = true;
    }
  }

  return hasAny ? patch : null;
}

function applyLcdCommand(
  state: VirtualShieldOutputState,
  cmd: LcdCommand,
  lcdSize: LcdSize,
): Pick<
  VirtualShieldOutputState,
  'lcdRows' | 'lcdCursorRow' | 'lcdCursorCol' | 'lcdCursorVisible' | 'lcdBlink' | 'lcdBacklight'
> {
  const { rows, cols } = getLcdDimensions(lcdSize);
  let nextRows = resizeLcdRows(state.lcdRows, lcdSize);
  let cursorRow = clampInt(state.lcdCursorRow, 0, Math.max(0, rows - 1));
  let cursorCol = clampInt(state.lcdCursorCol, 0, Math.max(0, cols - 1));
  let cursorVisible = state.lcdCursorVisible;
  let blink = state.lcdBlink;
  let backlight = state.lcdBacklight;

  if (cmd.kind === 'replace') {
    nextRows = resizeLcdRows(cmd.lines, lcdSize);
    cursorRow = 0;
    cursorCol = 0;
  } else {
    if (typeof cmd.backlight === 'boolean') backlight = cmd.backlight;
    if (typeof cmd.cursor === 'boolean') cursorVisible = cmd.cursor;
    if (typeof cmd.blink === 'boolean') blink = cmd.blink;

    if (cmd.op === 'clear') {
      nextRows = resizeLcdRows([], lcdSize);
      cursorRow = 0;
      cursorCol = 0;
    } else if (cmd.op === 'scroll_left') {
      nextRows = nextRows.map((line) => {
        const chars = Array.from(line);
        return chars.slice(1).join('') + ' ';
      });
    } else if (cmd.op === 'scroll_right') {
      nextRows = nextRows.map((line) => {
        const chars = Array.from(line);
        return ' ' + chars.slice(0, Math.max(0, cols - 1)).join('');
      });
    } else if (cmd.op === 'print' && cmd.text !== undefined) {
      const targetRow = cmd.row ?? 0;
      const rawCol = cmd.col ?? 0;
      if (targetRow >= 0 && targetRow < rows && rawCol < cols) {
        const textChars = Array.from(cmd.text);
        const skipLeft = rawCol < 0 ? -rawCol : 0;
        const startCol = Math.max(0, rawCol);
        const rowChars = Array.from(nextRows[targetRow]);
        let writeIdx = startCol;
        for (let i = skipLeft; i < textChars.length && writeIdx < cols; i++, writeIdx++) {
          rowChars[writeIdx] = textChars[i];
        }
        nextRows[targetRow] = rowChars.join('');
        cursorRow = targetRow;
        cursorCol = Math.min(cols - 1, writeIdx);
      }
    }
  }

  return {
    lcdRows: nextRows,
    lcdCursorRow: cursorRow,
    lcdCursorCol: cursorCol,
    lcdCursorVisible: cursorVisible,
    lcdBlink: blink,
    lcdBacklight: backlight,
  };
}

export function applyVirtualShieldPatch(
  state: VirtualShieldOutputState,
  patch: VirtualShieldPatch,
  lcdSize: LcdSize = '16x2',
  nowMs: number = Date.now(),
): VirtualShieldOutputState {
  const lcdUpdate = patch.lcd
    ? applyLcdCommand(state, patch.lcd, lcdSize)
    : {
        lcdRows: resizeLcdRows(state.lcdRows, lcdSize),
        lcdCursorRow: state.lcdCursorRow,
        lcdCursorCol: state.lcdCursorCol,
        lcdCursorVisible: state.lcdCursorVisible,
        lcdBlink: state.lcdBlink,
        lcdBacklight: state.lcdBacklight,
      };

  const nextBuzzer: VirtualShieldBuzzerState = patch.buzzer
    ? {
        freq: patch.buzzer.freq ?? state.buzzer.freq,
        on: patch.buzzer.on ?? state.buzzer.on,
      }
    : state.buzzer;

  return {
    ...lcdUpdate,
    leds: patch.leds ? [...patch.leds] : state.leds,
    rgb: patch.rgb ? [patch.rgb[0], patch.rgb[1], patch.rgb[2]] : state.rgb,
    seg7: patch.seg7 !== undefined ? patch.seg7 : state.seg7,
    servoDeg: patch.servoDeg !== undefined ? patch.servoDeg : state.servoDeg,
    buzzer: nextBuzzer,
    rxPacketCount: state.rxPacketCount + 1,
    lastRxAtMs: nowMs,
  };
}

export function applyVirtualShieldBatch(
  state: VirtualShieldOutputState,
  patches: readonly VirtualShieldPatch[],
  lcdSize: LcdSize = '16x2',
  nowMs: number = Date.now(),
): VirtualShieldOutputState {
  let current = state;
  for (let i = 0; i < patches.length; i++) {
    current = applyVirtualShieldPatch(current, patches[i], lcdSize, nowMs);
  }
  return current;
}

const SEG7_CHAR_RE = /^[0-9A-Za-z\-_ ]$/;

/**
 * Splits a 7-segment display string (e.g. "12.34", "5.2", "12:30") into fixed digit cells,
 * attaching `.` and `:` markers onto the preceding digit instead of wasting digit slots.
 */
export function parseSeg7Cells(rawText: string, digitCount: 4 | 8): Seg7Cell[] {
  const clean = sanitizeRfString(rawText, 24);
  const parsed: Seg7Cell[] = [];

  for (const ch of clean) {
    if (ch === '.') {
      const last = parsed[parsed.length - 1];
      if (last && !last.dp) {
        last.dp = true;
      } else {
        parsed.push({ char: ' ', dp: true, colon: false });
      }
    } else if (ch === ':') {
      const last = parsed[parsed.length - 1];
      if (last && !last.colon) {
        last.colon = true;
      } else {
        parsed.push({ char: ' ', dp: false, colon: true });
      }
    } else if (SEG7_CHAR_RE.test(ch)) {
      parsed.push({ char: ch, dp: false, colon: false });
    }
  }

  if (parsed.length >= digitCount) {
    return parsed.slice(0, digitCount);
  }

  const paddingCount = digitCount - parsed.length;
  const padded: Seg7Cell[] = [];
  for (let i = 0; i < paddingCount; i++) {
    padded.push({ char: ' ', dp: false, colon: false });
  }
  return padded.concat(parsed);
}

export function servoDegToPulseUs(deg: number): number {
  const safeDeg = Number.isFinite(deg) ? clampNum(deg, VS_MIN_SERVO_DEG, VS_MAX_SERVO_DEG) : 90;
  return Math.round(
    VS_MIN_SERVO_US + (safeDeg / VS_MAX_SERVO_DEG) * (VS_MAX_SERVO_US - VS_MIN_SERVO_US),
  );
}

/**
 * Computes physical pin-level bitmask for Active-High or Active-Low (GPIO_PULLUP) buttons.
 * - Active-High: pressed=1, released=0 (all released -> 0x00)
 * - Active-Low:  pressed=0, released=1 with width buttonCount (all released -> 0x0F or 0xFF)
 */
export function computeButtonMask(
  pressedStates: readonly boolean[],
  buttonCount: 4 | 8,
  polarity: ButtonPolarity,
): number {
  let mask = 0;
  for (let i = 0; i < buttonCount; i++) {
    const isPressed = Boolean(pressedStates[i]);
    const pinLevel = polarity === 'low' ? !isPressed : isPressed;
    if (pinLevel) {
      mask |= 1 << i;
    }
  }
  return mask;
}

export function buildShieldButtonPayload(
  buttonIndex: number,
  pressed: boolean,
  pressedStates: readonly boolean[],
  buttonCount: 4 | 8,
  polarity: ButtonPolarity,
): ShieldButtonWirePayload {
  const btn = clampInt(buttonIndex, 0, buttonCount - 1);
  const state: 0 | 1 = polarity === 'low' ? (pressed ? 0 : 1) : pressed ? 1 : 0;
  const mask = computeButtonMask(pressedStates, buttonCount, polarity);
  return { btn, state, mask, pol: polarity };
}

export function buildShieldButtonCommand(
  buttonIndex: number,
  pressed: boolean,
  pressedStates: readonly boolean[],
  buttonCount: 4 | 8,
  polarity: ButtonPolarity,
): string {
  const payload = buildShieldButtonPayload(
    buttonIndex,
    pressed,
    pressedStates,
    buttonCount,
    polarity,
  );
  return `${JSON.stringify({ vs_in: payload })}\n`;
}

function roundDecimal(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function clampSensorValues(sensors: Partial<ShieldSensorValues>): ShieldSensorValues {
  const safeVal = (raw: unknown, key: SensorChannelId): number => {
    const bounds = SENSOR_BOUNDS[key];
    const fallback = DEFAULT_SENSOR_VALUES[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
    return clampNum(raw, bounds.min, bounds.max);
  };

  return {
    temp: roundDecimal(safeVal(sensors.temp, 'temp'), 2),
    hum: roundDecimal(safeVal(sensors.hum, 'hum'), 2),
    lux: roundDecimal(safeVal(sensors.lux, 'lux'), 1),
    dist: roundDecimal(safeVal(sensors.dist, 'dist'), 2),
    p0: roundDecimal(safeVal(sensors.p0, 'p0'), 1),
    p1: roundDecimal(safeVal(sensors.p1, 'p1'), 1),
  };
}

/**
 * Converts virtual sensor & potentiometer state to flat `vs_in` wire payload.
 * Digital sensors (`hum`, `dist`) remain in physical units, with `echo_us` included in ADC modes.
 */
export function encodeShieldSensorsPayload(
  sensors: ShieldSensorValues,
  mode: SensorEncodingMode,
): ShieldSensorWirePayload {
  const s = clampSensorValues(sensors);

  if (mode === 'phys') {
    return {
      mode: 'phys',
      temp: s.temp,
      hum: s.hum,
      lux: s.lux,
      dist: s.dist,
      p0: s.p0,
      p1: s.p1,
    };
  }

  const maxCounts = mode === 'adc12' ? 4095 : 1023;
  const vref = mode === 'adc12' ? 3.3 : 5.0;

  return {
    mode,
    temp: clampInt((Math.max(0, s.temp) * 0.01 / vref) * maxCounts, 0, maxCounts),
    hum: s.hum,
    lux: clampInt((s.lux / 1000) * maxCounts, 0, maxCounts),
    dist: s.dist,
    echo_us: Math.round(s.dist * 58.2),
    p0: clampInt((s.p0 / 100) * maxCounts, 0, maxCounts),
    p1: clampInt((s.p1 / 100) * maxCounts, 0, maxCounts),
  };
}

export function buildShieldSensorsCommand(
  sensors: ShieldSensorValues,
  mode: SensorEncodingMode,
): string {
  const payload = encodeShieldSensorsPayload(sensors, mode);
  return `${JSON.stringify({ vs_in: payload })}\n`;
}

export function evaluateSensorWaveform(
  waveform: SensorWaveform,
  tSec: number,
  min: number,
  max: number,
  manualValue: number,
  periodSec = 4,
): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 1;
  const safeManual = clampNum(Number.isFinite(manualValue) ? manualValue : safeMin, safeMin, safeMax);

  if (waveform === 'manual' || !Number.isFinite(tSec)) {
    return safeManual;
  }

  const safePeriod = Number.isFinite(periodSec) && periodSec > 0.1 ? periodSec : 4;
  const phase = (((tSec / safePeriod) % 1) + 1) % 1;
  const span = safeMax - safeMin;

  if (waveform === 'sine') {
    const v = safeMin + span * (0.5 + 0.5 * Math.sin(2 * Math.PI * phase));
    return clampNum(v, safeMin, safeMax);
  }
  if (waveform === 'ramp') {
    const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2;
    return clampNum(safeMin + span * tri, safeMin, safeMax);
  }
  if (waveform === 'step') {
    const low = safeMin + span * 0.2;
    const high = safeMin + span * 0.8;
    return phase < 0.5 ? low : high;
  }
  // Deterministic bounded noise around manualValue
  const jitter =
    0.5 * Math.sin(tSec * 17.3) + 0.3 * Math.cos(tSec * 31.7) + 0.2 * Math.sin(tSec * 53.1);
  return clampNum(safeManual + jitter * span * 0.15, safeMin, safeMax);
}

export function serializeShieldLayoutJson(layout: ShieldLayoutConfig): string {
  return JSON.stringify(layout, null, 2);
}

export function parseShieldLayoutJson(rawJson: string): ShieldLayoutConfig | null {
  if (!rawJson || typeof rawJson !== 'string' || rawJson.length > VS_MAX_SHIELD_JSON_BYTES) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed) || hasForbiddenKeysDeep(parsed)) {
    return null;
  }
  if (parsed.version !== 1) {
    return null;
  }

  const presetId: ShieldPresetId = VALID_PRESET_IDS.has(parsed.presetId as ShieldPresetId)
    ? (parsed.presetId as ShieldPresetId)
    : 'lab_starter';
  const base = getPresetLayout(presetId);

  if (parsed.enabledModules !== undefined && !isPlainObject(parsed.enabledModules)) {
    return null;
  }

  const enabledModules = { ...base.enabledModules };
  if (isPlainObject(parsed.enabledModules)) {
    for (const [key, val] of Object.entries(parsed.enabledModules)) {
      if (VALID_MODULE_IDS.has(key) && typeof val === 'boolean') {
        enabledModules[key as ShieldModuleId] = val;
      }
    }
  }

  const lcdSize: LcdSize = parsed.lcdSize === '20x4' ? '20x4' : parsed.lcdSize === '16x2' ? '16x2' : base.lcdSize;
  const lcdTheme: LcdTheme =
    parsed.lcdTheme === 'green' || parsed.lcdTheme === 'blue' || parsed.lcdTheme === 'oled'
      ? parsed.lcdTheme
      : base.lcdTheme;
  const ledCount: 4 | 8 = parsed.ledCount === 8 ? 8 : parsed.ledCount === 4 ? 4 : base.ledCount;
  const showRgbLed = typeof parsed.showRgbLed === 'boolean' ? parsed.showRgbLed : base.showRgbLed;
  const seg7Digits: 4 | 8 =
    parsed.seg7Digits === 8 ? 8 : parsed.seg7Digits === 4 ? 4 : base.seg7Digits;
  const buttonCount: 4 | 8 =
    parsed.buttonCount === 8 ? 8 : parsed.buttonCount === 4 ? 4 : base.buttonCount;
  const buttonPolarity: ButtonPolarity =
    parsed.buttonPolarity === 'low' || parsed.buttonPolarity === 'high'
      ? parsed.buttonPolarity
      : base.buttonPolarity;
  const buttonMode: ButtonMode =
    parsed.buttonMode === 'toggle' || parsed.buttonMode === 'momentary'
      ? parsed.buttonMode
      : base.buttonMode;
  const sensorMode: SensorEncodingMode =
    parsed.sensorMode === 'phys' || parsed.sensorMode === 'adc12' || parsed.sensorMode === 'adc10'
      ? parsed.sensorMode
      : base.sensorMode;
  const sensorRateHz =
    typeof parsed.sensorRateHz === 'number' && Number.isFinite(parsed.sensorRateHz)
      ? clampInt(parsed.sensorRateHz, 1, 20)
      : base.sensorRateHz;

  return {
    version: 1,
    presetId,
    enabledModules,
    lcdSize,
    lcdTheme,
    ledCount,
    showRgbLed,
    seg7Digits,
    buttonCount,
    buttonPolarity,
    buttonMode,
    sensorMode,
    sensorRateHz,
  };
}

/**
 * Dual-priority TX scheduler for Virtual Shield:
 * - Push buttons: 0 ms immediate dispatch (never coalesced or dropped)
 * - Analog/environment sensors: throttled to 10-20 Hz with trailing-edge coalesce
 */
export class ShieldTxScheduler {
  private readonly writeFn: (line: string) => void;
  private lastSensorSentAtMs: number | null = null;
  private pendingBuilder: (() => string) | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(writeFn: (line: string) => void) {
    this.writeFn = writeFn;
  }

  sendButton(line: string): void {
    this.writeFn(line);
  }

  flushSensorsNow(line: string, nowMs: number = Date.now()): void {
    this.cancelPending();
    this.lastSensorSentAtMs = nowMs;
    this.writeFn(line);
  }

  scheduleSensors(lineBuilder: () => string, rateHz: number, nowMs: number = Date.now()): void {
    const safeRate = clampInt(Number.isFinite(rateHz) ? rateHz : 10, 1, 20);
    const minIntervalMs = Math.round(1000 / safeRate);

    if (
      this.lastSensorSentAtMs === null ||
      nowMs - this.lastSensorSentAtMs >= minIntervalMs
    ) {
      this.cancelPending();
      this.lastSensorSentAtMs = nowMs;
      this.writeFn(lineBuilder());
      return;
    }

    this.pendingBuilder = lineBuilder;
    if (this.pendingTimer === null) {
      const remainingMs = Math.max(1, minIntervalMs - (nowMs - this.lastSensorSentAtMs));
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        const builder = this.pendingBuilder;
        this.pendingBuilder = null;
        if (builder) {
          this.lastSensorSentAtMs = Date.now();
          this.writeFn(builder());
        }
      }, remainingMs);
    }
  }

  cancelPending(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.pendingBuilder = null;
  }

  dispose(): void {
    this.cancelPending();
    this.lastSensorSentAtMs = null;
  }
}
