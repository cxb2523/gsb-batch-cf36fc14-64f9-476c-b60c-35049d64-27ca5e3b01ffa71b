import React from 'react';
import { AlertTriangle, CheckCircle2, Loader2, X, Zap } from 'lucide-react';
import { getSuggestedBaudCandidates, type BaudDirection } from '../../lib/autoSerial';
import type { AutoScanProgress } from '../../hooks/useWebSerial';

export interface BaudScanNotice {
  type: 'matched' | 'not_found';
  message: string;
}

interface BaudSuggestionBannerProps {
  currentBaudRate: number;
  chipLabel?: string | null;
  direction?: BaudDirection;
  rememberedBaud?: number | null;
  canAutoScan?: boolean;
  isScanning?: boolean;
  scanProgress?: AutoScanProgress | null;
  scanNotice?: BaudScanNotice | null;
  onAutoScan?: () => void;
  onCancelScan?: () => void;
  onSelectBaud: (baud: number) => void;
  onDismiss: () => void;
}

export const BaudSuggestionBanner: React.FC<BaudSuggestionBannerProps> = ({
  currentBaudRate,
  chipLabel,
  direction = 'unknown',
  rememberedBaud = null,
  canAutoScan = false,
  isScanning = false,
  scanProgress = null,
  scanNotice = null,
  onAutoScan,
  onCancelScan,
  onSelectBaud,
  onDismiss,
}) => {
  if (isScanning) {
    return (
      <div className="bg-cyan-950/45 border-b border-cyan-500/30 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-cyan-100 z-20 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
          <span className="font-medium">
            {scanProgress ? (
              <>
                Auto-scanning baud rate: testing{' '}
                <span className="font-mono text-cyan-300">{scanProgress.currentBaud} bps</span>{' '}
                <span className="font-mono text-cyan-200/75">
                  ({scanProgress.index}/{scanProgress.total})
                </span>
              </>
            ) : (
              'Auto-scanning standard baud rates...'
            )}
            <span className="text-cyan-200/70 hidden sm:inline">
              {' '}
              — listening for readable UART traffic
            </span>
          </span>
        </div>

        <button
          type="button"
          onClick={onCancelScan}
          className="px-2.5 py-0.5 rounded bg-zinc-900/80 hover:bg-zinc-800 text-cyan-200 border border-cyan-500/30 font-medium transition-colors shrink-0"
        >
          Cancel
        </button>
      </div>
    );
  }

  if (scanNotice) {
    const isMatched = scanNotice.type === 'matched';
    return (
      <div
        className={
          isMatched
            ? 'bg-emerald-950/45 border-b border-emerald-500/30 px-4 py-2 flex items-center justify-between gap-2 text-xs text-emerald-100 z-20 shrink-0'
            : 'bg-amber-950/45 border-b border-amber-500/30 px-4 py-2 flex items-center justify-between gap-2 text-xs text-amber-100 z-20 shrink-0'
        }
      >
        <div className="flex items-center gap-2 min-w-0">
          {isMatched ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          )}
          <span className="font-medium truncate">{scanNotice.message}</span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss baud scan notice"
          className={
            isMatched
              ? 'text-emerald-300/70 hover:text-emerald-100 p-0.5 shrink-0'
              : 'text-amber-300/70 hover:text-amber-100 p-0.5 shrink-0'
          }
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  const suggestions = getSuggestedBaudCandidates(currentBaudRate, {
    direction,
    rememberedBaud,
  }).slice(0, 5);

  const directionHint =
    direction === 'higher'
      ? 'likely higher baud'
      : direction === 'lower'
        ? 'likely lower baud'
        : null;

  return (
    <div className="bg-amber-950/45 border-b border-amber-500/30 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100 z-20 shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
        <span className="font-medium">
          Incoming stream looks garbled at{' '}
          <span className="font-mono text-amber-300">{currentBaudRate} bps</span>
          {chipLabel ? <span className="text-amber-200/75"> ({chipLabel})</span> : null}
          {directionHint ? (
            <span className="text-amber-300/90"> · {directionHint}</span>
          ) : null}
          .
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        {canAutoScan && onAutoScan && (
          <button
            type="button"
            onClick={onAutoScan}
            className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/50 font-semibold transition-colors"
            title="Automatically probe standard baud rates on this port without re-opening the browser picker"
          >
            <Zap className="w-3 h-3 text-cyan-300" />
            <span>Auto-Scan Baud</span>
          </button>
        )}

        {suggestions.map((baud) => {
          const isRemembered = rememberedBaud !== null && baud === rememberedBaud;
          return (
            <button
              key={baud}
              type="button"
              onClick={() => onSelectBaud(baud)}
              className={
                isRemembered
                  ? 'px-2 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/45 font-mono font-semibold transition-colors'
                  : 'px-2 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/25 font-mono font-medium transition-colors'
              }
              title={
                isRemembered
                  ? `Last working baud for this USB device — click to reconnect at ${baud} bps`
                  : `Reconnect port at ${baud} bps`
              }
            >
              {baud}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onDismiss}
          className="px-2 py-0.5 rounded text-amber-200/75 hover:text-amber-100 hover:bg-amber-500/10 transition-colors"
        >
          Ignore
        </button>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss baud suggestion"
          className="text-amber-300/70 hover:text-amber-100 p-0.5"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
