import React, { useEffect, useRef } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import {
  VS_MAX_BUZZER_FREQ_HZ,
  VS_MAX_BUZZER_GAIN,
  VS_MIN_BUZZER_FREQ_HZ,
} from '../../../lib/virtualShield';
import { cn } from '../../../lib/utils';

interface VirtualBuzzerProps {
  freq: number;
  on: boolean;
  muted: boolean;
  isConnected: boolean;
  isActiveTab: boolean;
  onToggleMute: () => void;
  onSilence: () => void;
}

const SAFE_AUDIBLE_GAIN = Math.min(0.06, VS_MAX_BUZZER_GAIN);

export const VirtualBuzzer: React.FC<VirtualBuzzerProps> = ({
  freq,
  on,
  muted,
  isConnected,
  isActiveTab,
  onToggleMute,
  onSilence,
}) => {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const oscRef = useRef<OscillatorNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);

  const safeFreq = Number.isFinite(freq)
    ? Math.max(VS_MIN_BUZZER_FREQ_HZ, Math.min(VS_MAX_BUZZER_FREQ_HZ, Math.round(freq)))
    : 0;
  const shouldPlay = Boolean(on && !muted && isConnected && isActiveTab && safeFreq > 0);

  const stopAudio = () => {
    const osc = oscRef.current;
    oscRef.current = null;
    if (osc) {
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillator
      }
      try {
        osc.disconnect();
      } catch {
        // Ignore disconnect cleanup error
      }
    }
    const gain = gainRef.current;
    gainRef.current = null;
    if (gain) {
      try {
        gain.disconnect();
      } catch {
        // Ignore disconnect cleanup error
      }
    }
  };

  useEffect(() => {
    if (!shouldPlay) {
      stopAudio();
      return;
    }

    const AudioCtx = window.AudioContext;
    if (!AudioCtx) return;

    const ctx = audioCtxRef.current ?? new AudioCtx();
    audioCtxRef.current = ctx;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    if (oscRef.current && gainRef.current) {
      oscRef.current.frequency.setValueAtTime(safeFreq, ctx.currentTime);
      gainRef.current.gain.setValueAtTime(SAFE_AUDIBLE_GAIN, ctx.currentTime);
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(safeFreq, ctx.currentTime);
    gain.gain.setValueAtTime(SAFE_AUDIBLE_GAIN, ctx.currentTime);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();

    oscRef.current = osc;
    gainRef.current = gain;
  }, [shouldPlay, safeFreq]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        stopAudio();
      }
    };
    window.addEventListener('blur', stopAudio);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', stopAudio);
      document.removeEventListener('visibilitychange', handleVisibility);
      stopAudio();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx) {
        void ctx.close().catch(() => {});
      }
    };
  }, []);

  const handleMuteButton = () => {
    if (muted && typeof window !== 'undefined' && window.AudioContext) {
      const ctx = audioCtxRef.current ?? new window.AudioContext();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } else {
      stopAudio();
    }
    onToggleMute();
  };

  return (
    <section
      aria-label="Piezo buzzer output"
      className="rounded-2xl border border-white/10 bg-[#111113] p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {muted ? (
            <VolumeX className="w-4 h-4 text-zinc-500" aria-hidden="true" />
          ) : (
            <Volume2 className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          )}
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Piezo Buzzer
          </h3>
        </div>

        <span className="px-2 py-0.5 rounded bg-zinc-950 border border-white/10 text-[10px] font-mono text-zinc-400">
          Max Gain {Math.round(VS_MAX_BUZZER_GAIN * 100)}%
        </span>
      </div>

      <div className="rounded-xl border border-white/[0.08] bg-[#09090b] p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              'w-8 h-8 rounded-full border flex items-center justify-center transition-colors',
              on && !muted
                ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300 motion-safe:animate-pulse'
                : on
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  : 'border-white/10 bg-zinc-900 text-zinc-500',
            )}
          >
            {muted ? (
              <VolumeX className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Volume2 className="w-4 h-4" aria-hidden="true" />
            )}
          </div>

          <div className="flex flex-col">
            <span className="text-xs font-mono font-semibold text-zinc-100">
              {on && safeFreq > 0 ? `${safeFreq} Hz` : 'Idle (0 Hz)'}
            </span>
            <span className="text-[11px] text-zinc-500">
              {muted
                ? 'Audio muted by default'
                : on
                  ? isActiveTab && isConnected
                    ? 'Emitting square tone'
                    : 'Paused (inactive/offline)'
                  : 'Waiting for MCU tone'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {on && (
            <button
              type="button"
              onClick={() => {
                stopAudio();
                onSilence();
              }}
              className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-zinc-900 text-xs text-zinc-300 hover:bg-zinc-800 transition-colors"
            >
              Silence
            </button>
          )}
          <button
            type="button"
            onClick={handleMuteButton}
            aria-pressed={!muted}
            className={cn(
              'px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors',
              muted
                ? 'border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/20',
            )}
          >
            {muted ? 'Unmute Audio' : 'Mute Audio'}
          </button>
        </div>
      </div>
    </section>
  );
};
