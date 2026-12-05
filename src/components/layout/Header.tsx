import React from 'react';
import {
  Plug,
  Settings,
  Activity,
  Code2,
  Download,
  Play,
  Square,
  Radio,
  Unlock,
  Lock,
  RefreshCw,
  Zap,
} from 'lucide-react';
import type { ConnectionStatus, TransportMode } from '../../hooks/useWebSerial';
import { useStudioStore, type SourceMode } from '../../store/useStudioStore';
import { redactBridgeUrl, resolveEffectiveBridgeWsUrl } from '../../lib/bridgeUrl';
import { cn } from '../../lib/utils';

interface HeaderProps {
  status: ConnectionStatus;
  transportMode: TransportMode;
  onSelectTransportMode: (mode: TransportMode) => void;
  bridgeStatus?: any;
  onSelectBridgePort?: (port: string) => void;
  onReleaseBridgePort?: () => void;
  onRefreshBridgePorts?: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onOpenCodeGen: () => void;
  onOpenWebFlasher?: () => void;
  onOpenSettings: () => void;
  isRecording?: boolean;
  onStartRecording?: () => void;
  onStopRecording?: () => void;
  onExportCSV?: () => void;
  logCount?: number;
}

export const Header: React.FC<HeaderProps> = ({
  status,
  transportMode,
  onSelectTransportMode,
  bridgeStatus,
  onSelectBridgePort,
  onReleaseBridgePort,
  onRefreshBridgePorts,
  onConnect,
  onDisconnect,
  onOpenCodeGen,
  onOpenWebFlasher,
  onOpenSettings,
  isRecording,
  onStartRecording,
  onStopRecording,
  onExportCSV,
  logCount,
}) => {
  const sourceMode = useStudioStore((s) => s.sourceMode);
  const setSourceMode = useStudioStore((s) => s.setSourceMode);
  const bridgeWsUrl = useStudioStore((s) => s.bridgeWsUrl);

  const effectiveBridgeUrl = redactBridgeUrl(
    resolveEffectiveBridgeWsUrl(bridgeWsUrl, typeof window !== 'undefined' ? window.location : null)
  );
  const availablePorts: any[] = Array.isArray(bridgeStatus?.availablePorts)
    ? bridgeStatus.availablePorts
    : [];

  const handleSourceChange = (mode: SourceMode) => {
    setSourceMode(mode);
    onSelectTransportMode(mode === 'bridge' ? 'bridge' : 'usb');
  };

  return (
    <header className="h-14 border-b border-white/[0.08] bg-[#09090b] px-4 flex items-center justify-between gap-2 select-none z-30 shrink-0">
      {/* Brand & Logo */}
      <div className="flex items-center gap-2.5 shrink-0">
        <div className="w-8 h-8 rounded-lg bg-zinc-900 border border-white/10 flex items-center justify-center shrink-0">
          <Activity className="w-4 h-4 text-cyan-400" />
        </div>
        <div className="flex items-baseline gap-1.5 whitespace-nowrap">
          <span className="font-semibold text-sm text-zinc-100 tracking-tight">OpenSerial</span>
          <span className="text-xs text-zinc-500 font-mono">Studio</span>
        </div>
      </div>

      {/* Middle: Unified Source Selector [USB | Bridge] & Bridge Port Controls */}
      <div className="flex items-center gap-2 min-w-0 overflow-hidden">
        <div className="flex items-center bg-[#111113] border border-white/[0.08] rounded-lg p-0.5 text-xs shrink-0">
          <button
            type="button"
            onClick={() => handleSourceChange('usb')}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-colors whitespace-nowrap',
              sourceMode === 'usb'
                ? 'bg-zinc-800 text-zinc-100 font-medium'
                : 'text-zinc-400 hover:text-zinc-200'
            )}
            title="Direct Browser Web Serial — USB ports plugged into THIS computer (Chrome/Edge)"
          >
            <Plug className="w-3.5 h-3.5 text-cyan-400" />
            <span>USB</span>
          </button>

          <button
            type="button"
            onClick={() => handleSourceChange('bridge')}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-colors whitespace-nowrap',
              sourceMode === 'bridge'
                ? 'bg-zinc-800 text-zinc-100 font-medium'
                : 'text-zinc-400 hover:text-zinc-200'
            )}
            title={`WebSocket Bridge — USB ports plugged into the Bridge host (${effectiveBridgeUrl})`}
          >
            <Radio className="w-3.5 h-3.5 text-cyan-400" />
            <span>Bridge</span>
          </button>
        </div>

        {/* Bridge Port Dropdown & Flash Release */}
        {sourceMode === 'bridge' && (status === 'connected' || status === 'released_for_flash') && (
          <div className="flex items-center gap-1 bg-[#111113] border border-white/[0.08] rounded-lg p-0.5 min-w-0">
            <select
              value={bridgeStatus?.activePort || ''}
              onChange={(e) => {
                if (e.target.value) onSelectBridgePort?.(e.target.value);
              }}
              className="bg-transparent text-zinc-200 text-xs px-2 py-1 font-mono focus:outline-none min-w-0 max-w-[7rem] lg:max-w-[10.5rem] xl:max-w-[14rem] truncate"
            >
              {!bridgeStatus?.activePort && (
                <option value="" disabled className="bg-zinc-900 text-zinc-500">
                  {availablePorts.length > 0 ? 'Select bridge port...' : 'No bridge ports'}
                </option>
              )}
              {availablePorts.map((p: any) => (
                <option key={p.path} value={p.path} title={p.path} className="bg-zinc-900">
                  {p.label || p.path}
                </option>
              ))}
            </select>

            {onRefreshBridgePorts && (
              <button
                type="button"
                onClick={onRefreshBridgePorts}
                className="p-1 text-zinc-400 hover:text-cyan-400 rounded transition-colors shrink-0"
                title="Refresh serial ports on Bridge host"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (status === 'released_for_flash') {
                  const resumeTarget = bridgeStatus?.activePort || availablePorts[0]?.path;
                  if (resumeTarget) onSelectBridgePort?.(resumeTarget);
                } else {
                  onReleaseBridgePort?.();
                }
              }}
              disabled={!bridgeStatus?.activePort && status !== 'released_for_flash'}
              className={cn(
                'flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors disabled:opacity-40 whitespace-nowrap shrink-0',
                status === 'released_for_flash'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
              title={
                status === 'released_for_flash'
                  ? 'Resume Port'
                  : 'Release port lock for PlatformIO / esptool / STM32'
              }
            >
              {status === 'released_for_flash' ? (
                <>
                  <Lock className="w-3 h-3 text-amber-400" />
                  <span>Resume</span>
                </>
              ) : (
                <>
                  <Unlock className="w-3 h-3 text-zinc-400" />
                  <span className="hidden xl:inline">Flash Unlock</span>
                  <span className="xl:hidden">Unlock</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Right Controls: Status Pill, Connect/Disconnect, REC/CSV, CodeGen, Settings */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Connection Status Pill */}
        <div className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#111113] border border-white/[0.08] whitespace-nowrap">
          <span
            className={cn(
              'w-2 h-2 rounded-full transition-colors shrink-0',
              status === 'connected'
                ? 'bg-emerald-400'
                : status === 'connecting'
                ? 'bg-amber-400 animate-pulse'
                : status === 'released_for_flash'
                ? 'bg-amber-400'
                : status === 'error'
                ? 'bg-red-400'
                : 'bg-zinc-600'
            )}
          />
          <span className="text-[0.6875rem] font-mono uppercase tracking-wider text-zinc-400">
            {status === 'connected'
              ? transportMode === 'bridge'
                ? 'Bridge'
                : 'Connected'
              : status === 'connecting'
              ? 'Connecting'
              : status === 'released_for_flash'
              ? 'Flashing'
              : status === 'error'
              ? 'Error'
              : 'Idle'}
          </span>
        </div>

        {/* Connect / Disconnect Action */}
        {status !== 'connected' && status !== 'released_for_flash' ? (
          <button
            type="button"
            onClick={onConnect}
            disabled={status === 'connecting'}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-100 hover:bg-white text-zinc-950 rounded-lg font-semibold text-xs transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {sourceMode === 'bridge' ? (
              <Radio className="w-3.5 h-3.5" />
            ) : (
              <Plug className="w-3.5 h-3.5" />
            )}
            <span>{sourceMode === 'bridge' ? 'Connect Bridge' : 'Connect'}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onDisconnect}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 rounded-lg font-semibold text-xs transition-colors whitespace-nowrap"
          >
            <span>Disconnect</span>
          </button>
        )}

        {/* Recording Controls */}
        <div className="flex items-center bg-[#111113] border border-white/[0.08] rounded-lg p-0.5 whitespace-nowrap">
          {!isRecording ? (
            <button
              type="button"
              onClick={onStartRecording}
              title="Start recording telemetry"
              className="flex items-center gap-1 px-2 py-1 text-xs text-zinc-400 hover:text-emerald-400 transition-colors"
            >
              <Play className="w-3 h-3 text-emerald-400" />
              <span>REC</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onStopRecording}
              title="Stop recording"
              className="flex items-center gap-1 px-2 py-1 text-xs text-red-400 transition-colors animate-pulse"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>STOP ({logCount})</span>
            </button>
          )}

          <div className="w-px h-3.5 bg-white/10" />

          <button
            type="button"
            onClick={onExportCSV}
            disabled={!logCount}
            title="Export CSV"
            className="flex items-center gap-1 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-40 transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>CSV</span>
          </button>
        </div>

        <div className="w-px h-4 bg-white/10" />

        {/* ESP Web Flasher, Code Generator & Settings */}
        {onOpenWebFlasher && (
          <button
            type="button"
            onClick={onOpenWebFlasher}
            aria-label="Open ESP Web Flasher"
            className="h-8 px-2.5 rounded-lg border border-white/[0.08] bg-[#111113] hover:bg-zinc-900 hover:border-cyan-400/40 text-zinc-200 hover:text-cyan-300 text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0"
            title="ESP Web Flasher & NVS Wi-Fi Provisioning"
          >
            <Zap className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden md:inline">Flasher</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenCodeGen}
          aria-label="Open Auto Firmware Code Generator"
          className="p-1.5 text-zinc-400 hover:text-cyan-400 hover:bg-zinc-900 rounded-lg transition-colors"
          title="Auto Firmware Code Generator"
        >
          <Code2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open Settings"
          className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 rounded-lg transition-colors"
          title="Settings & Workspace Profile"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
