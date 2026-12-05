import React from 'react';
import { Lightbulb } from 'lucide-react';
import { cn } from '../../../lib/utils';

interface LedBankProps {
  leds: readonly boolean[];
  ledCount: 4 | 8;
  showRgbLed: boolean;
  rgb: readonly [number, number, number];
  onLedCountChange: (count: 4 | 8) => void;
  onToggleRgb: (show: boolean) => void;
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

export const LedBank: React.FC<LedBankProps> = ({
  leds,
  ledCount,
  showRgbLed,
  rgb,
  onLedCountChange,
  onToggleRgb,
}) => {
  let mask = 0;
  for (let i = 0; i < ledCount; i++) {
    if (leds[i]) {
      mask |= 1 << i;
    }
  }
  const hexMask = `0x${mask.toString(16).toUpperCase().padStart(2, '0')}`;

  const r = clampByte(rgb[0] ?? 0);
  const g = clampByte(rgb[1] ?? 0);
  const b = clampByte(rgb[2] ?? 0);
  const rgbOn = r > 0 || g > 0 || b > 0;
  const rgbCss = `rgb(${r}, ${g}, ${b})`;

  return (
    <section
      aria-label="Discrete LED bank and RGB indicator"
      className="rounded-2xl border border-white/10 bg-[#111113] p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lightbulb className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            LED Bank ({ledCount}×)
          </h3>
          <span className="px-2 py-0.5 rounded bg-zinc-950 border border-white/10 text-[11px] font-mono text-cyan-300">
            {hexMask}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            role="group"
            aria-label="LED count"
            className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5"
          >
            {([4, 8] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => onLedCountChange(option)}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[11px] font-mono transition-colors',
                  ledCount === option
                    ? 'bg-cyan-500/15 text-cyan-300'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                {option} LED
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onToggleRgb(!showRgbLed)}
            aria-pressed={showRgbLed}
            className={cn(
              'px-2 py-1 rounded-lg border text-[11px] font-mono transition-colors',
              showRgbLed
                ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
                : 'border-white/10 bg-zinc-950 text-zinc-400 hover:text-zinc-200',
            )}
          >
            RGB
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#09090b] p-3">
        <div className="flex flex-wrap items-center gap-3">
          {Array.from({ length: ledCount }, (_, idx) => {
            const isOn = Boolean(leds[idx]);
            return (
              <div key={idx} className="flex flex-col items-center gap-1.5">
                <div
                  role="img"
                  aria-label={`LED D${idx} ${isOn ? 'ON' : 'OFF'}`}
                  className={cn(
                    'w-6 h-6 rounded-full border transition-all duration-100 relative',
                    isOn
                      ? 'bg-cyan-400 border-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.75)]'
                      : 'bg-zinc-900 border-white/10',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-1 left-1.5 w-1.5 h-1.5 rounded-full',
                      isOn ? 'bg-white/80' : 'bg-white/10',
                    )}
                  />
                </div>
                <span className="text-[10px] font-mono text-zinc-500">D{idx}</span>
              </div>
            );
          })}
        </div>

        {showRgbLed && (
          <div className="flex items-center gap-3 pl-3 border-l border-white/10">
            <div
              role="img"
              aria-label={`RGB LED value R ${r} G ${g} B ${b}`}
              className="w-8 h-8 rounded-full border border-white/20 shrink-0 transition-colors duration-100"
              style={{
                backgroundColor: rgbOn ? rgbCss : '#18181b',
                boxShadow: rgbOn ? `0 0 16px ${rgbCss}` : 'none',
              }}
            />
            <div className="flex flex-col text-[11px] font-mono leading-tight text-zinc-400">
              <span className="text-zinc-300 font-medium">RGB PWM</span>
              <span>
                {r}, {g}, {b}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
