import { renderEsp32UnifiedSketch } from './esp32RfCore.ts';

/**
 * Pure JS mirror of the ESP32-S3 firmware's `writeJsonEscaped()` byte-level JSON escaper.
 * Escapes `"`, `\`, C0 controls (< 0x20), DEL (0x7F), and raw non-ASCII bytes (>= 0x80) as `\u00XX`.
 */
export function escapeEsp32JsonBytes(bytes: Uint8Array): string {
  const hex = '0123456789ABCDEF';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x22) {
      out += '\\"';
    } else if (b === 0x5c) {
      out += '\\\\';
    } else if (b < 0x20 || b >= 0x7f) {
      out += `\\u00${hex[(b >> 4) & 0x0f]}${hex[b & 0x0f]}`;
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

/**
 * Platform 5: ESP32-S3 Unified Wireless & RF Lab Firmware
 * Zero external libraries; compatible with Arduino-ESP32 Core 2.x, 3.x & 4.x.
 */
export function generateEsp32WirelessRfCode(): string {
  return renderEsp32UnifiedSketch({ includeStudioSubsystems: false });
}
