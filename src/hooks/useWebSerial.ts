import { useState, useCallback, useRef, useEffect } from 'react';
import {
  MAX_PARSE_LINE_LEN,
  parseHexInput,
  shouldFlushUnframedBuffer,
  splitSerialFrames,
  toHexString,
} from '../lib/parser';
import { StatefulBinaryDemuxer } from '../lib/framebuffer';
import { BaudProbeEvaluator } from '../lib/autoSerial';
import {
  appendBridgeToken,
  describeBridgeConnectionError,
  isValidBridgeWsUrl,
  resolveEffectiveBridgeWsUrl,
} from '../lib/bridgeUrl';
import { isDeviceLostError, isExpectedReaderReleaseError } from '../lib/serialErrors';
import {
  resolveFlashAcquirePlan,
  resolveFlashReleasePlan,
  type FlashPortReleaseOptions,
  type FlashPortReleaseResult,
} from '../lib/espFlasher';

export type { FlashPortReleaseOptions, FlashPortReleaseResult };

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'released_for_flash' | 'error';
export type TransportMode = 'usb' | 'bridge';

export interface UsbPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

export interface AcquiredFlashPort {
  port: any;
  portInfo: UsbPortInfo | null;
}

export interface AutoScanProgress {
  currentBaud: number;
  index: number;
  total: number;
}

export interface AutoScanResult {
  matchedBaud: number | null;
  cancelled: boolean;
  error?: string;
}

export interface SerialConnectionOptions {
  baudRate?: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: 'none' | 'even' | 'odd';
  wsUrl?: string;
  wsToken?: string;
}

export type SerialDataCallback = (data: string, isMcpTx?: boolean, rawBytes?: Uint8Array) => void;
export type SerialRawCallback = (chunk: Uint8Array) => void;

export function useWebSerial() {
  const [transportMode, setTransportModeState] = useState<TransportMode>('usb');
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [error, setError] = useState<string | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<any | null>(null);
  const [usbPortInfo, setUsbPortInfo] = useState<UsbPortInfo | null>(null);
  const [sessionId, setSessionId] = useState<number>(0);
  const [isAutoScanning, setIsAutoScanning] = useState<boolean>(false);
  const [autoScanProgress, setAutoScanProgress] = useState<AutoScanProgress | null>(null);

  // Stable mirrors of state for async callbacks without re-creating readLoop
  const transportModeRef = useRef<TransportMode>('usb');
  const statusRef = useRef<ConnectionStatus>('disconnected');
  const bridgeStatusRef = useRef<any | null>(null);
  const isAutoScanningRef = useRef<boolean>(false);
  const scanTokenRef = useRef<number>(0);
  const autoScanAbortRef = useRef<{
    cancelled: boolean;
    cancelReader: (() => void) | null;
  }>({ cancelled: false, cancelReader: null });

  statusRef.current = status;
  bridgeStatusRef.current = bridgeStatus;

  const setTransportMode = useCallback((mode: TransportMode) => {
    transportModeRef.current = mode;
    setTransportModeState(mode);
  }, []);

  // USB Web Serial references
  const portRef = useRef<any | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const writerRef = useRef<WritableStreamDefaultWriter<Uint8Array> | null>(null);
  const keepReadingRef = useRef<boolean>(false);
  const isReadingRef = useRef<boolean>(false);
  const isFlashingRef = useRef<boolean>(false);
  const usbReenumeratedDuringFlashRef = useRef<boolean>(false);
  const flashPortRef = useRef<any | null>(null);
  const readLoopPromiseRef = useRef<Promise<void> | null>(null);
  const encoderRef = useRef<TextEncoder>(new TextEncoder());

  // Bridge WebSocket & unified data callbacks
  const wsRef = useRef<WebSocket | null>(null);
  const callbacksRef = useRef<{
    onData?: SerialDataCallback;
    onRawData?: SerialRawCallback;
  }>({});

  const registerCallbacks = useCallback((onData?: SerialDataCallback, onRawData?: SerialRawCallback) => {
    callbacksRef.current = { onData, onRawData };
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const stopUsbReaderAndClose = useCallback(async (portToClose?: any) => {
    keepReadingRef.current = false;

    if (readerRef.current) {
      await readerRef.current.cancel().catch(() => {});
    }

    if (readLoopPromiseRef.current) {
      await readLoopPromiseRef.current.catch(() => {});
    }

    if (readerRef.current) {
      try {
        readerRef.current.releaseLock();
      } catch {
        // Lock already released in readLoop finally
      }
      readerRef.current = null;
    }

    if (writerRef.current) {
      try {
        writerRef.current.releaseLock();
      } catch {
        // Lock already released
      }
      writerRef.current = null;
    }

    const targetPort = portToClose ?? portRef.current;
    if (targetPort) {
      await targetPort.close().catch(() => {});
    }
  }, []);

  const connectBridge = useCallback((customWsUrl?: string, wsToken?: string) => {
    setStatus('connecting');
    setError(null);

    const loc = typeof window !== 'undefined' ? window.location : null;
    const baseUrl = resolveEffectiveBridgeWsUrl(customWsUrl, loc);
    const pageProtocol = loc?.protocol;
    const hasToken = Boolean(wsToken?.trim());

    if (!isValidBridgeWsUrl(baseUrl)) {
      setStatus('error');
      setError(describeBridgeConnectionError(baseUrl, pageProtocol, hasToken));
      return;
    }

    const fullUrl = appendBridgeToken(baseUrl, wsToken);

    let didOpen = false;
    try {
      const socket = new WebSocket(fullUrl);
      wsRef.current = socket;

      socket.onopen = () => {
        didOpen = true;
        setStatus('connected');
        setError(null);
        setSessionId((n) => n + 1);
      };

      socket.onmessage = (event) => {
        try {
          if (typeof event.data !== 'string') return;
          const msg = JSON.parse(event.data);
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'rx_data' && typeof msg.line === 'string') {
            const safeLine =
              msg.line.length > MAX_PARSE_LINE_LEN
                ? msg.line.slice(0, MAX_PARSE_LINE_LEN)
                : msg.line;
            let rawBytes: Uint8Array | undefined;
            if (typeof msg.rawHex === 'string' && msg.rawHex.length <= MAX_PARSE_LINE_LEN * 3) {
              rawBytes = parseHexInput(msg.rawHex) ?? undefined;
            }
            if (rawBytes && callbacksRef.current.onRawData) {
              callbacksRef.current.onRawData(rawBytes);
            }
            if (callbacksRef.current.onData) {
              callbacksRef.current.onData(safeLine, false, rawBytes);
            }
          } else if (
            msg.type === 'rx_raw' &&
            typeof msg.rawHex === 'string' &&
            msg.rawHex.length <= MAX_PARSE_LINE_LEN * 3
          ) {
            const rawBytes = parseHexInput(msg.rawHex) ?? undefined;
            if (rawBytes && callbacksRef.current.onRawData) {
              callbacksRef.current.onRawData(rawBytes);
            }
          } else if (msg.type === 'tx_echo' && typeof msg.text === 'string') {
            const isMcp = msg.origin === 'mcp';
            if (isMcp && callbacksRef.current.onData) {
              callbacksRef.current.onData(msg.text.slice(0, MAX_PARSE_LINE_LEN), true);
            }
          } else if (msg.type === 'ports_list' && Array.isArray(msg.ports)) {
            const safePorts = msg.ports.filter(
              (p: unknown): p is { path: string } =>
                Boolean(p && typeof p === 'object' && typeof (p as { path?: unknown }).path === 'string'),
            );
            setBridgeStatus((prev: any) => ({ ...(prev ?? {}), availablePorts: safePorts }));
          } else if (msg.type === 'status' && msg.data && typeof msg.data === 'object') {
            const raw = msg.data as Record<string, unknown>;
            const rawRfBench =
              raw.rfBench && typeof raw.rfBench === 'object'
                ? (raw.rfBench as Record<string, unknown>)
                : null;
            const safeRfBench = rawRfBench
              ? {
                  enabled: Boolean(rawRfBench.enabled),
                  host: typeof rawRfBench.host === 'string' ? rawRfBench.host.slice(0, 63) : '127.0.0.1',
                  tcpPort:
                    typeof rawRfBench.tcpPort === 'number' && Number.isFinite(rawRfBench.tcpPort)
                      ? rawRfBench.tcpPort
                      : 8766,
                  udpPort:
                    typeof rawRfBench.udpPort === 'number' && Number.isFinite(rawRfBench.udpPort)
                      ? rawRfBench.udpPort
                      : 8767,
                  lanHosts: Array.isArray(rawRfBench.lanHosts)
                    ? rawRfBench.lanHosts
                        .filter((h): h is string => typeof h === 'string' && h.length <= 63)
                        .slice(0, 8)
                    : [],
                }
              : undefined;
            const safeStatus = {
              ...raw,
              activePort: typeof raw.activePort === 'string' ? raw.activePort : null,
              baudRate: typeof raw.baudRate === 'number' && Number.isFinite(raw.baudRate) ? raw.baudRate : 115200,
              status: typeof raw.status === 'string' ? raw.status : 'disconnected',
              availablePorts: Array.isArray(raw.availablePorts)
                ? raw.availablePorts.filter(
                    (p: unknown) =>
                      Boolean(p && typeof p === 'object' && typeof (p as { path?: unknown }).path === 'string'),
                  )
                : undefined,
              rfBench: safeRfBench,
            };
            setBridgeStatus(safeStatus);
            if (safeStatus.status === 'released_for_flash') {
              setStatus('released_for_flash');
            } else if (safeStatus.status === 'connected' || safeStatus.status === 'disconnected') {
              // Keep WS connected even while no physical/sim port is active (idle homelab mode)
              setStatus('connected');
            }
          }
        } catch (err) {
          console.error('[Bridge WS] Failed to parse message:', err);
        }
      };

      socket.onerror = () => {
        setStatus('error');
        setError(describeBridgeConnectionError(baseUrl, pageProtocol, hasToken));
      };

      socket.onclose = () => {
        if (!didOpen) {
          setStatus('error');
          setError(describeBridgeConnectionError(baseUrl, pageProtocol, hasToken));
        } else {
          setStatus((prev) => (prev === 'connected' || prev === 'released_for_flash' ? 'disconnected' : prev));
        }
        wsRef.current = null;
      };
    } catch (err: any) {
      setStatus('error');
      const rawMsg = err?.message || '';
      if (rawMsg.toLowerCase().includes('insecure') || rawMsg.toLowerCase().includes('security')) {
        setError(describeBridgeConnectionError(baseUrl, pageProtocol, hasToken));
      } else {
        setError(rawMsg || describeBridgeConnectionError(baseUrl, pageProtocol, hasToken));
      }
    }
  }, []);

  const connectUsb = useCallback(
    async (baudRate = 115200, options?: Omit<SerialConnectionOptions, 'baudRate'>): Promise<boolean> => {
      try {
        if (!('serial' in navigator)) {
          throw new Error('Web Serial API is not supported in this browser. Please use Chrome, Edge, or Opera.');
        }
        const serial = (navigator as any).serial;

        if (portRef.current) {
          await stopUsbReaderAndClose(portRef.current);
          portRef.current = null;
        }

        statusRef.current = 'connecting';
        setStatus('connecting');
        setError(null);

        const port = await serial.requestPort();
        await port.open({
          baudRate,
          dataBits: options?.dataBits ?? 8,
          stopBits: options?.stopBits ?? 1,
          parity: options?.parity ?? 'none',
        });

        const rawInfo = typeof port.getInfo === 'function' ? port.getInfo() : null;
        setUsbPortInfo(
          rawInfo
            ? {
                usbVendorId: typeof rawInfo.usbVendorId === 'number' ? rawInfo.usbVendorId : undefined,
                usbProductId: typeof rawInfo.usbProductId === 'number' ? rawInfo.usbProductId : undefined,
              }
            : null
        );

        portRef.current = port;
        usbReenumeratedDuringFlashRef.current = false;
        keepReadingRef.current = true;
        statusRef.current = 'connected';
        setStatus('connected');
        setSessionId((n) => n + 1);
        return true;
      } catch (err: any) {
        if (err?.name === 'NotFoundError') {
          // User cancelled the browser port picker — return cleanly to idle
          statusRef.current = 'disconnected';
          setStatus('disconnected');
          setError(null);
          portRef.current = null;
          setUsbPortInfo(null);
          return false;
        }
        console.error('Serial Connection Error:', err);
        statusRef.current = 'error';
        setStatus('error');
        setError(err?.message || 'Failed to connect');
        portRef.current = null;
        setUsbPortInfo(null);
        return false;
      }
    },
    [stopUsbReaderAndClose]
  );

  const connect = useCallback(
    async (baudRate = 115200, options?: SerialConnectionOptions): Promise<boolean> => {
      if (transportModeRef.current === 'bridge') {
        connectBridge(options?.wsUrl, options?.wsToken);
        return true;
      }
      return await connectUsb(baudRate, options);
    },
    [connectBridge, connectUsb]
  );

  const cancelAutoDetectBaud = useCallback(() => {
    autoScanAbortRef.current.cancelled = true;
    autoScanAbortRef.current.cancelReader?.();
  }, []);

  const replayCapturedBytes = useCallback((bytes: Uint8Array) => {
    if (!bytes || bytes.length === 0) return;

    const rawCb = callbacksRef.current.onRawData;
    if (rawCb) {
      try {
        rawCb(bytes);
      } catch (err) {
        console.error('Error replaying raw baud-scan chunk:', err);
      }
    }

    const demuxer = new StatefulBinaryDemuxer();
    const { cleanTextBytes } = demuxer.push(bytes);
    if (cleanTextBytes.length === 0) return;

    const decoded = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(cleanTextBytes);
    const { frames } = splitSerialFrames(decoded);
    const dataCb = callbacksRef.current.onData;
    if (dataCb) {
      for (const frame of frames) {
        dataCb(frame, false, bytes);
      }
    }
  }, []);

  const disconnect = useCallback(async () => {
    scanTokenRef.current += 1;
    if (isAutoScanningRef.current) {
      cancelAutoDetectBaud();
      isAutoScanningRef.current = false;
      setIsAutoScanning(false);
      setAutoScanProgress(null);
    }

    if (transportModeRef.current === 'bridge') {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      isFlashingRef.current = false;
      statusRef.current = 'disconnected';
      setStatus('disconnected');
      setError(null);
      return;
    }

    try {
      isFlashingRef.current = false;
      await stopUsbReaderAndClose(portRef.current);
      portRef.current = null;
      setUsbPortInfo(null);
      statusRef.current = 'disconnected';
      setStatus('disconnected');
      setError(null);
    } catch (err: any) {
      console.error('Serial Disconnect Error:', err);
      setError(err?.message || 'Failed to disconnect');
    }
  }, [cancelAutoDetectBaud, stopUsbReaderAndClose]);

  const acquirePortForFlash = useCallback(async (): Promise<AcquiredFlashPort | null> => {
    if (!('serial' in navigator)) {
      throw new Error('Web Serial API is not supported in this browser. Please use Chrome, Edge, or Opera.');
    }

    scanTokenRef.current += 1;
    if (isAutoScanningRef.current) {
      cancelAutoDetectBaud();
      isAutoScanningRef.current = false;
      setIsAutoScanning(false);
      setAutoScanProgress(null);
    }

    const previousStatus = statusRef.current;
    const existingPort = portRef.current;
    const acquirePlan = resolveFlashAcquirePlan({
      transportMode: transportModeRef.current,
      status: previousStatus,
      hasExistingPort: Boolean(existingPort),
      hasActiveBridgePort: Boolean(bridgeStatusRef.current?.activePort),
    });

    isFlashingRef.current = true;
    usbReenumeratedDuringFlashRef.current = false;
    setError(null);

    if (acquirePlan.reuseExistingUsbPort && existingPort) {
      flashPortRef.current = existingPort;
      statusRef.current = 'released_for_flash';
      setStatus('released_for_flash');
      await stopUsbReaderAndClose(existingPort);
      const rawInfo = typeof existingPort.getInfo === 'function' ? existingPort.getInfo() : null;
      const portInfo: UsbPortInfo | null = rawInfo
        ? {
            usbVendorId: typeof rawInfo.usbVendorId === 'number' ? rawInfo.usbVendorId : undefined,
            usbProductId: typeof rawInfo.usbProductId === 'number' ? rawInfo.usbProductId : undefined,
          }
        : null;
      setUsbPortInfo(portInfo);
      return { port: existingPort, portInfo };
    }

    // Drop any closed/stale USB port reference before prompting the user for a new port
    if (existingPort && transportModeRef.current === 'usb') {
      await stopUsbReaderAndClose(existingPort).catch(() => {});
      portRef.current = null;
      setUsbPortInfo(null);
    }

    // Bridge active -> release bridge host lock once before requesting browser USB port
    if (
      acquirePlan.shouldSendBridgeRelease &&
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(JSON.stringify({ type: 'release_port' }));
    }
    if (transportModeRef.current === 'usb') {
      statusRef.current = 'released_for_flash';
      setStatus('released_for_flash');
    }

    try {
      const selectedPort = await (navigator as any).serial.requestPort();
      await stopUsbReaderAndClose(selectedPort);
      const rawInfo = typeof selectedPort.getInfo === 'function' ? selectedPort.getInfo() : null;
      const portInfo: UsbPortInfo | null = rawInfo
        ? {
            usbVendorId: typeof rawInfo.usbVendorId === 'number' ? rawInfo.usbVendorId : undefined,
            usbProductId: typeof rawInfo.usbProductId === 'number' ? rawInfo.usbProductId : undefined,
          }
        : null;
      flashPortRef.current = selectedPort;
      if (transportModeRef.current === 'usb') {
        portRef.current = selectedPort;
        setUsbPortInfo(portInfo);
      }
      return { port: selectedPort, portInfo };
    } catch (err: any) {
      isFlashingRef.current = false;
      flashPortRef.current = null;
      if (transportModeRef.current === 'usb') {
        statusRef.current = previousStatus === 'connected' ? 'disconnected' : previousStatus;
        setStatus(statusRef.current);
      }
      if (err?.name === 'NotFoundError') {
        return null;
      }
      throw err;
    }
  }, [cancelAutoDetectBaud, stopUsbReaderAndClose]);

  const releasePortFromFlash = useCallback(
    async (options?: FlashPortReleaseOptions): Promise<FlashPortReleaseResult> => {
      const targetPort = portRef.current;
      const activeFlashPort = flashPortRef.current;
      const didReenumerate = usbReenumeratedDuringFlashRef.current;
      const releasePlan = resolveFlashReleasePlan({
        transportMode: transportModeRef.current,
        hasTargetPort: Boolean(targetPort),
        didReenumerate,
        reopenRequested: Boolean(options?.reopen),
      });

      flashPortRef.current = null;
      usbReenumeratedDuringFlashRef.current = false;

      if (releasePlan.action === 'bridge_cleanup') {
        if (activeFlashPort) {
          await stopUsbReaderAndClose(activeFlashPort).catch(() => {});
        }
        isFlashingRef.current = false;
        return { reconnected: false, needsUserReconnect: false };
      }

      if (releasePlan.action === 'close_and_clear') {
        const portToClose = targetPort ?? activeFlashPort;
        if (portToClose) {
          await stopUsbReaderAndClose(portToClose).catch(() => {});
        }
        isFlashingRef.current = false;
        portRef.current = null;
        setUsbPortInfo(null);
        statusRef.current = 'disconnected';
        setStatus('disconnected');
        setError(null);
        return { reconnected: false, needsUserReconnect: releasePlan.needsUserReconnect };
      }

      if (!targetPort) {
        isFlashingRef.current = false;
        statusRef.current = 'disconnected';
        setStatus('disconnected');
        return { reconnected: false, needsUserReconnect: true };
      }

      const targetBaud = options?.reconnectBaud ?? 115200;
      try {
        await stopUsbReaderAndClose(targetPort).catch(() => {});
        await new Promise((r) => setTimeout(r, 120));

        try {
          await targetPort.open({ baudRate: targetBaud, dataBits: 8, stopBits: 1, parity: 'none' });
        } catch (openErr: any) {
          if (openErr?.name === 'InvalidStateError') {
            await targetPort.close().catch(() => {});
            await new Promise((r) => setTimeout(r, 250));
            await targetPort.open({ baudRate: targetBaud, dataBits: 8, stopBits: 1, parity: 'none' });
          } else {
            throw openErr;
          }
        }

        if (typeof targetPort.setSignals === 'function') {
          await targetPort.setSignals({ requestToSend: false }).catch(() => {});
          await new Promise((r) => setTimeout(r, 15));
          await targetPort.setSignals({ dataTerminalReady: false }).catch(() => {});
        }

        const rawInfo = typeof targetPort.getInfo === 'function' ? targetPort.getInfo() : null;
        setUsbPortInfo(
          rawInfo
            ? {
                usbVendorId: typeof rawInfo.usbVendorId === 'number' ? rawInfo.usbVendorId : undefined,
                usbProductId: typeof rawInfo.usbProductId === 'number' ? rawInfo.usbProductId : undefined,
              }
            : null
        );

        keepReadingRef.current = true;
        isFlashingRef.current = false;
        statusRef.current = 'connected';
        setStatus('connected');
        setError(null);
        setSessionId((n) => n + 1);
        return { reconnected: true, needsUserReconnect: false };
      } catch {
        await targetPort.close().catch(() => {});
        portRef.current = null;
        setUsbPortInfo(null);
        isFlashingRef.current = false;
        statusRef.current = 'disconnected';
        setStatus('disconnected');
        setError(null);
        return { reconnected: false, needsUserReconnect: true };
      }
    },
    [stopUsbReaderAndClose]
  );

  const autoDetectBaud = useCallback(
    async (
      candidates: number[],
      fallbackBaud: number,
      onProgress?: (progress: AutoScanProgress) => void,
      options?: Omit<SerialConnectionOptions, 'baudRate'>
    ): Promise<AutoScanResult> => {
      if (transportModeRef.current !== 'usb') {
        return { matchedBaud: null, cancelled: false, error: 'Auto-scan is only available in USB mode' };
      }
      const existingPort = portRef.current;
      if (!existingPort) {
        return { matchedBaud: null, cancelled: false, error: 'No active USB serial port' };
      }
      if (isAutoScanningRef.current || candidates.length === 0) {
        return { matchedBaud: null, cancelled: false };
      }

      const myScanToken = ++scanTokenRef.current;
      isAutoScanningRef.current = true;
      setIsAutoScanning(true);
      setAutoScanProgress(null);
      setError(null);
      autoScanAbortRef.current = { cancelled: false, cancelReader: null };

      const reopenAtBaud = async (baud: number) => {
        await existingPort.open({
          baudRate: baud,
          dataBits: options?.dataBits ?? 8,
          stopBits: options?.stopBits ?? 1,
          parity: options?.parity ?? 'none',
        });
        if (typeof existingPort.setSignals === 'function') {
          // Release RTS BEFORE DTR so ESP32/ESP32-S3 auto-reset transistors never see
          // (DTR=false, RTS=true) which pulses EN LOW, nor latch IO0 LOW into ROM Download Mode.
          await existingPort.setSignals({ requestToSend: false }).catch(() => {});
          await new Promise((r) => setTimeout(r, 15));
          await existingPort.setSignals({ dataTerminalReady: false }).catch(() => {});
        }
      };

      const recoverFromDownloadMode = async () => {
        if (typeof existingPort.setSignals !== 'function') return;
        // Clean normal-boot reset pulse: DTR=false (IO0=HIGH), RTS=true (EN=LOW) for 60ms, then RTS=false
        await existingPort.setSignals({ dataTerminalReady: false, requestToSend: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 60));
        await existingPort.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
      };

      let weakBootMatch: { baud: number; bytes: Uint8Array } | null = null;
      let didRecoverDownloadMode = false;

      try {
        await stopUsbReaderAndClose(existingPort);
        await new Promise((r) => setTimeout(r, 100));

        for (let i = 0; i < candidates.length; i++) {
          if (autoScanAbortRef.current.cancelled || scanTokenRef.current !== myScanToken) {
            break;
          }

          const candidateBaud = candidates[i];
          const progress: AutoScanProgress = {
            currentBaud: candidateBaud,
            index: i + 1,
            total: candidates.length,
          };
          setAutoScanProgress(progress);
          onProgress?.(progress);

          let opened = false;
          try {
            await reopenAtBaud(candidateBaud);
            opened = true;
          } catch {
            // Skip baud rates rejected by the host UART driver
            await existingPort.close().catch(() => {});
            await new Promise((r) => setTimeout(r, 100));
            continue;
          }

          if (!opened || !existingPort.readable) {
            await existingPort.close().catch(() => {});
            await new Promise((r) => setTimeout(r, 100));
            continue;
          }

          const maxSilentWaitMs = i < 3 ? 6200 : 2600;
          const probeReader: ReadableStreamDefaultReader<Uint8Array> =
            existingPort.readable.getReader();
          const startMs = Date.now();
          const evaluator = new BaudProbeEvaluator(startMs, maxSilentWaitMs);
          let matched = false;
          let replayBytes: Uint8Array | undefined;
          let sawDownloadMode = false;
          let didCancelProbe = false;
          let cancelPromise: Promise<void> | null = null;
          let timerId: ReturnType<typeof setTimeout> | null = null;
          let armedDeadlineMs = evaluator.getDeadlineMs();

          const triggerCancel = () => {
            didCancelProbe = true;
            if (!cancelPromise) {
              cancelPromise = probeReader.cancel().catch(() => {});
            }
          };

          const armTimerForDeadline = (targetDeadlineMs: number) => {
            if (timerId !== null) clearTimeout(timerId);
            armedDeadlineMs = targetDeadlineMs;
            const delayMs = Math.max(20, targetDeadlineMs - Date.now());
            timerId = setTimeout(triggerCancel, delayMs);
          };

          autoScanAbortRef.current.cancelReader = triggerCancel;
          armTimerForDeadline(armedDeadlineMs);

          try {
            while (!autoScanAbortRef.current.cancelled && scanTokenRef.current === myScanToken) {
              const { value, done } = await probeReader.read();
              if (done) break;
              if (!value || value.length === 0) continue;

              const now = Date.now();
              const step = evaluator.push(value, now);

              if (step.decision === 'locked') {
                matched = true;
                replayBytes = step.replayBytes;
                break;
              }
              if (step.decision === 'download_mode') {
                sawDownloadMode = true;
                break;
              }
              if (step.decision === 'rejected') {
                break;
              }
              if (step.nextDeadlineMs < armedDeadlineMs) {
                armTimerForDeadline(step.nextDeadlineMs);
              }
            }
          } catch (probeErr: any) {
            if (isDeviceLostError(probeErr)) {
              throw probeErr;
            }
          } finally {
            if (timerId !== null) clearTimeout(timerId);
            autoScanAbortRef.current.cancelReader = null;
            if (!matched) {
              triggerCancel();
            }
            if (cancelPromise) {
              await cancelPromise;
            }
            try {
              probeReader.releaseLock();
            } catch {
              // Lock already released
            }
          }

          if (scanTokenRef.current !== myScanToken) {
            await existingPort.close().catch(() => {});
            return { matchedBaud: null, cancelled: true };
          }

          if (sawDownloadMode && !didRecoverDownloadMode && !autoScanAbortRef.current.cancelled) {
            didRecoverDownloadMode = true;
            await recoverFromDownloadMode();
            await existingPort.close().catch(() => {});
            await new Promise((r) => setTimeout(r, 150));
            // Retry this candidate once now that the MCU is booted cleanly
            i -= 1;
            continue;
          }

          if (!matched && !sawDownloadMode && !autoScanAbortRef.current.cancelled) {
            const timeoutOutcome = evaluator.onTimeout();
            if (timeoutOutcome.decision === 'locked') {
              matched = true;
              replayBytes = timeoutOutcome.replayBytes;
            } else if (timeoutOutcome.decision === 'weak_boot_match' && !weakBootMatch) {
              weakBootMatch = {
                baud: candidateBaud,
                bytes: timeoutOutcome.replayBytes ?? new Uint8Array(0),
              };
            }
          }

          if (matched) {
            if (didCancelProbe || !existingPort.readable) {
              await existingPort.close().catch(() => {});
              await new Promise((r) => setTimeout(r, 120));
              await reopenAtBaud(candidateBaud);
            }

            portRef.current = existingPort;
            isAutoScanningRef.current = false;
            setIsAutoScanning(false);
            setAutoScanProgress(null);
            keepReadingRef.current = true;
            setStatus('connected');
            setSessionId((n) => n + 1);
            if (replayBytes && replayBytes.length > 0) {
              replayCapturedBytes(replayBytes);
            }
            return { matchedBaud: candidateBaud, cancelled: false };
          }

          await existingPort.close().catch(() => {});
          await new Promise((r) => setTimeout(r, 120));
        }

        // Cancelled or no strong app match -> use weak ROM bootloader match if one was found, else restore fallback
        const wasCancelled = autoScanAbortRef.current.cancelled;
        isAutoScanningRef.current = false;
        setIsAutoScanning(false);
        setAutoScanProgress(null);

        if (scanTokenRef.current !== myScanToken || portRef.current !== existingPort) {
          return { matchedBaud: null, cancelled: true };
        }

        if (!wasCancelled && weakBootMatch) {
          await reopenAtBaud(weakBootMatch.baud);
          keepReadingRef.current = true;
          setStatus('connected');
          setSessionId((n) => n + 1);
          if (weakBootMatch.bytes.length > 0) {
            replayCapturedBytes(weakBootMatch.bytes);
          }
          return { matchedBaud: weakBootMatch.baud, cancelled: false };
        }

        await reopenAtBaud(fallbackBaud);
        keepReadingRef.current = true;
        setStatus('connected');
        setSessionId((n) => n + 1);
        return { matchedBaud: null, cancelled: wasCancelled };
      } catch (err: any) {
        isAutoScanningRef.current = false;
        setIsAutoScanning(false);
        setAutoScanProgress(null);

        if (isDeviceLostError(err)) {
          await existingPort.close().catch(() => {});
          portRef.current = null;
          setUsbPortInfo(null);
          setStatus('disconnected');
          setError('Device was physically unplugged');
          return { matchedBaud: null, cancelled: false, error: 'Device was physically unplugged' };
        }

        const msg = err?.message || 'Baud auto-scan failed';
        console.error('Baud Auto-Scan Error:', err);
        setError(msg);
        if (portRef.current === existingPort && scanTokenRef.current === myScanToken) {
          try {
            await existingPort.close().catch(() => {});
            await new Promise((r) => setTimeout(r, 50));
            await reopenAtBaud(fallbackBaud);
            keepReadingRef.current = true;
            setStatus('connected');
            setSessionId((n) => n + 1);
          } catch {
            portRef.current = null;
            setUsbPortInfo(null);
            setStatus('error');
          }
        }
        return { matchedBaud: null, cancelled: false, error: msg };
      }
    },
    [replayCapturedBytes, stopUsbReaderAndClose]
  );

  const reconnectWithBaud = useCallback(
    async (newBaudRate: number, options?: Omit<SerialConnectionOptions, 'baudRate'>) => {
      if (isAutoScanningRef.current) {
        scanTokenRef.current += 1;
        cancelAutoDetectBaud();
        isAutoScanningRef.current = false;
        setIsAutoScanning(false);
        setAutoScanProgress(null);
      }

      if (transportModeRef.current === 'bridge') {
        const activePort = bridgeStatusRef.current?.activePort;
        if (activePort && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'connect', port: activePort, baudRate: newBaudRate }));
          setSessionId((n) => n + 1);
        }
        return;
      }

      const existingPort = portRef.current;
      if (!existingPort) {
        await connectUsb(newBaudRate, options);
        return;
      }

      try {
        setStatus('connecting');
        setError(null);
        await stopUsbReaderAndClose(existingPort);
        await existingPort.open({
          baudRate: newBaudRate,
          dataBits: options?.dataBits ?? 8,
          stopBits: options?.stopBits ?? 1,
          parity: options?.parity ?? 'none',
        });
        portRef.current = existingPort;
        keepReadingRef.current = true;
        setStatus('connected');
        setSessionId((n) => n + 1);
      } catch (err: any) {
        console.error('Serial Reconnect Error:', err);
        portRef.current = null;
        setUsbPortInfo(null);
        setStatus('error');
        setError(err?.message || `Failed to reopen port at ${newBaudRate} bps`);
      }
    },
    [cancelAutoDetectBaud, connectUsb, stopUsbReaderAndClose]
  );

  useEffect(() => {
    const handlePhysicalDisconnect = (e: any) => {
      const matchedActivePort = portRef.current && e.target === portRef.current;
      const matchedFlashPort = flashPortRef.current && e.target === flashPortRef.current;
      if (matchedActivePort || matchedFlashPort) {
        if (isFlashingRef.current) {
          console.info('[WebSerial] USB port re-enumerated during firmware flash/reset');
          usbReenumeratedDuringFlashRef.current = true;
          flashPortRef.current = null;
          keepReadingRef.current = false;
          isReadingRef.current = false;
          readerRef.current = null;
          writerRef.current = null;
          portRef.current = null;
          setUsbPortInfo(null);
          return;
        }
        if (!matchedActivePort) return;
        console.warn('Device physically disconnected');
        scanTokenRef.current += 1;
        autoScanAbortRef.current.cancelled = true;
        autoScanAbortRef.current.cancelReader?.();
        isAutoScanningRef.current = false;
        setIsAutoScanning(false);
        setAutoScanProgress(null);
        keepReadingRef.current = false;
        isReadingRef.current = false;
        readerRef.current = null;
        writerRef.current = null;
        portRef.current = null;
        setUsbPortInfo(null);
        statusRef.current = 'disconnected';
        setStatus('disconnected');
        setError('Device was physically unplugged');
      }
    };

    if ('serial' in navigator) {
      (navigator as any).serial.addEventListener('disconnect', handlePhysicalDisconnect);
      return () => {
        (navigator as any).serial.removeEventListener('disconnect', handlePhysicalDisconnect);
      };
    }
  }, []);

  const writeBytes = useCallback(async (bytes: Uint8Array): Promise<boolean> => {
    if (statusRef.current !== 'connected') {
      console.warn('Cannot write: Port not connected');
      return false;
    }

    if (transportModeRef.current === 'bridge') {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'tx_raw_hex', hex: toHexString(bytes) }));
        return true;
      }
      return false;
    }

    if (!portRef.current) return false;

    try {
      if (!writerRef.current) {
        writerRef.current = portRef.current.writable!.getWriter();
      }
      await writerRef.current!.write(bytes);
      return true;
    } catch (err: any) {
      console.error('Serial Write Error:', err);
      setError(err?.message || 'Failed to write data');
      return false;
    }
  }, []);

  const selectBridgePort = useCallback((port: string, baudRate = 115200) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'connect', port, baudRate }));
      setSessionId((n) => n + 1);
    }
  }, []);

  const releaseBridgePort = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'release_port' }));
    }
  }, []);

  const refreshBridgePorts = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'list_ports' }));
    }
  }, []);

  const write = useCallback(
    async (data: string): Promise<boolean> => {
      if (transportModeRef.current === 'bridge') {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'tx_command', payload: data }));
          return true;
        }
        return false;
      }

      const encoded = encoderRef.current.encode(data);
      return await writeBytes(encoded);
    },
    [writeBytes]
  );

  const readLoop = useCallback(
    async (onDataReceived?: SerialDataCallback, onRawData?: SerialRawCallback) => {
      if (onDataReceived || onRawData) {
        callbacksRef.current = {
          onData: onDataReceived ?? callbacksRef.current.onData,
          onRawData: onRawData ?? callbacksRef.current.onRawData,
        };
      }

      if (transportModeRef.current === 'bridge') {
        return;
      }

      const activePort = portRef.current;
      if (
        !activePort ||
        !activePort.readable ||
        statusRef.current !== 'connected' ||
        isFlashingRef.current
      ) {
        return;
      }

      if (isAutoScanningRef.current || isReadingRef.current || activePort.readable.locked) {
        return;
      }

      isReadingRef.current = true;
      let deviceLost = false;

      const loopPromise = (async () => {
        let idleFlushTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          const reader: ReadableStreamDefaultReader<Uint8Array> = activePort.readable.getReader();
          readerRef.current = reader;

          const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
          const usbDemuxer = new StatefulBinaryDemuxer();
          let buffer = '';
          let pendingRawChunks: Uint8Array[] = [];
          let pendingRawLen = 0;

          const clearIdleTimer = () => {
            if (idleFlushTimer !== null) {
              clearTimeout(idleFlushTimer);
              idleFlushTimer = null;
            }
          };

          const takePendingRaw = (): Uint8Array | undefined => {
            if (pendingRawChunks.length === 0) return undefined;
            if (pendingRawChunks.length === 1) {
              const single = pendingRawChunks[0];
              pendingRawChunks = [];
              pendingRawLen = 0;
              return single;
            }
            const merged = new Uint8Array(pendingRawLen);
            let offset = 0;
            for (const c of pendingRawChunks) {
              merged.set(c, offset);
              offset += c.length;
            }
            pendingRawChunks = [];
            pendingRawLen = 0;
            return merged;
          };

          const flushRemainderNow = () => {
            clearIdleTimer();
            const flushed = buffer.trim();
            buffer = '';
            const rawSnapshot = takePendingRaw();
            if (!flushed || !keepReadingRef.current || portRef.current !== activePort) return;
            const dataCb = callbacksRef.current.onData;
            if (dataCb) {
              dataCb(flushed, false, rawSnapshot);
            }
          };

          const scheduleIdleFlush = () => {
            clearIdleTimer();
            if (!buffer.trim()) return;
            idleFlushTimer = setTimeout(flushRemainderNow, 350);
          };

          while (keepReadingRef.current && portRef.current === activePort) {
            const { value, done } = await reader.read();

            if (done) break;
            if (value && value.length > 0) {
              // 1. Emit raw byte chunk before any UTF-8 decoding to preserve binary protocols
              const rawCb = callbacksRef.current.onRawData;
              if (rawCb) {
                try {
                  rawCb(value);
                } catch (rawErr) {
                  console.error('Error in onRawData callback:', rawErr);
                }
              }

              // 2. Strip 8-byte binary pixel packets so 0x0A coordinates do not cause fake line splits
              const { cleanTextBytes } = usbDemuxer.push(value);
              if (cleanTextBytes.length > 0) {
                clearIdleTimer();
                if (pendingRawLen < 4096) {
                  pendingRawChunks.push(cleanTextBytes);
                  pendingRawLen += cleanTextBytes.length;
                }

                buffer += decoder.decode(cleanTextBytes, { stream: true });
                const { frames, remainder } = splitSerialFrames(buffer);
                buffer = remainder;

                if (frames.length > 0) {
                  const frameRaw = remainder.length === 0 ? takePendingRaw() : value;
                  const dataCb = callbacksRef.current.onData;
                  if (dataCb) {
                    for (const frame of frames) {
                      dataCb(frame, false, frameRaw);
                    }
                  }
                }

                if (buffer.length > 0) {
                  if (shouldFlushUnframedBuffer(buffer)) {
                    flushRemainderNow();
                  } else {
                    scheduleIdleFlush();
                  }
                }
              }
            }
          }
        } catch (err: any) {
          if (isExpectedReaderReleaseError(err, keepReadingRef.current)) {
            return;
          }
          if (isDeviceLostError(err)) {
            console.warn('Device unexpectedly disconnected');
            deviceLost = true;
            keepReadingRef.current = false;
          } else {
            console.error('Serial Read Error:', err);
            setError(String(err?.message || 'Error reading data'));
          }
        } finally {
          if (idleFlushTimer !== null) {
            clearTimeout(idleFlushTimer);
            idleFlushTimer = null;
          }
          isReadingRef.current = false;
          if (readerRef.current) {
            try {
              readerRef.current.releaseLock();
            } catch {
              // Ignore if already unlocked
            }
            readerRef.current = null;
          }
          readLoopPromiseRef.current = null;

          if (deviceLost && portRef.current === activePort && !isFlashingRef.current) {
            if (writerRef.current) {
              try {
                writerRef.current.releaseLock();
              } catch {
                // Ignore
              }
              writerRef.current = null;
            }
            await activePort.close().catch(() => {});
            portRef.current = null;
            setUsbPortInfo(null);
            statusRef.current = 'disconnected';
            setStatus('disconnected');
            setError('Device was physically unplugged');
          }
        }
      })();

      readLoopPromiseRef.current = loopPromise;
      await loopPromise;
    },
    []
  );

  return {
    status,
    transportMode,
    setTransportMode,
    bridgeStatus,
    usbPortInfo,
    sessionId,
    isAutoScanning,
    autoScanProgress,
    selectBridgePort,
    releaseBridgePort,
    refreshBridgePorts,
    error,
    clearError,
    connect,
    disconnect,
    acquirePortForFlash,
    releasePortFromFlash,
    isFlashingRef,
    reconnectWithBaud,
    autoDetectBaud,
    cancelAutoDetectBaud,
    write,
    writeBytes,
    registerCallbacks,
    readLoop,
  };
}
