import React, { useEffect, useState } from 'react';
import { Check, Copy, Monitor } from 'lucide-react';
import { getLcdDimensions, type LcdSize, type LcdTheme } from '../../../lib/virtualShield';
import { cn } from '../../../lib/utils';

interface CharacterLcdProps {
  rows: readonly string[];
  size: LcdSize;
  theme: LcdTheme;
  backlight: boolean;
  cursorRow: number;
  cursorCol: number;
  cursorVisible: boolean;
  blink: boolean;
  onSizeChange: (size: LcdSize) => void;
  onThemeChange: (theme: LcdTheme) => void;
}

const THEME_STYLES: Record<
  LcdTheme,
  {
    bezel: string;
    screenOn: string;
    screenOff: string;
    textOn: string;
    textOff: string;
    cellOn: string;
    cellOff: string;
    cursorClass: string;
    label: string;
  }
> = {
  green: {
    bezel: 'border-emerald-950/80 bg-[#17210b]',
    screenOn: 'bg-[#8ea91a] shadow-[inset_0_2px_10px_rgba(0,0,0,0.45)]',
    screenOff: 'bg-[#36420d] shadow-[inset_0_2px_10px_rgba(0,0,0,0.65)]',
    textOn: 'text-[#141c03]',
    textOff: 'text-[#141c03]/70',
    cellOn: 'bg-[#141c03]/[0.06]',
    cellOff: 'bg-[#141c03]/[0.04]',
    cursorClass: 'border-b-2 border-[#141c03] bg-[#141c03]/15',
    label: 'Green',
  },
  blue: {
    bezel: 'border-sky-950/90 bg-[#081b33]',
    screenOn: 'bg-[#0b4b8c] shadow-[inset_0_2px_10px_rgba(0,0,0,0.45)]',
    screenOff: 'bg-[#07192f] shadow-[inset_0_2px_10px_rgba(0,0,0,0.65)]',
    textOn: 'text-[#eef7ff]',
    textOff: 'text-[#7aa5d6]/60',
    cellOn: 'bg-white/[0.06]',
    cellOff: 'bg-white/[0.03]',
    cursorClass: 'border-b-2 border-white bg-white/20',
    label: 'Blue',
  },
  oled: {
    bezel: 'border-white/10 bg-[#050608]',
    screenOn: 'bg-[#06090f] shadow-[inset_0_2px_12px_rgba(0,0,0,0.8)]',
    screenOff: 'bg-[#040507] shadow-[inset_0_2px_12px_rgba(0,0,0,0.9)]',
    textOn: 'text-cyan-300 drop-shadow-[0_0_4px_rgba(34,211,238,0.45)]',
    textOff: 'text-cyan-950/60',
    cellOn: 'bg-cyan-400/[0.04]',
    cellOff: 'bg-white/[0.02]',
    cursorClass: 'border-b-2 border-cyan-300 bg-cyan-300/20',
    label: 'OLED',
  },
};

export const CharacterLcd: React.FC<CharacterLcdProps> = ({
  rows,
  size,
  theme,
  backlight,
  cursorRow,
  cursorCol,
  cursorVisible,
  blink,
  onSizeChange,
  onThemeChange,
}) => {
  const [copied, setCopied] = useState(false);
  const { cols, rows: rowCount } = getLcdDimensions(size);
  const palette = THEME_STYLES[theme];

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    const text = Array.from({ length: rowCount }, (_, r) => (rows[r] ?? '').trimEnd()).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  return (
    <section
      aria-label="Character LCD display"
      className="rounded-2xl border border-white/10 bg-[#111113] p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Monitor className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Character LCD ({size})
          </h3>
          <span
            className={cn(
              'px-1.5 py-0.5 rounded text-[10px] font-mono border',
              backlight
                ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
                : 'border-white/10 bg-zinc-900 text-zinc-500',
            )}
          >
            {backlight ? 'BL ON' : 'BL OFF'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="LCD geometry"
            className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5"
          >
            {(['16x2', '20x4'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => onSizeChange(option)}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[11px] font-mono transition-colors',
                  size === option
                    ? 'bg-cyan-500/15 text-cyan-300'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                {option}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="LCD color theme"
            className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5"
          >
            {(['green', 'blue', 'oled'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => onThemeChange(option)}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors',
                  theme === option
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                {THEME_STYLES[option].label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-white/10 bg-zinc-900 text-[11px] text-zinc-300 hover:bg-zinc-800 transition-colors"
            title="Copy LCD text to clipboard"
            aria-label="Copy LCD text"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                <span className="text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Physical module PCB frame + glass viewport */}
      <div className={cn('rounded-xl border p-2.5', palette.bezel)}>
        <div
          className={cn(
            'rounded-lg px-2.5 py-2.5 transition-colors duration-150 overflow-x-auto',
            backlight ? palette.screenOn : palette.screenOff,
          )}
        >
          <div className="inline-flex flex-col gap-1 min-w-full">
            {Array.from({ length: rowCount }, (_, rIdx) => {
              const line = (rows[rIdx] ?? '').padEnd(cols, ' ').slice(0, cols);
              return (
                <div
                  key={rIdx}
                  className="grid gap-[2px]"
                  style={{
                    gridTemplateColumns: `repeat(${cols}, minmax(0.95rem, 1fr))`,
                  }}
                >
                  {Array.from({ length: cols }, (__, cIdx) => {
                    const ch = line[cIdx] ?? ' ';
                    const isCursor =
                      (cursorVisible || blink) && cursorRow === rIdx && cursorCol === cIdx;
                    return (
                      <span
                        key={cIdx}
                        className={cn(
                          'inline-flex items-center justify-center h-6 rounded-[2px] font-mono font-semibold text-sm leading-none select-text',
                          backlight ? palette.textOn : palette.textOff,
                          backlight ? palette.cellOn : palette.cellOff,
                          isCursor && palette.cursorClass,
                          isCursor && blink && 'motion-safe:animate-pulse',
                        )}
                      >
                        {ch === ' ' ? '\u00A0' : ch}
                      </span>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500">
        <span>
          Cursor ({cursorRow}, {cursorCol})
        </span>
        <span>
          {cursorVisible ? 'Cursor ON' : 'Cursor OFF'} · {blink ? 'Blink ON' : 'Blink OFF'}
        </span>
      </div>
    </section>
  );
};
