import { useState, useCallback, useRef } from 'react';

export const MAX_CSV_COLUMNS = 256;

// Leading formula triggers (=, +, -, @) even after whitespace/control chars, or leading tab/CR
function isCsvFormulaTrigger(str: string): boolean {
  if (str.length === 0) return false;
  const first = str.charCodeAt(0);
  if (first === 0x09 || first === 0x0d) return true;
  let i = 0;
  while (i < str.length && str.charCodeAt(i) <= 0x20) i++;
  if (i >= str.length) return false;
  const ch = str[i];
  return ch === '=' || ch === '+' || ch === '-' || ch === '@';
}

export function escapeCsvCell(val: unknown): string {
  if (val === undefined || val === null) return '';
  // Preserve finite numeric telemetry (including negative values like -37.0) as numbers
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  let str = String(val);
  if (isCsvFormulaTrigger(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const DEFAULT_MAX_LOG_RECORDS = 100_000;

export interface DataLoggerOptions {
  maxRecords?: number;
}

export function appendDataLoggerRecord(
  buffer: Array<Record<string, unknown>>,
  data: Record<string, unknown>,
  maxRecords: number = DEFAULT_MAX_LOG_RECORDS,
  timestamp?: string
): void {
  if (buffer.length >= maxRecords) {
    buffer.shift();
  }
  buffer.push({ _timestamp: timestamp ?? new Date().toISOString(), ...data });
}

export function useDataLogger(options?: DataLoggerOptions) {
  const maxRecords = options?.maxRecords ?? DEFAULT_MAX_LOG_RECORDS;
  const [isRecording, setIsRecording] = useState(false);
  const [logCount, setLogCount] = useState(0);
  const loggedDataRef = useRef<Array<Record<string, unknown>>>([]);
  const isRecordingRef = useRef(false);

  const startRecording = useCallback(() => {
    setIsRecording(true);
    isRecordingRef.current = true;
  }, []);

  const stopRecording = useCallback(() => {
    setIsRecording(false);
    isRecordingRef.current = false;
    setLogCount(loggedDataRef.current.length);
  }, []);

  const clearLog = useCallback(() => {
    loggedDataRef.current = [];
    setLogCount(0);
  }, []);

  const logData = useCallback(
    (data: Record<string, unknown>) => {
      if (isRecordingRef.current) {
        appendDataLoggerRecord(loggedDataRef.current, data, maxRecords);
        if (loggedDataRef.current.length === 1 || loggedDataRef.current.length % 10 === 0) {
          setLogCount(loggedDataRef.current.length);
        }
      }
    },
    [maxRecords]
  );

  const exportCSV = useCallback(() => {
    if (loggedDataRef.current.length === 0) return;

    const keys = new Set<string>();
    keys.add('_timestamp');
    loggedDataRef.current.forEach((row) => {
      for (const k of Object.keys(row)) {
        if (keys.size >= MAX_CSV_COLUMNS) break;
        keys.add(k);
      }
    });

    const headers = Array.from(keys);
    const lines: string[] = [headers.map((h) => escapeCsvCell(String(h))).join(',')];

    loggedDataRef.current.forEach((row) => {
      lines.push(
        headers
          .map((header) =>
            escapeCsvCell(Object.prototype.hasOwnProperty.call(row, header) ? row[header] : ''),
          )
          .join(','),
      );
    });

    const csv = lines.join('\n') + '\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openserial_log_${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, []);

  return {
    isRecording,
    startRecording,
    stopRecording,
    clearLog,
    exportCSV,
    logData,
    logCount,
  };
}
