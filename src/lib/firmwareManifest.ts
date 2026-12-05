import { hasForbiddenKeysDeep, sanitizeRfString } from './rf.ts';
import type { StudioCapability } from './studioSync.ts';

export const ESP32_IMAGE_MAGIC_BYTE = 0xe9;
export const ESP32_S3_VID = 0x303a;

export const ESP32_S3_BOOTLOADER_OFFSET = 0x0;
export const ESP32_S3_PARTITIONS_OFFSET = 0x8000;
export const ESP32_S3_BOOT_APP0_OFFSET = 0xe000;
export const ESP32_S3_APP_OFFSET = 0x10000;

export const MAX_FIRMWARE_BINARY_BYTES = 16 * 1024 * 1024;
export const MAX_FIRMWARE_MANIFEST_TARGETS = 64;
export const MAX_FIRMWARE_PARTS_PER_TARGET = 8;

const SAFE_PART_URL_REGEX = /^\/firmware\/[a-zA-Z0-9._-]+$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
const TARGET_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ESP_CLASSIC_BOOTLOADER_OFFSET = 0x1000;

export const SUPPORTED_ESP_CHIPS = [
  'ESP32-S3',
  'ESP32',
  'ESP32-C3',
  'ESP32-S2',
  'ESP32-C6',
  'ESP32-H2',
  'ESP8266',
] as const;

export type SupportedEspChip = (typeof SUPPORTED_ESP_CHIPS)[number];
export type ExpectedChipGuard = SupportedEspChip | 'ANY';

const SUPPORTED_ESP_CHIP_SET = new Set<string>(SUPPORTED_ESP_CHIPS);
const SUPPORTED_FLASH_MODES = new Set<string>(['dio', 'dout']);
const FLASH_SIZE_REGEX = /^(?:1|2|4|8|16|32)M$/i;

const ESP_CHIP_MATCHERS: Record<ExpectedChipGuard, RegExp> = {
  'ESP32-S3': /^(?:unknown\s+)?ESP32-?S3(?=$|[\s(F_-])/i,
  ESP32: /^(?:unknown\s+)?ESP32(?=$|[\s(_]|-(?:D0|D2|U4|PICO|S0|WROOM|WROVER|SOLO|MINI))/i,
  'ESP32-C3': /^(?:unknown\s+)?ESP32-?C3(?=$|[\s(F_-])/i,
  'ESP32-S2': /^(?:unknown\s+)?ESP32-?S2(?=$|[\s(F_-])/i,
  'ESP32-C6': /^(?:unknown\s+)?ESP32-?C6(?=$|[\s(F_-])/i,
  'ESP32-H2': /^(?:unknown\s+)?ESP32-?H2(?=$|[\s(F_-])/i,
  ESP8266: /^ESP(?:8266(?:EX)?|8285)(?=$|[\s(F_-])/i,
  ANY: /^(?:unknown\s+)?(?:ESP(?:8266(?:EX)?|8285)|ESP32(?:[SCHPE]\d+)?)(?=$|[\s(_-])/i,
};

const textEncoder = new TextEncoder();

export type FirmwareFamily = 'all_in_one' | 'rf_lab' | 'virtual_shield';
export type FirmwareUsbVariant = 'uart' | 'native_usb';

export interface FirmwarePart {
  offset: number;
  url: string;
  sha256: string;
  size: number;
}

export interface FirmwareTarget {
  id: string;
  family: FirmwareFamily;
  usbVariant: FirmwareUsbVariant;
  name: string;
  description: string;
  version: string;
  chip: SupportedEspChip;
  flashMode: 'dio' | 'dout';
  flashSize: string;
  partitionScheme: string;
  psram: 'disabled' | 'enabled' | 'qspi' | 'opi';
  caps?: StudioCapability[];
  parts: FirmwarePart[];
}

export interface FirmwareManifest {
  schemaVersion: 1;
  generatedAt: string;
  targets: FirmwareTarget[];
}

export type ManifestParseResult =
  | { ok: true; manifest: FirmwareManifest }
  | { ok: false; error: string };

export interface LocalBinaryInspection {
  valid: boolean;
  hasMagicByte: boolean;
  magicByte: number | null;
  sizeBytes: number;
  suggestedOffset: 0 | 0x1000 | 0x10000;
  warnings: string[];
  error: string | null;
}

export type WifiCredentialValidation =
  | { valid: true; ssidBytes: number; passBytes: number; isOpenNetwork: boolean }
  | { valid: false; error: string };

export interface WifiSetCommandPayload {
  wireLine: string;
  redactedDisplay: string;
  redactedWireLine: string;
}

export interface WifiClearCommandPayload {
  wireLine: string;
  display: string;
}

export interface RedactedTxLogEntry {
  text: string;
  isTx: true;
  rawBytes: Uint8Array;
}

export type RedactedUsbWriteOutcome =
  | { ok: true; entry: RedactedTxLogEntry }
  | { ok: false; error: string };

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isSafeFirmwarePartUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  if (rawUrl.includes('..') || rawUrl.includes('//')) return false;
  return SAFE_PART_URL_REGEX.test(rawUrl);
}

function hasDisallowedControlChars(str: string): boolean {
  for (const ch of str) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).length;
}

export function validateFirmwareManifest(input: string | unknown): ManifestParseResult {
  let rawObj: unknown = input;
  if (typeof input === 'string') {
    if (!input.trim() || input.length > 512 * 1024) {
      return { ok: false, error: 'Firmware manifest JSON is empty or exceeds size limit.' };
    }
    try {
      rawObj = JSON.parse(input);
    } catch {
      return { ok: false, error: 'Firmware manifest is not valid JSON.' };
    }
  }

  if (!isPlainRecord(rawObj)) {
    return { ok: false, error: 'Firmware manifest root must be a JSON object.' };
  }

  if (hasForbiddenKeysDeep(rawObj)) {
    return { ok: false, error: 'Firmware manifest contains forbidden prototype keys.' };
  }

  if (rawObj.schemaVersion !== 1) {
    return { ok: false, error: 'Unsupported firmware manifest schemaVersion (expected 1).' };
  }

  if (typeof rawObj.generatedAt !== 'string' || !rawObj.generatedAt.trim()) {
    return { ok: false, error: 'Firmware manifest missing generatedAt timestamp.' };
  }

  if (
    !Array.isArray(rawObj.targets) ||
    rawObj.targets.length === 0 ||
    rawObj.targets.length > MAX_FIRMWARE_MANIFEST_TARGETS
  ) {
    return { ok: false, error: 'Firmware manifest targets must be a non-empty bounded array.' };
  }

  const seenTargetIds = new Set<string>();
  const targets: FirmwareTarget[] = [];

  for (let i = 0; i < rawObj.targets.length; i++) {
    const rawTarget = rawObj.targets[i];
    if (!isPlainRecord(rawTarget)) {
      return { ok: false, error: `Invalid target entry at index ${i}.` };
    }

    const id = typeof rawTarget.id === 'string' ? rawTarget.id.trim() : '';
    if (!TARGET_ID_REGEX.test(id) || seenTargetIds.has(id)) {
      return { ok: false, error: `Invalid or duplicate firmware target id at index ${i}.` };
    }
    seenTargetIds.add(id);

    const family = rawTarget.family;
    if (family !== 'all_in_one' && family !== 'rf_lab' && family !== 'virtual_shield') {
      return { ok: false, error: `Target "${id}" has unsupported family.` };
    }

    const usbVariant = rawTarget.usbVariant;
    if (usbVariant !== 'uart' && usbVariant !== 'native_usb') {
      return { ok: false, error: `Target "${id}" has invalid usbVariant.` };
    }

    const rawChip = typeof rawTarget.chip === 'string' ? rawTarget.chip.trim().toUpperCase() : '';
    if (!SUPPORTED_ESP_CHIP_SET.has(rawChip)) {
      return {
        ok: false,
        error: `Target "${id}" has unsupported chip "${String(rawTarget.chip ?? '')}".`,
      };
    }
    const chip = rawChip as SupportedEspChip;

    const rawFlashMode =
      typeof rawTarget.flashMode === 'string' ? rawTarget.flashMode.trim().toLowerCase() : '';
    if (!SUPPORTED_FLASH_MODES.has(rawFlashMode)) {
      return { ok: false, error: `Target "${id}" must use safe DIO or DOUT flash configuration.` };
    }
    const flashMode = rawFlashMode as FirmwareTarget['flashMode'];

    const flashSize =
      typeof rawTarget.flashSize === 'string' ? rawTarget.flashSize.trim().toUpperCase() : '';
    if (!FLASH_SIZE_REGEX.test(flashSize)) {
      return { ok: false, error: `Target "${id}" has invalid flashSize.` };
    }

    const partitionScheme = sanitizeRfString(rawTarget.partitionScheme ?? '', 48).trim();
    const rawPsram =
      typeof rawTarget.psram === 'string' ? rawTarget.psram.trim().toLowerCase() : '';
    if (
      !partitionScheme ||
      (rawPsram !== 'disabled' && rawPsram !== 'enabled' && rawPsram !== 'qspi' && rawPsram !== 'opi')
    ) {
      return { ok: false, error: `Target "${id}" must specify valid partitionScheme and psram.` };
    }
    const psram = rawPsram as FirmwareTarget['psram'];

    const name = sanitizeRfString(rawTarget.name, 96).trim();
    const description = sanitizeRfString(rawTarget.description ?? '', 200).trim();
    const version = sanitizeRfString(rawTarget.version, 32).trim();
    if (!name || !version) {
      return { ok: false, error: `Target "${id}" missing name or version.` };
    }

    if (
      !Array.isArray(rawTarget.parts) ||
      rawTarget.parts.length === 0 ||
      rawTarget.parts.length > MAX_FIRMWARE_PARTS_PER_TARGET
    ) {
      return { ok: false, error: `Target "${id}" must declare 1..${MAX_FIRMWARE_PARTS_PER_TARGET} flash parts.` };
    }

    const seenOffsets = new Set<number>();
    const parts: FirmwarePart[] = [];
    for (let j = 0; j < rawTarget.parts.length; j++) {
      const rawPart = rawTarget.parts[j];
      if (!isPlainRecord(rawPart)) {
        return { ok: false, error: `Invalid part at target "${id}" index ${j}.` };
      }

      const offset = rawPart.offset;
      if (
        typeof offset !== 'number' ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset >= MAX_FIRMWARE_BINARY_BYTES ||
        seenOffsets.has(offset)
      ) {
        return { ok: false, error: `Invalid or duplicate flash offset in target "${id}".` };
      }
      seenOffsets.add(offset);

      if (!isSafeFirmwarePartUrl(rawPart.url)) {
        return { ok: false, error: `Unsafe or off-origin firmware URL in target "${id}".` };
      }

      const sha256 = typeof rawPart.sha256 === 'string' ? rawPart.sha256.trim().toLowerCase() : '';
      if (!SHA256_HEX_REGEX.test(sha256)) {
        return { ok: false, error: `Invalid SHA-256 digest in target "${id}".` };
      }

      const size = rawPart.size;
      if (
        typeof size !== 'number' ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > MAX_FIRMWARE_BINARY_BYTES
      ) {
        return { ok: false, error: `Invalid firmware segment size in target "${id}".` };
      }

      parts.push({ offset, url: rawPart.url, sha256, size });
    }

    let caps: StudioCapability[] | undefined;
    if (rawTarget.caps !== undefined) {
      if (!Array.isArray(rawTarget.caps) || rawTarget.caps.length > 16) {
        return { ok: false, error: `Target "${id}" has invalid caps array.` };
      }
      const allowedCaps = new Set<string>([
        'telemetry',
        'rf_wifi',
        'rf_ble',
        'shield',
        'framebuffer',
      ]);
      const parsedCaps: StudioCapability[] = [];
      for (const rawCap of rawTarget.caps) {
        if (typeof rawCap !== 'string' || !allowedCaps.has(rawCap)) {
          return { ok: false, error: `Target "${id}" has unsupported capability "${String(rawCap)}".` };
        }
        const typedCap = rawCap as StudioCapability;
        if (!parsedCaps.includes(typedCap)) {
          parsedCaps.push(typedCap);
        }
      }
      caps = parsedCaps;
    }

    parts.sort((a, b) => a.offset - b.offset);

    targets.push({
      id,
      family,
      usbVariant,
      name,
      description,
      version,
      chip,
      flashMode,
      flashSize,
      partitionScheme,
      psram,
      ...(caps ? { caps } : {}),
      parts,
    });
  }

  return {
    ok: true,
    manifest: {
      schemaVersion: 1,
      generatedAt: sanitizeRfString(rawObj.generatedAt, 64).trim(),
      targets,
    },
  };
}

export function parseFirmwareManifest(input: string | unknown): FirmwareManifest | null {
  const res = validateFirmwareManifest(input);
  return res.ok ? res.manifest : null;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto subtle.digest is unavailable in this environment.');
  }
  const bufferCopy = new Uint8Array(bytes.byteLength);
  bufferCopy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bufferCopy.buffer);
  const hashBytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < hashBytes.length; i++) {
    hex += hashBytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function verifyFirmwarePartSha256(
  bytes: Uint8Array,
  expectedSha256: string,
): Promise<{ valid: boolean; actualSha256: string; expectedSha256: string; byteLength: number }> {
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  const actualSha256 = await computeSha256Hex(bytes);
  return {
    valid: SHA256_HEX_REGEX.test(normalizedExpected) && actualSha256 === normalizedExpected,
    actualSha256,
    expectedSha256: normalizedExpected,
    byteLength: bytes.byteLength,
  };
}

export function isExpectedEsp32Chip(
  detectedChipName: string,
  expectedChip: ExpectedChipGuard = 'ESP32-S3',
): boolean {
  const normalized = detectedChipName.trim();
  if (!normalized) return false;
  const matcher = Object.prototype.hasOwnProperty.call(ESP_CHIP_MATCHERS, expectedChip)
    ? ESP_CHIP_MATCHERS[expectedChip]
    : undefined;
  return matcher ? matcher.test(normalized) : false;
}

export interface ChipTargetMatchResult {
  ok: boolean;
  detectedChip: SupportedEspChip | null;
  target: FirmwareTarget | null;
  usedFallbackUsbVariant: boolean;
  error: string | null;
}

const CHIP_DETECTION_ORDER: readonly SupportedEspChip[] = [
  'ESP32-S3',
  'ESP32-C3',
  'ESP32-S2',
  'ESP32-C6',
  'ESP32-H2',
  'ESP8266',
  'ESP32',
];

/**
 * Maps an `esptool-js` chip description string (e.g. `"ESP32-D0WD-V3"`, `"ESP32-S3 (QFN56)"`,
 * `"ESP8266EX"`) to a normalized `SupportedEspChip`, checking sub-variants before classic `ESP32`.
 */
export function detectSupportedEspChip(detectedChipName: string): SupportedEspChip | null {
  for (const chip of CHIP_DETECTION_ORDER) {
    if (isExpectedEsp32Chip(detectedChipName, chip)) {
      return chip;
    }
  }
  return null;
}

/**
 * Resolves a prebuilt target from the validated manifest for a detected Espressif chip + family,
 * gracefully falling back from `native_usb` to `uart` on chips without native USB CDC (ESP32, ESP8266).
 */
export function resolvePrebuiltTargetForChip(
  manifest: FirmwareManifest,
  family: FirmwareFamily,
  detectedChipName: string,
  preferredUsbVariant: FirmwareUsbVariant = 'uart',
): ChipTargetMatchResult {
  const detectedChip = detectSupportedEspChip(detectedChipName);
  if (!detectedChip) {
    return {
      ok: false,
      detectedChip: null,
      target: null,
      usedFallbackUsbVariant: false,
      error: `Detected chip "${detectedChipName || 'unknown'}" is not a supported ESP target (${SUPPORTED_ESP_CHIPS.join(', ')}).`,
    };
  }

  const chipCandidates = manifest.targets.filter(
    (t) => t.family === family && t.chip === detectedChip,
  );
  if (chipCandidates.length === 0) {
    const anyFamilyForChip = manifest.targets.some((t) => t.chip === detectedChip);
    const familyLabel =
      family === 'all_in_one' ? 'All-in-One Lab' : family === 'rf_lab' ? 'RF Lab' : 'Virtual Shield';
    return {
      ok: false,
      detectedChip,
      target: null,
      usedFallbackUsbVariant: false,
      error: anyFamilyForChip
        ? `No prebuilt "${familyLabel}" binary is bundled for ${detectedChip}. Switch Firmware Family to "All-in-One Lab" or flash a local .bin.`
        : `No prebuilt binary found in manifest for detected chip ${detectedChip}.`,
    };
  }

  const exact = chipCandidates.find((t) => t.usbVariant === preferredUsbVariant);
  if (exact) {
    return {
      ok: true,
      detectedChip,
      target: exact,
      usedFallbackUsbVariant: false,
      error: null,
    };
  }

  const fallback = chipCandidates[0];
  return {
    ok: true,
    detectedChip,
    target: fallback,
    usedFallbackUsbVariant: true,
    error: null,
  };
}

export function suggestEsp32S3UsbVariant(
  portInfo?: { usbVendorId?: number; usbProductId?: number } | null,
): { variant: FirmwareUsbVariant; autoDetected: boolean; hint: string } {
  if (portInfo?.usbVendorId === ESP32_S3_VID) {
    return {
      variant: 'native_usb',
      autoDetected: true,
      hint: 'Detected Espressif Native USB (VID 0x303A) — CDCOnBoot=cdc required.',
    };
  }
  if (portInfo?.usbVendorId === 0x1a86 || portInfo?.usbVendorId === 0x10c4) {
    return {
      variant: 'uart',
      autoDetected: false,
      hint: 'Detected external USB-UART bridge — use standard UART port variant.',
    };
  }
  return {
    variant: 'uart',
    autoDetected: false,
    hint: 'Defaulting to UART bridge variant (use Native USB if plugged into ESP32-S3 OTG port).',
  };
}

export function inspectLocalFirmwareBinary(
  bytes: Uint8Array,
  fileName: string,
  selectedOffset: number,
  expectedChip: ExpectedChipGuard = 'ANY',
): LocalBinaryInspection {
  const sizeBytes = bytes.byteLength;
  const lower = fileName.trim().toLowerCase();

  let suggestedOffset: 0 | 0x1000 | 0x10000 = expectedChip === 'ESP8266' ? 0 : 0x10000;
  if (lower.includes('merged')) {
    suggestedOffset = 0;
  } else if (lower.includes('bootloader')) {
    suggestedOffset =
      expectedChip === 'ESP32' || expectedChip === 'ESP32-S2'
        ? ESP_CLASSIC_BOOTLOADER_OFFSET
        : 0;
  }

  if (sizeBytes === 0) {
    return {
      valid: false,
      hasMagicByte: false,
      magicByte: null,
      sizeBytes,
      suggestedOffset,
      warnings: [],
      error: 'Selected binary file is empty (0 bytes).',
    };
  }

  if (sizeBytes > MAX_FIRMWARE_BINARY_BYTES) {
    return {
      valid: false,
      hasMagicByte: false,
      magicByte: bytes[0],
      sizeBytes,
      suggestedOffset,
      warnings: [],
      error: `Selected binary exceeds ${MAX_FIRMWARE_BINARY_BYTES / (1024 * 1024)} MB flash limit.`,
    };
  }

  const magicByte = bytes[0];
  const hasMagicByte = magicByte === ESP32_IMAGE_MAGIC_BYTE;
  if (!hasMagicByte) {
    return {
      valid: false,
      hasMagicByte: false,
      magicByte,
      sizeBytes,
      suggestedOffset,
      warnings: [],
      error: `Invalid ESP firmware image header: expected magic byte 0xE9 at offset 0, got 0x${magicByte.toString(16).toUpperCase().padStart(2, '0')}.`,
    };
  }

  const warnings: string[] = [];
  if (lower.includes('merged') && selectedOffset !== 0) {
    warnings.push(
      `Filename "${fileName}" indicates a merged image — flash at offset 0x0 instead of 0x${selectedOffset.toString(16)}.`,
    );
  } else if (lower.includes('bootloader')) {
    const expectedBootOffset =
      expectedChip === 'ESP32' || expectedChip === 'ESP32-S2' ? ESP_CLASSIC_BOOTLOADER_OFFSET : 0;
    const isBootOffsetValid =
      expectedChip === 'ANY'
        ? selectedOffset === 0 || selectedOffset === ESP_CLASSIC_BOOTLOADER_OFFSET
        : selectedOffset === expectedBootOffset;
    if (!isBootOffsetValid) {
      warnings.push(
        expectedChip === 'ANY'
          ? `Filename "${fileName}" indicates a bootloader image — flash at 0x0 (S3/C3/C6/H2) or 0x1000 (ESP32/S2) instead of 0x${selectedOffset.toString(16)}.`
          : `Filename "${fileName}" indicates a ${expectedChip} bootloader image — flash at offset 0x${expectedBootOffset.toString(16)} instead of 0x${selectedOffset.toString(16)}.`,
      );
    }
  } else if (
    !lower.includes('boot_app') &&
    (lower.endsWith('.ino.bin') || lower.includes('-app.bin') || lower.includes('_app.bin'))
  ) {
    if (expectedChip === 'ESP8266' && selectedOffset !== 0) {
      warnings.push(
        `ESP8266 sketch images (${fileName}) normally flash at 0x0 instead of 0x${selectedOffset.toString(16)}.`,
      );
    } else if (
      expectedChip !== 'ESP8266' &&
      (selectedOffset === 0 || selectedOffset === ESP_CLASSIC_BOOTLOADER_OFFSET)
    ) {
      warnings.push(
        `Filename "${fileName}" looks like an application image (.ino.bin / app.bin); flashing at 0x${selectedOffset.toString(16)} will overwrite the bootloader and cause a boot-loop. Switch offset to 0x10000.`,
      );
    }
  }

  return {
    valid: true,
    hasMagicByte: true,
    magicByte,
    sizeBytes,
    suggestedOffset,
    warnings,
    error: null,
  };
}

/**
 * Chunk-safe binary string converter for esptool-js writeFlash.
 * Avoids TextDecoder('utf-8') (corrupts bytes >= 0x80) and large argument spreads.
 */
export function uint8ArrayToBinaryString(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x4000;
  let result = '';
  for (let start = 0; start < bytes.length; start += CHUNK_SIZE) {
    const end = Math.min(start + CHUNK_SIZE, bytes.length);
    let chunkStr = '';
    for (let i = start; i < end; i++) {
      chunkStr += String.fromCharCode(bytes[i]);
    }
    result += chunkStr;
  }
  return result;
}

export function validateWifiCredentials(ssid: string, password: string): WifiCredentialValidation {
  if (typeof ssid !== 'string' || typeof password !== 'string') {
    return { valid: false, error: 'SSID and password must be strings.' };
  }
  if (hasDisallowedControlChars(ssid) || hasDisallowedControlChars(password)) {
    return {
      valid: false,
      error: 'SSID and password cannot contain control characters or newlines.',
    };
  }

  const ssidBytes = utf8ByteLength(ssid);
  if (ssidBytes < 1 || ssidBytes > 32) {
    return {
      valid: false,
      error: `SSID must be 1..32 UTF-8 bytes (got ${ssidBytes}).`,
    };
  }

  const passBytes = utf8ByteLength(password);
  if (passBytes !== 0 && (passBytes < 8 || passBytes > 63)) {
    return {
      valid: false,
      error: `WPA2/WPA3 password must be empty (Open Wi-Fi) or 8..63 bytes (got ${passBytes}).`,
    };
  }

  return {
    valid: true,
    ssidBytes,
    passBytes,
    isOpenNetwork: passBytes === 0,
  };
}

export type WifiProvisionFormValidation =
  | {
      valid: true;
      trimmedSsid: string;
      ssidBytes: number;
      passBytes: number;
      isOpenNetwork: boolean;
    }
  | {
      valid: false;
      trimmedSsid: string;
      error: string;
    };

/**
 * Normalizes and validates Wi-Fi provisioning form inputs identically for UI
 * button enablement and `wifi_set` submission so whitespace-only SSIDs cannot pass.
 */
export function validateWifiProvisionFormInput(
  rawSsid: string,
  rawPassword: string,
): WifiProvisionFormValidation {
  const trimmedSsid = typeof rawSsid === 'string' ? rawSsid.trim() : '';
  const result = validateWifiCredentials(trimmedSsid, rawPassword);
  if (result.valid) {
    return {
      valid: true,
      trimmedSsid,
      ssidBytes: result.ssidBytes,
      passBytes: result.passBytes,
      isOpenNetwork: result.isOpenNetwork,
    };
  }
  return {
    valid: false,
    trimmedSsid,
    error: result.error,
  };
}

export function buildWifiSetCommand(ssid: string, password: string): WifiSetCommandPayload {
  const check = validateWifiCredentials(ssid, password);
  if (!check.valid) {
    throw new Error(check.error);
  }
  const wireLine = `${JSON.stringify({ cmd: 'wifi_set', ssid, pass: password })}\n`;
  const redactedDisplay = JSON.stringify({
    cmd: 'wifi_set',
    ssid,
    pass: password.length > 0 ? '***' : '',
  });
  return {
    wireLine,
    redactedDisplay,
    redactedWireLine: `${redactedDisplay}\n`,
  };
}

export function buildWifiClearCommand(): WifiClearCommandPayload {
  const display = JSON.stringify({ cmd: 'wifi_clear' });
  return {
    wireLine: `${display}\n`,
    display,
  };
}

export function createRedactedTxLogEntry(redactedDisplay: string): RedactedTxLogEntry {
  const clean = redactedDisplay.replace(/\r?\n$/, '');
  return {
    text: `> ${clean}`,
    isTx: true,
    rawBytes: textEncoder.encode(`${clean}\n`),
  };
}

export async function executeRedactedUsbWrite(opts: {
  transportMode: 'usb' | 'bridge';
  sourceMode: 'usb' | 'bridge';
  isConnected: boolean;
  wireLine: string;
  redactedDisplay: string;
  sendRaw: (line: string) => void | boolean | Promise<boolean | void>;
}): Promise<RedactedUsbWriteOutcome> {
  if (opts.transportMode !== 'usb' || opts.sourceMode !== 'usb') {
    return {
      ok: false,
      error: 'Wi-Fi NVS provisioning is restricted to direct USB Web Serial (blocked in Bridge mode).',
    };
  }
  if (!opts.isConnected) {
    return {
      ok: false,
      error: 'Connect the ESP device over USB Web Serial before provisioning Wi-Fi.',
    };
  }
  const result = await opts.sendRaw(opts.wireLine);
  if (result === false) {
    return {
      ok: false,
      error: 'USB serial write failed while sending Wi-Fi provisioning command.',
    };
  }
  return {
    ok: true,
    entry: createRedactedTxLogEntry(opts.redactedDisplay),
  };
}

/**
 * Redacts non-empty `pass` values from `wifi_set` JSON payloads before
 * broadcasting `tx_echo` or storing in logs.
 */
export function redactSensitiveSerialText(text: string): string {
  const trimmed = text.trim();
  if (!/["']pass["']/i.test(trimmed)) {
    return text;
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.cmd === 'wifi_set' &&
      typeof parsed.pass === 'string' &&
      parsed.pass.length > 0
    ) {
      return JSON.stringify({ ...parsed, pass: '***' });
    }
  } catch {
    if (/["']cmd["']\s*:\s*["']wifi_set["']/i.test(trimmed)) {
      const maskQuoted = (raw: string, pattern: RegExp) =>
        raw.replace(pattern, (_m, prefix: string, val: string, suffix: string) =>
          val.length > 0 ? `${prefix}***${suffix}` : `${prefix}${suffix}`,
        );
      return maskQuoted(
        maskQuoted(text, /("pass"\s*:\s*")((?:[^"\\]|\\[\s\S])*)("|$)/gi),
        /('pass'\s*:\s*')((?:[^'\\]|\\[\s\S])*)('|$)/gi,
      );
    }
  }
  return text;
}
