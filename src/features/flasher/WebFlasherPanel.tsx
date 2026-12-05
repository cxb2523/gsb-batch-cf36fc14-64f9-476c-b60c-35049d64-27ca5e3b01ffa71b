import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  Usb,
  Wifi,
  Zap,
} from 'lucide-react';
import type { FlasherModalSession } from './WebFlasherModal';
import type { CodegenPlatform } from '../../lib/codegen';
import {
  ESP32_S3_APP_OFFSET,
  ESP32_S3_BOOTLOADER_OFFSET,
  ESP_CLASSIC_BOOTLOADER_OFFSET,
  SUPPORTED_ESP_CHIPS,
  buildWifiClearCommand,
  buildWifiSetCommand,
  inspectLocalFirmwareBinary,
  suggestEsp32S3UsbVariant,
  validateWifiProvisionFormInput,
  type ExpectedChipGuard,
  type FirmwareFamily,
  type FirmwareManifest,
  type FirmwareTarget,
  type FirmwareUsbVariant,
  type SupportedEspChip,
} from '../../lib/firmwareManifest';
import {
  fetchFirmwareManifest,
  flashAutoDetectPrebuilt,
  flashLocalBinaryFile,
  flashPrebuiltTarget,
  type FlashProgress,
} from '../../lib/espFlasher';
import { useRfStore } from '../../store/rfStore';

interface WebFlasherPanelProps {
  flasherSession?: FlasherModalSession;
  isFlashing: boolean;
  onFlashingChange: (flashing: boolean) => void;
  onSwitchToCodeTab?: (platform: CodegenPlatform) => void;
}

type FlashSourceTab = 'prebuilt' | 'local';

const MAX_FLASH_LOGS = 200;

const INITIAL_PROGRESS: FlashProgress = {
  phase: 'idle',
  overallPct: 0,
  partIndex: 0,
  partCount: 0,
  partLabel: '',
  message: 'Select firmware & click Flash Firmware.',
};

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export const WebFlasherPanel: React.FC<WebFlasherPanelProps> = ({
  flasherSession,
  isFlashing,
  onFlashingChange,
  onSwitchToCodeTab,
}) => {
  const webSerialSupported =
    typeof navigator !== 'undefined' && 'serial' in navigator;

  // Manifest load state
  const [manifestLoading, setManifestLoading] = useState(true);
  const [manifest, setManifest] = useState<FirmwareManifest | null>(null);
  const [manifestReason, setManifestReason] = useState<string>('');

  // Flash configuration state
  const [sourceTab, setSourceTab] = useState<FlashSourceTab>('prebuilt');
  const [family, setFamily] = useState<FirmwareFamily>('all_in_one');
  const [selectedChip, setSelectedChip] = useState<'AUTO' | SupportedEspChip>('AUTO');
  const suggestedVariant = useMemo(
    () => suggestEsp32S3UsbVariant(flasherSession?.usbPortInfo ?? null).variant,
    [flasherSession?.usbPortInfo],
  );
  const [usbVariant, setUsbVariant] = useState<FirmwareUsbVariant>(suggestedVariant);
  const [variantTouched, setVariantTouched] = useState(false);

  useEffect(() => {
    if (!variantTouched) {
      setUsbVariant(suggestedVariant);
    }
  }, [suggestedVariant, variantTouched]);

  // Local .bin picker state
  const [localFileName, setLocalFileName] = useState('');
  const [localFileBytes, setLocalFileBytes] = useState<Uint8Array | null>(null);
  const [localOffsetHex, setLocalOffsetHex] = useState<'0x10000' | '0x1000' | '0x0'>('0x10000');
  const [localChipGuard, setLocalChipGuard] = useState<ExpectedChipGuard>('ANY');

  // Flash execution options & state
  const [uploadBaud, setUploadBaud] = useState<number>(921600);
  const [eraseAll, setEraseAll] = useState(false);
  const [reopenAfter, setReopenAfter] = useState(true);
  const [progress, setProgress] = useState<FlashProgress>(INITIAL_PROGRESS);
  const [logs, setLogs] = useState<string[]>([]);
  const [needsUserReconnect, setNeedsUserReconnect] = useState(false);
  const [detectedChipBadge, setDetectedChipBadge] = useState<string>('');

  // Runtime NVS Wi-Fi Provisioning state (stored in React state only, cleared on Save)
  const wifiSaved = useRfStore((s) => s.wifiSaved);
  const savedSsid = useRfStore((s) => s.savedSsid);
  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiPass, setWifiPass] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [wifiStatusMsg, setWifiStatusMsg] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [wifiSending, setWifiSending] = useState(false);

  const logEndRef = useRef<HTMLDivElement | null>(null);
  const manifestAbortRef = useRef<AbortController | null>(null);
  const flashAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef<boolean>(true);
  const [abortRequested, setAbortRequested] = useState(false);

  const appendLog = useCallback((line: string) => {
    setLogs((prev) => {
      const next = [...prev, line];
      return next.length > MAX_FLASH_LOGS ? next.slice(next.length - MAX_FLASH_LOGS) : next;
    });
  }, []);

  const loadManifest = useCallback(async () => {
    manifestAbortRef.current?.abort();
    const controller = new AbortController();
    manifestAbortRef.current = controller;
    setManifestLoading(true);
    const result = await fetchFirmwareManifest(controller.signal);
    if (controller.signal.aborted || !mountedRef.current) return;
    if (result.status === 'ready') {
      setManifest(result.manifest);
      setManifestReason('');
      setFamily((prev) =>
        result.manifest.targets.some((t) => t.family === prev)
          ? prev
          : (result.manifest.targets[0]?.family ?? prev),
      );
    } else {
      setManifest(null);
      setManifestReason(result.reason);
    }
    setManifestLoading(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadManifest();
    return () => {
      mountedRef.current = false;
      manifestAbortRef.current?.abort();
    };
  }, [loadManifest]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [logs.length]);

  const familyTargets = useMemo(() => {
    if (!manifest) return [];
    return manifest.targets.filter((t) => t.family === family);
  }, [manifest, family]);

  const availableChipsForFamily = useMemo(() => {
    const seen = new Set<SupportedEspChip>();
    for (const t of familyTargets) {
      seen.add(t.chip);
    }
    return SUPPORTED_ESP_CHIPS.filter((c) => seen.has(c));
  }, [familyTargets]);

  const allInOneChipCount = useMemo(() => {
    if (!manifest) return 0;
    return new Set(manifest.targets.filter((t) => t.family === 'all_in_one').map((t) => t.chip)).size;
  }, [manifest]);

  const hasNativeUsbForSelection = useMemo(() => {
    if (selectedChip === 'AUTO') {
      return familyTargets.some((t) => t.usbVariant === 'native_usb');
    }
    return familyTargets.some(
      (t) => t.chip === selectedChip && t.usbVariant === 'native_usb',
    );
  }, [familyTargets, selectedChip]);

  const activeTarget: FirmwareTarget | null = useMemo(() => {
    if (!manifest || selectedChip === 'AUTO') return null;
    return (
      manifest.targets.find(
        (t) => t.family === family && t.chip === selectedChip && t.usbVariant === usbVariant,
      ) ??
      manifest.targets.find((t) => t.family === family && t.chip === selectedChip) ??
      null
    );
  }, [manifest, family, selectedChip, usbVariant]);

  const localOffsetNum =
    localOffsetHex === '0x0'
      ? ESP32_S3_BOOTLOADER_OFFSET
      : localOffsetHex === '0x1000'
        ? ESP_CLASSIC_BOOTLOADER_OFFSET
        : ESP32_S3_APP_OFFSET;
  const localInspection = useMemo(() => {
    if (!localFileBytes) return null;
    return inspectLocalFirmwareBinary(localFileBytes, localFileName, localOffsetNum, localChipGuard);
  }, [localFileName, localFileBytes, localOffsetNum, localChipGuard]);

  const handleLocalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    setLocalFileName(file.name);
    setLocalFileBytes(buf);
    setProgress(INITIAL_PROGRESS);
    setNeedsUserReconnect(false);
  };

  const canFlashPrebuilt =
    Boolean(manifest && familyTargets.length > 0) &&
    (selectedChip === 'AUTO' || Boolean(activeTarget));

  const isBleOnlyH2Target =
    selectedChip === 'ESP32-H2' || detectedChipBadge.toUpperCase().includes('ESP32-H2');

  const handleFlash = async () => {
    if (!flasherSession || !webSerialSupported || isFlashing) return;
    if (sourceTab === 'prebuilt' && !canFlashPrebuilt) return;
    if (sourceTab === 'local' && (!localFileBytes || !localInspection?.valid)) return;

    setLogs([]);
    setNeedsUserReconnect(false);
    setDetectedChipBadge('');
    setWifiStatusMsg(null);
    setAbortRequested(false);
    onFlashingChange(true);

    const controller = new AbortController();
    flashAbortRef.current = controller;

    try {
      const acquired = await flasherSession.acquirePortForFlash();
      if (!acquired) {
        setProgress({
          phase: 'idle',
          overallPct: 0,
          partIndex: 0,
          partCount: 0,
          partLabel: '',
          message: 'Port selection cancelled.',
        });
        return;
      }

      const result =
        sourceTab === 'prebuilt'
          ? selectedChip === 'AUTO' && manifest
            ? await flashAutoDetectPrebuilt({
                manifest,
                family,
                preferredUsbVariant: variantTouched ? usbVariant : 'auto',
                port: acquired.port,
                uploadBaud,
                eraseAll,
                reopenAfter,
                releasePortFromFlash: flasherSession.releasePortFromFlash,
                onProgress: setProgress,
                onLog: appendLog,
                signal: controller.signal,
              })
            : await flashPrebuiltTarget({
                target: activeTarget!,
                port: acquired.port,
                uploadBaud,
                eraseAll,
                reopenAfter,
                releasePortFromFlash: flasherSession.releasePortFromFlash,
                onProgress: setProgress,
                onLog: appendLog,
                signal: controller.signal,
              })
          : await flashLocalBinaryFile({
              fileName: localFileName,
              bytes: localFileBytes!,
              offset: localOffsetNum,
              expectedChip: localChipGuard,
              port: acquired.port,
              uploadBaud,
              eraseAll,
              reopenAfter,
              releasePortFromFlash: flasherSession.releasePortFromFlash,
              onProgress: setProgress,
              onLog: appendLog,
              signal: controller.signal,
            });

      if (result.ok) {
        if (result.resolvedChip || result.chipName) {
          setDetectedChipBadge(result.resolvedChip ?? result.chipName ?? '');
        }
        setNeedsUserReconnect(result.needsUserReconnect);
      }
    } finally {
      if (flashAbortRef.current === controller) {
        flashAbortRef.current = null;
      }
      setAbortRequested(false);
      onFlashingChange(false);
    }
  };

  const handleAbortPreWrite = () => {
    if (!isFlashing || abortRequested) return;
    if (progress.phase !== 'fetching' && progress.phase !== 'connecting') return;
    setAbortRequested(true);
    appendLog('[warn] Abort requested before writing flash...');
    flashAbortRef.current?.abort();
  };

  const handleManualReconnect = async () => {
    if (!flasherSession) return;
    setWifiStatusMsg(null);
    const ok = await flasherSession.reconnectUsb(115200);
    if (ok) {
      setNeedsUserReconnect(false);
      appendLog('[ready] Reconnected Web Serial port at 115200 bps.');
    } else {
      setWifiStatusMsg({
        kind: 'error',
        text: 'Could not reopen port. Select the newly enumerated ESP USB CDC port in browser prompt.',
      });
    }
  };

  const wifiValidation = useMemo(
    () => validateWifiProvisionFormInput(wifiSsid, wifiPass),
    [wifiSsid, wifiPass],
  );

  const isBridgeMode = flasherSession?.sourceMode === 'bridge';
  const isUsbConnected =
    flasherSession?.status === 'connected' && flasherSession.sourceMode === 'usb';

  const handleProvisionWifi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flasherSession || wifiSending || isFlashing) return;
    if (!wifiValidation.valid) {
      setWifiStatusMsg({ kind: 'error', text: wifiValidation.error ?? 'Invalid Wi-Fi credentials.' });
      return;
    }

    const ssidToSave = wifiValidation.trimmedSsid;
    setWifiSending(true);
    setWifiStatusMsg(null);
    try {
      const cmd = buildWifiSetCommand(ssidToSave, wifiPass);
      const outcome = await flasherSession.writeRedactedUsb(cmd.wireLine, cmd.redactedDisplay);
      if (outcome.ok) {
        appendLog(`[nvs] Provisioned SSID "${ssidToSave}" to device NVS (pass redacted).`);
        setWifiPass('');
        setShowPass(false);
        setWifiStatusMsg({
          kind: 'ok',
          text: `Sent "${ssidToSave}" to device NVS ("os_wifi"). Password cleared from browser input.`,
        });
      } else {
        setWifiStatusMsg({
          kind: 'error',
          text: outcome.error || 'Failed to write Wi-Fi credentials over USB.',
        });
      }
    } catch (err) {
      setWifiStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setWifiSending(false);
    }
  };

  const handleClearWifiNvs = async () => {
    if (!flasherSession || wifiSending || isFlashing) return;
    setWifiSending(true);
    setWifiStatusMsg(null);
    try {
      const cmd = buildWifiClearCommand();
      const outcome = await flasherSession.writeRedactedUsb(cmd.wireLine, cmd.display);
      if (outcome.ok) {
        appendLog('[nvs] Cleared saved Wi-Fi credentials from device NVS.');
        setWifiSsid('');
        setWifiPass('');
        setWifiStatusMsg({
          kind: 'ok',
          text: 'Cleared NVS Wi-Fi credentials ("os_wifi") and disconnected STA.',
        });
      } else {
        setWifiStatusMsg({
          kind: 'error',
          text: outcome.error || 'Failed to send wifi_clear over USB.',
        });
      }
    } finally {
      setWifiSending(false);
    }
  };

  const selectFamily = useCallback(
    (nextFamily: FirmwareFamily) => {
      setFamily(nextFamily);
      if (
        selectedChip !== 'AUTO' &&
        manifest &&
        !manifest.targets.some((t) => t.family === nextFamily && t.chip === selectedChip)
      ) {
        setSelectedChip('AUTO');
      }
    },
    [manifest, selectedChip],
  );

  const canFlash =
    webSerialSupported &&
    Boolean(flasherSession) &&
    !isFlashing &&
    (sourceTab === 'prebuilt'
      ? canFlashPrebuilt
      : Boolean(localFileBytes && localInspection?.valid));

  const canAbortPreWrite =
    isFlashing && (progress.phase === 'fetching' || progress.phase === 'connecting');

  return (
    <div className="space-y-5 text-zinc-200">
      {/* Top Compatibility Banner (non-Chromium / insecure context fallback) */}
      {!webSerialSupported && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex items-start gap-3"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-100">
              Web Serial API is unavailable in this browser/context
            </p>
            <p className="text-amber-200/80">
              1-Click browser flashing requires desktop Chrome, Edge, or Opera over{' '}
              <code className="font-mono text-amber-100">https://</code> or{' '}
              <code className="font-mono text-amber-100">http://localhost</code>. You can still download
              prebuilt <code className="font-mono">.bin</code> files below or copy firmware source from the code tabs.
            </p>
          </div>
        </div>
      )}

      {/* Bridge active port notice */}
      {isBridgeMode && flasherSession?.bridgeActivePort && (
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-4 py-2.5 text-xs text-cyan-200 flex items-center justify-between gap-3">
          <span>
            Homelab Bridge currently holds{' '}
            <code className="font-mono font-semibold text-cyan-100">
              {flasherSession.bridgeActivePort}
            </code>
            . Flashing releases the Bridge COM lock automatically before requesting the USB port.
          </span>
          <button
            type="button"
            disabled={isFlashing}
            onClick={() => flasherSession.releaseBridgePort()}
            className="shrink-0 px-2.5 py-1 rounded-lg border border-cyan-400/30 bg-cyan-950/60 text-cyan-200 hover:bg-cyan-900/60 text-[11px] font-medium disabled:opacity-50"
          >
            Release Bridge Lock
          </button>
        </div>
      )}

      {/* Section 1: Firmware Source Selection */}
      <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-zinc-100">
              1. Select Firmware Image
            </h3>
          </div>

          <div className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5 text-xs">
            <button
              type="button"
              disabled={isFlashing}
              onClick={() => setSourceTab('prebuilt')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                sourceTab === 'prebuilt'
                  ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Prebuilt Firmware (All ESP)
            </button>
            <button
              type="button"
              disabled={isFlashing}
              onClick={() => setSourceTab('local')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 ${
                sourceTab === 'local'
                  ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Upload className="w-3 h-3" />
              Local .bin (All ESP)
            </button>
          </div>
        </div>

        {sourceTab === 'prebuilt' ? (
          manifestLoading ? (
            <div className="flex items-center gap-2.5 text-xs text-zinc-400 py-6 justify-center">
              <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
              Loading prebuilt reference firmware manifest...
            </div>
          ) : manifest && familyTargets.length > 0 ? (
            <div className="space-y-4">
              {/* Firmware Family Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {allInOneChipCount > 0 && (
                  <button
                    type="button"
                    disabled={isFlashing}
                    onClick={() => selectFamily('all_in_one')}
                    className={`sm:col-span-2 text-left rounded-xl border p-3.5 transition-all ${
                      family === 'all_in_one'
                        ? 'border-cyan-400/60 bg-cyan-500/10 shadow-[0_0_0_1px_rgba(34,211,238,0.18)]'
                        : 'border-white/10 bg-zinc-950/70 hover:border-white/20'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-zinc-100">
                          All-in-One Studio (Recommended — All Tabs)
                        </span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                          Auto-Sync · No Re-Flash
                        </span>
                      </div>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-cyan-500/30 text-cyan-300">
                        {allInOneChipCount} ESP Chips
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-400 leading-relaxed">
                      Unified firmware with runtime <code className="font-mono text-zinc-300">tab_mode</code>{' '}
                      switching across Telemetry (50 Hz), Wireless &amp; RF, Virtual Shield HAL, and 80x60 Framebuffer.
                    </p>
                  </button>
                )}

                {manifest.targets.some((t) => t.family === 'rf_lab') && (
                  <button
                    type="button"
                    disabled={isFlashing}
                    onClick={() => selectFamily('rf_lab')}
                    className={`text-left rounded-xl border p-3.5 transition-all ${
                      family === 'rf_lab'
                        ? 'border-cyan-400/50 bg-cyan-500/10'
                        : 'border-white/10 bg-zinc-950/70 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100">
                        ESP32-S3 RF Lab (Tab #2)
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 text-cyan-300">
                        Wi-Fi + BLE + NVS
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-400 leading-relaxed">
                      2.4 GHz AP Scanner, BLE GATT bench, LAN iperf-mini client & Runtime NVS Wi-Fi.
                    </p>
                  </button>
                )}

                {manifest.targets.some((t) => t.family === 'virtual_shield') && (
                  <button
                    type="button"
                    disabled={isFlashing}
                    onClick={() => selectFamily('virtual_shield')}
                    className={`text-left rounded-xl border p-3.5 transition-all ${
                      family === 'virtual_shield'
                        ? 'border-cyan-400/50 bg-cyan-500/10'
                        : 'border-white/10 bg-zinc-950/70 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100">
                        ESP32-S3 Virtual Shield (Tab #3)
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 text-emerald-300">
                        LCD + Servo HAL
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-400 leading-relaxed">
                      Closed-loop 16x2 LCD, 7-Segment, RGB LED, Servo & Button HAL simulator firmware.
                    </p>
                  </button>
                )}
              </div>

              {/* Target Chip Selector (Auto-Detect Default + Manual Inspection Override) */}
              <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                    <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                    Target ESP Chip
                  </div>
                  <span className="text-[11px] text-zinc-400">
                    {selectedChip === 'AUTO'
                      ? 'Auto-detects connected ROM chip & flashes exact binary offsets'
                      : `Manual selection: ${selectedChip}`}
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Target ESP chip selector">
                  <button
                    type="button"
                    disabled={isFlashing}
                    onClick={() => setSelectedChip('AUTO')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-medium border transition-colors ${
                      selectedChip === 'AUTO'
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-300'
                        : 'border-white/10 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Auto-Detect Chip
                  </button>
                  {availableChipsForFamily.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      disabled={isFlashing}
                      onClick={() => setSelectedChip(chip)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-medium border transition-colors ${
                        selectedChip === chip
                          ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-300'
                          : 'border-white/10 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>

              {/* USB Interface Variant Selector + Auto-suggestion */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/10 bg-zinc-950/70 p-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                    <Usb className="w-3.5 h-3.5 text-cyan-400" />
                    USB Port Mode ({selectedChip === 'AUTO' ? 'Auto-Detect' : selectedChip})
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    {!hasNativeUsbForSelection ? (
                      <span>
                        Selected chip uses external USB-UART bridge (RX/TX) — UART Bridge mode is active.
                      </span>
                    ) : flasherSession?.usbPortInfo?.usbVendorId === 0x303a ? (
                      <span className="text-cyan-300">
                        Auto-detected Espressif Native USB (VID 0x303A) — Native USB CDC recommended.
                      </span>
                    ) : flasherSession?.usbPortInfo?.usbVendorId ? (
                      <span>
                        Detected USB-UART bridge (VID{' '}
                        <code className="font-mono">
                          0x{flasherSession.usbPortInfo.usbVendorId.toString(16).toUpperCase()}
                        </code>
                        ) — UART USB recommended.
                      </span>
                    ) : (
                      <span>
                        Choose UART USB for COM/CH343/CP210x port, or Native USB CDC for direct OTG port.
                      </span>
                    )}
                  </p>
                </div>

                <div className="inline-flex rounded-lg border border-white/10 bg-zinc-900 p-0.5 text-xs shrink-0">
                  <button
                    type="button"
                    disabled={isFlashing}
                    onClick={() => {
                      setVariantTouched(true);
                      setUsbVariant('uart');
                    }}
                    className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                      usbVariant === 'uart' || !hasNativeUsbForSelection
                        ? 'bg-zinc-800 text-cyan-300 border border-cyan-500/30'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    UART USB (Bridge)
                  </button>
                  <button
                    type="button"
                    disabled={isFlashing || !hasNativeUsbForSelection}
                    onClick={() => {
                      setVariantTouched(true);
                      setUsbVariant('native_usb');
                    }}
                    className={`px-3 py-1.5 rounded-md font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      usbVariant === 'native_usb' && hasNativeUsbForSelection
                        ? 'bg-zinc-800 text-cyan-300 border border-cyan-500/30'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Native USB (CDC)
                  </button>
                </div>
              </div>

              {/* Verified Build Specs & Multi-Part Offset Table */}
              {activeTarget ? (
                <div className="rounded-xl border border-white/10 bg-zinc-950/60 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                    <span className="flex items-center gap-1.5 text-zinc-300 font-medium">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      {activeTarget.chip === 'ESP8266'
                        ? 'SHA-256 Verified Single-Image Flash (0x0)'
                        : 'SHA-256 Verified Multi-Part Flash (Preserves NVS at 0x9000)'}
                    </span>
                    <span className="font-mono text-zinc-400">
                      v{activeTarget.version} · {activeTarget.chip} · {activeTarget.flashMode.toUpperCase()} ·{' '}
                      {activeTarget.flashSize} · {activeTarget.partitionScheme}
                    </span>
                  </div>

                  {activeTarget.caps && activeTarget.caps.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                      <span className="text-zinc-500">Capabilities:</span>
                      {activeTarget.caps.map((cap) => (
                        <span
                          key={cap}
                          className="rounded bg-cyan-500/10 border border-cyan-500/25 px-1.5 py-0.5 text-cyan-300"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] font-mono">
                    {activeTarget.parts.map((part) => {
                      const name = part.url.split('/').pop() ?? part.url;
                      return (
                        <div
                          key={part.url}
                          className="flex items-center justify-between gap-2 rounded-lg bg-zinc-900/70 border border-white/5 px-2.5 py-1.5"
                        >
                          <div className="min-w-0 truncate">
                            <span className="text-cyan-300 font-semibold">
                              0x{part.offset.toString(16)}
                            </span>{' '}
                            <span className="text-zinc-300 truncate" title={name}>
                              {name}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-zinc-400">
                            <span>{formatByteSize(part.size)}</span>
                            <a
                              href={part.url}
                              download={name}
                              title={`Download ${name}`}
                              className="text-zinc-400 hover:text-cyan-300 transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3 space-y-2 text-[11px] text-zinc-300">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-cyan-200">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      1-Click ROM Auto-Detect + SHA-256 Verification
                    </span>
                    <span className="font-mono text-zinc-400">
                      {availableChipsForFamily.length} chip{availableChipsForFamily.length === 1 ? '' : 's'} ready
                    </span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Clicking <strong className="text-zinc-200">Flash Firmware</strong> reads the exact chip ID over Web Serial and downloads the verified segments for{' '}
                    <span className="font-mono text-zinc-300">{availableChipsForFamily.join(' · ')}</span>. Click any chip pill above to inspect or download its raw <code className="font-mono">.bin</code> files.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-amber-200">
                  Prebuilt Firmware Not Available Here
                </span>
                <button
                  type="button"
                  onClick={() => void loadManifest()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-white/10 bg-zinc-900 text-zinc-300 hover:text-white text-[11px]"
                >
                  <RefreshCw className="w-3 h-3" />
                  Retry
                </button>
              </div>
              <p className="text-zinc-300 leading-relaxed">{manifestReason}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSourceTab('local')}
                  className="px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-medium text-[11px] hover:bg-cyan-500/25"
                >
                  Switch to Local .bin Picker
                </button>
                {onSwitchToCodeTab && (
                  <button
                    type="button"
                    onClick={() => onSwitchToCodeTab('esp32_all')}
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-zinc-300 font-medium text-[11px] hover:text-white inline-flex items-center gap-1.5"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-cyan-400" />
                    Open Sketch Source
                  </button>
                )}
              </div>
            </div>
          )
        ) : (
          /* Local .bin Picker */
          <div className="space-y-3 rounded-xl border border-white/10 bg-zinc-950/70 p-4">
            <label className="w-full cursor-pointer rounded-xl border border-dashed border-white/20 hover:border-cyan-400/50 bg-zinc-900/50 px-4 py-3 text-xs flex items-center justify-between gap-3 transition-colors">
              <div className="flex items-center gap-2.5 min-w-0">
                <Upload className="w-4 h-4 text-cyan-400 shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium text-zinc-100 truncate">
                    {localFileName || 'Choose compiled .bin binary (ESP32 / S2 / S3 / C3 / C6 / H2 / ESP8266)...'}
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    {localFileBytes
                      ? `${formatByteSize(localFileBytes.byteLength)} (${localFileBytes.byteLength.toLocaleString()} bytes)`
                      : 'Validates 0xE9 magic header before flashing'}
                  </div>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-md bg-zinc-800 border border-white/10 text-zinc-200 text-[11px] shrink-0">
                Browse
              </span>
              <input
                type="file"
                accept=".bin,application/octet-stream"
                disabled={isFlashing}
                onChange={(e) => void handleLocalFileChange(e)}
                className="hidden"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="wf-local-chip" className="block text-[11px] font-medium text-zinc-400">
                  Target Chip Guard
                </label>
                <select
                  id="wf-local-chip"
                  disabled={isFlashing}
                  value={localChipGuard}
                  onChange={(e) => setLocalChipGuard(e.target.value as ExpectedChipGuard)}
                  className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-400"
                >
                  <option value="ANY">Auto-detect (Any ESP)</option>
                  {SUPPORTED_ESP_CHIPS.map((chip) => (
                    <option key={chip} value={chip}>
                      {chip} Only
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="wf-local-offset" className="block text-[11px] font-medium text-zinc-400">
                  Flash Address
                </label>
                <select
                  id="wf-local-offset"
                  disabled={isFlashing}
                  value={localOffsetHex}
                  onChange={(e) => setLocalOffsetHex(e.target.value as '0x10000' | '0x1000' | '0x0')}
                  className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-400"
                >
                  <option value="0x10000">0x10000 (ESP32 App Only · NVS Safe)</option>
                  <option value="0x1000">0x1000 (ESP32 / S2 Bootloader)</option>
                  <option value="0x0">0x0 (Merged / S3·C3 Bootloader / ESP8266)</option>
                </select>
              </div>
            </div>

            {localInspection && (
              <div className="space-y-1.5 text-xs">
                {localInspection.valid ? (
                  <div className="flex items-center gap-2 text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      Valid ESP image header (<code className="font-mono">0xE9</code>) ready for{' '}
                      {localOffsetHex} ({localChipGuard === 'ANY' ? 'Auto-detect' : localChipGuard}).
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-rose-400">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{localInspection.error}</span>
                  </div>
                )}
                {localInspection.warnings.map((warn) => {
                  const suggestedHex =
                    localInspection.suggestedOffset === 0
                      ? '0x0'
                      : localInspection.suggestedOffset === ESP_CLASSIC_BOOTLOADER_OFFSET
                        ? '0x1000'
                        : '0x10000';
                  return (
                    <div
                      key={warn}
                      className="flex flex-wrap items-start justify-between gap-2 text-amber-300 text-[11px]"
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{warn}</span>
                      </div>
                      {localInspection.suggestedOffset !== localOffsetNum && (
                        <button
                          type="button"
                          disabled={isFlashing}
                          onClick={() => setLocalOffsetHex(suggestedHex)}
                          className="shrink-0 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] text-amber-200 hover:bg-amber-500/25"
                        >
                          Use {suggestedHex}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Flash Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-white/5">
          <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={isFlashing}
                checked={eraseAll}
                onChange={(e) => setEraseAll(e.target.checked)}
                className="rounded border-white/20 bg-zinc-950 text-cyan-400 focus:ring-cyan-500"
              />
              <span>Erase Flash (Clean Install)</span>
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={isFlashing}
                checked={reopenAfter}
                onChange={(e) => setReopenAfter(e.target.checked)}
                className="rounded border-white/20 bg-zinc-950 text-cyan-400 focus:ring-cyan-500"
              />
              <span>Auto-reconnect USB after reset</span>
            </label>

            <div className="flex items-center gap-1.5">
              <span className="text-zinc-400">Baud:</span>
              <select
                aria-label="Flash upload baud rate"
                disabled={isFlashing}
                value={uploadBaud}
                onChange={(e) => setUploadBaud(Number(e.target.value))}
                className="rounded-md border border-white/10 bg-zinc-950 px-2 py-1 text-xs font-mono text-zinc-200 focus:outline-none focus:border-cyan-400"
              >
                <option value={921600}>921600</option>
                <option value={460800}>460800</option>
                <option value={115200}>115200</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {canAbortPreWrite && (
              <button
                type="button"
                disabled={abortRequested}
                onClick={handleAbortPreWrite}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 text-rose-200 font-semibold text-xs px-3 py-2.5 transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {abortRequested ? 'Aborting...' : 'Abort'}
              </button>
            )}
            <button
              type="button"
              disabled={!canFlash}
              onClick={() => void handleFlash()}
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 font-semibold text-xs px-4 py-2.5 transition-colors"
            >
              {isFlashing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Flashing Firmware...
                </>
              ) : (
                <>
                  <Cpu className="w-4 h-4" />
                  Flash Firmware
                </>
              )}
            </button>
          </div>
        </div>

        {/* Progress Bar + Reconnect Gesture CTA */}
        {(progress.phase !== 'idle' || needsUserReconnect || detectedChipBadge) && (
          <div className="rounded-xl border border-white/10 bg-zinc-950/80 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`font-medium truncate ${
                    progress.phase === 'error'
                      ? 'text-rose-400'
                      : progress.phase === 'done'
                        ? 'text-emerald-400'
                        : 'text-cyan-300'
                  }`}
                >
                  {progress.message}
                </span>
                {detectedChipBadge && (
                  <span className="shrink-0 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    {detectedChipBadge}
                  </span>
                )}
              </div>
              <span className="font-mono text-zinc-300 shrink-0">{progress.overallPct}%</span>
            </div>

            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.overallPct}
              className="w-full h-2 rounded-full bg-zinc-900 overflow-hidden"
            >
              <div
                className={`h-full transition-all duration-150 ${
                  progress.phase === 'error'
                    ? 'bg-rose-500'
                    : progress.phase === 'done'
                      ? 'bg-emerald-400'
                      : 'bg-cyan-400'
                }`}
                style={{ width: `${progress.overallPct}%` }}
              />
            </div>

            {needsUserReconnect && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-cyan-200">
                  Native USB CDC re-enumerated cleanly after reset. Re-select the COM port to connect.
                </span>
                <button
                  type="button"
                  onClick={() => void handleManualReconnect()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/30 px-3 py-1.5 text-xs font-semibold"
                >
                  <PlugZap className="w-3.5 h-3.5" />
                  Reconnect & Provision Wi-Fi
                </button>
              </div>
            )}
          </div>
        )}

        {/* Flash Console Log (bounded, non-secret) */}
        {logs.length > 0 && (
          <div className="rounded-xl border border-white/10 bg-[#070709] p-3 max-h-36 overflow-y-auto font-mono text-[11px] text-zinc-400 space-y-0.5">
            {logs.map((line, idx) => (
              <div
                key={`${idx}-${line.slice(0, 16)}`}
                className={
                  line.startsWith('[error]')
                    ? 'text-rose-400'
                    : line.startsWith('[warn]')
                      ? 'text-amber-300'
                      : line.startsWith('[ready]') || line.startsWith('[sha256]')
                        ? 'text-emerald-400'
                        : 'text-zinc-400'
                }
              >
                {line}
              </div>
            ))}
            <div ref={logEndRef} />
          </div>
        )}
      </div>

      {/* Section 2: Zero-Recompile Runtime NVS Wi-Fi Provisioning */}
      <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-cyan-400" />
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                2. Runtime NVS Wi-Fi Provisioning (Zero Recompile · USB Only)
              </h3>
              <p className="text-[11px] text-zinc-400">
                Writes Wi-Fi STA credentials to NVS (<code className="font-mono">0x9000</code>, key{' '}
                <code className="font-mono">os_wifi</code>) over local USB Web Serial for OpenSerial
                All-in-One / RF firmware. Redacted in Console &amp; HEX logs; blocked over Bridge WebSocket.
              </p>
            </div>
          </div>

          <div className="text-[11px] font-mono">
            {wifiSaved === true ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-emerald-300">
                <CheckCircle2 className="w-3 h-3" />
                Saved: {savedSsid || '(configured)'}
              </span>
            ) : wifiSaved === false ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-800 border border-white/10 px-2.5 py-1 text-zinc-400">
                No NVS Wi-Fi Saved
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-900 border border-white/10 px-2.5 py-1 text-zinc-500">
                {isUsbConnected ? 'Awaiting rf_status...' : 'USB Disconnected'}
              </span>
            )}
          </div>
        </div>

        {isBleOnlyH2Target && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3.5 py-2.5 text-xs text-amber-200">
            <strong>ESP32-H2 Notice:</strong> This SoC supports BLE + IEEE 802.15.4 only (no Wi-Fi
            radio). Saving NVS Wi-Fi credentials is optional and unused by ESP32-H2 firmware.
          </div>
        )}

        {isBridgeMode ? (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3.5 py-2.5 text-xs text-amber-200">
            Wi-Fi NVS provisioning is disabled while connected via Homelab Bridge WebSocket to keep
            credentials strictly local to physical USB Web Serial. Switch transport to{' '}
            <strong className="text-amber-100">USB</strong> in the header to provision.
          </div>
        ) : (
          <form onSubmit={(e) => void handleProvisionWifi(e)} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="wf-wifi-ssid" className="block text-[11px] font-medium text-zinc-300">
                  Wi-Fi SSID (1–32 UTF-8 bytes)
                </label>
                <input
                  id="wf-wifi-ssid"
                  type="text"
                  maxLength={32}
                  autoComplete="off"
                  placeholder="Lab_24GHz_AP"
                  disabled={wifiSending || isFlashing}
                  value={wifiSsid}
                  onChange={(e) => setWifiSsid(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-cyan-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="wf-wifi-pass" className="block text-[11px] font-medium text-zinc-300">
                  Password (blank for Open AP, or 8–63 bytes)
                </label>
                <div className="relative">
                  <input
                    id="wf-wifi-pass"
                    type={showPass ? 'text' : 'password'}
                    maxLength={63}
                    autoComplete="new-password"
                    placeholder="WPA2/WPA3 passphrase"
                    disabled={wifiSending || isFlashing}
                    value={wifiPass}
                    onChange={(e) => setWifiPass(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-zinc-950 pl-3 pr-9 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    aria-label={showPass ? 'Hide Wi-Fi password' : 'Show Wi-Fi password'}
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  >
                    {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            {(wifiSsid.length > 0 || wifiPass.length > 0) && !wifiValidation.valid && (
              <p className="text-[11px] text-rose-400">{wifiValidation.error}</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={!isUsbConnected || !wifiValidation.valid || wifiSending || isFlashing}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 disabled:cursor-not-allowed px-3.5 py-2 text-xs font-semibold transition-colors"
                >
                  {wifiSending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
                  Save Wi-Fi to NVS
                </button>

                <button
                  type="button"
                  disabled={!isUsbConnected || wifiSending || isFlashing}
                  onClick={() => void handleClearWifiNvs()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 border border-white/10 text-zinc-300 hover:text-rose-300 hover:border-rose-500/30 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-2 text-xs font-medium transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear NVS Wi-Fi
                </button>
              </div>

              {!isUsbConnected && flasherSession && (
                <button
                  type="button"
                  disabled={isFlashing}
                  onClick={() => void handleManualReconnect()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-zinc-950 text-cyan-300 hover:bg-cyan-500/10 px-3 py-1.5 text-xs font-medium"
                >
                  <PlugZap className="w-3.5 h-3.5" />
                  Connect USB Port
                </button>
              )}
            </div>

            {wifiStatusMsg && (
              <p
                className={`text-xs ${
                  wifiStatusMsg.kind === 'ok' ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {wifiStatusMsg.text}
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
};

export default WebFlasherPanel;
