import React, { useState, useRef, useEffect } from 'react';
import { X, Settings2, Check, Download, Upload, Radio, RotateCcw, Type, RefreshCw, Zap } from 'lucide-react';
import { resolveDefaultBridgeWsUrl } from '../../lib/bridgeUrl';
import type { AutoOrManual } from '../../lib/workspace';
import type { UiFontScale } from '../../store/useStudioStore';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  isConnected?: boolean;
  canAutoScanBaud?: boolean;
  isScanningBaud?: boolean;
  onAutoScanBaud?: () => void;
  currentBaudRate: number;
  onSaveBaudRate: (baud: number) => void;
  onReconnectWithBaud?: (baud: number) => void;
  currentBufferSize?: number;
  currentBufferMode?: AutoOrManual;
  onSaveBufferConfig?: (size: number, mode: AutoOrManual) => void;
  currentUiFontScale?: UiFontScale;
  onChangeUiFontScale?: (scale: UiFontScale) => void;
  currentBridgeWsUrl?: string;
  currentBridgeToken?: string;
  onSaveBridgeConfig?: (wsUrl: string, token: string) => void;
  onExportProfile?: () => void;
  onImportProfile?: (rawJson: string) => boolean;
}

const STANDARD_BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

const FONT_SCALE_OPTIONS: { id: UiFontScale; label: string; hint: string }[] = [
  { id: 'compact', label: 'Compact', hint: '15px' },
  { id: 'default', label: 'Default', hint: '17px' },
  { id: 'large', label: 'Large', hint: '18px' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  isConnected = false,
  canAutoScanBaud = false,
  isScanningBaud = false,
  onAutoScanBaud,
  currentBaudRate,
  onSaveBaudRate,
  onReconnectWithBaud,
  currentBufferSize = 128,
  currentBufferMode = 'auto',
  onSaveBufferConfig,
  currentUiFontScale = 'default',
  onChangeUiFontScale,
  currentBridgeWsUrl = '',
  currentBridgeToken = '',
  onSaveBridgeConfig,
  onExportProfile,
  onImportProfile,
}) => {
  const isStandard = STANDARD_BAUD_RATES.includes(currentBaudRate);
  const autoBridgeUrl = resolveDefaultBridgeWsUrl(
    typeof window !== 'undefined' ? window.location : null
  );

  const [selectedBaud, setSelectedBaud] = useState<number>(currentBaudRate);
  const [selectedBufferSize, setSelectedBufferSize] = useState<number>(currentBufferSize);
  const [selectedBufferMode, setSelectedBufferMode] = useState<AutoOrManual>(currentBufferMode);
  const [isCustom, setIsCustom] = useState<boolean>(!isStandard);
  const [customBaud, setCustomBaud] = useState<string>(!isStandard ? currentBaudRate.toString() : '');
  const [bridgeUrlInput, setBridgeUrlInput] = useState<string>(currentBridgeWsUrl);
  const [bridgeTokenInput, setBridgeTokenInput] = useState<string>(currentBridgeToken);
  const [profileFeedback, setProfileFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const std = STANDARD_BAUD_RATES.includes(currentBaudRate);
    setSelectedBaud(currentBaudRate);
    setIsCustom(!std);
    setCustomBaud(!std ? currentBaudRate.toString() : '');
    setSelectedBufferSize(currentBufferSize);
    setSelectedBufferMode(currentBufferMode);
    setBridgeUrlInput(currentBridgeWsUrl);
    setBridgeTokenInput(currentBridgeToken);
    setProfileFeedback(null);
  }, [isOpen, currentBaudRate, currentBufferSize, currentBufferMode, currentBridgeWsUrl, currentBridgeToken]);

  if (!isOpen) return null;

  const resolvePendingBaud = (): number | null => {
    if (isCustom) {
      const parsed = parseInt(customBaud, 10);
      return !Number.isNaN(parsed) && parsed > 0 ? parsed : null;
    }
    return selectedBaud;
  };

  const pendingBaud = resolvePendingBaud();
  const baudChangedWhileConnected = isConnected && pendingBaud !== null && pendingBaud !== currentBaudRate;

  const commitSettings = (reconnect: boolean) => {
    const nextBaud = resolvePendingBaud();
    if (nextBaud !== null) {
      onSaveBaudRate(nextBaud);
    }
    if (onSaveBufferConfig) {
      onSaveBufferConfig(selectedBufferSize, selectedBufferMode);
    }
    if (onSaveBridgeConfig) {
      onSaveBridgeConfig(bridgeUrlInput, bridgeTokenInput);
    }
    onClose();
    if (reconnect && nextBaud !== null && onReconnectWithBaud) {
      onReconnectWithBaud(nextBaud);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onImportProfile) return;

    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      const ok = onImportProfile(content);
      if (ok) {
        setProfileFeedback({ type: 'ok', msg: `Imported profile from "${file.name}"` });
      } else {
        setProfileFeedback({ type: 'err', msg: 'Invalid workspace profile JSON file.' });
      }
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsText(file);
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="bg-zinc-950 border border-white/10 rounded-2xl w-full max-w-md max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/5 bg-zinc-900/50 shrink-0">
          <div className="flex items-center gap-2">
            <Settings2 className="w-5 h-5 text-cyan-400" />
            <h2 className="text-base font-bold text-zinc-100">Hardware & Workspace Settings</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="text-zinc-500 hover:text-zinc-100 transition-colors p-1"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6 overflow-y-auto">
          {/* UI Text Size */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5">
                <Type className="w-4 h-4 text-cyan-400" />
                <label className="text-sm font-semibold text-zinc-300">UI Text Size</label>
              </div>
              <span className="text-[0.6875rem] font-mono text-zinc-500">
                {FONT_SCALE_OPTIONS.find((o) => o.id === currentUiFontScale)?.hint ?? '17px'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {FONT_SCALE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeUiFontScale?.(opt.id)}
                  className={`py-2 px-3 rounded-lg text-xs font-medium transition-all border ${
                    currentUiFontScale === opt.id
                      ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-300'
                      : 'bg-zinc-900 border-white/5 text-zinc-400 hover:bg-zinc-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-[0.6875rem] text-zinc-500 mt-1.5">
              Saved locally for this browser. Changes apply immediately.
            </p>
          </div>

          {/* UART Baud Rate */}
          <div className="pt-4 border-t border-white/5">
            <div className="flex items-center justify-between gap-2 mb-3">
              <label className="text-sm font-semibold text-zinc-300 block">
                UART Baud Rate (bps)
              </label>
              {canAutoScanBaud && onAutoScanBaud ? (
                <button
                  type="button"
                  disabled={isScanningBaud}
                  onClick={() => {
                    onClose();
                    onAutoScanBaud();
                  }}
                  className="flex items-center gap-1 px-2 py-0.5 rounded text-[0.6875rem] font-mono font-semibold bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-60 text-cyan-300 border border-cyan-500/30 transition-colors"
                  title="Close settings and automatically scan standard baud rates on this USB port"
                >
                  <Zap className="w-3 h-3" />
                  <span>{isScanningBaud ? 'Scanning...' : 'Auto-Scan'}</span>
                </button>
              ) : (
                <span className="text-[0.6875rem] font-mono text-zinc-500">
                  Applies on reconnect
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {STANDARD_BAUD_RATES.map((baud) => (
                <button
                  key={baud}
                  type="button"
                  onClick={() => {
                    setIsCustom(false);
                    setSelectedBaud(baud);
                  }}
                  className={`py-2 px-3 rounded-lg text-xs font-mono font-medium transition-all border ${
                    !isCustom && selectedBaud === baud
                      ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-300'
                      : 'bg-zinc-900 border-white/5 text-zinc-400 hover:bg-zinc-800'
                  }`}
                >
                  {baud}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setIsCustom(true)}
                className={`py-2 px-3 rounded-lg text-xs font-medium transition-all border ${
                  isCustom
                    ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-300'
                    : 'bg-zinc-900 border-white/5 text-zinc-400 hover:bg-zinc-800'
                }`}
              >
                Custom
              </button>
            </div>

            {isCustom && (
              <div className="mt-3">
                <label className="text-xs text-zinc-500 mb-1 block">Custom Baud Rate (bps)</label>
                <input
                  type="number"
                  min="1"
                  value={customBaud}
                  onChange={(e) => setCustomBaud(e.target.value)}
                  placeholder="e.g. 74880 or 1000000"
                  className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2 text-sm text-zinc-100 focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 transition-all"
                />
              </div>
            )}
          </div>

          {/* Ring-Buffer / FFT Window Size */}
          <div className="pt-4 border-t border-white/5">
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-semibold text-zinc-300 block">
                Telemetry Buffer / FFT Size (N)
              </label>
              <span className="text-xs font-mono text-cyan-300 bg-cyan-500/10 px-2 py-0.5 rounded border border-cyan-500/25">
                {selectedBufferMode === 'auto' ? `Auto · N=${currentBufferSize}` : `N = ${selectedBufferSize}`}
              </span>
            </div>
            <div className="grid grid-cols-6 gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedBufferMode('auto')}
                className={`py-2 px-1 rounded-lg text-xs font-mono font-semibold transition-all border text-center ${
                  selectedBufferMode === 'auto'
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-300'
                    : 'bg-zinc-900 border-white/5 text-zinc-400 hover:bg-zinc-800'
                }`}
                title="Automatically pick N (64..1024) from live measured sample rate Fs with hysteresis"
              >
                Auto
              </button>
              {([64, 128, 256, 512, 1024] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => {
                    setSelectedBufferMode('manual');
                    setSelectedBufferSize(size);
                  }}
                  className={`py-2 px-1 rounded-lg text-xs font-mono font-medium transition-all border text-center ${
                    selectedBufferMode === 'manual' && selectedBufferSize === size
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-300'
                      : 'bg-zinc-900 border-white/5 text-zinc-400 hover:bg-zinc-800'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
            <p className="text-[0.6875rem] text-zinc-500 mt-2">
              Auto scales N from measured sample rate Fs (3s stability window). Larger N increases FFT resolution (Δf = Fs / N).
            </p>
          </div>

          {/* Bridge Endpoint Configuration */}
          <div className="pt-4 border-t border-white/5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Radio className="w-4 h-4 text-cyan-400" />
                <label className="text-sm font-semibold text-zinc-300">
                  Bridge Endpoint (WebSocket)
                </label>
              </div>
              <button
                type="button"
                onClick={() => setBridgeUrlInput('')}
                title="Reset to automatic origin resolution"
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[0.6875rem] font-mono text-cyan-400 hover:bg-cyan-500/10 border border-cyan-500/25 transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Auto
              </button>
            </div>

            <div>
              <label className="text-xs text-zinc-500 mb-1 block">
                WebSocket URL (leave empty for Auto)
              </label>
              <input
                type="text"
                value={bridgeUrlInput}
                onChange={(e) => setBridgeUrlInput(e.target.value)}
                placeholder={autoBridgeUrl}
                className="w-full bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-cyan-400 transition-colors"
              />
              <p className="text-[0.6875rem] text-zinc-500 mt-1 font-mono truncate">
                Auto: {autoBridgeUrl}
              </p>
            </div>

            <div>
              <label className="text-xs text-zinc-500 mb-1 block">
                Auth Token (optional — matches bridge <code className="text-zinc-400">--token</code>)
              </label>
              <input
                type="password"
                value={bridgeTokenInput}
                onChange={(e) => setBridgeTokenInput(e.target.value)}
                placeholder="Leave blank if bridge auth is disabled"
                autoComplete="off"
                className="w-full bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-cyan-400 transition-colors"
              />
              <p className="text-[0.6875rem] text-zinc-500 mt-1">
                Stored locally in this browser only; never included in exported profile JSON.
              </p>
            </div>
          </div>

          {/* Workspace Profile Export / Import */}
          <div className="pt-4 border-t border-white/5">
            <label className="text-sm font-semibold text-zinc-300 mb-1 block">
              Workspace Profile (.json)
            </label>
            <p className="text-xs text-zinc-500 mb-3">
              Controls, baud rate, and chart modes are automatically persisted to browser storage. Export or import JSON profiles to share hardware setups.
            </p>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onExportProfile}
                className="flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-cyan-400" />
                Export Profile
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 transition-colors"
              >
                <Upload className="w-3.5 h-3.5 text-emerald-400" />
                Import Profile
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            {profileFeedback && (
              <div
                className={`mt-2 text-xs font-mono px-3 py-1.5 rounded-lg border ${
                  profileFeedback.type === 'ok'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                    : 'bg-red-500/10 text-red-400 border-red-500/25'
                }`}
              >
                {profileFeedback.msg}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-white/5 bg-zinc-900/30 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[0.6875rem] font-mono text-zinc-600">
            v{__APP_VERSION__}
          </span>
          <div className="flex items-center gap-2">
            {baudChangedWhileConnected && onReconnectWithBaud && (
              <button
                type="button"
                onClick={() => commitSettings(true)}
                className="bg-zinc-800 hover:bg-zinc-700 text-cyan-300 border border-cyan-500/30 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Save & Reconnect
              </button>
            )}
            <button
              type="button"
              onClick={() => commitSettings(false)}
              className="bg-cyan-400 hover:bg-cyan-300 text-zinc-950 px-5 py-2 rounded-lg text-sm font-semibold transition-colors flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              Save Settings
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
