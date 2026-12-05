export type SerialProtocol = 'json' | 'plotter' | 'csv';

export interface DataPoint {
  time: string;
  timestamp: number;
  value: number;
  hardwareTimestampUs?: number;
  sampleSeq?: number;
}

export interface WidgetConfig {
  id: string;
  value: number | string | boolean;
  label: string;
  type: 'chart' | 'gauge' | 'text' | 'boolean';
  unit?: string;
  displayType?: 'line' | 'bar' | 'gauge' | 'text';
  protocol?: SerialProtocol;
  history: DataPoint[];
}

export interface ParsedTelemetryFrame {
  protocol: SerialProtocol;
  values: Record<string, number | string | boolean>;
  units: Record<string, string>;
  timestamp: number;
  hardwareTimestampUs?: number;
  sampleSeq?: number;
}

const MAX_DEFAULT_HISTORY = 128;

const KNOWN_UNIT_SUFFIXES: Array<[RegExp, string]> = [
  [/_degc$/i, '°C'],
  [/_c$/i, '°C'],
  [/_f$/i, '°F'],
  [/_pct$/i, '%'],
  [/_percent$/i, '%'],
  [/_mv$/i, 'mV'],
  [/_v$/i, 'V'],
  [/_ma$/i, 'mA'],
  [/_a$/i, 'A'],
  [/_khz$/i, 'kHz'],
  [/_hz$/i, 'Hz'],
  [/_rpm$/i, 'RPM'],
  [/_hpa$/i, 'hPa'],
  [/_pa$/i, 'Pa'],
  [/_dbm$/i, 'dBm'],
  [/_db$/i, 'dB'],
  [/_ms$/i, 'ms'],
  [/_cm$/i, 'cm'],
  [/_mm$/i, 'mm'],
];

export function inferUnitFromKey(key: string): string | undefined {
  for (const [pattern, unit] of KNOWN_UNIT_SUFFIXES) {
    if (pattern.test(key)) {
      return unit;
    }
  }
  const lower = key.toLowerCase();
  if (lower === 'temp' || lower === 'temperature' || lower.endsWith('.temp')) return '°C';
  if (lower === 'humid' || lower === 'humidity' || lower.endsWith('.humidity')) return '%';
  if (lower === 'vbat' || lower === 'voltage' || lower === 'vrms' || lower === 'vcc') return 'V';
  if (lower === 'current' || lower === 'irms') return 'A';
  if (lower === 'rssi') return 'dBm';
  return undefined;
}

function formatTimeLabel(timestamp: number): string {
  const d = new Date(timestamp);
  const secs = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${secs}.${ms}`;
}

export const MAX_PARSE_LINE_LEN = 8192;
export const MAX_WIDGET_CHANNELS = 64;

const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeTelemetryKey(key: string): boolean {
  if (!key || key.length > 96) return false;
  for (const part of key.split('.')) {
    if (!part || DANGEROUS_OBJECT_KEYS.has(part)) return false;
  }
  return true;
}

function flattenJsonPayload(
  obj: Record<string, unknown>,
  prefix = '',
  depth = 0,
  valuesOut: Record<string, number | string | boolean> = {},
  unitsOut: Record<string, string> = {}
): void {
  if (depth > 3) return;

  for (const [rawKey, rawVal] of Object.entries(obj)) {
    if (DANGEROUS_OBJECT_KEYS.has(rawKey)) continue;
    const key = prefix ? `${prefix}.${rawKey}` : rawKey;
    if (!isSafeTelemetryKey(key)) continue;

    if (rawVal === null || rawVal === undefined) continue;

    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      valuesOut[key] = rawVal;
      const inferred = inferUnitFromKey(key);
      if (inferred) unitsOut[key] = inferred;
    } else if (typeof rawVal === 'boolean' || typeof rawVal === 'string') {
      // Check if string is a pure numeric string in JSON
      if (typeof rawVal === 'string' && rawVal.trim() !== '') {
        const num = Number(rawVal);
        if (!Number.isNaN(num) && Number.isFinite(num)) {
          valuesOut[key] = num;
          const inferred = inferUnitFromKey(key);
          if (inferred) unitsOut[key] = inferred;
          continue;
        }
      }
      valuesOut[key] = rawVal;
    } else if (typeof rawVal === 'object' && !Array.isArray(rawVal)) {
      const nestedObj = rawVal as Record<string, unknown>;
      // Support explicit { value: 25.4, unit: "°C" } telemetry object
      if ('value' in nestedObj && (typeof nestedObj.value === 'number' || typeof nestedObj.value === 'string' || typeof nestedObj.value === 'boolean')) {
        valuesOut[key] = nestedObj.value as number | string | boolean;
        if (typeof nestedObj.unit === 'string') {
          unitsOut[key] = nestedObj.unit;
        } else {
          const inferred = inferUnitFromKey(key);
          if (inferred) unitsOut[key] = inferred;
        }
      } else {
        flattenJsonPayload(nestedObj, key, depth + 1, valuesOut, unitsOut);
      }
    }
  }
}

/**
 * Parses Arduino Serial Plotter / Key:Value / Key=Value strings
 * Examples:
 *   "Temp:25.4,Humid:60.2,Motor:120"
 *   "Vrms=220.5 Irms=1.35 Status=READY"
 *   "pitch:1.23\troll:-0.45\tyaw:90.0"
 *   "/*Temp:25.4,Humid:60.2*\/"
 */
const PLOTTER_KEY_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_.]*[:=]/;

/**
 * O(N) linear tokenizer for Arduino Serial Plotter / Key:Value streams.
 * Replaces lookahead regex splitting to eliminate quadratic ReDoS backtracking.
 */
function splitPlotterTokens(clean: string): string[] {
  const result: string[] = [];
  const segments = clean.split(/[,;|\t]+/);
  for (const seg of segments) {
    const trimmedSeg = seg.trim();
    if (!trimmedSeg) continue;
    const words = trimmedSeg.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (!word) continue;
      if (current && PLOTTER_KEY_PREFIX_RE.test(word)) {
        result.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) result.push(current);
  }
  return result;
}

function parsePlotterKeyValue(trimmed: string): { values: Record<string, number | string | boolean>; units: Record<string, string> } | null {
  // Strip optional Serial Studio /* ... */ framing if present
  const clean = trimmed.replace(/^\/\*/, '').replace(/\*\/$/, '').trim();
  if (!clean.includes(':') && !clean.includes('=')) return null;

  // Linear O(N) split by comma, semicolon, pipe, tab, or whitespace around key:val pairs
  const tokens = splitPlotterTokens(clean);
  const values: Record<string, number | string | boolean> = {};
  const units: Record<string, string> = {};
  let validPairs = 0;
  let numericOrBoolPairs = 0;

  for (const token of tokens) {
    const pair = token.trim();
    if (!pair) continue;

    const match = pair.match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*[:=]\s*(.+)$/);
    if (!match) return null;

    const key = match[1].trim();
    const rawValStr = match[2].trim();
    if (!key || !rawValStr || !isSafeTelemetryKey(key)) return null;

    // Reject hex register dumps (e.g. ESP32 boot ROM "rst:0x1", "SPIWP:0xee")
    if (/^0x[0-9a-fA-F]+/i.test(rawValStr)) return null;

    // Match number with optional bounded unit suffix e.g. "25.4C", "3.31V", "-12.5"
    const numWithUnit = rawValStr.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-zA-Z%°]{1,8})?$/i);
    if (numWithUnit) {
      const parsedNum = Number(numWithUnit[1]);
      if (Number.isFinite(parsedNum)) {
        values[key] = parsedNum;
        if (numWithUnit[2]) {
          units[key] = numWithUnit[2] === 'C' ? '°C' : numWithUnit[2] === 'F' ? '°F' : numWithUnit[2];
        } else {
          const inferred = inferUnitFromKey(key);
          if (inferred) units[key] = inferred;
        }
        validPairs++;
        numericOrBoolPairs++;
        continue;
      }
    }

    if (/^(true|false)$/i.test(rawValStr)) {
      values[key] = rawValStr.toLowerCase() === 'true';
      validPairs++;
      numericOrBoolPairs++;
      continue;
    }

    // Only allow clean single-token status words (no spaces/parentheses from log sentences)
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,23}$/.test(rawValStr)) {
      return null;
    }

    values[key] = rawValStr;
    validPairs++;
  }

  return validPairs > 0 && numericOrBoolPairs > 0 ? { values, units } : null;
}

/**
 * Parses raw numeric CSV / TSV streams (at least 2 numeric columns)
 * Example: "25.4, 60.2, 1023" -> { CH1: 25.4, CH2: 60.2, CH3: 1023 }
 */
function parseCsvStream(trimmed: string): Record<string, number> | null {
  const clean = trimmed.replace(/^\/\*/, '').replace(/\*\/$/, '').trim();
  const parts = clean.includes(',')
    ? clean.split(',')
    : clean.includes('\t')
      ? clean.split('\t')
      : null;

  if (!parts || parts.length < 2 || parts.length > 32) return null;

  const values: Record<string, number> = {};
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i].trim();
    if (!token || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(token)) {
      return null;
    }
    const num = Number(token);
    if (!Number.isFinite(num)) return null;
    values[`CH${i + 1}`] = num;
  }

  return values;
}

export const HARDWARE_TIME_US_KEYS = ['t_us', 'time_us', 'micros', 'timestamp_us', 't_usec'] as const;
export const HARDWARE_TIME_MS_KEYS = ['t_ms', 'time_ms', 'millis', 'timestamp_ms', 't_msec'] as const;
export const HARDWARE_SEQ_KEYS = ['seq', 'sample_idx', 'sample_seq', 'n'] as const;

export function extractHardwareTimebase(
  values: Record<string, number | string | boolean>,
  units: Record<string, string>,
  baseArrivalMs: number
): {
  hardwareTimestampUs?: number;
  sampleSeq?: number;
  effectiveTimestampMs: number;
} {
  let hardwareTimestampUs: number | undefined;
  let sampleSeq: number | undefined;

  // 1. Check for microsecond timestamps
  for (const k of HARDWARE_TIME_US_KEYS) {
    if (k in values && typeof values[k] === 'number' && Number.isFinite(values[k])) {
      const us = values[k] as number;
      if (us >= 0) {
        hardwareTimestampUs = us;
        delete values[k];
        delete units[k];
        break;
      }
    }
  }

  // 2. Check for millisecond timestamps if not already found in us
  if (hardwareTimestampUs === undefined) {
    for (const k of HARDWARE_TIME_MS_KEYS) {
      if (k in values && typeof values[k] === 'number' && Number.isFinite(values[k])) {
        const ms = values[k] as number;
        if (ms >= 0) {
          hardwareTimestampUs = ms * 1000;
          delete values[k];
          delete units[k];
          break;
        }
      }
    }
  }

  // 3. Check for sample sequence counter
  for (const k of HARDWARE_SEQ_KEYS) {
    if (k in values && typeof values[k] === 'number' && Number.isFinite(values[k])) {
      sampleSeq = Math.floor(values[k] as number);
      delete values[k];
      delete units[k];
      break;
    }
  }

  return {
    hardwareTimestampUs,
    sampleSeq,
    effectiveTimestampMs: baseArrivalMs,
  };
}

const KNOWN_INLINE_UNIT_RE = /^(°?[CF]|%|mV|V|mA|A|kHz|Hz|RPM|hPa|Pa|dBm|dB|ms|us|s|cm|mm|m)$/i;

/**
 * Splits a decoded serial text stream on either standard line endings (`\r\n` / `\n`)
 * or null-byte frame delimiters (`\0+`, used by COBS-framed firmware packets).
 * Always preserves the trailing incomplete fragment as `remainder`.
 */
export function splitSerialFrames(buffer: string): { frames: string[]; remainder: string } {
  const frames: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    const code = buffer.charCodeAt(i);
    if (code === 0x0a || code === 0x00) {
      const end = code === 0x0a && i > start && buffer.charCodeAt(i - 1) === 0x0d ? i - 1 : i;
      const trimmed = buffer.slice(start, end).trim();
      if (trimmed) {
        frames.push(trimmed);
      }
      start = i + 1;
    }
  }
  return { frames, remainder: buffer.slice(start) };
}

/**
 * Returns true when an un-delimited serial text buffer has grown large enough
 * that it should be flushed to the console immediately (prevents memory growth
 * and frozen console displays on wrong-baud or binary streams lacking \n / 0x00).
 * Allows JSON frames up to 4096 chars before forcing a flush.
 */
export function shouldFlushUnframedBuffer(buffer: string): boolean {
  if (buffer.length >= 4096) return true;
  if (buffer.length >= 512 && !buffer.trimStart().startsWith('{')) return true;
  return false;
}

function isNonPrintableDisplayCode(code: number): boolean {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f || code === 0xfffd;
}

/**
 * Formats a serial log line for clean ASCII Console / StatusBar display without
 * mutating the underlying raw frame text or rawBytes (HEX inspector remains exact).
 * - Pure printable lines return untouched in O(N) with zero extra allocation.
 * - Mostly-printable binary-framed lines (e.g. COBS-wrapped ASCII telemetry) trim
 *   leading/trailing control bytes and replace interior control runs with spaces,
 *   eliminating tofu boxes while keeping all payload characters readable.
 * - Predominantly garbled / wrong-baud lines replace C0 control bytes with '·' so
 *   wrong-baud noise remains clearly visible instead of rendering blank or tofu glyphs.
 */
export function formatConsoleAsciiText(rawText: string): string {
  if (!rawText) return rawText;

  let hasNonPrintable = false;
  let printableCount = 0;
  let totalCount = 0;

  for (let i = 0; i < rawText.length; i++) {
    const code = rawText.charCodeAt(i);
    totalCount++;
    if (isNonPrintableDisplayCode(code)) {
      hasNonPrintable = true;
    } else if (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      printableCount++;
    }
  }

  if (!hasNonPrintable) {
    return rawText;
  }

  if (totalCount > 0 && printableCount / totalCount >= 0.5) {
    let out = '';
    let pendingSpace = false;
    for (let i = 0; i < rawText.length; i++) {
      const code = rawText.charCodeAt(i);
      if (isNonPrintableDisplayCode(code)) {
        if (out.length > 0) {
          pendingSpace = true;
        }
      } else {
        if (pendingSpace && code !== 0x20 && out.charCodeAt(out.length - 1) !== 0x20) {
          out += ' ';
        }
        pendingSpace = false;
        out += rawText[i];
      }
    }
    const cleaned = out.trim();
    if (cleaned) return cleaned;
  }

  // Predominantly binary/wrong-baud framing noise: show '·' instead of C0 tofu glyphs
  let fallback = '';
  for (let i = 0; i < rawText.length; i++) {
    const code = rawText.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      fallback += '·';
    } else {
      fallback += rawText[i];
    }
  }
  return fallback;
}

/**
 * Fallback telemetry extractor for tagged firmware logs and COBS/binary-framed
 * ASCII packets carrying multiple `key=value` numeric metrics, e.g.:
 *   "\x04\x02\x02B...SCAN aps=6 chosen=ch11 p1=-37.0 p6=-34.0 p11=-47.0dj"
 *   "[INFO] TELEM rssi=-48dBm snr=12.5 loss=0"
 *
 * Strictly requires `=` (never matches colon boot ROM dumps like `rst:0x1`),
 * rejects hex values, requires >= 2 numeric pairs, and verifies overall frame
 * printability (>= 0.60) so garbled wrong-baud noise never spawns fake channels.
 */
function parseTaggedKeyValueFrame(
  rawText: string,
): { values: Record<string, number | string | boolean>; units: Record<string, string> } | null {
  if (!rawText.includes('=')) return null;

  let totalChars = 0;
  let printableChars = 0;
  let hasBinaryFraming = false;

  for (const ch of rawText) {
    totalChars++;
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0xfffd || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      hasBinaryFraming = true;
      continue;
    }
    if (code >= 0x20 && (code < 0x80 || code > 0x9f)) {
      printableChars++;
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      printableChars++;
    }
  }

  if (totalChars === 0 || printableChars / totalChars < 0.6) {
    return null;
  }

  const tokens = rawText.split(/[\s,;|]+/).filter(Boolean);
  if (tokens.length < 2) return null;

  const values: Record<string, number | string | boolean> = {};
  const units: Record<string, string> = {};
  let numericPairs = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const eqIdx = token.indexOf('=');
    if (eqIdx <= 0 || eqIdx === token.length - 1) continue;

    // Strip any binary framing control chars immediately preceding the key (e.g. COBS header)
    let keyStart = 0;
    while (keyStart < eqIdx) {
      const code = token.charCodeAt(keyStart);
      if (code < 0x20 || code === 0x7f || code === 0xfffd) {
        keyStart++;
      } else {
        break;
      }
    }
    const rawKey = token.slice(keyStart, eqIdx);
    const rawVal = token.slice(eqIdx + 1);

    // Key must contain at least one letter (allows e.g. `11g`, `p1`, `lq4`) and be identifier-like
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(rawKey) || !/[A-Za-z]/.test(rawKey) || !isSafeTelemetryKey(rawKey)) {
      continue;
    }

    // Reject hex register dumps like 0x1A
    if (/^0x[0-9a-f]+/i.test(rawVal)) continue;

    let parsedNum: number | null = null;
    let inlineUnit: string | undefined;

    // 1. Clean numeric value with optional recognized unit suffix
    const cleanMatch = rawVal.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)([A-Za-z%°]*)$/i);
    if (cleanMatch) {
      const candidateNum = Number(cleanMatch[1]);
      const suffix = cleanMatch[2] || '';
      if (Number.isFinite(candidateNum)) {
        if (!suffix) {
          parsedNum = candidateNum;
        } else if (KNOWN_INLINE_UNIT_RE.test(suffix)) {
          parsedNum = candidateNum;
          inlineUnit = suffix === 'C' ? '°C' : suffix === 'F' ? '°F' : suffix;
        }
      }
    }

    // 2. Final token of a binary-framed (e.g. COBS) packet may carry a 1-3 byte trailing CRC
    const isLastToken = i === tokens.length - 1;
    if (parsedNum === null && isLastToken && hasBinaryFraming) {
      const crcMatch = rawVal.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))([^\d][\s\S]{0,2})$/);
      if (crcMatch) {
        const candidateNum = Number(crcMatch[1]);
        if (Number.isFinite(candidateNum)) {
          parsedNum = candidateNum;
        }
      }
    }

    if (parsedNum !== null) {
      values[rawKey] = parsedNum;
      const resolvedUnit = inlineUnit ?? inferUnitFromKey(rawKey);
      if (resolvedUnit) {
        units[rawKey] = resolvedUnit;
      }
      numericPairs++;
    }
  }

  return numericPairs >= 2 ? { values, units } : null;
}

const RF_ENVELOPE_TAGS = new Set([
  'wifi_scan_start',
  'wifi_ap',
  'wifi_scan_end',
  'wifi_scan',
  'ble_adv',
  'rf_status',
  'rf_bench_status',
  'rf_bench_sample',
  'rf_bench_summary',
]);

/**
 * Detailed multi-protocol telemetry parser:
 * Supports JSON (flat & nested), Arduino Serial Plotter (Key:Value / Key=Value),
 * Raw CSV streams, and tagged/COBS key=value telemetry packets.
 */
export function parseSerialPayloadDetailed(rawText: string, timestamp = Date.now()): ParsedTelemetryFrame | null {
  if (!rawText || rawText.length > MAX_PARSE_LINE_LEN) return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Try JSON (Flat or Nested)
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'object' && !Array.isArray(parsed) && parsed !== null) {
        const parsedObj = parsed as Record<string, unknown>;
        const rawRfTag = parsedObj.rf;
        if (typeof rawRfTag === 'string' && RF_ENVELOPE_TAGS.has(rawRfTag)) {
          return null;
        }
        const rawVs = parsedObj.vs;
        if (rawVs !== null && typeof rawVs === 'object' && !Array.isArray(rawVs)) {
          return null;
        }
        const rawVsIn = parsedObj.vs_in;
        if (rawVsIn !== null && typeof rawVsIn === 'object' && !Array.isArray(rawVsIn)) {
          return null;
        }
        const rawOsStudio = parsedObj.os_studio;
        if (rawOsStudio !== null && typeof rawOsStudio === 'object' && !Array.isArray(rawOsStudio)) {
          return null;
        }
        const values: Record<string, number | string | boolean> = {};
        const units: Record<string, string> = {};
        flattenJsonPayload(parsed as Record<string, unknown>, '', 0, values, units);
        const tb = extractHardwareTimebase(values, units, timestamp);
        if (Object.keys(values).length > 0) {
          return {
            protocol: 'json',
            values,
            units,
            timestamp: tb.effectiveTimestampMs,
            hardwareTimestampUs: tb.hardwareTimestampUs,
            sampleSeq: tb.sampleSeq,
          };
        }
      }
    } catch {
      // Fall through to non-JSON parsers
    }
  }

  // 2. Try Key:Value / Key=Value (Arduino Serial Plotter format)
  const kv = parsePlotterKeyValue(trimmed);
  if (kv) {
    const tb = extractHardwareTimebase(kv.values, kv.units, timestamp);
    if (Object.keys(kv.values).length > 0) {
      return {
        protocol: 'plotter',
        values: kv.values,
        units: kv.units,
        timestamp: tb.effectiveTimestampMs,
        hardwareTimestampUs: tb.hardwareTimestampUs,
        sampleSeq: tb.sampleSeq,
      };
    }
  }

  // 3. Try Raw CSV / TSV numeric stream
  const csv = parseCsvStream(trimmed);
  if (csv) {
    return {
      protocol: 'csv',
      values: csv,
      units: {},
      timestamp,
    };
  }

  // 4. Fallback: tagged / COBS-framed key=value telemetry packets (requires >= 2 numeric pairs)
  const tagged = parseTaggedKeyValueFrame(trimmed);
  if (tagged) {
    const tb = extractHardwareTimebase(tagged.values, tagged.units, timestamp);
    if (Object.keys(tagged.values).length > 0) {
      return {
        protocol: 'plotter',
        values: tagged.values,
        units: tagged.units,
        timestamp: tb.effectiveTimestampMs,
        hardwareTimestampUs: tb.hardwareTimestampUs,
        sampleSeq: tb.sampleSeq,
      };
    }
  }

  return null;
}

/**
 * Backward-compatible payload parser returning flat key-value record.
 */
export function parseSerialPayload(rawText: string): Record<string, number | string | boolean> | null {
  const detailed = parseSerialPayloadDetailed(rawText);
  return detailed ? detailed.values : null;
}

/**
 * Updates widget map with a batch of parsed frames without dropping intermediate samples.
 */
export function extractWidgetsFromBatch(
  frames: ParsedTelemetryFrame[],
  currentWidgets: Map<string, WidgetConfig>,
  maxHistory = MAX_DEFAULT_HISTORY,
  maxWidgets = MAX_WIDGET_CHANNELS
): Map<string, WidgetConfig> {
  if (frames.length === 0) return currentWidgets;
  const nextWidgets = new Map(currentWidgets);

  for (const frame of frames) {
    const timeLabel = formatTimeLabel(frame.timestamp);

    for (const [key, value] of Object.entries(frame.values)) {
      if (!isSafeTelemetryKey(key)) continue;

      let inferredType: WidgetConfig['type'] = 'text';
      if (typeof value === 'number') {
        inferredType = 'chart';
      } else if (typeof value === 'boolean') {
        inferredType = 'boolean';
      }

      const ownUnit = Object.prototype.hasOwnProperty.call(frame.units, key)
        ? frame.units[key]
        : undefined;
      const unit = ownUnit || inferUnitFromKey(key);
      const existing = nextWidgets.get(key);

      if (existing) {
        const updatedHistory =
          typeof value === 'number'
            ? [
                ...existing.history,
                {
                  time: timeLabel,
                  timestamp: frame.timestamp,
                  value,
                  hardwareTimestampUs: frame.hardwareTimestampUs,
                  sampleSeq: frame.sampleSeq,
                },
              ].slice(-maxHistory)
            : existing.history;

        nextWidgets.set(key, {
          ...existing,
          value,
          type: typeof value === 'number' ? 'chart' : existing.type,
          unit: unit ?? existing.unit,
          protocol: frame.protocol,
          history: updatedHistory,
        });
      } else {
        if (nextWidgets.size >= maxWidgets) continue;
        const initialHistory: DataPoint[] =
          typeof value === 'number'
            ? [
                {
                  time: timeLabel,
                  timestamp: frame.timestamp,
                  value,
                  hardwareTimestampUs: frame.hardwareTimestampUs,
                  sampleSeq: frame.sampleSeq,
                },
              ]
            : [];

        nextWidgets.set(key, {
          id: key,
          label: key.toUpperCase(),
          value,
          type: inferredType,
          unit,
          protocol: frame.protocol,
          history: initialHistory,
        });
      }
    }
  }

  return nextWidgets;
}

/**
 * Single-payload helper for backward compatibility.
 */
export function extractWidgetsFromPayload(
  payload: Record<string, number | string | boolean>,
  currentWidgets: Map<string, WidgetConfig>
): Map<string, WidgetConfig> {
  const timestamp = Date.now();
  const units: Record<string, string> = {};
  for (const k of Object.keys(payload)) {
    const u = inferUnitFromKey(k);
    if (u) units[k] = u;
  }
  return extractWidgetsFromBatch(
    [{ protocol: 'json', values: payload, units, timestamp }],
    currentWidgets
  );
}

/**
 * Converts a string or raw Uint8Array into space-separated uppercase hexadecimal byte pairs.
 */
export function toHexString(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

/**
 * Parses a hexadecimal string (e.g. "AA 55 01 FF" or "0xAA 0x55") into a Uint8Array.
 * Returns null if the input is empty or does not contain an even number of hex digits.
 */
export function parseHexInput(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
  if (!cleaned || cleaned.length % 2 !== 0) return null;
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < cleaned.length; i += 2) {
    const byte = parseInt(cleaned.slice(i, i + 2), 16);
    if (Number.isNaN(byte)) return null;
    out[i / 2] = byte;
  }
  return out;
}

