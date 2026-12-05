import React, { useEffect, useMemo, useState } from 'react';
import {
  Bluetooth,
  Code2,
  Download,
  Info,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  analyzeWifiChannels,
  buildRfAutoCommand,
  buildRfModeCommand,
  buildRfScanBleCommand,
  buildRfScanWifiCommand,
  exportBleDevicesToCsv,
  exportWifiApsToCsv,
  type BleDeviceRecord,
  type WifiApRecord,
} from '../../lib/rf';
import type { CodegenPlatform } from '../../lib/codegen';
import { useRfStore, type RfViewMode } from '../../store/rfStore';
import { WifiSpectrumCanvas } from './WifiSpectrumCanvas';
import { RfBenchPanel } from './RfBenchPanel';
import { cn } from '../../lib/utils';

interface WirelessTabProps {
  isActive: boolean;
  isConnected: boolean;
  onSend: (data: string) => void;
  onOpenCodeGen: (platform?: CodegenPlatform) => void;
}

type WifiSortKey = 'rssi' | 'ch' | 'ssid' | 'lastSeenMs';
type BleSortKey = 'rssi' | 'name' | 'packetCount' | 'lastSeenMs';

function downloadCsvFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function formatAge(lastSeenMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
  if (sec < 1) return 'now';
  if (sec < 60) return `${sec}s ago`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function rssiPercent(rssi: number): number {
  return Math.max(0, Math.min(100, Math.round(((rssi + 100) / 70) * 100)));
}

function rssiColorClass(rssi: number): string {
  if (rssi >= -55) return 'bg-emerald-400';
  if (rssi >= -72) return 'bg-cyan-400';
  if (rssi >= -84) return 'bg-amber-400';
  return 'bg-rose-400';
}

const MiniSparkline: React.FC<{ samples: readonly number[] }> = ({ samples }) => {
  if (samples.length < 2) {
    return <span className="inline-block w-12 h-3.5 text-[10px] text-zinc-600 font-mono">—</span>;
  }
  const w = 48;
  const h = 14;
  const pts = samples
    .map((v, idx) => {
      const x = (idx / (samples.length - 1)) * w;
      const norm = Math.max(0, Math.min(1, (v + 100) / 70));
      const y = h - norm * (h - 2) - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="inline-block align-middle shrink-0">
      <polyline
        fill="none"
        stroke="#22d3ee"
        strokeWidth="1.25"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts}
      />
    </svg>
  );
};

export const WirelessTab: React.FC<WirelessTabProps> = ({
  isActive,
  isConnected,
  onSend,
  onOpenCodeGen,
}) => {
  const wifiApsMap = useRfStore((s) => s.wifiAps);
  const bleDevicesMap = useRfStore((s) => s.bleDevices);
  const autoScan = useRfStore((s) => s.autoScan);
  const scanning = useRfStore((s) => s.scanning);
  const isFrozen = useRfStore((s) => s.isFrozen);
  const viewMode = useRfStore((s) => s.viewMode);
  const channelPlan = useRfStore((s) => s.channelPlan);
  const selectedBssid = useRfStore((s) => s.selectedBssid);
  const selectedBleMac = useRfStore((s) => s.selectedBleMac);
  const droppedDeviceEvents = useRfStore((s) => s.droppedDeviceEvents);
  const toggleFrozen = useRfStore((s) => s.toggleFrozen);
  const setViewMode = useRfStore((s) => s.setViewMode);
  const setChannelPlan = useRfStore((s) => s.setChannelPlan);
  const setSelectedBssid = useRfStore((s) => s.setSelectedBssid);
  const setSelectedBleMac = useRfStore((s) => s.setSelectedBleMac);
  const clearRf = useRfStore((s) => s.clearRf);

  const [search, setSearch] = useState('');
  const [wifiSort, setWifiSort] = useState<{ key: WifiSortKey; dir: 'asc' | 'desc' }>({
    key: 'rssi',
    dir: 'desc',
  });
  const [bleSort, setBleSort] = useState<{ key: BleSortKey; dir: 'asc' | 'desc' }>({
    key: 'rssi',
    dir: 'desc',
  });
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Periodic host-time staleness pruning & age ticker while tab is visible
  useEffect(() => {
    if (!isActive) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      useRfStore.getState().pruneStale(t);
    }, 2000);
    return () => window.clearInterval(id);
  }, [isActive]);

  const wifiAps = useMemo(() => Object.values(wifiApsMap), [wifiApsMap]);
  const bleDevices = useMemo(() => Object.values(bleDevicesMap), [bleDevicesMap]);

  const analysis = useMemo(
    () => analyzeWifiChannels(wifiAps, channelPlan),
    [wifiAps, channelPlan],
  );

  const activeWifiCount = useMemo(
    () => wifiAps.filter((ap) => !ap.stale).length,
    [wifiAps],
  );
  const staleWifiCount = wifiAps.length - activeWifiCount;
  const activeBleCount = useMemo(
    () => bleDevices.filter((d) => !d.stale).length,
    [bleDevices],
  );
  const randomBleCount = useMemo(
    () => bleDevices.filter((d) => d.addrType === 'random').length,
    [bleDevices],
  );

  const query = search.trim().toLowerCase();

  const filteredWifi = useMemo(() => {
    const list = query
      ? wifiAps.filter(
          (ap) =>
            ap.ssid.toLowerCase().includes(query) ||
            ap.bssid.toLowerCase().includes(query) ||
            ap.auth.toLowerCase().includes(query) ||
            `ch ${ap.ch}`.includes(query),
        )
      : wifiAps;

    const dir = wifiSort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a: WifiApRecord, b: WifiApRecord) => {
      if (wifiSort.key === 'ssid') return a.ssid.localeCompare(b.ssid) * dir;
      return (a[wifiSort.key] - b[wifiSort.key]) * dir;
    });
  }, [wifiAps, query, wifiSort]);

  const filteredBle = useMemo(() => {
    const list = query
      ? bleDevices.filter(
          (d) =>
            d.name.toLowerCase().includes(query) ||
            d.mac.toLowerCase().includes(query) ||
            d.svc.some((s) => s.toLowerCase().includes(query)) ||
            d.mfg.toLowerCase().includes(query),
        )
      : bleDevices;

    const dir = bleSort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a: BleDeviceRecord, b: BleDeviceRecord) => {
      if (bleSort.key === 'name') return a.name.localeCompare(b.name) * dir;
      return (a[bleSort.key] - b[bleSort.key]) * dir;
    });
  }, [bleDevices, query, bleSort]);

  const sendJsonCmd = (payload: Record<string, unknown>) => {
    if (!isConnected) return;
    onSend(JSON.stringify(payload));
  };

  const handleViewMode = (mode: RfViewMode) => {
    setViewMode(mode);
    if (mode !== 'bench') {
      sendJsonCmd(buildRfModeCommand(mode));
    }
  };

  const handleToggleAuto = () => {
    sendJsonCmd(buildRfAutoCommand(!autoScan, 4000));
  };

  const handleExportWifiCsv = () => {
    if (wifiAps.length === 0) return;
    downloadCsvFile(`openserial_wifi_aps_${Date.now()}.csv`, exportWifiApsToCsv(filteredWifi));
  };

  const handleExportBleCsv = () => {
    if (bleDevices.length === 0) return;
    downloadCsvFile(`openserial_ble_nodes_${Date.now()}.csv`, exportBleDevicesToCsv(filteredBle));
  };

  const handlePrimaryExport = () => {
    if (viewMode === 'ble') {
      handleExportBleCsv();
    } else if (viewMode === 'wifi') {
      handleExportWifiCsv();
    } else {
      if (wifiAps.length > 0) handleExportWifiCsv();
      if (bleDevices.length > 0) handleExportBleCsv();
    }
  };

  const toggleWifiSort = (key: WifiSortKey) => {
    setWifiSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
        : { key, dir: key === 'ssid' || key === 'ch' ? 'asc' : 'desc' },
    );
  };

  const toggleBleSort = (key: BleSortKey) => {
    setBleSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
        : { key, dir: key === 'name' ? 'asc' : 'desc' },
    );
  };

  const hasAnyData = wifiAps.length > 0 || bleDevices.length > 0;
  const showWifi = viewMode === 'wifi' || viewMode === 'coex';
  const showBle = viewMode === 'ble' || viewMode === 'coex';

  return (
    <div className="h-full w-full flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      {/* Toolbar */}
      <div className="shrink-0 border-b border-white/10 bg-[#0c0c0f] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!isConnected}
            onClick={() => sendJsonCmd(buildRfScanWifiCommand())}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="Trigger immediate 2.4 GHz Wi-Fi scan"
          >
            <Wifi className={cn('w-3.5 h-3.5', scanning && 'motion-safe:animate-pulse')} />
            Scan Wi-Fi
          </button>

          <button
            type="button"
            disabled={!isConnected}
            onClick={() => sendJsonCmd(buildRfScanBleCommand(3000))}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-200 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="Trigger 3s BLE advertiser scan"
          >
            <Bluetooth className="w-3.5 h-3.5 text-cyan-400" />
            Scan BLE
          </button>

          {/* View Switcher */}
          <div className="flex items-center rounded-lg bg-zinc-900/90 border border-white/10 p-0.5 ml-1">
            {(
              [
                { id: 'wifi', label: 'Wi-Fi 2.4 GHz' },
                { id: 'ble', label: 'BLE' },
                { id: 'coex', label: 'Split Coex' },
                { id: 'bench', label: 'RF Bench' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleViewMode(opt.id)}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                  viewMode === opt.id
                    ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Channel Plan Toggle */}
          <button
            type="button"
            onClick={() => setChannelPlan(channelPlan === '1_6_11' ? '1_5_9_13' : '1_6_11')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-mono bg-zinc-900 text-zinc-300 border border-white/10 hover:border-cyan-500/40 transition-colors"
            title="Switch recommended non-overlapping channel plan (FCC 1/6/11 vs ETSI 1/5/9/13)"
          >
            Plan: {channelPlan === '1_6_11' ? '1/6/11' : '1/5/9/13'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter SSID, MAC, UUID..."
              aria-label="Filter RF scan results"
              className="w-40 sm:w-48 pl-8 pr-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500/50"
            />
          </div>

          <button
            type="button"
            disabled={!isConnected}
            onClick={handleToggleAuto}
            className={cn(
              'flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40',
              autoScan
                ? 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30'
                : 'bg-zinc-900 text-zinc-400 border-white/10 hover:text-zinc-200',
            )}
            title="Toggle periodic device auto-scan"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Auto
          </button>

          <button
            type="button"
            onClick={toggleFrozen}
            className={cn(
              'flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors',
              isFrozen
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-zinc-900 text-zinc-300 border-white/10 hover:bg-zinc-800',
            )}
            title="Freeze live RF updates without discarding captured rows"
          >
            {isFrozen ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {isFrozen ? 'Frozen' : 'Freeze'}
          </button>

          <button
            type="button"
            disabled={!hasAnyData}
            onClick={handlePrimaryExport}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-300 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
            title="Export sanitized CSV"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>

          <button
            type="button"
            disabled={!hasAnyData}
            onClick={clearRf}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-300 bg-zinc-900 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
            title="Clear RF tables"
            aria-label="Clear RF tables"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onOpenCodeGen('esp32_rf')}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/15 transition-colors"
            title="Open ESP32-S3 Wireless & RF firmware generator"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">ESP32-S3 Firmware</span>
            <span className="xl:hidden">Firmware</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {viewMode === 'bench' ? (
          <RfBenchPanel
            isConnected={isConnected}
            onSend={onSend}
            onOpenCodeGen={onOpenCodeGen}
          />
        ) : !hasAnyData ? (
          <div className="h-full min-h-[340px] flex items-center justify-center">
            <div className="max-w-lg w-full rounded-2xl border border-white/10 bg-zinc-900/50 p-6 text-center space-y-4">
              <div className="mx-auto w-11 h-11 rounded-xl bg-cyan-500/10 border border-cyan-500/25 flex items-center justify-center">
                <Radio className="w-5 h-5 text-cyan-400" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-zinc-100">
                  Wireless &amp; RF Lab — Awaiting RF Stream
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Connect an ESP32-S3 running the Wireless &amp; RF Bench sketch (115200 bps) or switch to{' '}
                  <span className="font-mono text-cyan-300">Bridge → sim://wireless_rf</span> to inspect 2.4 GHz
                  channel congestion and BLE advertisers in real time.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setViewMode('bench')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-zinc-900 text-zinc-100 border border-white/15 hover:bg-zinc-800 transition-colors"
                >
                  <Bluetooth className="w-4 h-4 text-cyan-400" />
                  Open RF Bench (BLE GATT / Wi-Fi)
                </button>
                <button
                  type="button"
                  onClick={() => onOpenCodeGen('esp32_rf')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 transition-colors"
                >
                  <Code2 className="w-4 h-4" />
                  Generate ESP32-S3 Wireless &amp; RF Firmware
                </button>
              </div>
              <div className="rounded-xl bg-zinc-950/90 border border-white/10 px-3 py-2 text-[11px] font-mono text-zinc-400 text-left overflow-x-auto">
                npm run bridge -- --sim wireless_rf --no-mcp
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* 4-Card KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-3">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  Wi-Fi 2.4 GHz APs
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xl font-bold font-mono text-zinc-100">{activeWifiCount}</span>
                  {staleWifiCount > 0 && (
                    <span className="text-[11px] font-mono text-zinc-500">
                      +{staleWifiCount} stale
                    </span>
                  )}
                </div>
              </div>

              <div
                className="rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-3"
                title="RSSI-sum estimate of co/adjacent-channel energy, not measured airtime utilization."
              >
                <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  <span>Best Channel</span>
                  <Info className="w-3.5 h-3.5 text-zinc-500" />
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xl font-bold font-mono text-cyan-400">
                    Ch {analysis.bestChannel}
                  </span>
                  <span className="text-xs font-mono text-zinc-400">
                    {analysis.bestScore}/100
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-3">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  Strongest AP
                </div>
                <div className="mt-1 flex items-baseline gap-2 min-w-0">
                  <span className="text-xl font-bold font-mono text-zinc-100 shrink-0">
                    {analysis.strongestAp ? `${analysis.strongestAp.rssi} dBm` : '—'}
                  </span>
                  {analysis.strongestAp && (
                    <span className="text-xs text-zinc-400 truncate">
                      {analysis.strongestAp.ssid || '‹hidden›'} · Ch {analysis.strongestAp.ch}
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-3">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  BLE Nodes
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xl font-bold font-mono text-zinc-100">{activeBleCount}</span>
                  <span className="text-[11px] font-mono text-zinc-500">
                    {randomBleCount} random
                    {droppedDeviceEvents > 0 ? ` · ${droppedDeviceEvents} dropped` : ''}
                  </span>
                </div>
              </div>
            </div>

            {/* 2.4 GHz Spectrum Canvas */}
            {showWifi && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wifi className="w-4 h-4 text-cyan-400" />
                    <h3 className="text-xs font-semibold text-zinc-200">
                      2.4 GHz Channel Spectrum (2400–2486 MHz · Ch 1–13)
                    </h3>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-500">
                    <span>Click peak or table row to highlight</span>
                    {selectedBssid && (
                      <button
                        type="button"
                        onClick={() => setSelectedBssid(null)}
                        className="text-cyan-400 hover:text-cyan-300 underline"
                      >
                        Clear selection
                      </button>
                    )}
                  </div>
                </div>
                <div className="h-[230px] w-full p-2">
                  <WifiSpectrumCanvas
                    aps={wifiAps}
                    analysis={analysis}
                    selectedBssid={selectedBssid}
                    onSelectBssid={setSelectedBssid}
                  />
                </div>
                {/* Compact Channel Score Strip */}
                <div className="px-3 py-2 border-t border-white/10 bg-zinc-950/70 grid grid-cols-7 sm:grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
                  {analysis.channels.map((c) => {
                    const isBest = c.channel === analysis.bestChannel;
                    const inPlan = analysis.planChannels.includes(c.channel);
                    return (
                      <div
                        key={c.channel}
                        title={`Ch ${c.channel} (${c.freqMhz} MHz): ${c.apCount} primary APs, ${c.overlappingApCount} overlapping, est. ${c.interferenceDbm.toFixed(1)} dBm, score ${c.score}/100`}
                        className={cn(
                          'rounded-md px-1 py-1 text-center font-mono border text-[10px]',
                          isBest
                            ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                            : inPlan
                              ? 'bg-zinc-900/90 border-white/10 text-zinc-300'
                              : 'bg-zinc-950/60 border-white/5 text-zinc-500',
                        )}
                      >
                        <div className="font-semibold">C{c.channel}</div>
                        <div className="text-[9px] opacity-80">{c.score}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Data Tables */}
            <div
              className={cn(
                'grid gap-4',
                showWifi && showBle ? 'grid-cols-1 2xl:grid-cols-2' : 'grid-cols-1',
              )}
            >
              {/* Wi-Fi AP Table */}
              {showWifi && (
                <div className="rounded-xl border border-white/10 bg-zinc-900/40 overflow-hidden flex flex-col">
                  <div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Wifi className="w-3.5 h-3.5 text-cyan-400" />
                      <h3 className="text-xs font-semibold text-zinc-200">
                        Wi-Fi Access Points ({filteredWifi.length})
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={handleExportWifiCsv}
                      disabled={filteredWifi.length === 0}
                      className="text-[11px] font-mono text-zinc-400 hover:text-cyan-300 disabled:opacity-40"
                    >
                      CSV ↓
                    </button>
                  </div>
                  <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-zinc-950/95 text-[11px] text-zinc-500 uppercase tracking-wider border-b border-white/10">
                        <tr>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleWifiSort('ssid')}>
                            SSID
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap">BSSID</th>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleWifiSort('ch')}>
                            Ch / BW
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleWifiSort('rssi')}>
                            RSSI
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap">Auth</th>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleWifiSort('lastSeenMs')}>
                            Seen
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono">
                        {filteredWifi.map((ap) => {
                          const selected = ap.bssid === selectedBssid;
                          const bwLabel =
                            ap.bw === 40 ? (ap.sec === 'above' ? 'HT40+' : 'HT40−') : 'HT20';
                          return (
                            <tr
                              key={ap.bssid}
                              onClick={() => setSelectedBssid(selected ? null : ap.bssid)}
                              className={cn(
                                'cursor-pointer transition-colors hover:bg-white/[0.04]',
                                selected && 'bg-cyan-500/10',
                                ap.stale && 'opacity-45',
                              )}
                            >
                              <td className="px-3 py-2 font-sans max-w-[160px] truncate">
                                {ap.ssid ? (
                                  <span className="text-zinc-100 font-medium">{ap.ssid}</span>
                                ) : (
                                  <span className="italic text-zinc-500">‹hidden›</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-[11px] text-zinc-400">{ap.bssid}</td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <span className="text-zinc-200">Ch {ap.ch}</span>
                                <span
                                  className={cn(
                                    'ml-1.5 px-1.5 py-0.5 rounded text-[10px] border',
                                    ap.bw === 40
                                      ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                      : 'bg-zinc-900 text-zinc-400 border-white/10',
                                  )}
                                >
                                  {bwLabel}
                                </span>
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  <span className="w-12 text-right text-zinc-200">{ap.rssi} dBm</span>
                                  <div className="w-10 h-1.5 rounded-full bg-zinc-800 overflow-hidden shrink-0">
                                    <div
                                      className={cn('h-full rounded-full', rssiColorClass(ap.rssi))}
                                      style={{ width: `${rssiPercent(ap.rssi)}%` }}
                                    />
                                  </div>
                                  <MiniSparkline samples={ap.rssiHistory} />
                                </div>
                              </td>
                              <td className="px-3 py-2 text-[11px] text-zinc-400">{ap.auth}</td>
                              <td className="px-3 py-2 text-[11px] text-zinc-500 whitespace-nowrap">
                                {ap.stale ? 'stale' : formatAge(ap.lastSeenMs, nowMs)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* BLE Advertisers Table */}
              {showBle && (
                <div className="rounded-xl border border-white/10 bg-zinc-900/40 overflow-hidden flex flex-col">
                  <div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bluetooth className="w-3.5 h-3.5 text-cyan-400" />
                      <h3 className="text-xs font-semibold text-zinc-200">
                        BLE Advertisers ({filteredBle.length})
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={handleExportBleCsv}
                      disabled={filteredBle.length === 0}
                      className="text-[11px] font-mono text-zinc-400 hover:text-cyan-300 disabled:opacity-40"
                    >
                      CSV ↓
                    </button>
                  </div>
                  <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-zinc-950/95 text-[11px] text-zinc-500 uppercase tracking-wider border-b border-white/10">
                        <tr>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleBleSort('name')}>
                            Name
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap">MAC</th>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleBleSort('rssi')}>
                            RSSI
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap">Tx Pwr</th>
                          <th className="px-3 py-2 whitespace-nowrap">Services</th>
                          <th className="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-zinc-200" onClick={() => toggleBleSort('packetCount')}>
                            Pkts / Seen
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono">
                        {filteredBle.map((dev) => {
                          const selected = dev.mac === selectedBleMac;
                          return (
                            <tr
                              key={dev.mac}
                              onClick={() => setSelectedBleMac(selected ? null : dev.mac)}
                              className={cn(
                                'cursor-pointer transition-colors hover:bg-white/[0.04]',
                                selected && 'bg-cyan-500/10',
                                dev.stale && 'opacity-45',
                              )}
                            >
                              <td className="px-3 py-2 font-sans max-w-[140px] truncate">
                                {dev.name ? (
                                  <span className="text-zinc-100 font-medium">{dev.name}</span>
                                ) : (
                                  <span className="italic text-zinc-500">‹unnamed›</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-[11px] text-zinc-400 whitespace-nowrap">
                                <span>{dev.mac}</span>
                                {dev.addrType === 'random' && (
                                  <span
                                    className="ml-1.5 px-1 py-0.2 rounded text-[9px] bg-zinc-800 text-zinc-400 border border-white/10"
                                    title="Random / possibly rotating private address (RPA)"
                                  >
                                    random
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  <span className="w-12 text-right text-zinc-200">{dev.rssi} dBm</span>
                                  <div className="w-8 h-1.5 rounded-full bg-zinc-800 overflow-hidden shrink-0">
                                    <div
                                      className={cn('h-full rounded-full', rssiColorClass(dev.rssi))}
                                      style={{ width: `${rssiPercent(dev.rssi)}%` }}
                                    />
                                  </div>
                                  <MiniSparkline samples={dev.rssiHistory} />
                                </div>
                              </td>
                              <td className="px-3 py-2 text-[11px] text-zinc-400 whitespace-nowrap">
                                {dev.txPwr === null ? '—' : `${dev.txPwr} dBm`}
                              </td>
                              <td className="px-3 py-2">
                                <div className="flex flex-wrap gap-1 max-w-[160px]">
                                  {dev.svc.length === 0 ? (
                                    <span className="text-zinc-600">—</span>
                                  ) : (
                                    dev.svc.slice(0, 3).map((u) => (
                                      <span
                                        key={u}
                                        title={u}
                                        className="px-1.5 py-0.2 rounded bg-zinc-900 border border-white/10 text-[10px] text-cyan-300"
                                      >
                                        {u.length > 8 ? `${u.slice(0, 8)}…` : u}
                                      </span>
                                    ))
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-[11px] text-zinc-500 whitespace-nowrap">
                                {dev.packetCount} · {dev.stale ? 'stale' : formatAge(dev.lastSeenMs, nowMs)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
