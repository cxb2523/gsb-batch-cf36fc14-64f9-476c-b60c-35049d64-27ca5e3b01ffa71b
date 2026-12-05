import React, { useCallback, useEffect, useRef } from 'react';
import { Keyboard, RotateCcw, ToggleLeft } from 'lucide-react';
import {
  computeButtonMask,
  type ButtonMode,
  type ButtonPolarity,
} from '../../../lib/virtualShield';
import { cn } from '../../../lib/utils';

interface PushButtonPadProps {
  buttonStates: readonly boolean[];
  buttonCount: 4 | 8;
  polarity: ButtonPolarity;
  mode: ButtonMode;
  isActiveTab: boolean;
  isConnected: boolean;
  onButtonCountChange: (count: 4 | 8) => void;
  onPolarityChange: (pol: ButtonPolarity) => void;
  onModeChange: (mode: ButtonMode) => void;
  onSetButton: (index: number, pressed: boolean) => void;
  onReleaseAll: () => void;
}

const KEY_LEGENDS = ['Q', 'W', 'E', 'R', 'A', 'S', 'D', 'F'] as const;

const KEY_TO_INDEX: Record<string, number> = {
  q: 0,
  w: 1,
  e: 2,
  r: 3,
  a: 4,
  s: 5,
  d: 6,
  f: 7,
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export const PushButtonPad: React.FC<PushButtonPadProps> = ({
  buttonStates,
  buttonCount,
  polarity,
  mode,
  isActiveTab,
  isConnected,
  onButtonCountChange,
  onPolarityChange,
  onModeChange,
  onSetButton,
  onReleaseAll,
}) => {
  const buttonStatesRef = useRef(buttonStates);
  buttonStatesRef.current = buttonStates;

  const modeRef = useRef(mode);
  modeRef.current = mode;

  const buttonCountRef = useRef(buttonCount);
  buttonCountRef.current = buttonCount;

  const pressStateChange = useCallback(
    (index: number, nextPressed: boolean) => {
      if (index < 0 || index >= buttonCountRef.current) return;
      if (Boolean(buttonStatesRef.current[index]) === nextPressed) return;
      onSetButton(index, nextPressed);
    },
    [onSetButton],
  );

  // Auto-release momentary buttons when focus leaves window or document is hidden
  useEffect(() => {
    const handleAutoRelease = () => {
      if (modeRef.current !== 'momentary') return;
      const anyPressed = buttonStatesRef.current
        .slice(0, buttonCountRef.current)
        .some(Boolean);
      if (anyPressed) {
        onReleaseAll();
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        handleAutoRelease();
      }
    };

    window.addEventListener('blur', handleAutoRelease);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', handleAutoRelease);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [onReleaseAll]);

  // Release held momentary buttons if user switches away from Tab #3 or disconnects
  useEffect(() => {
    if ((isActiveTab && isConnected) || mode !== 'momentary') return;
    const anyPressed = buttonStatesRef.current.slice(0, buttonCount).some(Boolean);
    if (anyPressed) {
      onReleaseAll();
    }
  }, [isActiveTab, isConnected, mode, buttonCount, onReleaseAll]);

  // Keyboard shortcuts Q/W/E/R (+ A/S/D/F for 8 buttons), active only on Tab #3 outside inputs
  useEffect(() => {
    if (!isActiveTab) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const idx = KEY_TO_INDEX[e.key.toLowerCase()];
      if (idx === undefined || idx >= buttonCountRef.current) return;

      e.preventDefault();
      if (modeRef.current === 'toggle') {
        pressStateChange(idx, !buttonStatesRef.current[idx]);
      } else {
        pressStateChange(idx, true);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (modeRef.current !== 'momentary') return;
      if (isEditableTarget(e.target)) return;

      const idx = KEY_TO_INDEX[e.key.toLowerCase()];
      if (idx === undefined || idx >= buttonCountRef.current) return;

      e.preventDefault();
      pressStateChange(idx, false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [isActiveTab, pressStateChange]);

  const pinMask = computeButtonMask(buttonStates, buttonCount, polarity);
  const hexMask = `0x${pinMask.toString(16).toUpperCase().padStart(2, '0')}`;
  const anyPressed = buttonStates.slice(0, buttonCount).some(Boolean);

  return (
    <section
      aria-label="Push button pad"
      className="rounded-2xl border border-white/10 bg-[#111113] p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Keyboard className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Push Buttons ({buttonCount}×)
          </h3>
          <span
            className="px-2 py-0.5 rounded bg-zinc-950 border border-white/10 text-[11px] font-mono text-cyan-300"
            title="Physical pin-level bitmask sent in vs_in.mask"
          >
            mask {hexMask}
          </span>
        </div>

        <button
          type="button"
          onClick={onReleaseAll}
          disabled={!anyPressed}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-white/10 bg-zinc-900 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 transition-colors"
          title="Release all active buttons and send release packet"
        >
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
          Release All
        </button>
      </div>

      {/* Polarity, Mode & Count toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <div
          role="group"
          aria-label="Button count"
          className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5"
        >
          {([4, 8] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => onButtonCountChange(option)}
              className={cn(
                'px-2 py-0.5 rounded-md font-mono transition-colors',
                buttonCount === option
                  ? 'bg-cyan-500/15 text-cyan-300'
                  : 'text-zinc-400 hover:text-zinc-200',
              )}
            >
              {option} BTN
            </button>
          ))}
        </div>

        <div
          role="group"
          aria-label="Electrical polarity"
          className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5"
        >
          {(['high', 'low'] as const).map((pol) => (
            <button
              key={pol}
              type="button"
              onClick={() => onPolarityChange(pol)}
              className={cn(
                'px-2 py-0.5 rounded-md font-medium transition-colors',
                polarity === pol
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200',
              )}
              title={
                pol === 'high'
                  ? 'Active-High: pressed sends state=1'
                  : 'Active-Low (GPIO_PULLUP): pressed sends state=0'
              }
            >
              {pol === 'high' ? 'Active-High' : 'Active-Low'}
            </button>
          ))}
        </div>

        <div
          role="group"
          aria-label="Switch mode"
          className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5"
        >
          {(['momentary', 'toggle'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onModeChange(m)}
              className={cn(
                'inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium transition-colors',
                mode === m
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200',
              )}
            >
              {m === 'toggle' && <ToggleLeft className="w-3 h-3" aria-hidden="true" />}
              {m === 'momentary' ? 'Momentary' : 'Toggle'}
            </button>
          ))}
        </div>
      </div>

      {/* Physical tactile button matrix */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {Array.from({ length: buttonCount }, (_, idx) => {
          const isPressed = Boolean(buttonStates[idx]);
          const wireLevel = polarity === 'low' ? (isPressed ? 0 : 1) : isPressed ? 1 : 0;
          const shortcut = KEY_LEGENDS[idx];

          return (
            <button
              key={idx}
              type="button"
              aria-pressed={isPressed}
              aria-label={`Button B${idx} key ${shortcut}, ${isPressed ? 'pressed' : 'released'}, wire level ${wireLevel}`}
              onPointerDown={(e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore pointer capture errors in headless tests
                }
                if (mode === 'toggle') {
                  pressStateChange(idx, !isPressed);
                } else {
                  pressStateChange(idx, true);
                }
              }}
              onPointerUp={(e) => {
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // Ignore
                }
                if (mode === 'momentary') {
                  pressStateChange(idx, false);
                }
              }}
              onPointerCancel={() => {
                if (mode === 'momentary') {
                  pressStateChange(idx, false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key !== ' ' && e.key !== 'Enter') return;
                if (e.repeat) return;
                e.preventDefault();
                if (mode === 'toggle') {
                  pressStateChange(idx, !isPressed);
                } else {
                  pressStateChange(idx, true);
                }
              }}
              onKeyUp={(e) => {
                if (e.key !== ' ' && e.key !== 'Enter') return;
                if (mode === 'momentary') {
                  e.preventDefault();
                  pressStateChange(idx, false);
                }
              }}
              className={cn(
                'relative select-none touch-none rounded-xl border px-3 py-2.5 flex flex-col items-start gap-1 text-left transition-all duration-75',
                isPressed
                  ? 'border-cyan-400/70 bg-cyan-500/15 text-zinc-50 shadow-[inset_0_2px_6px_rgba(0,0,0,0.6),0_0_12px_rgba(34,211,238,0.2)] translate-y-[1px]'
                  : 'border-white/10 bg-[#09090b] text-zinc-300 hover:border-white/20 hover:bg-zinc-900',
              )}
            >
              <div className="w-full flex items-center justify-between">
                <span className="text-xs font-mono font-semibold">B{idx}</span>
                <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 text-[10px] font-mono text-zinc-400">
                  {shortcut}
                </kbd>
              </div>
              <div className="w-full flex items-center justify-between text-[10px] font-mono">
                <span className={isPressed ? 'text-cyan-300' : 'text-zinc-500'}>
                  {isPressed ? 'PRESSED' : 'IDLE'}
                </span>
                <span className="text-zinc-400">pin={wireLevel}</span>
              </div>
            </button>
          );
        })}
      </div>

      <p className="text-[11px] text-zinc-500 flex items-center justify-between">
        <span>
          Keys <span className="font-mono text-zinc-300">Q/W/E/R</span>
          {buttonCount === 8 ? (
            <>
              {' '}
              + <span className="font-mono text-zinc-300">A/S/D/F</span>
            </>
          ) : null}{' '}
          dispatch in 0 ms
        </span>
        <span className="font-mono">{isConnected ? 'TX ready' : 'Offline preview'}</span>
      </p>
    </section>
  );
};
