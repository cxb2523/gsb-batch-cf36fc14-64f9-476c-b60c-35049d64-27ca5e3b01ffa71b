export interface ControlSpec {
  id: string;
  type: 'button' | 'slider' | 'toggle' | 'numeric';
}

export type CodegenPlatform =
  | 'esp32_all'
  | 'esp8266_all'
  | 'avr_all'
  | 'stm32_all'
  | 'micropython_all'
  | 'arduino'
  | 'plotter'
  | 'stm32'
  | 'micropython'
  | 'esp32_rf'
  | 'shield_stm32'
  | 'shield_arduino'
  | 'shield_micropython';

// Valid Arduino Uno/Nano PWM-capable timer pins: D3, D5, D6, D9, D10, D11
export const ARDUINO_PWM_PINS = [3, 5, 6, 9, 10, 11] as const;
// Valid Arduino Uno/Nano standard digital output pins (excluding Serial D0/D1)
export const ARDUINO_DIGITAL_PINS = [2, 4, 7, 8, 12, 13] as const;

// Safe ADC1 pins on ESP32 (GPIO 32..39) — safe to use with active Wi-Fi (avoids ADC2 conflict)
export const ESP32_ADC1_PINS = [32, 33, 34, 35, 36, 39] as const;
// Analog ADC pins on Raspberry Pi Pico RP2040/RP2350
export const PICO_ADC_PINS = [26, 27, 28] as const;

export function sanitizeIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^[0-9]/, '_$&');
  return cleaned || 'channel';
}

export function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
  }
  return out;
}

export function escapeCString(raw: string): string {
  return stripControlChars(
    raw
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t'),
  );
}

export function escapeCJsonFormatKey(raw: string): string {
  return stripControlChars(
    raw
      .replace(/\\/g, '\\\\\\\\')
      .replace(/"/g, '\\\\\\"')
      .replace(/%/g, '%%'),
  );
}

export function escapeLineComment(raw: string): string {
  return stripControlChars(
    raw
      .replace(/[\r\n]+/g, ' ')
      .replace(/\*\//g, '* /'),
  ).trim();
}

export function escapePythonString(raw: string): string {
  return stripControlChars(
    raw
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t'),
  );
}
