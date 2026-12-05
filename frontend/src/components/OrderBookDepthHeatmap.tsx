import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  buildDepthHeatmapModel,
  buildHeatmapSignature,
  DEPTH_HEATMAP_HEIGHT,
  paintDepthHeatmap,
  summarizeHeatmapData,
  type HeatBandLike,
} from "./depthHeatmap";
import { formatNumber } from "../lib/format";

export interface OrderBookDepthHeatmapProps {
  /** Item identity — switching type redraws even if the payload is reused. */
  typeId: number;
  /** Region identity — switching region redraws. */
  regionId: number;
  /** Only market.depth_bands is consumed for cell volumes. */
  bands?: readonly HeatBandLike[] | null;
  /** market.best_bid (0 / missing === no quote). */
  bestBid?: number | null;
  /** market.best_ask (0 / missing === no quote). */
  bestAsk?: number | null;
  className?: string;
}

function formatHeatUnits(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return formatNumber(Math.round(value));
}

function formatHeatPrice(value: number | null): string {
  if (value === null) return "无报价";
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/**
 * Canvas order-book depth heatmap.
 *
 * Redraw contract:
 *  - A paint happens only when the cache key (type_id + region_id + the
 *    content of depth_bands + best bid/ask) or the measured CSS width changes.
 *  - Equal key + equal width reuses the previous bitmap (no repaint).
 *  - Parent re-renders (collapsing other sections, sorting recent trades,
 *    unrelated state) do not change the key/width and therefore never repaint.
 *  - On unmount the ResizeObserver is disconnected, the window resize
 *    listener is removed and the canvas ref is released; stray resize events
 *    after close cannot paint.
 */
export const OrderBookDepthHeatmap = memo(function OrderBookDepthHeatmap({
  typeId,
  regionId,
  bands,
  bestBid,
  bestAsk,
  className,
}: OrderBookDepthHeatmapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<{ key: string; width: number } | null>(null);
  const drawCountRef = useRef(0);
  const [width, setWidth] = useState(0);
  const [drawCount, setDrawCount] = useState(0);

  const data = useMemo(
    () => summarizeHeatmapData({ bands, bestBid, bestAsk }),
    [bands, bestBid, bestAsk],
  );

  const cacheKey = useMemo(
    () => buildHeatmapSignature({ typeId, regionId, bands, bestBid, bestAsk }),
    [typeId, regionId, bands, bestBid, bestAsk],
  );

  // Width tracking: ResizeObserver where available, window resize as a
  // fallback / extra signal. Both are torn down on unmount.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    const applyWidth = (next: number) => {
      if (cancelled) return;
      const rounded = Math.max(0, Math.round(next));
      setWidth((prev) => (prev === rounded ? prev : rounded));
    };
    const measure = (entry?: ResizeObserverEntry) => {
      const observed = entry?.contentRect?.width;
      if (typeof observed === "number" && Number.isFinite(observed) && observed > 0) {
        applyWidth(observed);
        return;
      }
      const rectWidth = canvas.getBoundingClientRect().width;
      const clientWidth = canvas.clientWidth;
      applyWidth(rectWidth || clientWidth || 0);
    };

    measure();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        if (cancelled) return;
        measure(entries[0]);
      });
      observer.observe(canvas);
    }
    const onWindowResize = () => measure();
    window.addEventListener("resize", onWindowResize);

    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      // Drop the cached bitmap handle so a closed panel cannot retain or
      // reuse the previous canvas result. React detaches canvasRef on unmount.
      cacheRef.current = null;
    };
  }, []);

  // Cached paint effect — runs only when the cache key or width changes.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;

    const cached = cacheRef.current;
    if (cached && cached.key === cacheKey && cached.width === width) {
      // Same data + same width: reuse the existing bitmap, do not repaint.
      return;
    }

    const model = buildDepthHeatmapModel({
      bands,
      bestBid,
      bestAsk,
      width,
      height: DEPTH_HEATMAP_HEIGHT,
    });

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(DEPTH_HEATMAP_HEIGHT * dpr);
    canvas.style.height = `${DEPTH_HEATMAP_HEIGHT}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintDepthHeatmap(ctx, model);

    cacheRef.current = { key: cacheKey, width };
    drawCountRef.current += 1;
    setDrawCount(drawCountRef.current);
  }, [cacheKey, width, bands, bestBid, bestAsk]);

  const ariaLabel = data.hasQuotes
    ? `Order book depth heatmap: buy row and sell row across the 5 percent price window. Best bid ${formatHeatPrice(data.bestBid)}, best ask ${formatHeatPrice(data.bestAsk)}.`
    : "Order book depth heatmap: no best bid or best ask quote available.";

  return (
    <div
      data-testid="depth-heatmap"
      className={
        className ??
        "mt-3 border border-eve-border bg-black/25 p-2 sm:p-3"
      }
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-eve-accent">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 bg-eve-accent" />
          Order book depth heatmap
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-eve-dim">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-3 rounded-[1px]"
              style={{ backgroundColor: "rgb(56,189,248)" }}
            />
            买盘 Bid
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-3 rounded-[1px]"
              style={{ backgroundColor: "rgb(248,113,113)" }}
            />
            卖盘 Ask
          </span>
          <span className="hidden sm:inline">颜色越饱和 = 该价位挂单量越大</span>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        data-testid="depth-heatmap-canvas"
        data-draw-count={drawCount}
        role="img"
        aria-label={ariaLabel}
        className="block w-full"
        style={{ height: DEPTH_HEATMAP_HEIGHT }}
      />

      <dl
        data-testid="depth-heatmap-summary"
        className="mt-2 grid grid-cols-1 gap-1 border-t border-eve-border/60 pt-2 text-[11px] leading-relaxed sm:grid-cols-3"
      >
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-[10px] uppercase tracking-[0.14em] text-eve-dim">
            最优买价 Best bid
          </dt>
          <dd
            data-testid="depth-heatmap-best-bid"
            className={`font-mono font-semibold ${
              data.bestBid === null ? "text-eve-dim" : "text-sky-400"
            }`}
          >
            {formatHeatPrice(data.bestBid)}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-[10px] uppercase tracking-[0.14em] text-eve-dim">
            最优卖价 Best ask
          </dt>
          <dd
            data-testid="depth-heatmap-best-ask"
            className={`font-mono font-semibold ${
              data.bestAsk === null ? "text-eve-dim" : "text-red-400"
            }`}
          >
            {formatHeatPrice(data.bestAsk)}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-[10px] uppercase tracking-[0.14em] text-eve-dim">
            5%区间可成交 Tradable within 5%
          </dt>
          <dd
            data-testid="depth-heatmap-five-pct"
            className="font-mono font-semibold text-eve-text"
          >
            <span className="text-sky-400">买 {formatHeatUnits(data.bid5Volume)}</span>
            <span className="mx-1.5 text-eve-dim">/</span>
            <span className="text-red-400">卖 {formatHeatUnits(data.ask5Volume)}</span>
          </dd>
        </div>
      </dl>

      {!data.hasQuotes && (
        <div
          data-testid="depth-heatmap-no-quote"
          className="mt-2 border border-eve-border/70 bg-eve-panel/60 px-2 py-1.5 text-center text-[11px] font-semibold tracking-[0.2em] text-eve-dim"
        >
          无报价
        </div>
      )}
    </div>
  );
});
