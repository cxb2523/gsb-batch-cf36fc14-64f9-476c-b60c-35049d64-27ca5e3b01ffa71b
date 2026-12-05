import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bluetooth,
  Download,
  Gauge,
  Info,
  Play,
  Radio,
  ShieldCheck,
  Square,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  BLE_DEFAULT_MAX_PAYLOAD,
  RF_BENCH_DEFAULT_TCP_PORT,
  RF_BENCH_DEFAULT_UDP_PORT,
  type BleBenchMode,
  type RfBenchProto,
  buildRfBenchStopCommand,
  buildRfBenchWifiCommand,
  clampChunkToNegotiatedMtu,
  computeRssiThroughputCorrelation,
  exportBleBenchToCsv,
  exportWifiBenchToCsv,
  formatPearsonBadge,
  sanitizeRfBenchHost,
} from '../../lib/rfBench';
import type { CodegenPlatform } from '../../lib/codegen';
import { useRfBenchStore } from '../../store/rfBenchStore';
import { useWebBluetooth } from '../../hooks/useWebBluetooth';
import { RfBenchCanvas } from './RfBenchCanvas';
import { cn } from '../../lib/utils';

interface RfBenchPanelProps {
  isConnected: boolean;
  onSend: (data: string) => void;
  onOpenCodeGen: (platform?: CodegenPlatform) => void;
}

type BenchSubTab = 'wifi' | 'ble';
type WifiChartMode = 'timeseries' | 'scatter';

const BLE_CHUNK_PRESETS = [20, 64, 128, 180, 240] as const;

function downloadCsv(filename: string, content: string): void {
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

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} kB`;
  return `${bytes} B`;
}

export const RfBenchPanel: React.FC<RfBenchPanelProps> = ({
  isConnected,
  onSend,
  onOpenCodeGen,
}) => {
  const wifi = useRfBenchStore((s) => s.wifi);
  const ble = useRfBenchStore((s) => s.ble);
  const bridgeInfo = useRfBenchStore((s) => s.bridgeInfo);
  const clearWifiRun = useRfBenchStore((s) => s.clearWifiRun);
  const clearWifiAll = useRfBenchStore((s) => s.clearWifiAll);
  const clearBleBench = useRfBenchStore((s) => s.clearBleBench);

  const webBt = useWebBluetooth();

  const [subTab, setSubTab] = useState<BenchSubTab>('wifi');
  const [wifiChartMode, setWifiChartMode] = useState<WifiChartMode>('timeseries');
  const [showFirewallHint, setShowFirewallHint] = useState(false);

  // Wi-Fi iperf-mini form state
  const [wifiProto, setWifiProto] = useState<RfBenchProto>('tcp_tx');
  const [wifiHost, setWifiHost] = useState<string>('127.0.0.1');
  const [wifiPort, setWifiPort] = useState<number>(RF_BENCH_DEFAULT_TCP_PORT);
  const [wifiDurationSec, setWifiDurationSec] = useState<number>(10);
  const [wifiChunkBytes, setWifiChunkBytes] = useState<number>(1460);
  const [wifiPps, setWifiPps] = useState<number>(50);
  const [wifiCoex, setWifiCoex] = useState<boolean>(false);

  // BLE GATT form state
  const [bleMode, setBleMode] = useState<BleBenchMode>('echo');
  const [bleChunkBytes, setBleChunkBytes] = useState<number>(BLE_DEFAULT_MAX_PAYLOAD);
  const [bleDurationSec, setBleDurationSec] = useState<number>(10);
  const [bleEchoCount, setBleEchoCount] = useState<number>(40);
  const [blePaceMs, setBlePaceMs] = useState<number>(15);

  // Auto-prefill Bridge LAN host & port when Bridge advertises --rf-bench
  useEffect(() => {
    if (!bridgeInfo?.enabled) return;
    if (bridgeInfo.lanHosts.length > 0 && (wifiHost === '127.0.0.1' || wifiHost === '')) {
      setWifiHost(bridgeInfo.lanHosts[0]);
    }
    setWifiPort(wifiProto === 'udp_echo' ? bridgeInfo.udpPort : bridgeInfo.tcpPort);
  }, [bridgeInfo, wifiProto]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clamp selected BLE chunk whenever negotiated ATT MTU changes
  const effectiveBleChunk = clampChunkToNegotiatedMtu(
    bleChunkBytes,
    ble.maxPayload,
    bleMode === 'tx_burst' ? 8 : 12,
  );
  useEffect(() => {
    if (bleChunkBytes > ble.maxPayload) {
      setBleChunkBytes(ble.maxPayload);
    }
  }, [ble.maxPayload, bleChunkBytes]);

  const validWifiHost = sanitizeRfBenchHost(wifiHost);
  const wifiRunning = wifi.state === 'connecting' || wifi.state === 'running';

  const handleSelectWifiProto = (proto: RfBenchProto) => {
    setWifiProto(proto);
    if (proto === 'udp_echo') {
      setWifiPort(bridgeInfo?.enabled ? bridgeInfo.udpPort : RF_BENCH_DEFAULT_UDP_PORT);
      setWifiChunkBytes((prev) => Math.min(1472, prev > 1472 ? 256 : prev));
    } else {
      setWifiPort(bridgeInfo?.enabled ? bridgeInfo.tcpPort : RF_BENCH_DEFAULT_TCP_PORT);
      setWifiChunkBytes((prev) => (prev < 256 ? 1460 : prev));
    }
  };

  const handleStartWifiBench = () => {
    if (!isConnected || !validWifiHost) return;
    const cmd = buildRfBenchWifiCommand({
      proto: wifiProto,
      host: validWifiHost,
      port: wifiPort,
      durationMs: wifiDurationSec * 1000,
      chunkBytes: wifiChunkBytes,
      pps: wifiPps,
      coex: wifiCoex,
    });
    if (cmd) {
      onSend(`${cmd}\n`);
    }
  };

  const handleStopWifiBench = () => {
    if (!isConnected) return;
    onSend(`${buildRfBenchStopCommand()}\n`);
  };

  const handleStartBleBench = () => {
    if (ble.connectionState !== 'connected' || ble.running) return;
    if (bleMode === 'echo') {
      void webBt.runEcho({
        count: bleEchoCount,
        payloadBytes: effectiveBleChunk,
        intervalMs: Math.max(20, blePaceMs),
      });
    } else if (bleMode === 'tx_burst') {
      void webBt.runTxBurst({
        durationMs: bleDurationSec * 1000,
        payloadBytes: effectiveBleChunk,
        paceMs: blePaceMs,
      });
    } else {
      void webBt.runRxStream({
        durationMs: bleDurationSec * 1000,
        payloadBytes: effectiveBleChunk,
        paceMs: blePaceMs,
      });
    }
  };

  // Wi-Fi derived metrics
  const wifiSeries = useMemo(
    () =>
      wifi.samples.map((s) => ({
        seq: s.seq,
        primary: s.mbps,
        secondary: wifi.proto === 'udp_echo' && s.rttMs !== null ? s.rttMs : s.rssi,
      })),
    [wifi.samples, wifi.proto],
  );

  const wifiLast = wifi.samples.length > 0 ? wifi.samples[wifi.samples.length - 1] : null;
  const wifiAvgMbps = useMemo(() => {
    if (wifi.summary) return wifi.summary.avgMbps;
    if (wifi.samples.length === 0) return null;
    return wifi.samples.reduce((acc, s) => acc + s.mbps, 0) / wifi.samples.length;
  }, [wifi.summary, wifi.samples]);

  const wifiPeakMbps = useMemo(() => {
    if (wifi.summary) return wifi.summary.peakMbps;
    if (wifi.samples.length === 0) return null;
    return Math.max(...wifi.samples.map((s) => s.mbps));
  }, [wifi.summary, wifi.samples]);

  const wifiTotalBytes = useMemo(() => {
    if (wifi.summary) return wifi.summary.totalBytes;
    return wifi.samples.reduce((acc, s) => acc + s.bytes, 0);
  }, [wifi.summary, wifi.samples]);

  const scatterCorr = useMemo(
    () =>
      computeRssiThroughputCorrelation(
        wifi.scatterHistory.map((p) => ({ rssi: p.rssi, mbps: p.mbps })),
      ),
    [wifi.scatterHistory],
  );
  const pearsonBadge = formatPearsonBadge(scatterCorr);

  // BLE derived metrics
  const bleSeries = useMemo(
    () =>
      ble.samples.map((s) => ({
        seq: s.seq,
        primary: s.kbps,
        secondary: s.rttMs,
      })),
    [ble.samples],
  );
  const bleLast = ble.samples.length > 0 ? ble.samples[ble.samples.length - 1] : null;
  const bleAvgKbps = useMemo(() => {
    if (ble.summary) return ble.summary.avgKbps;
    if (ble.samples.length === 0) return null;
    return ble.samples.reduce((acc, s) => acc + s.kbps, 0) / ble.samples.length;
  }, [ble.summary, ble.samples]);

  const blePeakKbps = useMemo(() => {
    if (ble.summary) return ble.summary.peakKbps;
    if (ble.samples.length === 0) return null;
    return Math.max(...ble.samples.map((s) => s.kbps));
  }, [ble.summary, ble.samples]);

  return (
    <div className="space-y-4">
      {/* Sub-mode switcher: Wi-Fi LAN iperf-mini vs BLE GATT Web Bluetooth */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center rounded-xl bg-zinc-900 border border-white/10 p-1">
          <button
            type="button"
            onClick={() => setSubTab('wifi')}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              subTab === 'wifi'
                ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
            )}
          >
            <Wifi className="w-3.5 h-3.5" />
            Wi-Fi iperf-mini (LAN)
          </button>
          <button
            type="button"
            onClick={() => setSubTab('ble')}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              subTab === 'ble'
                ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
            )}
          >
            <Bluetooth className="w-3.5 h-3.5" />
            BLE GATT (Web Bluetooth)
            {ble.connectionState === 'connected' && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={() => onOpenCodeGen('esp32_rf')}
          className="text-xs text-cyan-300 hover:text-cyan-200 underline underline-offset-4"
        >
          Get Unified ESP32-S3 RF Lab Firmware
        </button>
      </div>

      {subTab === 'wifi' ? (
        <div className="space-y-4">
          {/* Bridge RF Bench Status & Firewall Hint */}
          <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <ShieldCheck
                  className={cn(
                    'w-4 h-4 shrink-0',
                    bridgeInfo?.enabled ? 'text-emerald-400' : 'text-zinc-500',
                  )}
                />
                {bridgeInfo?.enabled ? (
                  <span className="text-zinc-200">
                    Bridge <span className="font-mono text-emerald-300">--rf-bench</span> active ·
                    TCP <span className="font-mono text-cyan-300">:{bridgeInfo.tcpPort}</span> / UDP{' '}
                    <span className="font-mono text-cyan-300">:{bridgeInfo.udpPort}</span>{' '}
                    <span className="text-zinc-500">(RFC 1918 LAN + loopback only · 64 MB cap)</span>
                  </span>
                ) : (
                  <span className="text-zinc-400">
                    LAN iperf-mini server is opt-in (off by default). Start Bridge with{' '}
                    <code className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 text-cyan-300 font-mono text-[11px]">
                      npm run bridge -- --rf-bench --rf-bench-host 0.0.0.0 --no-mcp
                    </code>
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowFirewallHint((v) => !v)}
                className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
              >
                <Info className="w-3.5 h-3.5" />
                {showFirewallHint ? 'Hide LAN & Firewall Guide' : 'LAN & Firewall Guide'}
              </button>
            </div>

            {bridgeInfo?.enabled && bridgeInfo.lanHosts.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-zinc-500">Detected LAN targets:</span>
                {bridgeInfo.lanHosts.map((ip) => (
                  <button
                    key={ip}
                    type="button"
                    onClick={() => setWifiHost(ip)}
                    className={cn(
                      'px-2 py-0.5 rounded-md font-mono border transition-colors',
                      wifiHost === ip
                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                        : 'bg-zinc-900 text-zinc-300 border-white/10 hover:border-cyan-500/30',
                    )}
                  >
                    {ip}
                  </button>
                ))}
              </div>
            )}

            {showFirewallHint && (
              <div className="rounded-lg bg-zinc-900/80 border border-white/10 p-3 text-[11px] text-zinc-400 space-y-1.5 leading-relaxed">
                <p>
                  <strong className="text-zinc-200">Windows host:</strong> Binding{' '}
                  <code className="font-mono text-cyan-300">--rf-bench-host 0.0.0.0</code> triggers a
                  Windows Defender Firewall prompt — allow <strong className="text-zinc-200">Private networks</strong>{' '}
                  for <code className="font-mono">node.exe</code> (inbound TCP 8766 / UDP 8767).
                </p>
                <p>
                  <strong className="text-zinc-200">Linux Homelab:</strong> Enable{' '}
                  <code className="font-mono text-cyan-300">OPENSERIAL_RF_BENCH=1</code> in{' '}
                  <code className="font-mono">/etc/openserial-studio/bridge.env</code> and allow ONLY your
                  local LAN subnet in <code className="font-mono">ufw</code>/<code className="font-mono">nftables</code>{' '}
                  (Tailscale CGNAT <code className="font-mono">100.64.0.0/10</code> is intentionally rejected).
                </p>
                <p>
                  <strong className="text-zinc-200">Privacy note:</strong> Without{' '}
                  <code className="font-mono">OPENSERIAL_BRIDGE_TOKEN</code>, detected LAN IPs are visible to
                  allowed local/origin browser tabs; with a token configured, unauthenticated{' '}
                  <code className="font-mono">/api/health</code> returns only{' '}
                  <code className="font-mono">{'{"ok":true}'}</code>.
                </p>
              </div>
            )}
          </div>

          {/* Wi-Fi Benchmark Controls */}
          <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              {/* Protocol */}
              <div className="md:col-span-3 space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">Protocol</label>
                <div className="grid grid-cols-3 rounded-lg bg-zinc-900 border border-white/10 p-0.5">
                  {(
                    [
                      { id: 'tcp_tx', label: 'TCP TX' },
                      { id: 'tcp_rx', label: 'TCP RX' },
                      { id: 'udp_echo', label: 'UDP' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      disabled={wifiRunning}
                      onClick={() => handleSelectWifiProto(p.id)}
                      className={cn(
                        'py-1 rounded-md text-[11px] font-medium transition-colors disabled:opacity-50',
                        wifiProto === p.id
                          ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                          : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
                      )}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Target Host */}
              <div className="md:col-span-3 space-y-1">
                <label
                  htmlFor="rf-bench-host"
                  title="Target LAN IPv4 / IPv6 / Hostname"
                  className="text-[11px] font-medium text-zinc-400"
                >
                  Target Host (LAN)
                </label>
                <input
                  id="rf-bench-host"
                  type="text"
                  disabled={wifiRunning}
                  value={wifiHost}
                  onChange={(e) => setWifiHost(e.target.value)}
                  placeholder="192.168.1.50"
                  className={cn(
                    'w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border text-xs font-mono text-zinc-100 focus:outline-none',
                    validWifiHost
                      ? 'border-white/10 focus:border-cyan-500/50'
                      : 'border-rose-500/60 focus:border-rose-400',
                  )}
                />
              </div>

              {/* Port */}
              <div className="md:col-span-2 space-y-1">
                <label htmlFor="rf-bench-port" className="text-[11px] font-medium text-zinc-400">
                  Port
                </label>
                <input
                  id="rf-bench-port"
                  type="number"
                  disabled={wifiRunning}
                  min={1}
                  max={65535}
                  value={wifiPort}
                  onChange={(e) => setWifiPort(Number(e.target.value) || RF_BENCH_DEFAULT_TCP_PORT)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500/50"
                />
              </div>

              {/* Duration */}
              <div className="md:col-span-2 space-y-1">
                <label htmlFor="rf-bench-dur" className="text-[11px] font-medium text-zinc-400">
                  Duration
                </label>
                <select
                  id="rf-bench-dur"
                  disabled={wifiRunning}
                  value={wifiDurationSec}
                  onChange={(e) => setWifiDurationSec(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500/50"
                >
                  <option value={5}>5 s</option>
                  <option value={10}>10 s</option>
                  <option value={20}>20 s</option>
                  <option value={30}>30 s</option>
                </select>
              </div>

              {/* Chunk / PPS */}
              <div className="md:col-span-2 space-y-1">
                <label htmlFor="rf-bench-chunk" className="text-[11px] font-medium text-zinc-400">
                  {wifiProto === 'udp_echo' ? 'UDP Size / PPS' : 'Chunk Bytes'}
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="rf-bench-chunk"
                    type="number"
                    disabled={wifiRunning}
                    min={wifiProto === 'udp_echo' ? 12 : 256}
                    max={wifiProto === 'udp_echo' ? 1472 : 16384}
                    value={wifiChunkBytes}
                    onChange={(e) => setWifiChunkBytes(Number(e.target.value) || 1460)}
                    className="w-full px-2 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500/50"
                  />
                  {wifiProto === 'udp_echo' && (
                    <input
                      aria-label="UDP packets per second"
                      type="number"
                      disabled={wifiRunning}
                      min={1}
                      max={4000}
                      value={wifiPps}
                      onChange={(e) => setWifiPps(Number(e.target.value) || 50)}
                      className="w-16 px-2 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500/50"
                      title="Packets per second"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={wifiRunning}
                  onClick={() => setWifiCoex((v) => !v)}
                  className={cn(
                    'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-50',
                    wifiCoex
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                      : 'bg-zinc-900 text-zinc-300 border-white/10 hover:bg-zinc-800',
                  )}
                  title="Run concurrent BLE scanning during Wi-Fi benchmark to measure 2.4 GHz coexistence impact"
                >
                  <Radio className="w-3.5 h-3.5" />
                  BLE Coex Stress: {wifiCoex ? 'ON' : 'OFF'}
                </button>

                <span className="text-[11px] font-mono text-zinc-500">
                  State:{' '}
                  <span
                    className={cn(
                      wifi.state === 'running'
                        ? 'text-cyan-300'
                        : wifi.state === 'done'
                          ? 'text-emerald-300'
                          : wifi.state === 'error'
                            ? 'text-rose-400'
                            : 'text-zinc-400',
                    )}
                  >
                    {wifi.state.toUpperCase()}
                  </span>
                  {wifi.wifiIp ? ` · STA ${wifi.wifiIp}` : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {wifiRunning ? (
                  <button
                    type="button"
                    onClick={handleStopWifiBench}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/15 text-rose-300 border border-rose-500/40 hover:bg-rose-500/25 transition-colors"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop Bench
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!isConnected || !validWifiHost}
                    onClick={handleStartWifiBench}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Start Wi-Fi Bench
                  </button>
                )}

                <button
                  type="button"
                  disabled={wifi.samples.length === 0}
                  onClick={() =>
                    downloadCsv(
                      `openserial_wifi_bench_${Date.now()}.csv`,
                      exportWifiBenchToCsv(wifi.samples, { host: wifi.host || wifiHost }),
                    )
                  }
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-300 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>

                <button
                  type="button"
                  disabled={wifi.samples.length === 0 && wifi.scatterHistory.length === 0}
                  onClick={clearWifiAll}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-300 bg-zinc-900 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
                  title="Clear Wi-Fi benchmark run & scatter history"
                  aria-label="Clear Wi-Fi benchmark data"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {wifi.err && (
              <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{wifi.err}</span>
              </div>
            )}
          </div>

          {/* Wi-Fi KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>Throughput</span>
                <Gauge className="w-3.5 h-3.5 text-cyan-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-cyan-300">
                {wifiAvgMbps !== null ? `${wifiAvgMbps.toFixed(2)} Mbps` : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500 tabular-nums">
                Peak {wifiPeakMbps !== null ? `${wifiPeakMbps.toFixed(2)}` : '—'} ·{' '}
                {formatBytes(wifiTotalBytes)}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>Link Signal</span>
                <Wifi className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                {wifi.lastRssi !== null ? `${wifi.lastRssi} dBm` : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500 truncate">
                {wifi.wifiIp || (isConnected ? 'Awaiting STA' : 'Serial disconnected')}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>RTT / Jitter</span>
                <Activity className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                {wifi.summary?.rttAvgMs
                  ? `${wifi.summary.rttAvgMs.toFixed(2)} ms`
                  : wifiLast?.rttMs !== null && wifiLast?.rttMs !== undefined
                    ? `${wifiLast.rttMs.toFixed(2)} ms`
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500 tabular-nums">
                P95{' '}
                {wifi.summary?.rttP95Ms
                  ? `${wifi.summary.rttP95Ms.toFixed(2)} ms`
                  : wifiLast?.rttP95Ms !== null && wifiLast?.rttP95Ms !== undefined
                    ? `${wifiLast.rttP95Ms.toFixed(2)} ms`
                    : '—'}{' '}
                · J{' '}
                {wifi.summary?.jitterMs
                  ? `${wifi.summary.jitterMs.toFixed(2)} ms`
                  : wifiLast?.jitterMs !== null && wifiLast?.jitterMs !== undefined
                    ? `${wifiLast.jitterMs.toFixed(2)} ms`
                    : '—'}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>Loss &amp; Mode</span>
                <Radio className="w-3.5 h-3.5 text-rose-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                {wifi.summary
                  ? `${wifi.summary.lossPct.toFixed(2)}%`
                  : wifiLast
                    ? `${wifiLast.lossPct.toFixed(2)}%`
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500">
                {wifi.coex ? 'BLE Coex Stress' : 'Wi-Fi Only'} · {wifi.samples.length} pts
              </div>
            </div>
          </div>

          {/* Chart Header + Canvas */}
          <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center rounded-lg bg-zinc-900 border border-white/10 p-0.5">
                <button
                  type="button"
                  onClick={() => setWifiChartMode('timeseries')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                    wifiChartMode === 'timeseries'
                      ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                      : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
                  )}
                >
                  Time-Series
                </button>
                <button
                  type="button"
                  onClick={() => setWifiChartMode('scatter')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                    wifiChartMode === 'scatter'
                      ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                      : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
                  )}
                >
                  RSSI vs Throughput ({wifi.scatterHistory.length})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'px-2 py-0.5 rounded-md text-[11px] font-mono border',
                    pearsonBadge.tone === 'ok'
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : 'bg-zinc-900 text-zinc-400 border-white/10',
                  )}
                >
                  {pearsonBadge.text}
                </span>
                {wifi.samples.length > 0 && (
                  <button
                    type="button"
                    onClick={clearWifiRun}
                    className="text-[11px] text-zinc-500 hover:text-zinc-300"
                  >
                    Reset Run
                  </button>
                )}
              </div>
            </div>

            <RfBenchCanvas
              mode={wifiChartMode}
              series={wifiSeries}
              primaryLabel="Throughput"
              primaryUnit="Mbps"
              secondaryLabel={wifi.proto === 'udp_echo' ? 'RTT' : 'RSSI'}
              secondaryUnit={wifi.proto === 'udp_echo' ? 'ms' : 'dBm'}
              secondaryIsRssi={wifi.proto !== 'udp_echo'}
              scatterPoints={wifi.scatterHistory}
              emptyMessage={
                isConnected
                  ? 'Click "Start Wi-Fi Bench" to run TCP TX / RX or UDP Echo benchmark'
                  : 'Connect ESP32-S3 (USB) or Bridge sim://wireless_rf to run Wi-Fi benchmark'
              }
            />
          </div>
        </div>
      ) : (
        /* BLE GATT Web Bluetooth Workbench */
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {ble.connectionState === 'connected' ? (
                  <button
                    type="button"
                    onClick={webBt.disconnect}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/15 text-rose-300 border border-rose-500/40 hover:bg-rose-500/25 transition-colors"
                  >
                    <Bluetooth className="w-3.5 h-3.5" />
                    Disconnect {ble.deviceName || 'NUS'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!webBt.isSupported || ble.connectionState === 'connecting'}
                    onClick={() => void webBt.connect()}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <Bluetooth className="w-3.5 h-3.5" />
                    {ble.connectionState === 'connecting'
                      ? 'Connecting NUS...'
                      : 'Connect ESP32-S3 (Web Bluetooth)'}
                  </button>
                )}

                <span
                  className={cn(
                    'px-2.5 py-1 rounded-lg text-[11px] font-mono border',
                    ble.mtuConfirmed
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : 'bg-zinc-900 text-zinc-400 border-white/10',
                  )}
                  title="Web Bluetooth JS cannot read ATT MTU directly; ESP32 reports negotiated MTU via OSBM frame."
                >
                  ATT MTU: {ble.mtu} B · Max Payload: {ble.maxPayload} B{' '}
                  {ble.mtuConfirmed ? '(OSBM verified)' : '(safe default)'}
                </span>
              </div>

              {!webBt.isSupported && (
                <span className="text-[11px] text-amber-300">
                  Requires Chrome / Edge over HTTPS or localhost
                </span>
              )}
            </div>

            {ble.err && (
              <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{ble.err}</span>
              </div>
            )}

            {/* BLE Mode & Clamped Chunk Selector */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end pt-1">
              <div className="md:col-span-4 space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">GATT Benchmark Mode</label>
                <div className="grid grid-cols-3 rounded-lg bg-zinc-900 border border-white/10 p-0.5">
                  {(
                    [
                      { id: 'echo', label: 'Echo RTT' },
                      { id: 'tx_burst', label: 'TX Burst' },
                      { id: 'rx_stream', label: 'RX Stream' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={ble.running}
                      onClick={() => setBleMode(m.id)}
                      className={cn(
                        'py-1 rounded-md text-[11px] font-medium transition-colors disabled:opacity-50',
                        bleMode === m.id
                          ? 'bg-zinc-800 text-cyan-300 border border-white/10'
                          : 'text-zinc-400 hover:text-zinc-200 border border-transparent',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="md:col-span-4 space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">
                  Chunk Size (clamped ≤ {ble.maxPayload} B)
                </label>
                <div className="flex flex-wrap gap-1">
                  {BLE_CHUNK_PRESETS.map((sz) => {
                    const exceedsMtu = sz > ble.maxPayload;
                    const active = effectiveBleChunk === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        disabled={ble.running || exceedsMtu}
                        onClick={() => setBleChunkBytes(sz)}
                        title={
                          exceedsMtu
                            ? `Exceeds negotiated ATT MTU payload (${ble.maxPayload} B)`
                            : `Set GATT payload to ${sz} bytes`
                        }
                        className={cn(
                          'px-2 py-1 rounded-md text-[11px] font-mono border transition-colors disabled:opacity-35 disabled:cursor-not-allowed',
                          active
                            ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                            : 'bg-zinc-900 text-zinc-300 border-white/10 hover:border-cyan-500/30',
                        )}
                      >
                        {sz}B
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="md:col-span-2 space-y-1">
                <label htmlFor="ble-bench-dur" className="text-[11px] font-medium text-zinc-400">
                  {bleMode === 'echo' ? 'Echo Pings' : 'Duration'}
                </label>
                {bleMode === 'echo' ? (
                  <select
                    id="ble-bench-dur"
                    disabled={ble.running}
                    value={bleEchoCount}
                    onChange={(e) => setBleEchoCount(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100"
                  >
                    <option value={20}>20 pkts</option>
                    <option value={40}>40 pkts</option>
                    <option value={80}>80 pkts</option>
                    <option value={120}>120 pkts</option>
                  </select>
                ) : (
                  <select
                    id="ble-bench-dur"
                    disabled={ble.running}
                    value={bleDurationSec}
                    onChange={(e) => setBleDurationSec(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100"
                  >
                    <option value={5}>5 s</option>
                    <option value={10}>10 s</option>
                    <option value={20}>20 s</option>
                  </select>
                )}
              </div>

              <div className="md:col-span-2 space-y-1">
                <label htmlFor="ble-bench-pace" className="text-[11px] font-medium text-zinc-400">
                  Pace (ms)
                </label>
                <input
                  id="ble-bench-pace"
                  type="number"
                  disabled={ble.running}
                  min={0}
                  max={200}
                  value={blePaceMs}
                  onChange={(e) => setBlePaceMs(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 text-xs font-mono text-zinc-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/5">
              <span className="text-[11px] text-zinc-500">
                Zero USB cable required — connects directly to ESP32-S3 Nordic UART Service (NUS)
              </span>

              <div className="flex items-center gap-1.5">
                {ble.running ? (
                  <button
                    type="button"
                    onClick={() => void webBt.stopBench()}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/15 text-rose-300 border border-rose-500/40 hover:bg-rose-500/25 transition-colors"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop BLE Bench
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={ble.connectionState !== 'connected'}
                    onClick={handleStartBleBench}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Run BLE Bench
                  </button>
                )}

                <button
                  type="button"
                  disabled={ble.samples.length === 0}
                  onClick={() =>
                    downloadCsv(
                      `openserial_ble_gatt_bench_${Date.now()}.csv`,
                      exportBleBenchToCsv(ble.samples, { deviceName: ble.deviceName }),
                    )
                  }
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-300 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>

                <button
                  type="button"
                  disabled={ble.samples.length === 0 && !ble.summary}
                  onClick={clearBleBench}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-300 bg-zinc-900 border border-white/10 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
                  title="Clear BLE benchmark data"
                  aria-label="Clear BLE benchmark data"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* BLE KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>Throughput</span>
                <Gauge className="w-3.5 h-3.5 text-cyan-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-cyan-300">
                {bleAvgKbps !== null ? `${bleAvgKbps.toFixed(2)} kB/s` : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500 tabular-nums">
                Peak {blePeakKbps !== null ? `${blePeakKbps.toFixed(2)}` : '—'} ·{' '}
                {ble.summary ? formatBytes(ble.summary.totalBytes) : `${effectiveBleChunk} B/pkt`}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>Echo RTT</span>
                <Activity className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                {ble.summary?.rttAvgMs !== null && ble.summary?.rttAvgMs !== undefined
                  ? `${ble.summary.rttAvgMs.toFixed(1)} ms`
                  : bleLast?.rttMs !== null && bleLast?.rttMs !== undefined
                    ? `${bleLast.rttMs.toFixed(1)} ms`
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500 tabular-nums">
                Min{' '}
                {ble.summary?.rttMinMs !== null && ble.summary?.rttMinMs !== undefined
                  ? `${ble.summary.rttMinMs.toFixed(1)}`
                  : bleLast?.rttMinMs !== null && bleLast?.rttMinMs !== undefined
                    ? `${bleLast.rttMinMs.toFixed(1)}`
                    : '—'}{' '}
                · P95{' '}
                {ble.summary?.rttP95Ms !== null && ble.summary?.rttP95Ms !== undefined
                  ? `${ble.summary.rttP95Ms.toFixed(1)}`
                  : bleLast?.rttP95Ms !== null && bleLast?.rttP95Ms !== undefined
                    ? `${bleLast.rttP95Ms.toFixed(1)}`
                    : '—'}{' '}
                ms
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>RFC 3550 Jitter</span>
                <Activity className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                {ble.summary?.jitterMs !== null && ble.summary?.jitterMs !== undefined
                  ? `${ble.summary.jitterMs.toFixed(2)} ms`
                  : bleLast?.jitterMs !== null && bleLast?.jitterMs !== undefined
                    ? `${bleLast.jitterMs.toFixed(2)} ms`
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500">
                MTU {ble.mtu} B · {ble.mode.replace('_', ' ')}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                <span>Packet Loss</span>
                <Bluetooth className="w-3.5 h-3.5 text-cyan-400" />
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                {ble.summary
                  ? `${ble.summary.lossPct.toFixed(2)}%`
                  : bleLast
                    ? `${bleLast.lossPct.toFixed(2)}%`
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-zinc-500 tabular-nums">
                {ble.summary
                  ? `Rx ${ble.summary.rxPkts} · Lost ${ble.summary.lostPkts}`
                  : `${ble.samples.length} samples`}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0c0c0f] p-3.5">
            <RfBenchCanvas
              mode="timeseries"
              series={bleSeries}
              primaryLabel="BLE Throughput"
              primaryUnit="kB/s"
              secondaryLabel="Echo RTT"
              secondaryUnit="ms"
              secondaryIsRssi={false}
              emptyMessage={
                ble.connectionState === 'connected'
                  ? 'Select Echo RTT, TX Burst, or RX Stream and click "Run BLE Bench"'
                  : 'Connect an ESP32-S3 advertising Nordic UART Service ("OpenSerial-S3") via Web Bluetooth'
              }
            />
          </div>
        </div>
      )}
    </div>
  );
};
