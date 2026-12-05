import {
  DEFAULT_BUFFER_SIZE,
  VALID_BUFFER_SIZES,
  type ValidBufferSize,
} from './workspace.ts';

export interface UsbDeviceInput {
  usbVendorId?: number | string | null;
  usbProductId?: number | string | null;
  vendorId?: number | string | null;
  productId?: number | string | null;
}

export interface UsbDeviceDescription {
  vendorId?: number;
  productId?: number;
  chipLabel: string | null;
  isNativeUsbCdc: boolean;
  suggestedBaud: number;
}

export type BaudDirection = 'higher' | 'lower' | 'unknown';

export interface BaudSampleScore {
  printableRatio: number;
  verdict: 'ok' | 'garbage' | 'binary' | 'insufficient';
  byteCount: number;
}

export interface BaudSuggestionOptions {
  direction?: BaudDirection;
  rememberedBaud?: number | null;
  includeCurrent?: boolean;
}

export type BaudProbeDecision =
  | 'continue'
  | 'locked'
  | 'rejected'
  | 'download_mode';

export interface BaudProbeStepResult {
  decision: BaudProbeDecision;
  nextDeadlineMs: number;
  replayBytes?: Uint8Array;
}

export interface BaudProbeTimeoutResult {
  decision: 'locked' | 'weak_boot_match' | 'rejected';
  replayBytes?: Uint8Array;
}

export interface AutoBufferTracker {
  activeN: ValidBufferSize;
  pendingN: ValidBufferSize | null;
  pendingSinceMs: number | null;
}

/** Upper Fs boundaries separating [64, 128, 256, 512, 1024] */
const AUTO_N_BOUNDARIES = [24, 55, 120, 260] as const;
const AUTO_N_HYSTERESIS = 0.15;

export const BAUD_SUGGESTION_ORDER = [9600, 921600, 460800, 230400, 57600, 74880, 38400, 19200] as const;
const HIGHER_BAUD_PRIORITY = [115200, 921600, 460800, 230400, 74880, 57600, 38400, 19200, 9600] as const;
const LOWER_BAUD_PRIORITY = [115200, 9600, 57600, 74880, 38400, 19200, 230400, 460800, 921600] as const;

export const BAUD_GRACE_WINDOW_MS = 1500;
export const BAUD_MIN_SAMPLE_BYTES = 64;
export const BAUD_PROBE_MIN_BYTES = 24;
export const BAUD_PROBE_BOOT_WINDOW_MS = 700;
export const BAUD_PROBE_POST_BOOT_SETTLE_MS = 700;
export const BAUD_PROBE_ROM_CONFIRM_MS = 1500;
export const BAUD_GARBAGE_RATIO_THRESHOLD = 0.6;
export const BAUD_SEVERE_GARBAGE_RATIO = 0.35;
export const BAUD_PROBE_OK_RATIO = 0.72;
export const AUTO_N_DEBOUNCE_MS = 3000;
export const USB_BAUD_MEMORY_KEY = 'openserial_studio_usb_baud_v1';
const MAX_REMEMBERED_USB_DEVICES = 32;
const MAX_PROBE_WINDOW_BYTES = 512;
const ROM_BOOTLOADER_RE =
  /\b(?:ESP-ROM:|ets\s+[A-Za-z]+\s+\d+|rst:0x[0-9a-f]+|boot:0x[0-9a-f]+|SPI_FAST_FLASH_BOOT|entry\s+0x[0-9a-f]+)\b/i;
const ROM_DOWNLOAD_MODE_RE = /\b(?:DOWNLOAD\s*\(USB\/UART0\)|waiting for download)\b/i;

export function parseUsbHexOrNumber(value: number | string | null | undefined): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 && value <= 0xffff ? Math.floor(value) : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const hex = trimmed.toLowerCase().startsWith('0x') ? trimmed.slice(2) : trimmed;
    if (!/^[0-9a-f]{1,4}$/i.test(hex)) return undefined;
    return parseInt(hex, 16);
  }
  return undefined;
}

/**
 * Identifies common USB-UART bridges and native USB CDC microcontrollers from
 * either Web Serial `port.getInfo()` (numeric) or Node `serialport` (hex strings).
 * Used as a hardware hint label and to suppress meaningless baud suggestions on
 * native USB CDC endpoints (e.g. Espressif 0x303A) that ignore line baud rates.
 */
export function describeUsbDevice(info?: UsbDeviceInput | null): UsbDeviceDescription {
  const vendorId = parseUsbHexOrNumber(info?.usbVendorId ?? info?.vendorId);
  const productId = parseUsbHexOrNumber(info?.usbProductId ?? info?.productId);

  if (vendorId === undefined) {
    return {
      vendorId: undefined,
      productId,
      chipLabel: null,
      isNativeUsbCdc: false,
      suggestedBaud: 115200,
    };
  }

  switch (vendorId) {
    case 0x303a:
      return {
        vendorId,
        productId,
        chipLabel: 'Espressif Native USB',
        isNativeUsbCdc: true,
        suggestedBaud: 115200,
      };
    case 0x1a86: {
      const chipLabel =
        productId === 0x55d3
          ? 'WCH CH343'
          : productId === 0x55d4
            ? 'WCH CH9102'
            : 'WCH CH34x';
      return {
        vendorId,
        productId,
        chipLabel,
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    }
    case 0x10c4:
      return {
        vendorId,
        productId,
        chipLabel: 'Silicon Labs CP210x',
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    case 0x0403:
      return {
        vendorId,
        productId,
        chipLabel: 'FTDI UART',
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    case 0x0483:
      return {
        vendorId,
        productId,
        chipLabel: 'STMicroelectronics ST-Link',
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    case 0x2e8a:
      return {
        vendorId,
        productId,
        chipLabel: 'Raspberry Pi RP2040',
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    case 0x2341:
    case 0x2a03:
      return {
        vendorId,
        productId,
        chipLabel: 'Arduino USB Serial',
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    default: {
      const vidHex = vendorId.toString(16).toUpperCase().padStart(4, '0');
      return {
        vendorId,
        productId,
        chipLabel: `USB ${vidHex}`,
        isNativeUsbCdc: false,
        suggestedBaud: 115200,
      };
    }
  }
}

/**
 * Estimates whether the true UART baud rate is higher or lower than the host's
 * configured baud rate using physical 8N1 bit-smearing signatures:
 * - True baud LOWER than host -> slow 0-bits stretch across multiple fast frames (high 0x00 ratio).
 * - True baud HIGHER than host -> fast transitions + idle-high dominate (high >=0x80 ratio, near-zero 0x00).
 */
export function estimateBaudDirection(bytes: Uint8Array): BaudDirection {
  if (bytes.length < 16) return 'unknown';

  let zeroCount = 0;
  let highBitCount = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x00) zeroCount++;
    if (b >= 0x80) highBitCount++;
  }

  const zeroRatio = zeroCount / bytes.length;
  const highBitRatio = highBitCount / bytes.length;

  if (zeroRatio >= 0.15) return 'lower';
  if (highBitRatio >= 0.45 && zeroRatio < 0.05) return 'higher';
  return 'unknown';
}

/**
 * Evaluates a raw UART byte sample to detect likely baud-rate framing garbage
 * without misclassifying binary framebuffer frames (`0xAA 0x55` sync header)
 * or valid UTF-8 text logs.
 */
export function scoreBaudSample(
  bytes: Uint8Array,
  minBytes = BAUD_MIN_SAMPLE_BYTES,
): BaudSampleScore {
  const byteCount = bytes.length;

  // Binary 8-byte pixel protocol header [0xAA, 0x55] must never trigger a baud warning
  for (let i = 0; i + 1 < byteCount; i++) {
    if (bytes[i] === 0xaa && bytes[i + 1] === 0x55) {
      return { printableRatio: 0, verdict: 'binary', byteCount };
    }
  }

  if (byteCount < minBytes) {
    return { printableRatio: 1, verdict: 'insufficient', byteCount };
  }

  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  let total = 0;
  let printable = 0;

  for (const ch of decoded) {
    total++;
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0xfffd) continue; // UTF-8 replacement character -> framing/encoding corruption
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      printable++;
    } else if (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f)) {
      printable++;
    }
  }

  const printableRatio = total > 0 ? printable / total : 1;
  return {
    printableRatio,
    verdict: printableRatio < BAUD_GARBAGE_RATIO_THRESHOLD ? 'garbage' : 'ok',
    byteCount,
  };
}

/**
 * Stricter lock predicate for active baud probing so random wrong-baud bursts
 * near 0.60 cannot cause false locks while valid COBS/ASCII/UTF-8 frames lock cleanly.
 */
export function isProbeSampleLocked(score: BaudSampleScore): boolean {
  if (score.verdict === 'binary') return true;
  return score.verdict === 'ok' && score.printableRatio >= BAUD_PROBE_OK_RATIO;
}

/**
 * Detects ROM bootloader banner lines (e.g. ESP32 / ESP32-S3 / ESP8266) so active
 * baud probing does not falsely lock onto a 115200 ROM banner before checking whether
 * the application firmware switches to a different baud rate (e.g. 921600).
 */
export function isBootloaderBannerText(text: string): boolean {
  return ROM_BOOTLOADER_RE.test(text);
}

/**
 * Detects ESP32/ESP32-S3 ROM Download Mode banners ("waiting for download") which
 * occur if DTR/RTS glitches latch IO0 LOW during reset.
 */
export function isDownloadModeBanner(text: string): boolean {
  return ROM_DOWNLOAD_MODE_RE.test(text);
}

function appendRollingBytes(target: number[], chunk: Uint8Array, maxLen = MAX_PROBE_WINDOW_BYTES): void {
  if (chunk.length >= maxLen) {
    target.length = 0;
    const offset = chunk.length - maxLen;
    for (let i = offset; i < chunk.length; i++) {
      target.push(chunk[i]);
    }
    return;
  }
  const overflow = target.length + chunk.length - maxLen;
  if (overflow > 0) {
    target.splice(0, overflow);
  }
  for (let i = 0; i < chunk.length; i++) {
    target.push(chunk[i]);
  }
}

/**
 * Pure, deterministic state machine for probing a single candidate UART baud rate.
 *
 * Handles three real-world embedded edge cases:
 * 1. ESP32/ESP32-S3 ROM bootloader burst (~100-350ms after open at 115200 bps) arriving as
 *    >2000 bytes of framing noise when probing 921600 bps — ignored during boot window and
 *    never allowed to freeze the rolling sample window or shrink the silent-wait deadline.
 * 2. Probing 115200 bps on a 921600-bps ESP32-S3 — recognizes ESP-ROM banner, waits for
 *    post-boot application traffic, and rejects 115200 as soon as post-boot bytes turn garbled.
 * 3. Continuously streaming non-resetting boards — locks immediately (< 50ms) when clean
 *    non-ROM traffic arrives.
 */
export class BaudProbeEvaluator {
  private readonly startMs: number;
  private readonly bootWindowEndMs: number;
  private deadlineMs: number;
  private readonly recentBytes: number[] = [];
  private readonly postBootBytes: number[] = [];
  private firstPostBootMs: number | null = null;
  private lastChunkMs: number | null = null;
  private sawBootBanner = false;
  private sawPostBannerBytes = false;
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });

  public constructor(startMs: number, maxSilentWaitMs: number) {
    this.startMs = startMs;
    this.bootWindowEndMs = startMs + BAUD_PROBE_BOOT_WINDOW_MS;
    this.deadlineMs = startMs + maxSilentWaitMs;
  }

  public getDeadlineMs(): number {
    return this.deadlineMs;
  }

  public push(chunk: Uint8Array, nowMs: number): BaudProbeStepResult {
    if (chunk.length === 0) {
      return { decision: 'continue', nextDeadlineMs: this.deadlineMs };
    }

    appendRollingBytes(this.recentBytes, chunk);
    const recentArr = new Uint8Array(this.recentBytes);
    const recentText = this.decoder.decode(recentArr);

    if (isDownloadModeBanner(recentText)) {
      return { decision: 'download_mode', nextDeadlineMs: nowMs };
    }

    const elapsed = nowMs - this.startMs;

    // If we already observed a clean ROM bootloader banner, inspect every subsequent chunk
    // for either clean post-boot app traffic or a baud-rate switch to framing garbage.
    if (this.sawBootBanner) {
      const chunkText = this.decoder.decode(chunk);
      const chunkStillRom = isBootloaderBannerText(chunkText);
      if (!chunkStillRom) {
        this.sawPostBannerBytes = true;
        appendRollingBytes(this.postBootBytes, chunk);
        if (this.firstPostBootMs === null) {
          this.firstPostBootMs = nowMs;
          this.deadlineMs = Math.min(this.deadlineMs, nowMs + BAUD_PROBE_POST_BOOT_SETTLE_MS);
        }
        const postArr = new Uint8Array(this.postBootBytes);
        // Even a short 8-byte burst of severe framing garbage right after `entry 0x...`
        // proves the application firmware switched to a different baud rate.
        if (postArr.length >= 8) {
          const quickScore = scoreBaudSample(postArr, 8);
          if (quickScore.printableRatio < 0.45) {
            return { decision: 'rejected', nextDeadlineMs: nowMs };
          }
        }
        if (postArr.length >= BAUD_PROBE_MIN_BYTES) {
          const postScore = scoreBaudSample(postArr, BAUD_PROBE_MIN_BYTES);
          if (isProbeSampleLocked(postScore)) {
            return { decision: 'locked', nextDeadlineMs: nowMs, replayBytes: postArr };
          }
          if (postScore.verdict === 'garbage') {
            return { decision: 'rejected', nextDeadlineMs: nowMs };
          }
        }
      }
      this.lastChunkMs = nowMs;
      return { decision: 'continue', nextDeadlineMs: this.deadlineMs };
    }

    // Phase A: Early boot-transient grace window (< 700ms after open)
    if (elapsed < BAUD_PROBE_BOOT_WINDOW_MS) {
      this.lastChunkMs = nowMs;
      if (recentArr.length >= BAUD_PROBE_MIN_BYTES) {
        const recentScore = scoreBaudSample(recentArr, BAUD_PROBE_MIN_BYTES);
        if (isProbeSampleLocked(recentScore)) {
          if (isBootloaderBannerText(recentText)) {
            this.sawBootBanner = true;
            this.postBootBytes.length = 0;
            this.firstPostBootMs = null;
            // Check if the same chunk already carried post-`entry 0x...` trailing bytes
            const entryMatch = recentText.match(/entry\s+0x[0-9a-f]+\r?\n([\s\S]+)$/i);
            if (entryMatch && entryMatch[1].length > 0) {
              const trailingBytes = new TextEncoder().encode(entryMatch[1]);
              if (trailingBytes.length >= 8) {
                const trailScore = scoreBaudSample(trailingBytes, 8);
                if (trailScore.printableRatio < 0.45) {
                  return { decision: 'rejected', nextDeadlineMs: nowMs };
                }
              }
            }
            const confirmDeadline = Math.max(
              nowMs + BAUD_PROBE_ROM_CONFIRM_MS,
              this.bootWindowEndMs + 900,
            );
            this.deadlineMs = Math.min(this.deadlineMs, confirmDeadline);
            return { decision: 'continue', nextDeadlineMs: this.deadlineMs };
          }

          // Clean non-ROM application stream (board did not reset) -> lock immediately!
          return { decision: 'locked', nextDeadlineMs: nowMs, replayBytes: recentArr };
        }
      }
      // Boot-window garbage is NEVER fast-rejected and NEVER tightens deadlineMs
      return { decision: 'continue', nextDeadlineMs: this.deadlineMs };
    }

    // Phase B: Post-boot window (>= 700ms after open)
    // If a >=150ms silence gap ended and postBootBytes currently holds garbage, reset for the new burst
    if (
      this.lastChunkMs !== null &&
      nowMs - this.lastChunkMs >= 150 &&
      this.postBootBytes.length > 0
    ) {
      const prevScore = scoreBaudSample(new Uint8Array(this.postBootBytes), Math.min(8, this.postBootBytes.length));
      if (prevScore.verdict === 'garbage') {
        this.postBootBytes.length = 0;
        this.firstPostBootMs = null;
      }
    }

    appendRollingBytes(this.postBootBytes, chunk);
    this.lastChunkMs = nowMs;

    if (this.firstPostBootMs === null) {
      this.firstPostBootMs = nowMs;
      this.deadlineMs = Math.min(this.deadlineMs, nowMs + BAUD_PROBE_POST_BOOT_SETTLE_MS);
    }

    const postArr = new Uint8Array(this.postBootBytes);
    if (postArr.length >= BAUD_PROBE_MIN_BYTES) {
      const postScore = scoreBaudSample(postArr, BAUD_PROBE_MIN_BYTES);
      if (isProbeSampleLocked(postScore)) {
        return { decision: 'locked', nextDeadlineMs: nowMs, replayBytes: postArr };
      }
      if (
        postScore.verdict === 'garbage' &&
        (postArr.length >= 48 || nowMs - this.firstPostBootMs >= 350)
      ) {
        return { decision: 'rejected', nextDeadlineMs: nowMs };
      }
    }

    return { decision: 'continue', nextDeadlineMs: this.deadlineMs };
  }

  public onTimeout(): BaudProbeTimeoutResult {
    if (this.postBootBytes.length >= BAUD_PROBE_MIN_BYTES) {
      const postArr = new Uint8Array(this.postBootBytes);
      const postScore = scoreBaudSample(postArr, BAUD_PROBE_MIN_BYTES);
      if (isProbeSampleLocked(postScore)) {
        return { decision: 'locked', replayBytes: postArr };
      }
      if (postScore.verdict === 'garbage') {
        return { decision: 'rejected' };
      }
    }

    if (this.sawBootBanner) {
      if (this.sawPostBannerBytes && this.postBootBytes.length >= 8) {
        const postScore = scoreBaudSample(new Uint8Array(this.postBootBytes), 8);
        if (postScore.printableRatio < 0.45) {
          return { decision: 'rejected' };
        }
      }
      return {
        decision: 'weak_boot_match',
        replayBytes: new Uint8Array(this.recentBytes),
      };
    }

    return { decision: 'rejected' };
  }
}

/**
 * Returns candidate baud rates to suggest or scan when framing garbage is detected,
 * excluding the currently configured baud rate by default (set `includeCurrent: true`
 * for manual scans when the current baud has not been proven garbled).
 */
export function getSuggestedBaudCandidates(
  currentBaud: number,
  options?: BaudSuggestionOptions,
): number[] {
  const direction: BaudDirection = options?.direction ?? 'unknown';
  const includeCurrent = Boolean(options?.includeCurrent);
  const rawRemembered = options?.rememberedBaud;
  const rememberedBaud =
    typeof rawRemembered === 'number' &&
    Number.isFinite(rawRemembered) &&
    rawRemembered > 0 &&
    (includeCurrent || rawRemembered !== currentBaud)
      ? Math.floor(rawRemembered)
      : null;

  const candidates: number[] = [];
  const pushUnique = (baud: number) => {
    if ((includeCurrent || baud !== currentBaud) && !candidates.includes(baud)) {
      candidates.push(baud);
    }
  };

  const rememberedMatchesDirection =
    rememberedBaud !== null &&
    (direction === 'unknown' ||
      (direction === 'higher' && rememberedBaud > currentBaud) ||
      (direction === 'lower' && rememberedBaud < currentBaud));

  if (rememberedMatchesDirection && rememberedBaud !== null) {
    pushUnique(rememberedBaud);
  }

  if (direction === 'higher') {
    for (const baud of HIGHER_BAUD_PRIORITY) {
      if (baud > currentBaud) pushUnique(baud);
    }
    if (rememberedBaud !== null) pushUnique(rememberedBaud);
    for (const baud of BAUD_SUGGESTION_ORDER) {
      pushUnique(baud);
    }
    pushUnique(115200);
    if (includeCurrent) pushUnique(currentBaud);
    return candidates;
  }

  if (direction === 'lower') {
    for (const baud of LOWER_BAUD_PRIORITY) {
      if (baud < currentBaud) pushUnique(baud);
    }
    if (rememberedBaud !== null) pushUnique(rememberedBaud);
    for (const baud of HIGHER_BAUD_PRIORITY) {
      pushUnique(baud);
    }
    if (includeCurrent) pushUnique(currentBaud);
    return candidates;
  }

  // Default ('unknown'): prioritize 115200, then high/common rates (including 921600 & 9600)
  pushUnique(115200);
  for (const baud of BAUD_SUGGESTION_ORDER) {
    pushUnique(baud);
  }
  if (includeCurrent) pushUnique(currentBaud);
  return candidates;
}

export function makeUsbDeviceKey(
  vendorId?: number | string | null,
  productId?: number | string | null,
): string | null {
  const vid = parseUsbHexOrNumber(vendorId);
  if (vid === undefined) return null;
  const pid = parseUsbHexOrNumber(productId) ?? 0;
  const vidHex = vid.toString(16).toUpperCase().padStart(4, '0');
  const pidHex = pid.toString(16).toUpperCase().padStart(4, '0');
  return `${vidHex}:${pidHex}`;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadRememberedUsbBaud(
  info?: UsbDeviceInput | null,
  storage?: Pick<Storage, 'getItem'> | null,
): number | null {
  const key = makeUsbDeviceKey(
    info?.usbVendorId ?? info?.vendorId,
    info?.usbProductId ?? info?.productId,
  );
  if (!key) return null;

  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;

  try {
    const raw = store.getItem(USB_BAUD_MEMORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const val = parsed?.[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return Math.floor(val);
    }
    return null;
  } catch {
    return null;
  }
}

export function saveRememberedUsbBaud(
  info: UsbDeviceInput | null | undefined,
  baudRate: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): void {
  if (!Number.isFinite(baudRate) || baudRate <= 0) return;
  const key = makeUsbDeviceKey(
    info?.usbVendorId ?? info?.vendorId,
    info?.usbProductId ?? info?.productId,
  );
  if (!key) return;

  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;

  try {
    let map: Record<string, number> = {};
    const raw = store.getItem(USB_BAUD_MEMORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        map = { ...(parsed as Record<string, number>) };
      }
    }
    delete map[key];
    map[key] = Math.floor(baudRate);
    const keys = Object.keys(map);
    if (keys.length > MAX_REMEMBERED_USB_DEVICES) {
      for (const oldest of keys.slice(0, keys.length - MAX_REMEMBERED_USB_DEVICES)) {
        delete map[oldest];
      }
    }
    store.setItem(USB_BAUD_MEMORY_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

/**
 * Selects an FFT / telemetry ring-buffer window size N in {64, 128, 256, 512, 1024}
 * from the measured sample rate Fs (Hz). When `currentN` is supplied, applies
 * ±15% hysteresis around bucket boundaries so jittery Fs never oscillates N.
 */
export function resolveAutoBufferSize(
  sampleRateHz: number,
  currentN?: ValidBufferSize
): ValidBufferSize {
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
    return currentN ?? DEFAULT_BUFFER_SIZE;
  }

  if (currentN === undefined) {
    for (let i = 0; i < AUTO_N_BOUNDARIES.length; i++) {
      if (sampleRateHz <= AUTO_N_BOUNDARIES[i]) {
        return VALID_BUFFER_SIZES[i];
      }
    }
    return VALID_BUFFER_SIZES[VALID_BUFFER_SIZES.length - 1];
  }

  let idx = VALID_BUFFER_SIZES.indexOf(currentN);
  if (idx < 0) {
    idx = VALID_BUFFER_SIZES.indexOf(DEFAULT_BUFFER_SIZE);
  }

  while (idx < AUTO_N_BOUNDARIES.length && sampleRateHz > AUTO_N_BOUNDARIES[idx] * (1 + AUTO_N_HYSTERESIS)) {
    idx++;
  }
  while (idx > 0 && sampleRateHz < AUTO_N_BOUNDARIES[idx - 1] * (1 - AUTO_N_HYSTERESIS)) {
    idx--;
  }

  return VALID_BUFFER_SIZES[idx];
}

/**
 * Pure state-transition helper adding a stability debounce window (default 3s)
 * on top of hysteresis-filtered `resolveAutoBufferSize`.
 */
export function stepAutoBufferTracker(
  tracker: AutoBufferTracker,
  sampleRateHz: number,
  nowMs: number,
  debounceMs = AUTO_N_DEBOUNCE_MS
): AutoBufferTracker {
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
    return { activeN: tracker.activeN, pendingN: null, pendingSinceMs: null };
  }

  const targetN = resolveAutoBufferSize(sampleRateHz, tracker.activeN);
  if (targetN === tracker.activeN) {
    return { activeN: tracker.activeN, pendingN: null, pendingSinceMs: null };
  }

  if (tracker.pendingN === targetN && tracker.pendingSinceMs !== null) {
    if (nowMs - tracker.pendingSinceMs >= debounceMs) {
      return { activeN: targetN, pendingN: null, pendingSinceMs: null };
    }
    return tracker;
  }

  return {
    activeN: tracker.activeN,
    pendingN: targetN,
    pendingSinceMs: nowMs,
  };
}

const ANSI_CSI_SEQUENCE_REGEX = new RegExp(
  `${String.fromCharCode(0x1b)}\\[[0-9;?]*[A-Za-z]`,
  'g',
);
const BROWNOUT_CONSOLE_PATTERNS = [
  /\bbrownout detector was triggered\b/i,
  /(?:^|[\s\]])e\s+bod:(?:\s|$)/i,
  /\brtc_wdt\b.*\bbrownout\b/i,
  /\b(?:BROWNOUT_RST|RTCWDT_BROWN_OUT_RESET)\b/,
  /\brst:0x[0-9a-f]+\s*\([^)]*brown_?out[^)]*\)/i,
];

/**
 * Detects ESP32/ESP-IDF hardware brownout reset diagnostics on the UART console
 * (e.g., `E BOD: Brownout detector was triggered`, ANSI-colored IDF logs, or
 * ROM `rst:0xf (BROWNOUT_RST)`) while ignoring JSON frames such as RF SSIDs.
 */
export function isBrownoutLogLine(line: string): boolean {
  if (!line) return false;
  const trimmed = line.trim();
  if (trimmed.length < 5 || trimmed.startsWith('{')) return false;
  const clean = trimmed.replace(ANSI_CSI_SEQUENCE_REGEX, '').trim();
  return BROWNOUT_CONSOLE_PATTERNS.some((pattern) => pattern.test(clean));
}
