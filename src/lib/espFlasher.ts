import type { IEspLoaderTerminal, ResetConstructors } from 'esptool-js';
import {
  ESP32_S3_VID,
  inspectLocalFirmwareBinary,
  isExpectedEsp32Chip,
  resolvePrebuiltTargetForChip,
  validateFirmwareManifest,
  verifyFirmwarePartSha256,
  type ExpectedChipGuard,
  type FirmwareFamily,
  type FirmwareManifest,
  type FirmwareTarget,
  type FirmwareUsbVariant,
  type SupportedEspChip,
} from './firmwareManifest.ts';

export type FlashPhase =
  | 'idle'
  | 'fetching'
  | 'connecting'
  | 'erasing'
  | 'writing'
  | 'resetting'
  | 'reconnecting'
  | 'done'
  | 'error';

export type ManifestLoadResult =
  | { status: 'ready'; manifest: FirmwareManifest }
  | { status: 'unavailable'; reason: string };

export interface FlashProgress {
  phase: FlashPhase;
  overallPct: number;
  partIndex: number;
  partCount: number;
  partLabel: string;
  message: string;
}

export interface FlashPortReleaseOptions {
  reopen?: boolean;
  reconnectBaud?: number;
}

export interface FlashPortReleaseResult {
  reconnected: boolean;
  needsUserReconnect: boolean;
}

export interface FlashExecutionResult {
  ok: boolean;
  aborted?: boolean;
  chipName?: string;
  resolvedChip?: SupportedEspChip;
  resolvedTargetId?: string;
  reconnected: boolean;
  needsUserReconnect: boolean;
  error?: string;
}

export interface FlashAcquireDecisionInput {
  transportMode: 'usb' | 'bridge';
  status: 'disconnected' | 'connecting' | 'connected' | 'released_for_flash' | 'error';
  hasExistingPort: boolean;
  hasActiveBridgePort: boolean;
}

export function resolveFlashAcquirePlan(input: FlashAcquireDecisionInput): {
  reuseExistingUsbPort: boolean;
  shouldSendBridgeRelease: boolean;
} {
  return {
    reuseExistingUsbPort:
      input.transportMode === 'usb' &&
      input.status === 'connected' &&
      input.hasExistingPort,
    shouldSendBridgeRelease:
      input.transportMode === 'bridge' && input.hasActiveBridgePort,
  };
}

export interface FlashReleaseDecisionInput {
  transportMode: 'usb' | 'bridge';
  hasTargetPort: boolean;
  didReenumerate: boolean;
  reopenRequested: boolean;
}

export function resolveFlashReleasePlan(input: FlashReleaseDecisionInput): {
  action: 'bridge_cleanup' | 'close_and_clear' | 'reopen_usb';
  clearPortRef: boolean;
  needsUserReconnect: boolean;
} {
  if (input.transportMode !== 'usb') {
    return {
      action: 'bridge_cleanup',
      clearPortRef: true,
      needsUserReconnect: false,
    };
  }
  if (!input.reopenRequested || !input.hasTargetPort || input.didReenumerate) {
    return {
      action: 'close_and_clear',
      clearPortRef: true,
      needsUserReconnect: input.reopenRequested,
    };
  }
  return {
    action: 'reopen_usb',
    clearPortRef: false,
    needsUserReconnect: false,
  };
}

export interface EsptoolLoaderAdapter {
  IS_STUB: boolean;
  main: (mode?: 'default_reset' | 'no_reset' | 'no_reset_no_sync') => Promise<string>;
  eraseFlash: () => Promise<unknown>;
  writeFlash: (options: {
    fileArray: Array<{ data: Uint8Array; address: number }>;
    flashSize: 'keep';
    flashMode: 'keep';
    flashFreq: 'keep';
    eraseAll: boolean;
    compress: boolean;
    reportProgress?: (fileIndex: number, written: number, total: number) => void;
  }) => Promise<void>;
  after: (mode?: 'hard_reset' | 'soft_reset' | 'no_reset' | 'no_reset_stub') => Promise<void>;
}

export interface EsptoolTransportAdapter {
  device?: WebSerialPortLike;
  _DTR_state?: boolean;
  setDTR?: (state: boolean) => Promise<void>;
  setRTS?: (state: boolean) => Promise<void>;
  setSignals?: (dtr: boolean, rts: boolean, breakSignal?: boolean) => Promise<void>;
  disconnect: () => Promise<void>;
}

export type EsptoolModuleFactory = () => Promise<{
  ESPLoader: new (options: {
    transport: any;
    baudrate: number;
    romBaudrate: number;
    terminal?: IEspLoaderTerminal;
    debugLogging?: boolean;
    resetConstructors?: ResetConstructors;
  }) => EsptoolLoaderAdapter;
  Transport: new (device: any, tracing?: boolean) => EsptoolTransportAdapter;
}>;

export interface WebSerialPortLike {
  readable?: ReadableStream<Uint8Array> | null;
  writable?: WritableStream<Uint8Array> | null;
  open?: (options: { baudRate: number }) => Promise<void>;
  close?: () => Promise<void>;
  getInfo?: () => { usbVendorId?: number; usbProductId?: number };
  setSignals?: (signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
    break?: boolean;
  }) => Promise<void>;
}

export interface FlashPrebuiltOptions {
  target: FirmwareTarget;
  port: WebSerialPortLike;
  uploadBaud?: number;
  eraseAll: boolean;
  reopenAfter: boolean;
  releasePortFromFlash: (options?: FlashPortReleaseOptions) => Promise<FlashPortReleaseResult>;
  onProgress: (progress: FlashProgress) => void;
  onLog: (line: string) => void;
  signal?: AbortSignal;
  loadEsptool?: EsptoolModuleFactory;
}

export interface FlashAutoDetectOptions {
  manifest: FirmwareManifest;
  family: FirmwareFamily;
  preferredUsbVariant?: FirmwareUsbVariant | 'auto';
  port: WebSerialPortLike;
  uploadBaud?: number;
  eraseAll: boolean;
  reopenAfter: boolean;
  releasePortFromFlash: (options?: FlashPortReleaseOptions) => Promise<FlashPortReleaseResult>;
  onProgress: (progress: FlashProgress) => void;
  onLog: (line: string) => void;
  signal?: AbortSignal;
  loadEsptool?: EsptoolModuleFactory;
}

export interface FlashLocalBinaryOptions {
  fileName: string;
  bytes: Uint8Array;
  offset: number;
  expectedChip?: ExpectedChipGuard;
  port: WebSerialPortLike;
  uploadBaud?: number;
  eraseAll: boolean;
  reopenAfter: boolean;
  releasePortFromFlash: (options?: FlashPortReleaseOptions) => Promise<FlashPortReleaseResult>;
  onProgress: (progress: FlashProgress) => void;
  onLog: (line: string) => void;
  signal?: AbortSignal;
  loadEsptool?: EsptoolModuleFactory;
}

interface PreparedPart {
  offset: number;
  data: Uint8Array;
  label: string;
}

const BOOT_READINESS_DELAY_MS = 1200;

function formatHexOffset(offset: number): string {
  return `0x${offset.toString(16)}`;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err || 'Unknown flasher error');
}

function createFlashAbortError(): DOMException {
  return new DOMException('Flash aborted by user before modifying device flash.', 'AbortError');
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError',
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createFlashAbortError();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchFirmwareManifest(signal?: AbortSignal): Promise<ManifestLoadResult> {
  try {
    const res = await fetch('/firmware/manifest.json', {
      cache: 'no-cache',
      signal,
    });
    if (!res.ok) {
      return {
        status: 'unavailable',
        reason: `Prebuilt manifest unavailable (HTTP ${res.status}). Build locally via \`npm run firmware:build\` or use Local .bin File Picker.`,
      };
    }

    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    const trimmed = text.trimStart();
    if (contentType.includes('text/html') || trimmed.startsWith('<!') || trimmed.startsWith('<html')) {
      return {
        status: 'unavailable',
        reason:
          'Prebuilt ESP32-S3 reference binaries are not published on this host yet. Run `npm run firmware:build` locally or flash a local .bin file.',
      };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(text);
    } catch {
      return {
        status: 'unavailable',
        reason: 'Invalid JSON in /firmware/manifest.json.',
      };
    }

    const parsed = validateFirmwareManifest(rawJson);
    if (!parsed.ok) {
      return {
        status: 'unavailable',
        reason: `Firmware manifest rejected by security validator: ${parsed.error}`,
      };
    }

    return { status: 'ready', manifest: parsed.manifest };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { status: 'unavailable', reason: 'Manifest load aborted.' };
    }
    return {
      status: 'unavailable',
      reason: `Unable to load /firmware/manifest.json (${getErrorMessage(err)}).`,
    };
  }
}

async function preparePrebuiltParts(
  target: FirmwareTarget,
  onProgress: (progress: FlashProgress) => void,
  onLog: (line: string) => void,
  signal?: AbortSignal,
): Promise<PreparedPart[]> {
  const parts: PreparedPart[] = [];
  const totalParts = target.parts.length;

  for (let i = 0; i < totalParts; i++) {
    throwIfAborted(signal);
    const part = target.parts[i];
    const label = `${formatHexOffset(part.offset)} (${part.url.split('/').pop() ?? 'part.bin'})`;
    onProgress({
      phase: 'fetching',
      overallPct: Math.round((i / totalParts) * 100),
      partIndex: i + 1,
      partCount: totalParts,
      partLabel: label,
      message: `Downloading ${label}...`,
    });
    onLog(`[fetch] GET ${part.url} @ ${formatHexOffset(part.offset)} (${part.size} bytes)`);

    const res = await fetch(part.url, { cache: 'default', signal });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${part.url}: HTTP ${res.status}`);
    }
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      throw new Error(`Unexpected HTML response instead of binary for ${part.url}`);
    }

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength !== part.size) {
      throw new Error(
        `Size mismatch for ${part.url}: expected ${part.size} bytes, got ${bytes.byteLength} bytes`,
      );
    }

    const shaCheck = await verifyFirmwarePartSha256(bytes, part.sha256);
    if (!shaCheck.valid) {
      throw new Error(
        `SHA-256 integrity verification failed for ${part.url} (got ${shaCheck.actualSha256.slice(0, 12)}...) — aborting before touching device flash`,
      );
    }
    onLog(`[sha256] Verified ${part.sha256.slice(0, 12)}... (${bytes.byteLength} B)`);

    parts.push({
      offset: part.offset,
      data: bytes,
      label,
    });
  }

  return parts;
}

function isWindowsHost(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? '';
  const ua = nav.userAgent ?? '';
  return /Win/i.test(`${platform} ${ua}`);
}

async function applySingleControlSignal(
  transport: EsptoolTransportAdapter,
  signal: { requestToSend?: boolean; dataTerminalReady?: boolean },
): Promise<void> {
  if (typeof transport.device?.setSignals === 'function') {
    if (signal.dataTerminalReady !== undefined) {
      transport._DTR_state = signal.dataTerminalReady;
    }
    await transport.device.setSignals(signal);
    return;
  }
  if (signal.requestToSend !== undefined && typeof transport.setRTS === 'function') {
    await transport.setRTS(signal.requestToSend);
  }
  if (signal.dataTerminalReady !== undefined && typeof transport.setDTR === 'function') {
    await transport.setDTR(signal.dataTerminalReady);
  }
}

async function applyCombinedControlSignals(
  transport: EsptoolTransportAdapter,
  dtr: boolean,
  rts: boolean,
): Promise<void> {
  if (typeof transport.setSignals === 'function') {
    transport._DTR_state = dtr;
    await transport.setSignals(dtr, rts);
    return;
  }
  if (typeof transport.device?.setSignals === 'function') {
    transport._DTR_state = dtr;
    await transport.device.setSignals({ dataTerminalReady: dtr, requestToSend: rts });
  }
}

async function runRtsBeforeDtrReset(
  transport: EsptoolTransportAdapter,
  resetDelay: number,
  gapMs: number,
): Promise<void> {
  // Queue RTS=true before flushing with DTR=false -> atomic USB (DTR=0, RTS=1) so EN pulls LOW.
  await applySingleControlSignal(transport, { requestToSend: true });
  await sleep(gapMs);
  await applySingleControlSignal(transport, { dataTerminalReady: false });
  await sleep(100);
  // Queue RTS=false before DTR=true; after >=2ms on Windows usbser.sys, DTR=true issues one atomic
  // SET_CONTROL_LINE_STATE (DTR=1, RTS=0) instead of a transient (DTR=1, RTS=1) flash-boot glitch.
  await applySingleControlSignal(transport, { requestToSend: false });
  await sleep(gapMs);
  await applySingleControlSignal(transport, { dataTerminalReady: true });
  await sleep(resetDelay);
  await applySingleControlSignal(transport, { dataTerminalReady: false });
}

async function runSimultaneousClassicReset(
  transport: EsptoolTransportAdapter,
  resetDelay: number,
): Promise<void> {
  await applyCombinedControlSignals(transport, false, true);
  await sleep(100);
  await applyCombinedControlSignals(transport, true, false);
  await sleep(resetDelay);
  await applyCombinedControlSignals(transport, false, false);
}

/**
 * Create a ClassicReset strategy tuned for Chromium Web Serial on Windows (`usbser.sys` / CH343)
 * while retaining simultaneous ClassicReset fallback on odd retries and non-Windows hosts.
 */
export function createWebSerialClassicResetStrategy<T extends EsptoolTransportAdapter>(
  transport: T,
  resetDelay: number,
  options: WebSerialResetStrategyOptions = {},
): { transport: T; resetDelay: number; reset: () => Promise<void> } {
  const preferRtsBeforeDtr = options.preferRtsBeforeDtr ?? isWindowsHost();
  const rtsToDtrGapMs = options.rtsToDtrGapMs ?? 5;

  return {
    transport,
    resetDelay,
    reset: async () => {
      const useRtsBeforeDtr = preferRtsBeforeDtr ? resetDelay <= 100 : resetDelay > 100;
      if (useRtsBeforeDtr) {
        await runRtsBeforeDtrReset(transport, Math.min(resetDelay, 100), rtsToDtrGapMs);
        return;
      }
      await runSimultaneousClassicReset(transport, resetDelay);
    },
  };
}

/**
 * Trigger an explicit EN reset pulse on external UART bridges so ESP32-S3 leaves download mode cleanly.
 */
async function pulseUartHardReset(
  transport: EsptoolTransportAdapter,
  gapMs = 5,
): Promise<void> {
  const canControlSignals =
    typeof transport.device?.setSignals === 'function' ||
    typeof transport.setRTS === 'function' ||
    typeof transport.setDTR === 'function' ||
    typeof transport.setSignals === 'function';
  if (!canControlSignals) {
    return;
  }
  await applySingleControlSignal(transport, { requestToSend: true });
  await sleep(gapMs);
  await applySingleControlSignal(transport, { dataTerminalReady: false });
  await sleep(50);
  await applySingleControlSignal(transport, { requestToSend: false });
  await sleep(gapMs);
  await applySingleControlSignal(transport, { dataTerminalReady: false });
}

export interface WebSerialResetStrategyOptions {
  /** Override host OS detection for RTS-before-DTR signal sequencing. */
  preferRtsBeforeDtr?: boolean;
  /** Gap in ms between setting RTS and flushing via DTR (default: 5 ms). */
  rtsToDtrGapMs?: number;
}

function createTerminalAdapter(onLog: (line: string) => void): {
  terminal: IEspLoaderTerminal;
  flush: () => void;
  getDiagnostics: () => string[];
} {
  let lineBuffer = '';
  const diagnostics: string[] = [];
  const pushDiag = (line: string) => {
    if (diagnostics[diagnostics.length - 1] === line) {
      return;
    }
    diagnostics.push(line);
    if (diagnostics.length > 24) {
      diagnostics.shift();
    }
  };
  const flushLine = (raw: string) => {
    const clean = raw.trim();
    if (!clean) {
      return;
    }
    if (clean.startsWith('Debug:')) {
      pushDiag(clean);
      return;
    }
    onLog(clean);
  };
  return {
    terminal: {
      clean: () => {
        lineBuffer = '';
        diagnostics.length = 0;
      },
      writeLine: (data: string) => {
        if (data.trimStart().startsWith('Debug:') && lineBuffer.trim()) {
          flushLine(lineBuffer);
          lineBuffer = '';
        }
        const combined = lineBuffer + data;
        lineBuffer = '';
        for (const seg of combined.split(/\r?\n|\r/)) {
          flushLine(seg);
        }
      },
      write: (data: string) => {
        if (data.trimStart().startsWith('Debug:') && lineBuffer.trim()) {
          flushLine(lineBuffer);
          lineBuffer = '';
        }
        lineBuffer += data;
        if (lineBuffer.includes('\n') || lineBuffer.includes('\r')) {
          const lines = lineBuffer.split(/\r?\n|\r/);
          lineBuffer = lines.pop() ?? '';
          for (const seg of lines) {
            flushLine(seg);
          }
        }
      },
    },
    flush: () => {
      if (lineBuffer.trim()) {
        flushLine(lineBuffer);
      }
      lineBuffer = '';
    },
    getDiagnostics: () => [...diagnostics],
  };
}

const defaultLoadEsptool: EsptoolModuleFactory = () => import('esptool-js');

async function runEsptoolFlashCore(params: {
  parts?: PreparedPart[];
  resolvePartsAfterDetect?: (detectedChip: string) => Promise<{
    parts: PreparedPart[];
    target?: FirmwareTarget;
    resolvedChip?: SupportedEspChip;
  }>;
  expectedChip?: ExpectedChipGuard;
  port: WebSerialPortLike;
  uploadBaud?: number;
  eraseAll: boolean;
  reopenAfter: boolean;
  releasePortFromFlash: (options?: FlashPortReleaseOptions) => Promise<FlashPortReleaseResult>;
  onProgress: (progress: FlashProgress) => void;
  onLog: (line: string) => void;
  signal?: AbortSignal;
  loadEsptool?: EsptoolModuleFactory;
}): Promise<FlashExecutionResult> {
  const {
    expectedChip = 'ANY',
    port,
    uploadBaud = 921600,
    eraseAll,
    reopenAfter,
    releasePortFromFlash,
    onProgress,
    onLog,
    signal,
    loadEsptool = defaultLoadEsptool,
  } = params;

  let activeParts = params.parts ?? [];
  let totalParts = Math.max(1, activeParts.length);

  const rawInfo = typeof port.getInfo === 'function' ? port.getInfo() : undefined;
  const isNativeUsb = rawInfo?.usbVendorId === ESP32_S3_VID;
  // On Native USB-Serial/JTAG (0x303A), keep romBaudrate === baudrate to avoid port reopen disturbance.
  const effectiveUploadBaud = isNativeUsb ? 115200 : uploadBaud;

  let transport: EsptoolTransportAdapter | null = null;
  let released = false;
  let abortListener: (() => void) | null = null;
  const terminalHandle = createTerminalAdapter(onLog);

  const detachAbortListener = () => {
    if (signal && abortListener) {
      signal.removeEventListener('abort', abortListener);
      abortListener = null;
    }
  };

  try {
    throwIfAborted(signal);

    onProgress({
      phase: 'connecting',
      overallPct: 5,
      partIndex: 0,
      partCount: totalParts,
      partLabel:
        expectedChip === 'ANY'
          ? params.resolvePartsAfterDetect
            ? 'Auto-Detect ESP ROM'
            : 'ESP ROM'
          : `${expectedChip} ROM`,
      message:
        expectedChip === 'ANY'
          ? 'Loading Web Flasher engine & auto-detecting ESP chip...'
          : `Loading Web Flasher engine & syncing ${expectedChip} ROM bootloader...`,
    });

    const { ESPLoader, Transport } = await loadEsptool();
    throwIfAborted(signal);

    if (port.readable || port.writable) {
      await port.close?.().catch(() => {});
    }

    transport = new Transport(port, false);
    if (signal) {
      const activeTransport = transport;
      abortListener = () => {
        void activeTransport.disconnect().catch(() => {});
      };
      signal.addEventListener('abort', abortListener, { once: true });
    }

    const loader = new ESPLoader({
      transport,
      baudrate: effectiveUploadBaud,
      romBaudrate: 115200,
      terminal: terminalHandle.terminal,
      debugLogging: true,
      resetConstructors: {
        classicReset: (activeTransport, resetDelay) =>
          createWebSerialClassicResetStrategy(activeTransport, resetDelay),
      },
    });

    onLog(
      `[connect] Syncing chip (USB=${isNativeUsb ? 'Native 0x303A' : 'UART'}, baud=${effectiveUploadBaud})...`,
    );
    const detectedChip = await loader.main('default_reset');
    // Stop allowing signal-triggered transport disconnects before chip checks / flash mutation
    detachAbortListener();
    throwIfAborted(signal);
    onLog(`[chip] Detected target: ${detectedChip}`);

    if (!isExpectedEsp32Chip(detectedChip, expectedChip)) {
      const expectedLabel =
        expectedChip === 'ANY' ? 'an Espressif ESP32 / ESP8266 device' : expectedChip;
      throw new Error(
        `Chip safety check failed: expected ${expectedLabel}, detected "${detectedChip || 'unknown'}". Flash aborted without modifying device.`,
      );
    }

    let resolvedChip: SupportedEspChip | undefined;
    let resolvedTargetId: string | undefined;
    if (params.resolvePartsAfterDetect) {
      const resolved = await params.resolvePartsAfterDetect(detectedChip);
      activeParts = resolved.parts;
      resolvedChip = resolved.resolvedChip;
      resolvedTargetId = resolved.target?.id;
      totalParts = Math.max(1, activeParts.length);
      throwIfAborted(signal);
    }

    if (activeParts.length === 0) {
      throw new Error('No firmware segments prepared to flash.');
    }

    const totalBytesAllParts = Math.max(
      1,
      activeParts.reduce((acc, p) => acc + p.data.byteLength, 0),
    );
    const cumulativeOffsets: number[] = [];
    let runningTotal = 0;
    for (const p of activeParts) {
      cumulativeOffsets.push(runningTotal);
      runningTotal += p.data.byteLength;
    }

    if (eraseAll) {
      throwIfAborted(signal);
      onProgress({
        phase: 'erasing',
        overallPct: 10,
        partIndex: 0,
        partCount: totalParts,
        partLabel: 'Full Flash Erase',
        message: 'Erasing entire SPI flash (including NVS at 0x9000)...',
      });
      onLog('[erase] Clean install requested: erasing flash before writing...');
      if (loader.IS_STUB) {
        await loader.eraseFlash();
      }
    } else {
      throwIfAborted(signal);
    }

    onProgress({
      phase: 'writing',
      overallPct: 12,
      partIndex: 1,
      partCount: totalParts,
      partLabel: activeParts[0].label,
      message: `Writing ${totalParts} image segment${totalParts > 1 ? 's' : ''} to flash...`,
    });

    await loader.writeFlash({
      fileArray: activeParts.map((p) => ({
        data: p.data,
        address: p.offset,
      })),
      flashSize: 'keep',
      flashMode: 'keep',
      flashFreq: 'keep',
      // Full chip erase already executed above so erasing progress remains visible
      eraseAll: false,
      compress: true,
      reportProgress: (fileIndex, written, total) => {
        const part = activeParts[fileIndex];
        const partBase = cumulativeOffsets[fileIndex] ?? 0;
        const partSpan = part?.data.byteLength ?? total;
        const ratio = total > 0 ? Math.min(1, written / total) : 1;
        const overallRatio = Math.min(1, (partBase + ratio * partSpan) / totalBytesAllParts);
        const pct = Math.min(97, Math.max(12, Math.round(12 + overallRatio * 85)));
        onProgress({
          phase: 'writing',
          overallPct: pct,
          partIndex: fileIndex + 1,
          partCount: totalParts,
          partLabel: part?.label ?? `Part ${fileIndex + 1}`,
          message: `Flashing ${part?.label ?? `part ${fileIndex + 1}`} (${Math.round(ratio * 100)}%)...`,
        });
      },
    });

    onProgress({
      phase: 'resetting',
      overallPct: 98,
      partIndex: totalParts,
      partCount: totalParts,
      partLabel: 'RTS Reset',
      message: 'Resetting ESP device out of bootloader & waiting for app boot...',
    });
    onLog('[reset] Triggering hard reset (RTS/EN) to boot flashed firmware...');
    await loader.after('hard_reset').catch(() => {});
    if (!isNativeUsb) {
      await pulseUartHardReset(transport).catch(() => {});
    }
    await transport.disconnect().catch(() => {});
    transport = null;

    await sleep(BOOT_READINESS_DELAY_MS);

    let reconnected = false;
    let needsUserReconnect = false;
    if (reopenAfter) {
      onProgress({
        phase: 'reconnecting',
        overallPct: 99,
        partIndex: totalParts,
        partCount: totalParts,
        partLabel: 'Web Serial',
        message: 'Re-acquiring Web Serial port at 115200 bps...',
      });
      const releaseResult = await releasePortFromFlash({
        reopen: true,
        reconnectBaud: 115200,
      });
      released = true;
      reconnected = releaseResult.reconnected;
      needsUserReconnect = releaseResult.needsUserReconnect;
    } else {
      await releasePortFromFlash({ reopen: false });
      released = true;
    }

    terminalHandle.flush();
    onLog(
      reconnected
        ? '[ready] Firmware flashed and Web Serial reconnected at 115200 bps.'
        : needsUserReconnect
          ? '[ready] Firmware flashed! Click "Reconnect & Provision Wi-Fi" to re-open the USB CDC port.'
          : '[ready] Firmware flashed successfully.',
    );
    onProgress({
      phase: 'done',
      overallPct: 100,
      partIndex: totalParts,
      partCount: totalParts,
      partLabel: 'Complete',
      message: reconnected
        ? 'Flashed & reconnected at 115200 bps.'
        : 'Flashed successfully.',
    });

    return {
      ok: true,
      chipName: detectedChip,
      resolvedChip,
      resolvedTargetId,
      reconnected,
      needsUserReconnect,
    };
  } catch (err) {
    detachAbortListener();
    terminalHandle.flush();
    if (signal?.aborted || isAbortError(err)) {
      const abortMessage = 'Flash cancelled before writing to flash.';
      onLog(`[warn] ${abortMessage}`);
      onProgress({
        phase: 'idle',
        overallPct: 0,
        partIndex: 0,
        partCount: totalParts,
        partLabel: 'Cancelled',
        message: abortMessage,
      });
      return {
        ok: false,
        aborted: true,
        reconnected: false,
        needsUserReconnect: false,
        error: abortMessage,
      };
    }

    const message = getErrorMessage(err);
    const diagnostics = terminalHandle.getDiagnostics();
    for (const diagLine of diagnostics.slice(-12)) {
      onLog(`[diag] ${diagLine}`);
    }
    onLog(`[error] ${message}`);
    if (/Failed to connect/i.test(message)) {
      onLog(
        '[hint] If auto-reset did not trigger download mode, hold BOOT, press & release RST once (keeping BOOT held), release BOOT, then click Flash again (or lower Baud to 460800 / 115200).',
      );
    }
    onProgress({
      phase: 'error',
      overallPct: 0,
      partIndex: 0,
      partCount: totalParts,
      partLabel: 'Failed',
      message,
    });
    return {
      ok: false,
      reconnected: false,
      needsUserReconnect: false,
      error: message,
    };
  } finally {
    detachAbortListener();
    if (transport) {
      await transport.disconnect().catch(() => {});
    }
    if (!released) {
      await releasePortFromFlash({ reopen: false }).catch(() => {});
    }
  }
}

export async function flashPrebuiltTarget(
  options: FlashPrebuiltOptions,
): Promise<FlashExecutionResult> {
  const {
    target,
    port,
    uploadBaud,
    eraseAll,
    reopenAfter,
    releasePortFromFlash,
    onProgress,
    onLog,
    signal,
    loadEsptool,
  } = options;

  try {
    throwIfAborted(signal);
    const parts = await preparePrebuiltParts(target, onProgress, onLog, signal);
    const result = await runEsptoolFlashCore({
      parts,
      expectedChip: target.chip,
      port,
      uploadBaud,
      eraseAll,
      reopenAfter,
      releasePortFromFlash,
      onProgress,
      onLog,
      signal,
      loadEsptool,
    });
    return result.ok ? { ...result, resolvedChip: target.chip, resolvedTargetId: target.id } : result;
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      const abortMessage = 'Flash cancelled before writing to flash.';
      onLog(`[warn] ${abortMessage}`);
      onProgress({
        phase: 'idle',
        overallPct: 0,
        partIndex: 0,
        partCount: target.parts.length,
        partLabel: 'Cancelled',
        message: abortMessage,
      });
      await releasePortFromFlash({ reopen: false }).catch(() => {});
      return {
        ok: false,
        aborted: true,
        reconnected: false,
        needsUserReconnect: false,
        error: abortMessage,
      };
    }

    const message = getErrorMessage(err);
    onLog(`[error] ${message}`);
    onProgress({
      phase: 'error',
      overallPct: 0,
      partIndex: 0,
      partCount: target.parts.length,
      partLabel: 'Verification Failed',
      message,
    });
    await releasePortFromFlash({ reopen: false }).catch(() => {});
    return {
      ok: false,
      reconnected: false,
      needsUserReconnect: false,
      error: message,
    };
  }
}

export async function flashAutoDetectPrebuilt(
  options: FlashAutoDetectOptions,
): Promise<FlashExecutionResult> {
  const {
    manifest,
    family,
    preferredUsbVariant = 'auto',
    port,
    uploadBaud,
    eraseAll,
    reopenAfter,
    releasePortFromFlash,
    onProgress,
    onLog,
    signal,
    loadEsptool,
  } = options;

  const rawInfo = typeof port.getInfo === 'function' ? port.getInfo() : undefined;
  const effectivePreferredUsb: FirmwareUsbVariant =
    preferredUsbVariant === 'auto'
      ? rawInfo?.usbVendorId === ESP32_S3_VID
        ? 'native_usb'
        : 'uart'
      : preferredUsbVariant;

  return await runEsptoolFlashCore({
    expectedChip: 'ANY',
    port,
    uploadBaud,
    eraseAll,
    reopenAfter,
    releasePortFromFlash,
    onProgress,
    onLog,
    signal,
    loadEsptool,
    resolvePartsAfterDetect: async (detectedChip) => {
      const match = resolvePrebuiltTargetForChip(
        manifest,
        family,
        detectedChip,
        effectivePreferredUsb,
      );
      if (!match.ok || !match.target) {
        throw new Error(
          match.error ||
            `No prebuilt firmware matched detected chip "${detectedChip || 'unknown'}".`,
        );
      }
      onLog(
        `[auto-detect] Matched ${match.detectedChip} -> "${match.target.id}" (${match.target.usbVariant}${match.usedFallbackUsbVariant ? ', UART fallback' : ''})`,
      );
      const parts = await preparePrebuiltParts(match.target, onProgress, onLog, signal);
      return {
        parts,
        target: match.target,
        resolvedChip: match.detectedChip ?? undefined,
      };
    },
  });
}

export async function flashLocalBinaryFile(
  options: FlashLocalBinaryOptions,
): Promise<FlashExecutionResult> {
  const {
    fileName,
    bytes,
    offset,
    expectedChip = 'ANY',
    port,
    uploadBaud,
    eraseAll,
    reopenAfter,
    releasePortFromFlash,
    onProgress,
    onLog,
    signal,
    loadEsptool,
  } = options;

  const inspection = inspectLocalFirmwareBinary(bytes, fileName, offset, expectedChip);
  if (!inspection.valid) {
    const message = inspection.error || 'Invalid local ESP firmware binary.';
    onLog(`[error] ${message}`);
    onProgress({
      phase: 'error',
      overallPct: 0,
      partIndex: 0,
      partCount: 1,
      partLabel: fileName,
      message,
    });
    await releasePortFromFlash({ reopen: false }).catch(() => {});
    return {
      ok: false,
      reconnected: false,
      needsUserReconnect: false,
      error: message,
    };
  }

  for (const warn of inspection.warnings) {
    onLog(`[warn] ${warn}`);
  }

  return await runEsptoolFlashCore({
    parts: [
      {
        offset,
        data: bytes,
        label: `${formatHexOffset(offset)} (${fileName})`,
      },
    ],
    expectedChip,
    port,
    uploadBaud,
    eraseAll,
    reopenAfter,
    releasePortFromFlash,
    onProgress,
    onLog,
    signal,
    loadEsptool,
  });
}
