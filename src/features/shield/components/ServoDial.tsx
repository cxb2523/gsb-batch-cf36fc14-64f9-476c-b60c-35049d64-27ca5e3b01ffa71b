import React from 'react';
import { Gauge } from 'lucide-react';
import {
  VS_MAX_SERVO_DEG,
  VS_MIN_SERVO_DEG,
  servoDegToPulseUs,
} from '../../../lib/virtualShield';

interface ServoDialProps {
  deg: number;
}

export const ServoDial: React.FC<ServoDialProps> = ({ deg }) => {
  const safeDeg = Number.isFinite(deg)
    ? Math.max(VS_MIN_SERVO_DEG, Math.min(VS_MAX_SERVO_DEG, Math.round(deg * 10) / 10))
    : 90;
  const pulseUs = servoDegToPulseUs(safeDeg);
  // 0 deg -> left (-90 deg from vertical), 90 deg -> up (0 deg), 180 deg -> right (+90 deg)
  const hornRotation = safeDeg - 90;

  return (
    <section
      aria-label={`Servo motor angle ${safeDeg} degrees (${pulseUs} microseconds)`}
      className="rounded-2xl border border-white/10 bg-[#111113] p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Servo Actuator (0–180°)
          </h3>
        </div>
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <span className="px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/30 text-cyan-300">
            {safeDeg}°
          </span>
          <span className="px-2 py-0.5 rounded bg-zinc-950 border border-white/10 text-zinc-400">
            {pulseUs} µs
          </span>
        </div>
      </div>

      <div className="rounded-xl border border-white/[0.08] bg-[#09090b] p-3 flex flex-col items-center">
        <div className="relative w-44 h-24 overflow-hidden flex items-end justify-center">
          <svg
            width="176"
            height="96"
            viewBox="0 0 176 96"
            aria-hidden="true"
            className="block"
          >
            {/* Protractor track */}
            <path
              d="M 18 82 A 70 70 0 0 1 158 82"
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="8"
              strokeLinecap="round"
            />
            {/* Tick marks every 45 deg */}
            {[0, 45, 90, 135, 180].map((tickDeg) => {
              const rad = ((180 - tickDeg) * Math.PI) / 180;
              const x1 = 88 + Math.cos(rad) * 58;
              const y1 = 82 - Math.sin(rad) * 58;
              const x2 = 88 + Math.cos(rad) * 70;
              const y2 = 82 - Math.sin(rad) * 70;
              return (
                <line
                  key={tickDeg}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="1.5"
                />
              );
            })}
            {/* Pivot housing */}
            <circle cx="88" cy="82" r="10" fill="#18181b" stroke="rgba(255,255,255,0.16)" />
          </svg>

          {/* GPU-composited rotating servo horn */}
          <div
            aria-hidden="true"
            className="absolute bottom-[14px] left-1/2 -ml-1.5 w-3 h-16 origin-[50%_100%] motion-safe:transition-transform motion-safe:duration-100 motion-safe:ease-out will-change-transform pointer-events-none"
            style={{ transform: `rotate(${hornRotation}deg)` }}
          >
            <div className="mx-auto w-2 h-14 rounded-t-full bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.6)]" />
            <div className="mx-auto -mt-1 w-3 h-3 rounded-full bg-zinc-200 border border-zinc-900" />
          </div>
        </div>

        <div className="w-full flex items-center justify-between px-4 text-[10px] font-mono text-zinc-500">
          <span>0°</span>
          <span>90°</span>
          <span>180°</span>
        </div>
      </div>
    </section>
  );
};
