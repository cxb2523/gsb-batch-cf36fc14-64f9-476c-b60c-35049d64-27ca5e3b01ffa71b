import React, { useEffect, useState } from 'react';
import { useStudioStore } from '../../store/useStudioStore';
import { redactBridgeUrl, resolveEffectiveBridgeWsUrl } from '../../lib/bridgeUrl';
import { formatConsoleAsciiText } from '../../lib/parser';
import { cn } from '../../lib/utils';

export const StatusBar: React.FC = () => {
  const status = useStudioStore((s) => s.status);
  const sourceMode = useStudioStore((s) => s.sourceMode);
  const baudRate = useStudioStore((s) => s.baudRate);
  const bridgeWsUrl = useStudioStore((s) => s.bridgeWsUrl);
  const activeProtocol = useStudioStore((s) => s.activeProtocol);
  const bridgeStatus = useStudioStore((s) => s.bridgeStatus);
  const usbDeviceLabel = useStudioStore((s) => s.usbDeviceLabel);
  const lastRxLine = useStudioStore((s) => s.lastRxLine);
  const error = useStudioStore((s) => s.error);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const rateMeter = useStudioStore((s) => s.rateMeter);

  const [rates, setRates] = useState({ linesPerSec: 0, bytesPerSec: 0 });

  useEffect(() => {
    const interval = setInterval(() => {
      setRates(rateMeter.getRates());
    }, 500);
    return () => clearInterval(interval);
  }, [rateMeter]);

  const kbPerSec = (rates.bytesPerSec / 1024).toFixed(1);
  const effectiveBridgeUrl = redactBridgeUrl(
    resolveEffectiveBridgeWsUrl(bridgeWsUrl, typeof window !== 'undefined' ? window.location : null)
  );

  // Compute active port or source label
  let sourceLabel = 'No Port';
  let sourceTitle = 'No USB serial port connected';
  if (sourceMode === 'bridge') {
    if (status === 'connected' || status === 'released_for_flash') {
      sourceLabel = bridgeStatus?.activePort || effectiveBridgeUrl;
      sourceTitle = bridgeStatus?.activePort
        ? `${bridgeStatus.activePort} (${effectiveBridgeUrl})`
        : effectiveBridgeUrl;
    } else if (status === 'connecting') {
      sourceLabel = 'Bridge · Connecting';
      sourceTitle = `Connecting to ${effectiveBridgeUrl}`;
    } else {
      sourceLabel = 'Bridge · Offline';
      sourceTitle = `Bridge target: ${effectiveBridgeUrl}`;
    }
  } else if (status === 'connected') {
    sourceLabel = usbDeviceLabel || 'USB CDC';
    sourceTitle = sourceLabel;
  }

  return (
    <div
      className={cn(
        'h-7 border-t border-white/[0.08] bg-[#09090b] px-3 flex items-center justify-between text-[0.6875rem] font-mono text-zinc-400 select-none z-20 transition-colors shrink-0',
        error ? 'bg-red-950/40 text-red-300' : ''
      )}
    >
      {/* Left: Port, Baud, Protocol, Rates */}
      <div className="flex items-center gap-3 overflow-hidden">
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={cn(
              'w-2 h-2 rounded-full',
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
          <span
            className="text-zinc-200 font-medium truncate max-w-[10rem] sm:max-w-[15rem]"
            title={sourceTitle}
          >
            {sourceLabel}
          </span>
        </div>

        <span className="text-zinc-600">·</span>
        <span className="shrink-0">{baudRate} bps</span>

        <span className="text-zinc-600">·</span>
        <span className="shrink-0 text-zinc-300">
          {activeProtocol ? activeProtocol.toUpperCase() : 'RAW'}
        </span>

        <span className="text-zinc-600 hidden sm:inline">·</span>
        <span className="shrink-0 hidden sm:inline text-cyan-400">
          {rates.linesPerSec} lines/s
        </span>

        <span className="text-zinc-600 hidden sm:inline">·</span>
        <span className="shrink-0 hidden sm:inline text-zinc-300">
          {kbPerSec} kB/s
        </span>

        <span className="text-zinc-600 hidden md:inline">·</span>
        <span className="shrink-0 hidden md:inline text-zinc-500">0 dropped</span>
      </div>

      {/* Right: Last RX Line (Click to jump to Console) */}
      <div className="flex items-center gap-2 overflow-hidden pl-4">
        {lastRxLine ? (
          <button
            type="button"
            onClick={() => setActiveTab('console')}
            title="Click to view full log in Console"
            className="flex items-center gap-1.5 truncate max-w-[12.5rem] sm:max-w-[20rem] md:max-w-[30rem] text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900 px-1.5 py-0.5 rounded transition-colors text-left"
          >
            <span className="text-zinc-600 shrink-0">RX:</span>
            <span className="truncate">{formatConsoleAsciiText(lastRxLine)}</span>
          </button>
        ) : (
          <span className="text-zinc-600 italic">No incoming data</span>
        )}
      </div>
    </div>
  );
};
