import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { AlertTriangle, Cpu, Radio, RefreshCw, X, Zap } from 'lucide-react';
import { Header } from './components/layout/Header';
import { TabRail } from './components/shell/TabRail';
import { StatusBar } from './components/shell/StatusBar';
import { TelemetryTab } from './features/telemetry/TelemetryTab';
import { FramebufferTab } from './features/framebuffer/FramebufferTab';
import { ConsoleTab } from './features/console/ConsoleTab';
import { ControlsTab } from './features/controls/ControlsTab';
import { WirelessTab } from './features/wireless/WirelessTab';
import { VirtualShieldTab } from './features/shield/VirtualShieldTab';
import { Inspector } from './features/inspector/Inspector';
import type { CodegenPlatform } from './lib/codegen';
import { CodeGeneratorModal } from './components/widgets/CodeGeneratorModal';
import { WebFlasherModal } from './features/flasher/WebFlasherModal';
import { SettingsModal } from './components/widgets/SettingsModal';
import {
  BaudSuggestionBanner,
  type BaudScanNotice,
} from './components/widgets/BaudSuggestionBanner';
import { useWebSerial } from './hooks/useWebSerial';
import { useDataLogger } from './hooks/useDataLogger';
import { useHotkeys } from './hooks/useHotkeys';
import { useStudioStore, UI_FONT_SCALE_PX } from './store/useStudioStore';
import { framebufferStore } from './store/framebufferStore';
import { useRfStore } from './store/rfStore';
import { useRfBenchStore } from './store/rfBenchStore';
import { useVirtualShieldStore } from './store/virtualShieldStore';
import { parseRfEvent, type RfEvent } from './lib/rf';
import { parseRfBenchEvent, type RfBenchEvent } from './lib/rfBench';
import {
  buildShieldSensorsCommand,
  parseVirtualShieldEvent,
  ShieldTxScheduler,
  type SensorEncodingMode,
  type ShieldSensorValues,
  type VirtualShieldPatch,
} from './lib/virtualShield';
import {
  parseSerialPayloadDetailed,
  extractWidgetsFromBatch,
  type ParsedTelemetryFrame,
} from './lib/parser';
import {
  serializeWorkspaceProfile,
  parseWorkspaceProfile,
  VALID_BUFFER_SIZES,
  DEFAULT_BUFFER_SIZE,
  type ValidBufferSize,
} from './lib/workspace';
import {
  AUTO_N_DEBOUNCE_MS,
  BAUD_GRACE_WINDOW_MS,
  BAUD_MIN_SAMPLE_BYTES,
  BAUD_PROBE_OK_RATIO,
  BAUD_SEVERE_GARBAGE_RATIO,
  describeUsbDevice,
  estimateBaudDirection,
  getSuggestedBaudCandidates,
  isBrownoutLogLine,
  loadRememberedUsbBaud,
  saveRememberedUsbBaud,
  scoreBaudSample,
  stepAutoBufferTracker,
  type AutoBufferTracker,
  type BaudDirection,
  type UsbDeviceInput,
} from './lib/autoSerial';
import {
  StatefulBinaryDemuxer,
  extractPixelsFromJson,
  type PixelData,
} from './lib/framebuffer';
import type { TerminalLogEntry } from './components/widgets/TerminalLog';
import { getBrowserContextWarnings } from './lib/bridgeUrl';
import { isHardwareSessionBusy, type PwaUpdateController } from './lib/pwaUpdate';
import { registerStudioPwaUpdater } from './lib/registerStudioPwa';
import { executeRedactedUsbWrite } from './lib/firmwareManifest';
import {
  parseStudioAnnouncement,
  buildTabModeCommand,
  buildStudioHelloCommand,
  resolveDesiredStudioMode,
  isRadioBreakerActiveForView,
  isTabSupportedByCaps,
  describePartialCapabilities,
} from './lib/studioSync';
import { cn } from './lib/utils';

function App() {
  useHotkeys();

  const {
    status,
    transportMode,
    setTransportMode,
    bridgeStatus,
    selectBridgePort,
    releaseBridgePort,
    refreshBridgePorts,
    connect,
    disconnect,
    acquirePortForFlash,
    releasePortFromFlash,
    reconnectWithBaud,
    autoDetectBaud,
    cancelAutoDetectBaud,
    isAutoScanning,
    autoScanProgress,
    usbPortInfo,
    sessionId,
    registerCallbacks,
    readLoop,
    write,
    writeBytes,
    error,
    clearError,
  } = useWebSerial();

  const { isRecording, startRecording, stopRecording, clearLog, exportCSV, logData, logCount } =
    useDataLogger();

  // Zustand Studio Store Selectors & Actions
  const activeTab = useStudioStore((s) => s.activeTab);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const sourceMode = useStudioStore((s) => s.sourceMode);
  const setSourceMode = useStudioStore((s) => s.setSourceMode);
  const uiFontScale = useStudioStore((s) => s.uiFontScale);
  const setUiFontScale = useStudioStore((s) => s.setUiFontScale);
  const baudRate = useStudioStore((s) => s.baudRate);
  const setBaudRate = useStudioStore((s) => s.setBaudRate);
  const baudMode = useStudioStore((s) => s.baudMode);
  const setBaudMode = useStudioStore((s) => s.setBaudMode);
  const bufferSize = useStudioStore((s) => s.bufferSize);
  const setBufferSize = useStudioStore((s) => s.setBufferSize);
  const setBufferSizeAuto = useStudioStore((s) => s.setBufferSizeAuto);
  const bufferMode = useStudioStore((s) => s.bufferMode);
  const setBufferMode = useStudioStore((s) => s.setBufferMode);
  const bridgeWsUrl = useStudioStore((s) => s.bridgeWsUrl);
  const bridgeToken = useStudioStore((s) => s.bridgeToken);
  const setBridgeConfig = useStudioStore((s) => s.setBridgeConfig);
  const controls = useStudioStore((s) => s.controls);
  const setControls = useStudioStore((s) => s.setControls);
  const widgetPrefs = useStudioStore((s) => s.widgetPrefs);
  const setStoreStatus = useStudioStore((s) => s.setStatus);
  const setStoreError = useStudioStore((s) => s.setError);
  const setBridgeStatus = useStudioStore((s) => s.setBridgeStatus);
  const setUsbDeviceLabel = useStudioStore((s) => s.setUsbDeviceLabel);
  const setActiveProtocol = useStudioStore((s) => s.setActiveProtocol);
  const setWidgets = useStudioStore((s) => s.setWidgets);
  const pushLog = useStudioStore((s) => s.pushLog);
  const clearLogs = useStudioStore((s) => s.clearLogs);
  const markNewPixels = useStudioStore((s) => s.markNewPixels);
  const markNewShield = useStudioStore((s) => s.markNewShield);
  const studioDevice = useStudioStore((s) => s.studioDevice);
  const studioModeOverride = useStudioStore((s) => s.studioModeOverride);
  const setStudioModeOverride = useStudioStore((s) => s.setStudioModeOverride);
  const setStudioDevice = useStudioStore((s) => s.setStudioDevice);
  const isCodeGenOpen = useStudioStore((s) => s.isCodeGenOpen);
  const openCodeGen = useStudioStore((s) => s.openCodeGen);
  const [isFlasherOpen, setIsFlasherOpen] = useState(false);
  const [codeGenPlatform, setCodeGenPlatform] = useState<CodegenPlatform | undefined>(undefined);
  const openCodeGenWithPlatform = useCallback(
    (platform?: CodegenPlatform) => {
      setIsFlasherOpen(false);
      setCodeGenPlatform(platform);
      openCodeGen(true);
    },
    [openCodeGen],
  );
  const openWebFlasherModal = useCallback(() => {
    openCodeGen(false);
    setCodeGenPlatform(undefined);
    setIsFlasherOpen(true);
  }, [openCodeGen]);
  const isSettingsOpen = useStudioStore((s) => s.isSettingsOpen);
  const openSettings = useStudioStore((s) => s.openSettings);

  // Apply root typography scale (15px Compact / 17px Default / 18px Large)
  useEffect(() => {
    const px = UI_FONT_SCALE_PX[uiFontScale] ?? 17;
    document.documentElement.style.fontSize = `${px}px`;
  }, [uiFontScale]);

  // Keep transportMode synced with persisted sourceMode on mount / profile import
  useEffect(() => {
    setTransportMode(sourceMode === 'bridge' ? 'bridge' : 'usb');
  }, [sourceMode, setTransportMode]);

  // Sync connection state with store
  useEffect(() => {
    setStoreStatus(status);
  }, [status, setStoreStatus]);

  useEffect(() => {
    setStoreError(error);
  }, [error, setStoreError]);

  useEffect(() => {
    setBridgeStatus(bridgeStatus);
  }, [bridgeStatus, setBridgeStatus]);

  // Identify connected USB-UART chip (for StatusBar label, per-device baud memory & native USB CDC check)
  const activeDeviceInput = useMemo<UsbDeviceInput | null>(() => {
    if (sourceMode === 'bridge') {
      const ports: any[] = Array.isArray(bridgeStatus?.availablePorts)
        ? bridgeStatus.availablePorts
        : [];
      const activePortObj = ports.find((p) => p?.path === bridgeStatus?.activePort);
      return activePortObj
        ? { vendorId: activePortObj.vendorId, productId: activePortObj.productId }
        : null;
    }
    return usbPortInfo;
  }, [sourceMode, bridgeStatus, usbPortInfo]);

  const activeDeviceDesc = useMemo(
    () => describeUsbDevice(activeDeviceInput),
    [activeDeviceInput]
  );

  const [rememberedBaudTick, setRememberedBaudTick] = useState(0);
  const rememberedBaud = useMemo(() => {
    void rememberedBaudTick;
    return loadRememberedUsbBaud(activeDeviceInput);
  }, [activeDeviceInput, rememberedBaudTick]);

  useEffect(() => {
    setUsbDeviceLabel(status === 'connected' ? activeDeviceDesc.chipLabel : null);
  }, [status, activeDeviceDesc.chipLabel, setUsbDeviceLabel]);

  useEffect(() => {
    if (sourceMode === 'bridge' && status === 'connected' && bridgeStatus?.rfBench) {
      useRfBenchStore.getState().setBridgeInfo(bridgeStatus.rfBench);
    } else {
      useRfBenchStore.getState().setBridgeInfo(null);
    }
  }, [sourceMode, status, bridgeStatus]);

  // Baud suggestion banner & active Auto-Scan state (never silently reopens port without user click)
  const [showBaudSuggestion, setShowBaudSuggestion] = useState(false);
  const [baudDirection, setBaudDirection] = useState<BaudDirection>('unknown');
  const [scanNotice, setScanNotice] = useState<BaudScanNotice | null>(null);
  const scanNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Prompt-only PWA update state (never calls window.location.reload() mid-session)
  const pwaUpdaterRef = useRef<PwaUpdateController | null>(null);
  const [pwaUpdateAvailable, setPwaUpdateAvailable] = useState(false);
  const [isApplyingPwaUpdate, setIsApplyingPwaUpdate] = useState(false);

  // Passive MCU brownout detector + Auto-Sync radio circuit breaker (ESP32 E BOD)
  const [brownoutCount, setBrownoutCount] = useState(0);
  const [brownoutDismissed, setBrownoutDismissed] = useState(false);
  const [radioBrownoutTripped, setRadioBrownoutTripped] = useState(false);
  const brownoutCountRef = useRef(0);

  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;
  const statusRef = useRef(status);
  statusRef.current = status;
  const sourceModeRef = useRef(sourceMode);
  sourceModeRef.current = sourceMode;
  const transportModeRef = useRef(transportMode);
  transportModeRef.current = transportMode;
  const baudRateRef = useRef(baudRate);
  baudRateRef.current = baudRate;
  const activeDeviceInputRef = useRef<UsbDeviceInput | null>(activeDeviceInput);
  activeDeviceInputRef.current = activeDeviceInput;
  const isNativeUsbCdcRef = useRef(false);
  isNativeUsbCdcRef.current = activeDeviceDesc.isNativeUsbCdc;
  const connectedAtMsRef = useRef<number>(0);
  const baudSampleBufRef = useRef<number[]>([]);
  const garbledSampleRef = useRef<number[]>([]);
  const consecutiveGarbageRef = useRef<number>(0);
  const baudDismissedRef = useRef<boolean>(false);
  const savedBaudForSessionRef = useRef<number | null>(null);
  const showBaudSuggestionRef = useRef<boolean>(false);
  showBaudSuggestionRef.current = showBaudSuggestion;

  const showTransientScanNotice = useCallback((notice: BaudScanNotice, durationMs: number) => {
    if (scanNoticeTimerRef.current) {
      clearTimeout(scanNoticeTimerRef.current);
    }
    setScanNotice(notice);
    scanNoticeTimerRef.current = setTimeout(() => {
      setScanNotice(null);
      scanNoticeTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    const subscription = registerStudioPwaUpdater({
      onUpdateReady: () => setPwaUpdateAvailable(true),
    });
    if (!subscription) return;
    pwaUpdaterRef.current = subscription.controller;
    return () => {
      subscription.dispose();
    };
  }, []);

  useEffect(() => {
    const scheduler = shieldTxSchedulerRef.current;
    return () => {
      if (scanNoticeTimerRef.current) {
        clearTimeout(scanNoticeTimerRef.current);
      }
      scheduler.dispose();
    };
  }, []);

  useEffect(() => {
    baudSampleBufRef.current = [];
    garbledSampleRef.current = [];
    consecutiveGarbageRef.current = 0;
    baudDismissedRef.current = false;
    savedBaudForSessionRef.current = null;
    brownoutCountRef.current = 0;
    setBrownoutCount(0);
    setBrownoutDismissed(false);
    setRadioBrownoutTripped(false);
    setBaudDirection('unknown');
    setShowBaudSuggestion(false);
    if (status === 'connected') {
      connectedAtMsRef.current = Date.now();
    } else if (status === 'disconnected') {
      if (scanNoticeTimerRef.current) {
        clearTimeout(scanNoticeTimerRef.current);
        scanNoticeTimerRef.current = null;
      }
      setScanNotice(null);
      setStudioDevice(null);
      lastSyncedStudioRef.current = null;
      shieldTxSchedulerRef.current.cancelPending();
      useVirtualShieldStore.getState().setSensorAutoStream(false);
      useVirtualShieldStore.getState().silenceBuzzer();
    }
  }, [status, sessionId, setStudioDevice]);

  // Reset per-device brownout & studio state when switching Bridge ports (e.g., COM7 -> COM8 or sim://)
  const bridgeActivePort = sourceMode === 'bridge' ? (bridgeStatus?.activePort ?? null) : null;
  const lastNonNullBridgePortRef = useRef<string | null>(null);
  useEffect(() => {
    if (bridgeActivePort && bridgeActivePort !== lastNonNullBridgePortRef.current) {
      const hadPreviousPort = lastNonNullBridgePortRef.current !== null;
      lastNonNullBridgePortRef.current = bridgeActivePort;
      if (hadPreviousPort) {
        brownoutCountRef.current = 0;
        setBrownoutCount(0);
        setBrownoutDismissed(false);
        setRadioBrownoutTripped(false);
        setStudioDevice(null);
        lastSyncedStudioRef.current = null;
        shieldTxSchedulerRef.current.cancelPending();
        useVirtualShieldStore.getState().setSensorAutoStream(false);
        useVirtualShieldStore.getState().silenceBuzzer();
      }
    } else if (status === 'disconnected') {
      lastNonNullBridgePortRef.current = null;
    }
  }, [bridgeActivePort, status, setStudioDevice]);

  // Debounced All-in-One Auto-Sync Tab dispatcher (zero unsolicited TX before os_studio handshake)
  const lastSyncedStudioRef = useRef<{ key: string; atMs: number } | null>(null);
  const prevBlockedByBreakerRef = useRef(false);
  useEffect(() => {
    if (status !== 'connected' || !studioDevice) {
      prevBlockedByBreakerRef.current = false;
      return;
    }
    const blockedNow = isRadioBreakerActiveForView({
      radioBrownoutTripped,
      studioDevice,
      activeTab,
      studioModeOverride,
    });
    if (blockedNow) {
      if (!prevBlockedByBreakerRef.current) {
        setBrownoutDismissed(false);
      }
      prevBlockedByBreakerRef.current = true;
      return;
    }
    prevBlockedByBreakerRef.current = false;

    const desiredMode = resolveDesiredStudioMode(activeTab, studioModeOverride);
    if (!desiredMode) return;
    if (
      studioModeOverride === 'auto' &&
      !isTabSupportedByCaps(activeTab, studioDevice.caps).supported
    ) {
      return;
    }

    const syncKey = `${sessionId}:${studioDevice.board}:${desiredMode}`;
    if (studioDevice.mode === desiredMode) {
      lastSyncedStudioRef.current = { key: syncKey, atMs: Date.now() };
      return;
    }

    const lastSent = lastSyncedStudioRef.current;
    if (lastSent && lastSent.key === syncKey && Date.now() - lastSent.atMs < 800) {
      return;
    }

    const timer = setTimeout(() => {
      lastSyncedStudioRef.current = { key: syncKey, atMs: Date.now() };
      handleWriteRef.current(buildTabModeCommand(desiredMode));
    }, 150);

    return () => clearTimeout(timer);
  }, [activeTab, status, sessionId, studioDevice, studioModeOverride, radioBrownoutTripped]);

  const activeStudioSupport = useMemo(() => {
    if (status !== 'connected' || !studioDevice) return null;
    const support = isTabSupportedByCaps(activeTab, studioDevice.caps);
    const partial = support.supported
      ? describePartialCapabilities(activeTab, studioDevice.caps)
      : null;
    if (support.supported && !partial) return null;
    return {
      board: studioDevice.board,
      supported: support.supported,
      reason: support.reason,
      partial,
      hasTelemetry: studioDevice.caps.includes('telemetry'),
    };
  }, [status, studioDevice, activeTab]);

  const [dismissedContextWarning, setDismissedContextWarning] = useState(false);
  const contextWarnings = useMemo(() => getBrowserContextWarnings(), []);
  const activeContextWarning =
    sourceMode === 'usb' && !dismissedContextWarning
      ? contextWarnings[0] ?? null
      : null;

  // Fast Buffering Queues between 50ms UI frames
  const logsBuffer = useRef<TerminalLogEntry[]>([]);
  const payloadQueueRef = useRef<ParsedTelemetryFrame[]>([]);
  const telemetryTimestampsRef = useRef<number[]>([]);
  const latestRawChunkRef = useRef<Uint8Array | null>(null);
  const binaryDemuxerRef = useRef<StatefulBinaryDemuxer>(new StatefulBinaryDemuxer());
  const incomingPixelsBufferRef = useRef<PixelData[]>([]);
  const rfEventsBufferRef = useRef<RfEvent[]>([]);
  const rfBenchEventsBufferRef = useRef<RfBenchEvent[]>([]);
  const shieldEventsBufferRef = useRef<VirtualShieldPatch[]>([]);
  const handleWriteRef = useRef<(data: string) => void>(() => {});
  const shieldTxSchedulerRef = useRef<ShieldTxScheduler>(
    new ShieldTxScheduler((line) => {
      handleWriteRef.current(line);
      useVirtualShieldStore.getState().recordTx(line);
    }),
  );
  const [incomingPixelsBatch, setIncomingPixelsBatch] = useState<PixelData[]>([]);
  const [hasPixels, setHasPixels] = useState(false);
  const [logs, setLogs] = useState<TerminalLogEntry[]>([]);

  const handleRawChunk = useCallback((chunk: Uint8Array) => {
    latestRawChunkRef.current = chunk;
    const { pixels } = binaryDemuxerRef.current.push(chunk);
    if (pixels.length > 0) {
      incomingPixelsBufferRef.current.push(...pixels);
      framebufferStore.putPixels(pixels);
      setHasPixels(true);
      markNewPixels(true);
      // Binary pixel stream confirmed — suppress baud warning for this session
      baudDismissedRef.current = true;
      if (showBaudSuggestionRef.current) setShowBaudSuggestion(false);
    }

    // Passive baud garbage detector & per-device baud memory (skips first 1.5s grace window & native USB CDC)
    if (
      statusRef.current === 'connected' &&
      !isNativeUsbCdcRef.current &&
      Date.now() - connectedAtMsRef.current >= BAUD_GRACE_WINDOW_MS
    ) {
      const buf = baudSampleBufRef.current;
      for (let i = 0; i < chunk.length && buf.length < 256; i++) {
        buf.push(chunk[i]);
      }

      if (buf.length >= 32) {
        const sample = new Uint8Array(buf);
        const res = scoreBaudSample(sample, 32);
        baudSampleBufRef.current = [];

        if (res.verdict === 'binary') {
          baudDismissedRef.current = true;
        } else if (res.verdict === 'garbage') {
          const gBuf = garbledSampleRef.current;
          for (let i = 0; i < sample.length && gBuf.length < 256; i++) {
            gBuf.push(sample[i]);
          }
          if (!baudDismissedRef.current && !showBaudSuggestionRef.current) {
            consecutiveGarbageRef.current += 1;
            const severeSingleSample =
              sample.length >= BAUD_MIN_SAMPLE_BYTES &&
              res.printableRatio < BAUD_SEVERE_GARBAGE_RATIO;
            if (consecutiveGarbageRef.current >= 2 || severeSingleSample) {
              setBaudDirection(estimateBaudDirection(new Uint8Array(garbledSampleRef.current)));
              setShowBaudSuggestion(true);
            }
          }
        } else if (res.verdict === 'ok') {
          consecutiveGarbageRef.current = 0;
          garbledSampleRef.current = [];
          if (
            res.printableRatio >= BAUD_PROBE_OK_RATIO &&
            activeDeviceInputRef.current &&
            savedBaudForSessionRef.current !== baudRateRef.current
          ) {
            saveRememberedUsbBaud(activeDeviceInputRef.current, baudRateRef.current);
            savedBaudForSessionRef.current = baudRateRef.current;
            setRememberedBaudTick((n) => n + 1);
          }
        }
      }
    }
  }, [markNewPixels]);

  const handleData = useCallback(
    (data: string, sampleTimestamp?: number, rawBytes?: Uint8Array, isMcpTx = false) => {
      const entry: TerminalLogEntry = {
        text: data,
        isTx: isMcpTx,
        isMcpTx,
        rawBytes,
      };
      logsBuffer.current.push(entry);
      pushLog(entry);

      if (!isMcpTx) {
        if (isBrownoutLogLine(data)) {
          brownoutCountRef.current += 1;
          setBrownoutCount(brownoutCountRef.current);
          setBrownoutDismissed(false);
          setRadioBrownoutTripped(true);
          return;
        }
        // Check RF envelopes first so RF lines avoid double JSON.parse and never pollute Tab 1
        const rfEvent = parseRfEvent(data);
        if (rfEvent) {
          rfEventsBufferRef.current.push(rfEvent);
          if (rfEventsBufferRef.current.length > 1024) {
            rfEventsBufferRef.current = rfEventsBufferRef.current.slice(-512);
          }
          if (
            !isNativeUsbCdcRef.current &&
            activeDeviceInputRef.current &&
            savedBaudForSessionRef.current !== baudRateRef.current
          ) {
            saveRememberedUsbBaud(activeDeviceInputRef.current, baudRateRef.current);
            savedBaudForSessionRef.current = baudRateRef.current;
            setRememberedBaudTick((n) => n + 1);
          }
          return;
        }

        const rfBenchEvent = parseRfBenchEvent(data);
        if (rfBenchEvent) {
          rfBenchEventsBufferRef.current.push(rfBenchEvent);
          if (rfBenchEventsBufferRef.current.length > 512) {
            rfBenchEventsBufferRef.current = rfBenchEventsBufferRef.current.slice(-256);
          }
          if (
            !isNativeUsbCdcRef.current &&
            activeDeviceInputRef.current &&
            savedBaudForSessionRef.current !== baudRateRef.current
          ) {
            saveRememberedUsbBaud(activeDeviceInputRef.current, baudRateRef.current);
            savedBaudForSessionRef.current = baudRateRef.current;
            setRememberedBaudTick((n) => n + 1);
          }
          return;
        }

        const studioAnnouncement = parseStudioAnnouncement(data);
        if (studioAnnouncement) {
          useStudioStore.getState().setStudioDevice(studioAnnouncement);
          if (
            !isNativeUsbCdcRef.current &&
            activeDeviceInputRef.current &&
            savedBaudForSessionRef.current !== baudRateRef.current
          ) {
            saveRememberedUsbBaud(activeDeviceInputRef.current, baudRateRef.current);
            savedBaudForSessionRef.current = baudRateRef.current;
            setRememberedBaudTick((n) => n + 1);
          }
          return;
        }

        const vsPatch = parseVirtualShieldEvent(data);
        if (vsPatch) {
          shieldEventsBufferRef.current.push(vsPatch);
          if (shieldEventsBufferRef.current.length > 512) {
            shieldEventsBufferRef.current = shieldEventsBufferRef.current.slice(-256);
          }
          if (
            !isNativeUsbCdcRef.current &&
            activeDeviceInputRef.current &&
            savedBaudForSessionRef.current !== baudRateRef.current
          ) {
            saveRememberedUsbBaud(activeDeviceInputRef.current, baudRateRef.current);
            savedBaudForSessionRef.current = baudRateRef.current;
            setRememberedBaudTick((n) => n + 1);
          }
          return;
        }

        if (data.startsWith('{') && data.endsWith('}')) {
          try {
            const parsedObj = JSON.parse(data);
            const pxs = extractPixelsFromJson(parsedObj);
            if (pxs.length > 0) {
              incomingPixelsBufferRef.current.push(...pxs);
              framebufferStore.putPixels(pxs);
              setHasPixels(true);
              markNewPixels(true);
            }
          } catch {
            // Ignore parse errors
          }
        }

        const nowTs = sampleTimestamp ?? Date.now();
        const frame = parseSerialPayloadDetailed(data, nowTs);
        if (frame) {
          payloadQueueRef.current.push(frame);
          if (payloadQueueRef.current.length > 512) {
            payloadQueueRef.current = payloadQueueRef.current.slice(-256);
          }
          telemetryTimestampsRef.current.push(Date.now());
          if (telemetryTimestampsRef.current.length > 2048) {
            telemetryTimestampsRef.current = telemetryTimestampsRef.current.slice(-1024);
          }
          if (
            !isNativeUsbCdcRef.current &&
            activeDeviceInputRef.current &&
            savedBaudForSessionRef.current !== baudRateRef.current
          ) {
            saveRememberedUsbBaud(activeDeviceInputRef.current, baudRateRef.current);
            savedBaudForSessionRef.current = baudRateRef.current;
            setRememberedBaudTick((n) => n + 1);
          }
          logData(frame.values);
        }
      }
    },
    [logData, pushLog, markNewPixels]
  );

  const bufferSizeRef = useRef<number>(bufferSize);
  bufferSizeRef.current = bufferSize;
  const bufferModeRef = useRef(bufferMode);
  bufferModeRef.current = bufferMode;

  const toValidBufferSize = (n: number): ValidBufferSize =>
    VALID_BUFFER_SIZES.includes(n as ValidBufferSize) ? (n as ValidBufferSize) : DEFAULT_BUFFER_SIZE;

  const autoBufferTrackerRef = useRef<AutoBufferTracker>({
    activeN: toValidBufferSize(bufferSize),
    pendingN: null,
    pendingSinceMs: null,
  });

  useEffect(() => {
    autoBufferTrackerRef.current = {
      activeN: toValidBufferSize(bufferSize),
      pendingN: null,
      pendingSinceMs: null,
    };
  }, [bufferSize, bufferMode]);

  // Auto FFT Window Size N (hysteresis ±15% + 3s stability window)
  useEffect(() => {
    const interval = setInterval(() => {
      if (bufferModeRef.current !== 'auto' || statusRef.current !== 'connected') {
        return;
      }
      const now = Date.now();
      const cutoff = now - 2000;
      const times = telemetryTimestampsRef.current;
      let firstValidIdx = 0;
      while (firstValidIdx < times.length && times[firstValidIdx] < cutoff) {
        firstValidIdx++;
      }
      if (firstValidIdx > 0) {
        times.splice(0, firstValidIdx);
      }
      if (times.length < 2) {
        return;
      }
      const spanSec = (times[times.length - 1] - times[0]) / 1000;
      if (spanSec < 0.25) {
        return;
      }
      const fsHz = (times.length - 1) / spanSec;
      const next = stepAutoBufferTracker(autoBufferTrackerRef.current, fsHz, now, AUTO_N_DEBOUNCE_MS);
      const changed = next.activeN !== autoBufferTrackerRef.current.activeN;
      autoBufferTrackerRef.current = next;
      if (changed) {
        setBufferSizeAuto(next.activeN);
      }
    }, 500);
    return () => clearInterval(interval);
  }, [setBufferSizeAuto]);

  // UI Refresh Loop (20 FPS = 50ms)
  useEffect(() => {
    const interval = setInterval(() => {
      if (logsBuffer.current.length > 0) {
        const incomingLogs = logsBuffer.current;
        logsBuffer.current = [];
        setLogs((prev) => [...prev, ...incomingLogs].slice(-500));
      }
      if (payloadQueueRef.current.length > 0) {
        const batch = payloadQueueRef.current;
        payloadQueueRef.current = [];
        const lastProto = batch[batch.length - 1].protocol;
        setActiveProtocol(lastProto);
        setWidgets((currentWidgets) =>
          extractWidgetsFromBatch(batch, currentWidgets, bufferSizeRef.current)
        );
      }
      if (incomingPixelsBufferRef.current.length > 0) {
        const drained = incomingPixelsBufferRef.current;
        incomingPixelsBufferRef.current = [];
        setIncomingPixelsBatch(drained);
      }
      if (rfEventsBufferRef.current.length > 0) {
        const rfBatch = rfEventsBufferRef.current;
        rfEventsBufferRef.current = [];
        useRfStore.getState().ingestBatch(rfBatch, Date.now());
        if (useStudioStore.getState().activeTab !== 'wireless') {
          useStudioStore.getState().markNewRf(true);
        }
      }
      if (rfBenchEventsBufferRef.current.length > 0) {
        const benchBatch = rfBenchEventsBufferRef.current;
        rfBenchEventsBufferRef.current = [];
        useRfBenchStore.getState().ingestWifiEvents(benchBatch, Date.now());
        if (useStudioStore.getState().activeTab !== 'wireless') {
          useStudioStore.getState().markNewRf(true);
        }
      }
      if (shieldEventsBufferRef.current.length > 0) {
        const vsBatch = shieldEventsBufferRef.current;
        shieldEventsBufferRef.current = [];
        useVirtualShieldStore.getState().ingestBatch(vsBatch, Date.now());
        if (useStudioStore.getState().activeTab !== 'shield') {
          markNewShield(true);
        }
      }
    }, 50);
    return () => clearInterval(interval);
  }, [setActiveProtocol, setWidgets, markNewShield]);

  // Keep stream callbacks fresh via refs without re-entering readLoop
  useEffect(() => {
    registerCallbacks(
      (line, isMcpTx, rawBytes) =>
        handleData(line, undefined, rawBytes ?? (latestRawChunkRef.current ?? undefined), isMcpTx),
      (chunk) => handleRawChunk(chunk)
    );
  }, [registerCallbacks, handleData, handleRawChunk]);

  useEffect(() => {
    if (status === 'connected') {
      readLoop();
    }
  }, [status, sessionId, readLoop]);

  const canAutoScanBaud =
    sourceMode === 'usb' && status === 'connected' && !activeDeviceDesc.isNativeUsbCdc;

  const handleAutoScanBaud = useCallback(async () => {
    if (!canAutoScanBaud || isAutoScanning) return;

    const sampleForDir =
      garbledSampleRef.current.length >= 16
        ? garbledSampleRef.current
        : baudSampleBufRef.current;
    const effectiveDirection: BaudDirection =
      sampleForDir.length >= 16
        ? estimateBaudDirection(new Uint8Array(sampleForDir))
        : baudDirection;
    const confirmedCurrentGarbled =
      showBaudSuggestionRef.current || garbledSampleRef.current.length >= 16;

    const candidates = getSuggestedBaudCandidates(baudRate, {
      direction: effectiveDirection,
      rememberedBaud,
      includeCurrent: !confirmedCurrentGarbled,
    }).slice(0, confirmedCurrentGarbled ? 6 : 7);

    if (scanNoticeTimerRef.current) {
      clearTimeout(scanNoticeTimerRef.current);
      scanNoticeTimerRef.current = null;
    }
    setScanNotice(null);
    setShowBaudSuggestion(false);

    const result = await autoDetectBaud(candidates, baudRate);

    if (result.matchedBaud !== null) {
      setBaudRate(result.matchedBaud);
      setBaudMode('auto');
      if (activeDeviceInputRef.current) {
        saveRememberedUsbBaud(activeDeviceInputRef.current, result.matchedBaud);
        savedBaudForSessionRef.current = result.matchedBaud;
        setRememberedBaudTick((n) => n + 1);
      }
      const deviceSuffix = activeDeviceDesc.chipLabel ? ` (${activeDeviceDesc.chipLabel})` : '';
      showTransientScanNotice(
        {
          type: 'matched',
          message: `Locked ${result.matchedBaud} bps${deviceSuffix} — readable UART stream detected.`,
        },
        6000
      );
    } else if (!result.cancelled && !result.error) {
      showTransientScanNotice(
        {
          type: 'not_found',
          message: `No readable UART stream found across standard baud rates (reopened ${baudRate} bps). Try Settings for a custom baud.`,
        },
        7000
      );
    }
  }, [
    activeDeviceDesc.chipLabel,
    autoDetectBaud,
    baudDirection,
    baudRate,
    canAutoScanBaud,
    isAutoScanning,
    rememberedBaud,
    setBaudMode,
    setBaudRate,
    showTransientScanNotice,
  ]);

  const shouldShowBaudBanner =
    isAutoScanning || Boolean(scanNotice) || (showBaudSuggestion && status === 'connected');

  const handleClearDashboard = () => {
    setWidgets(() => new Map());
    setActiveProtocol(null);
    payloadQueueRef.current = [];
    clearLog();
  };

  const handleClearCanvas = () => {
    framebufferStore.clear();
    setIncomingPixelsBatch([]);
    setHasPixels(false);
  };

  const handleWrite = (data: string) => {
    const cleanEcho = data.replace(/\r?\n$/, '');
    const entry: TerminalLogEntry = {
      text: `> ${cleanEcho}`,
      isTx: true,
      rawBytes: new TextEncoder().encode(data),
    };
    logsBuffer.current.push(entry);
    pushLog(entry);
    write(data);
  };
  handleWriteRef.current = handleWrite;

  const handleWriteBytes = (bytes: Uint8Array, displayHex: string) => {
    const entry: TerminalLogEntry = {
      text: `> [HEX] ${displayHex}`,
      isTx: true,
      rawBytes: bytes,
    };
    logsBuffer.current.push(entry);
    pushLog(entry);
    writeBytes(bytes);
  };

  const writeRedactedUsb = useCallback(
    async (wireLine: string, redactedDisplay: string): Promise<{ ok: boolean; error?: string }> => {
      const outcome = await executeRedactedUsbWrite({
        transportMode: transportModeRef.current,
        sourceMode: sourceModeRef.current,
        isConnected: statusRef.current === 'connected',
        wireLine,
        redactedDisplay,
        sendRaw: (line) => write(line),
      });
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }
      logsBuffer.current.push(outcome.entry);
      pushLog(outcome.entry);
      return { ok: true };
    },
    [pushLog, write],
  );

  const reconnectUsbForFlash = useCallback(
    async (targetBaud = baudRateRef.current): Promise<boolean> => {
      if (sourceModeRef.current !== 'usb') return false;
      setTransportMode('usb');
      return await connect(targetBaud);
    },
    [connect, setTransportMode],
  );

  const flasherSession = useMemo(
    () => ({
      status,
      sourceMode,
      baudRate,
      usbPortInfo,
      bridgeActivePort:
        typeof bridgeStatus?.activePort === 'string' ? bridgeStatus.activePort : null,
      acquirePortForFlash,
      releasePortFromFlash,
      releaseBridgePort,
      reconnectUsb: reconnectUsbForFlash,
      writeRedactedUsb,
    }),
    [
      status,
      sourceMode,
      baudRate,
      usbPortInfo,
      bridgeStatus?.activePort,
      acquirePortForFlash,
      releasePortFromFlash,
      releaseBridgePort,
      reconnectUsbForFlash,
      writeRedactedUsb,
    ],
  );

  const handleSendShieldButton = useCallback((line: string) => {
    shieldTxSchedulerRef.current.sendButton(line);
  }, []);

  const handleScheduleShieldSensors = useCallback(
    (sensors: ShieldSensorValues, mode: SensorEncodingMode, rateHz: number) => {
      shieldTxSchedulerRef.current.scheduleSensors(
        () => buildShieldSensorsCommand(sensors, mode),
        rateHz,
      );
    },
    [],
  );

  const handleFlushShieldSensorsNow = useCallback(
    (sensors: ShieldSensorValues, mode: SensorEncodingMode) => {
      shieldTxSchedulerRef.current.flushSensorsNow(buildShieldSensorsCommand(sensors, mode));
    },
    [],
  );

  const handleExportProfile = () => {
    const json = serializeWorkspaceProfile({
      baudRate,
      baudMode,
      bufferSize,
      bufferMode,
      sourceMode,
      controls,
      widgetPrefs,
      activeTab,
      inspectorOpen: useStudioStore.getState().inspectorOpen,
    });
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openserial_profile_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportProfile = (rawJson: string): boolean => {
    const profile = parseWorkspaceProfile(rawJson);
    if (!profile) return false;
    setBaudRate(profile.baudRate);
    if (profile.baudMode) setBaudMode(profile.baudMode);
    if (profile.bufferSize) setBufferSize(profile.bufferSize);
    if (profile.bufferMode) setBufferMode(profile.bufferMode);
    if (profile.sourceMode) setSourceMode(profile.sourceMode);
    setControls(profile.controls);
    if (profile.activeTab) setActiveTab(profile.activeTab);
    return true;
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#09090b] text-zinc-100 font-sans selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* 1. Header (56px) */}
      <Header
        status={status}
        transportMode={transportMode}
        onSelectTransportMode={setTransportMode}
        bridgeStatus={bridgeStatus}
        onSelectBridgePort={(port) => selectBridgePort(port, baudRate)}
        onReleaseBridgePort={releaseBridgePort}
        onRefreshBridgePorts={refreshBridgePorts}
        onConnect={() => connect(baudRate, { wsUrl: bridgeWsUrl, wsToken: bridgeToken })}
        onDisconnect={disconnect}
        onOpenCodeGen={() => openCodeGenWithPlatform(undefined)}
        onOpenWebFlasher={openWebFlasherModal}
        onOpenSettings={() => openSettings(true)}
        isRecording={isRecording}
        onStartRecording={startRecording}
        onStopRecording={stopRecording}
        onExportCSV={exportCSV}
        logCount={logCount}
      />

      {/* 2. Sub-Header Tab Rail (44px) */}
      <TabRail onProbeStudio={() => handleWrite(buildStudioHelloCommand())} />

      {/* Prompt-only PWA update banner (never interrupts active serial/flash sessions) */}
      {pwaUpdateAvailable && (
        <div
          data-testid="pwa-update-banner"
          className="bg-cyan-950/40 border-b border-cyan-500/25 px-4 py-2 flex items-center justify-between gap-3 text-xs text-cyan-100 z-20 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="font-semibold shrink-0">Update Ready:</span>
            <span className="text-cyan-100/85 truncate">
              {isRecording && logCount > 0
                ? `Recording in progress (${logCount.toLocaleString()} rows in memory — export CSV first if needed). Reloading stays paused until you click below.`
                : isHardwareSessionBusy({ status, isRecording, isFlasherOpen })
                  ? 'A newer version of OpenSerial Studio was cached. Your active hardware session stays untouched until you reload.'
                  : 'A newer version of OpenSerial Studio is ready to activate.'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isApplyingPwaUpdate}
              onClick={() => {
                const controller = pwaUpdaterRef.current;
                if (!controller) return;
                setIsApplyingPwaUpdate(true);
                void controller
                  .applyUpdate(async () => {
                    if (isRecordingRef.current) {
                      stopRecording();
                    }
                    if (
                      statusRef.current === 'connected' ||
                      statusRef.current === 'connecting' ||
                      statusRef.current === 'released_for_flash'
                    ) {
                      await disconnect();
                    }
                  })
                  .then((applied) => {
                    if (!applied) {
                      setIsApplyingPwaUpdate(false);
                    }
                  });
              }}
              className="flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 disabled:opacity-50 text-cyan-200 border border-cyan-400/35 font-medium whitespace-nowrap transition-colors"
            >
              <RefreshCw className={cn('w-3 h-3', isApplyingPwaUpdate && 'animate-spin')} />
              {isHardwareSessionBusy({ status, isRecording, isFlasherOpen })
                ? 'Disconnect & Reload'
                : 'Reload to Update'}
            </button>
            <button
              type="button"
              onClick={() => {
                pwaUpdaterRef.current?.dismiss();
                setPwaUpdateAvailable(false);
              }}
              aria-label="Dismiss update notice"
              className="text-cyan-300/70 hover:text-cyan-100 p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Passive MCU Brownout Warning + Auto-Sync Radio Circuit Breaker (ESP32 E BOD) */}
      {status === 'connected' && brownoutCount > 0 && !brownoutDismissed && (() => {
        const isRadioBreakerActive = isRadioBreakerActiveForView({
          radioBrownoutTripped,
          studioDevice,
          activeTab,
          studioModeOverride,
        });
        return (
          <div
            data-testid="brownout-warning-banner"
            className="bg-amber-950/50 border-b border-amber-500/35 px-4 py-2 flex items-center justify-between gap-3 text-xs text-amber-100 z-20 shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="font-semibold shrink-0">
                MCU Brownout Detected (E BOD ×{brownoutCount}):
              </span>
              <span className="text-amber-200/85 truncate">
                {isRadioBreakerActive
                  ? 'Radio Auto-Sync paused after USB 5V brownout so Telemetry stays alive. Use a shorter data USB cable, plug directly into a PC port, or unplug extra boards.'
                  : sourceMode === 'usb'
                    ? 'Board is resetting due to USB 5V power sag. Try a shorter USB cable, direct PC port, unplug extra boards, or flash the latest low-inrush firmware.'
                    : 'Board is resetting due to USB 5V power sag. Try a shorter USB cable, direct PC port, unplug extra boards, or update firmware via USB Web Flasher.'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isRadioBreakerActive && (
                <button
                  type="button"
                  data-testid="brownout-retry-radio-btn"
                  onClick={() => {
                    const targetMode = resolveDesiredStudioMode(activeTab, studioModeOverride);
                    brownoutCountRef.current = 0;
                    setBrownoutCount(0);
                    setBrownoutDismissed(false);
                    setRadioBrownoutTripped(false);
                    if (studioDevice && targetMode) {
                      lastSyncedStudioRef.current = {
                        key: `${sessionId}:${studioDevice.board}:${targetMode}`,
                        atMs: Date.now(),
                      };
                      handleWriteRef.current(buildTabModeCommand(targetMode));
                    } else {
                      lastSyncedStudioRef.current = null;
                    }
                  }}
                  className="px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-400/30 font-medium whitespace-nowrap transition-colors"
                >
                  Retry Radio
                </button>
              )}
              {isRadioBreakerActive && (activeTab === 'wireless' || studioModeOverride === 'all') && (
                <button
                  type="button"
                  data-testid="brownout-telemetry-btn"
                  onClick={() => {
                    if (studioModeOverride === 'all') {
                      setStudioModeOverride('auto');
                    }
                    setActiveTab('telemetry');
                  }}
                  className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/30 font-medium whitespace-nowrap transition-colors"
                >
                  Telemetry
                </button>
              )}
              {!isRadioBreakerActive && sourceMode === 'usb' && (
                <button
                  type="button"
                  data-testid="brownout-flasher-btn"
                  onClick={openWebFlasherModal}
                  className="px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-400/30 font-medium whitespace-nowrap transition-colors"
                >
                  Open Flasher
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('console')}
                className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/30 font-medium whitespace-nowrap transition-colors"
              >
                Inspect Console
              </button>
              <button
                type="button"
                onClick={() => setBrownoutDismissed(true)}
                aria-label="Dismiss brownout notice"
                className="text-amber-300/70 hover:text-amber-100 p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Non-intrusive browser context notice for USB mode (HTTP / non-Chromium) */}
      {activeContextWarning && (
        <div className="bg-amber-950/40 border-b border-amber-500/25 px-4 py-2 flex items-center justify-between gap-3 text-xs text-amber-200 z-20">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="font-semibold shrink-0">{activeContextWarning.title}:</span>
            <span className="text-amber-200/85 truncate">{activeContextWarning.message}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setSourceMode('bridge');
                setTransportMode('bridge');
              }}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 font-medium transition-colors"
            >
              <Radio className="w-3 h-3" />
              Switch to Bridge
            </button>
            <button
              type="button"
              onClick={() => setDismissedContextWarning(true)}
              aria-label="Dismiss notice"
              className="text-amber-300/70 hover:text-amber-100 p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Actionable connection error banner */}
      {error && (
        <div className="bg-red-950/50 border-b border-red-500/30 px-4 py-2 flex items-center justify-between gap-3 text-xs text-red-200 z-20 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
            <span className="font-mono truncate" title={error}>
              {error}
            </span>
          </div>
          <button
            type="button"
            onClick={clearError}
            aria-label="Dismiss error"
            className="text-red-300/70 hover:text-red-100 p-0.5 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Non-intrusive baud rate suggestion & active Auto-Scan banner (user-confirmed only) */}
      {shouldShowBaudBanner && (
        <BaudSuggestionBanner
          currentBaudRate={baudRate}
          chipLabel={activeDeviceDesc.chipLabel}
          direction={baudDirection}
          rememberedBaud={rememberedBaud}
          canAutoScan={canAutoScanBaud}
          isScanning={isAutoScanning}
          scanProgress={autoScanProgress}
          scanNotice={scanNotice}
          onAutoScan={handleAutoScanBaud}
          onCancelScan={cancelAutoDetectBaud}
          onSelectBaud={(nextBaud) => {
            setBaudRate(nextBaud);
            setBaudMode('manual');
            setShowBaudSuggestion(false);
            setScanNotice(null);
            reconnectWithBaud(nextBaud);
          }}
          onDismiss={() => {
            if (scanNotice) {
              setScanNotice(null);
              if (scanNoticeTimerRef.current) {
                clearTimeout(scanNoticeTimerRef.current);
                scanNoticeTimerRef.current = null;
              }
            } else {
              baudDismissedRef.current = true;
              setShowBaudSuggestion(false);
            }
          }}
        />
      )}

      {/* Non-blocking capability notice for connected All-in-One boards */}
      {activeStudioSupport && (
        <div
          data-testid="studio-capability-banner"
          className={cn(
            'border-b px-4 py-1.5 flex items-center justify-between gap-3 text-xs z-20 shrink-0',
            activeStudioSupport.supported
              ? 'bg-zinc-900/70 border-white/[0.08] text-zinc-300'
              : 'bg-amber-950/40 border-amber-500/25 text-amber-200',
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            {activeStudioSupport.supported ? (
              <Cpu className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            <span className="font-mono font-semibold shrink-0">{activeStudioSupport.board}:</span>
            <span className="truncate">
              {activeStudioSupport.supported
                ? activeStudioSupport.partial
                : activeStudioSupport.reason}
            </span>
          </div>
          {!activeStudioSupport.supported && activeStudioSupport.hasTelemetry && (
            <button
              type="button"
              onClick={() => setActiveTab('telemetry')}
              className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/30 font-medium whitespace-nowrap transition-colors"
            >
              Switch to Telemetry
            </button>
          )}
        </div>
      )}

      {/* 3. Main Workspace & Collapsible Inspector */}
      <div className="flex-1 flex overflow-hidden relative">
        <main className="flex-1 overflow-hidden relative flex flex-col bg-[#09090b]">
          {/* Tab 1: Telemetry */}
          <div
            className={cn('h-full w-full', activeTab !== 'telemetry' && 'hidden')}
            inert={activeTab !== 'telemetry' ? true : undefined}
          >
            <TelemetryTab
              isActive={activeTab === 'telemetry'}
              onClearDashboard={handleClearDashboard}
              onOpenCodeGen={() => openCodeGen(true)}
              canAutoScanBaud={canAutoScanBaud}
              isScanningBaud={isAutoScanning}
              onAutoScanBaud={handleAutoScanBaud}
            />
          </div>

          {/* Tab 2: Wireless & RF */}
          <div
            className={cn('h-full w-full', activeTab !== 'wireless' && 'hidden')}
            inert={activeTab !== 'wireless' ? true : undefined}
          >
            <WirelessTab
              isActive={activeTab === 'wireless'}
              isConnected={
                status === 'connected' && (sourceMode === 'usb' || Boolean(bridgeStatus?.activePort))
              }
              onSend={handleWrite}
              onOpenCodeGen={openCodeGenWithPlatform}
            />
          </div>

          {/* Tab 3: Virtual Shield */}
          <div
            className={cn('h-full w-full', activeTab !== 'shield' && 'hidden')}
            inert={activeTab !== 'shield' ? true : undefined}
          >
            <VirtualShieldTab
              isActive={activeTab === 'shield'}
              isConnected={
                status === 'connected' && (sourceMode === 'usb' || Boolean(bridgeStatus?.activePort))
              }
              onSendButton={handleSendShieldButton}
              onScheduleSensors={handleScheduleShieldSensors}
              onFlushSensorsNow={handleFlushShieldSensorsNow}
              onOpenCodeGen={openCodeGenWithPlatform}
            />
          </div>

          {/* Tab 4: Framebuffer */}
          <div
            className={cn('h-full w-full', activeTab !== 'framebuffer' && 'hidden')}
            inert={activeTab !== 'framebuffer' ? true : undefined}
          >
            <FramebufferTab
              incomingPixels={incomingPixelsBatch}
              isActive={activeTab === 'framebuffer'}
              hasPixels={hasPixels}
              onClear={handleClearCanvas}
              onOpenCodeGen={() => openCodeGen(true)}
            />
          </div>

          {/* Tab 5: Console */}
          <div
            className={cn('h-full w-full', activeTab !== 'console' && 'hidden')}
            inert={activeTab !== 'console' ? true : undefined}
          >
            <ConsoleTab
              logs={logs}
              isActive={activeTab === 'console'}
              onClear={() => {
                logsBuffer.current = [];
                setLogs([]);
                clearLogs();
              }}
              onSend={handleWrite}
              onSendBytes={handleWriteBytes}
            />
          </div>

          {/* Tab 6: Controls */}
          <div
            className={cn('h-full w-full', activeTab !== 'controls' && 'hidden')}
            inert={activeTab !== 'controls' ? true : undefined}
          >
            <ControlsTab isActive={activeTab === 'controls'} onSend={handleWrite} />
          </div>
        </main>

        {/* Right Collapsible Inspector Panel */}
        <Inspector onSend={handleWrite} />
      </div>

      {/* 4. Bottom Status Bar (28px) */}
      <StatusBar />

      {/* Modals */}
      <CodeGeneratorModal
        isOpen={isCodeGenOpen}
        onClose={() => {
          openCodeGen(false);
          setCodeGenPlatform(undefined);
        }}
        widgetKeys={Array.from(useStudioStore.getState().widgets.keys())}
        controls={controls}
        initialPlatform={codeGenPlatform}
        onOpenWebFlasher={openWebFlasherModal}
      />

      <WebFlasherModal
        isOpen={isFlasherOpen}
        onClose={() => setIsFlasherOpen(false)}
        flasherSession={flasherSession}
        onOpenCodeTab={openCodeGenWithPlatform}
      />
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => openSettings(false)}
        isConnected={
          status === 'connected' && (sourceMode === 'usb' || Boolean(bridgeStatus?.activePort))
        }
        canAutoScanBaud={canAutoScanBaud}
        isScanningBaud={isAutoScanning}
        onAutoScanBaud={handleAutoScanBaud}
        currentBaudRate={baudRate}
        onSaveBaudRate={(rate) => {
          setBaudRate(rate);
          setBaudMode('manual');
        }}
        onReconnectWithBaud={(rate) => {
          reconnectWithBaud(rate);
        }}
        currentBufferSize={bufferSize}
        currentBufferMode={bufferMode}
        onSaveBufferConfig={(size, mode) => {
          setBufferMode(mode);
          if (mode === 'manual') {
            setBufferSize(size);
          }
        }}
        currentUiFontScale={uiFontScale}
        onChangeUiFontScale={setUiFontScale}
        currentBridgeWsUrl={bridgeWsUrl}
        currentBridgeToken={bridgeToken}
        onSaveBridgeConfig={setBridgeConfig}
        onExportProfile={handleExportProfile}
        onImportProfile={handleImportProfile}
      />
    </div>
  );
}

export default App;
