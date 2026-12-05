/**
 * Order-book depth heatmap — pure data mapping + Canvas painter.
 *
 * Data contract (only these fields are used, per product requirement):
 *   - market.depth_bands: cumulative per-side unit totals at percentage
 *     thresholds (the backend emits "1%", "5%", "10%" bands where each band
 *     already includes every order up to that distance from the best quote).
 *   - market.best_bid / market.best_ask: best prices (0 / missing = no quote).
 *
 * The price axis is split into a fixed number of equal-width cells across the
 * 5% window that surrounds the quoted spread:
 *   domain = [best_bid * (1 - 5%), best_ask * (1 + 5%)]
 * Buy depth occupies the low-price (left) part of the axis, sell depth the
 * high-price (right) part; the two rows keep the sides visually separated.
 *
 * Because depth_bands are cumulative threshold aggregates, each threshold is
 * turned into an incremental price slice (delta against the previous
 * threshold) and each grid cell receives its share of every overlapping slice
 * (uniform density inside a slice is the standard histogram approximation).
 * Cell color is a monotonic function of that cell's mapped volume, normalized
 * against the largest cell volume in the whole grid, so larger volume always
 * renders as a more saturated / stronger color.
 */
import type { ItemDepthBand } from "../lib/types";

export const DEPTH_HEATMAP_COLUMNS = 12;
export const DEPTH_HEATMAP_HEIGHT = 176;
export const DEPTH_HEATMAP_RANGE_PCT = 0.05; // the advertised "5% interval"

/** Side hues used for the two heatmap rows (dark-theme friendly). */
export const HEAT_BID_RGB: readonly [number, number, number] = [56, 189, 248]; // sky-400
export const HEAT_ASK_RGB: readonly [number, number, number] = [248, 113, 113]; // red-400
/** Background the solid cell colors are blended toward (default --eve-dark). */
export const HEAT_BG_RGB: readonly [number, number, number] = [13, 13, 13];
/** Neutral gray used for the no-quote state. */
export const HEAT_NEUTRAL_RGB: readonly [number, number, number] = [128, 134, 144];
export const HEAT_AXIS_TEXT = "#8c8c8c";
export const HEAT_ROW_LABEL = "#c8c8c8";

export type HeatSide = "bid" | "ask";

export type HeatBandLike = Pick<ItemDepthBand, "band" | "sell_units" | "buy_units">;

export interface HeatQuoteInput {
  bestBid?: number | null;
  bestAsk?: number | null;
}

export interface HeatmapData {
  hasQuotes: boolean;
  bestBid: number | null;
  bestAsk: number | null;
  /** Tradable units inside the 5% window, taken from the "5%" depth band. */
  bid5Volume: number;
  ask5Volume: number;
  thresholds: HeatThreshold[];
}

export interface HeatThreshold {
  pct: number;
  buyCumulative: number;
  sellCumulative: number;
}

export interface HeatCell {
  col: number;
  /** Filled rectangle in CSS pixels (context is scaled by devicePixelRatio). */
  x: number;
  y: number;
  w: number;
  h: number;
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  /** Mapped resting order volume for this price interval. */
  volume: number;
  /** Global normalized intensity in [0, 1]. */
  intensity: number;
  /** Resolved fill style handed to the canvas context. */
  color: string;
  neutral: boolean;
}

export interface DepthHeatmapModel {
  width: number;
  height: number;
  columns: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  rowGap: number;
  rowH: number;
  bidRowY: number;
  askRowY: number;
  domainMin: number;
  domainMax: number;
  data: HeatmapData;
  bidCells: HeatCell[];
  askCells: HeatCell[];
  maxVolume: number;
  tickPrices: number[];
}

export interface BuildModelOptions extends HeatQuoteInput {
  bands?: readonly HeatBandLike[] | null;
  width: number;
  height?: number;
  columns?: number;
}

function finiteNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Accepts labels like "1%", "5 %", "10.5%". Returns null when unparseable. */
export function parseBandPercent(label: string | null | undefined): number | null {
  if (!label) return null;
  const match = /(-?\d+(?:\.\d+)?)\s*%/.exec(label);
  if (!match) return null;
  const pct = Number(match[1]);
  return Number.isFinite(pct) && pct >= 0 ? pct : null;
}

/** Normalizes a quote value: 0 / negative / NaN / missing means "no quote". */
export function normalizeQuote(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** Extracts and sorts the cumulative percentage thresholds from depth_bands. */
export function extractThresholds(
  bands: readonly HeatBandLike[] | null | undefined,
): HeatThreshold[] {
  const byPct = new Map<number, HeatThreshold>();
  for (const band of bands ?? []) {
    const pct = parseBandPercent(band?.band);
    if (pct === null) continue;
    const next: HeatThreshold = {
      pct,
      buyCumulative: finiteNumber(band?.buy_units),
      sellCumulative: finiteNumber(band?.sell_units),
    };
    const existing = byPct.get(pct);
    if (existing) {
      // Defensive: duplicate labels should not shrink the cumulative totals.
      existing.buyCumulative = Math.max(existing.buyCumulative, next.buyCumulative);
      existing.sellCumulative = Math.max(existing.sellCumulative, next.sellCumulative);
    } else {
      byPct.set(pct, next);
    }
  }
  return [...byPct.values()].sort((a, b) => a.pct - b.pct);
}

/**
 * Builds the quote/volume summary used by both the caption and the painter.
 * The 5% tradable quantities come from the band labelled exactly "5%",
 * which the backend populates with the cumulative depth inside ±5%.
 */
export function summarizeHeatmapData(input: HeatQuoteInput & {
  bands?: readonly HeatBandLike[] | null;
}): HeatmapData {
  const bestBid = normalizeQuote(input.bestBid);
  const bestAsk = normalizeQuote(input.bestAsk);
  const thresholds = extractThresholds(input.bands);
  const fivePct = thresholds.find((t) => Math.abs(t.pct - DEPTH_HEATMAP_RANGE_PCT * 100) < 1e-9);
  return {
    hasQuotes: bestBid !== null && bestAsk !== null,
    bestBid,
    bestAsk,
    bid5Volume: fivePct?.buyCumulative ?? 0,
    ask5Volume: fivePct?.sellCumulative ?? 0,
    thresholds,
  };
}

/**
 * Stable cache signature. Content-based (not object identity) so a re-render
 * with an equal-but-new array still reuses the cached bitmap, while any real
 * data change — or a different type_id / region_id — invalidates it.
 */
export function buildHeatmapSignature(input: {
  typeId: number;
  regionId: number;
  bands?: readonly HeatBandLike[] | null;
  bestBid?: number | null;
  bestAsk?: number | null;
}): string {
  const quote = (v: number | null | undefined) =>
    typeof v === "number" && Number.isFinite(v) ? v.toFixed(6) : "missing";
  const bands = (input.bands ?? [])
    .map(
      (b) =>
        `${b?.band ?? ""}:${finiteNumber(b?.buy_units)}:${finiteNumber(b?.sell_units)}`,
    )
    .join("|");
  return [
    `t${input.typeId}`,
    `r${input.regionId}`,
    `b${quote(input.bestBid)}`,
    `a${quote(input.bestAsk)}`,
    bands,
  ].join("#");
}

interface PriceSlice {
  low: number;
  high: number;
  volume: number;
}

/**
 * Turns cumulative thresholds into incremental price slices for one side.
 * `side` "bid" walks downward from bestBid; "ask" walks upward from bestAsk.
 */
function buildSlices(
  side: HeatSide,
  best: number,
  thresholds: readonly HeatThreshold[],
): PriceSlice[] {
  const slices: PriceSlice[] = [];
  let previousLimit = best;
  let previousCumulative = 0;
  for (const threshold of thresholds) {
    const pctFraction = threshold.pct / 100;
    const limit =
      side === "ask" ? best * (1 + pctFraction) : best * (1 - pctFraction);
    const cumulative =
      side === "ask" ? threshold.sellCumulative : threshold.buyCumulative;
    const delta = Math.max(0, cumulative - previousCumulative);
    const low = Math.min(previousLimit, limit);
    const high = Math.max(previousLimit, limit);
    if (high > low && delta > 0) {
      slices.push({ low, high, volume: delta });
    }
    previousLimit = limit;
    previousCumulative = cumulative;
  }
  return slices;
}

/**
 * Distributes slice volumes over the equal-width price cells. Each cell gets
 * the overlap-weighted share of every slice intersecting its price interval.
 */
function mapCellVolumes(
  cellLows: number[],
  cellHighs: number[],
  slices: readonly PriceSlice[],
): number[] {
  return cellLows.map((low, index) => {
    const high = cellHighs[index];
    let volume = 0;
    for (const slice of slices) {
      const overlap = Math.min(high, slice.high) - Math.max(low, slice.low);
      if (overlap <= 0) continue;
      const sliceWidth = slice.high - slice.low;
      if (sliceWidth <= 0) continue;
      volume += (slice.volume * overlap) / sliceWidth;
    }
    return volume;
  });
}

function mixTowardBackground(
  hue: readonly [number, number, number],
  intensity: number,
): string {
  // k=0.28 keeps even the weakest positive cell visibly tinted; k=1 is the
  // full side hue at maximum volume. Monotonic in intensity.
  const k = 0.28 + 0.72 * Math.min(1, Math.max(0, intensity));
  const r = Math.round(HEAT_BG_RGB[0] + (hue[0] - HEAT_BG_RGB[0]) * k);
  const g = Math.round(HEAT_BG_RGB[1] + (hue[1] - HEAT_BG_RGB[1]) * k);
  const b = Math.round(HEAT_BG_RGB[2] + (hue[2] - HEAT_BG_RGB[2]) * k);
  return `rgb(${r},${g},${b})`;
}

/**
 * Monotonic volume -> color mapping. Larger volume yields a stronger, more
 * saturated side color; zero-volume cells and the no-quote state use a neutral
 * slate fill. Exported for direct unit verification of the monotonicity.
 */
export function heatCellColor(
  volume: number,
  maxVolume: number,
  side: HeatSide,
  hasQuotes: boolean,
): string {
  if (!hasQuotes || !(volume > 0) || !(maxVolume > 0)) {
    return `rgba(${HEAT_NEUTRAL_RGB[0]},${HEAT_NEUTRAL_RGB[1]},${HEAT_NEUTRAL_RGB[2]},0.16)`;
  }
  const intensity = Math.min(1, volume / maxVolume);
  return mixTowardBackground(side === "bid" ? HEAT_BID_RGB : HEAT_ASK_RGB, intensity);
}

/** Parses an `rgb(r,g,b)` / `rgba(...)` fill style into channels + alpha. */
export function parseFillColor(color: string): {
  r: number;
  g: number;
  b: number;
  a: number;
} | null {
  const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d+(?:\.\d+)?)\s*)?\)$/.exec(
    color.trim(),
  );
  if (!rgbMatch) return null;
  return {
    r: Number(rgbMatch[1]),
    g: Number(rgbMatch[2]),
    b: Number(rgbMatch[3]),
    a: rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1,
  };
}

function formatAxisPrice(price: number): string {
  const abs = Math.abs(price);
  if (abs >= 1_000_000) return `${(price / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(price / 1_000).toFixed(1)}K`;
  if (abs >= 100) return price.toFixed(0);
  return price.toFixed(2);
}

/** Builds the complete, deterministic draw model for the given CSS width. */
export function buildDepthHeatmapModel(options: BuildModelOptions): DepthHeatmapModel {
  const width = Math.max(120, Math.round(options.width) || 0);
  const height = options.height ?? DEPTH_HEATMAP_HEIGHT;
  const columns = Math.max(2, options.columns ?? DEPTH_HEATMAP_COLUMNS);
  const data = summarizeHeatmapData({
    bestBid: options.bestBid,
    bestAsk: options.bestAsk,
    bands: options.bands,
  });

  const padLeft = 46;
  const padRight = 14;
  const padTop = 12;
  const padBottom = 26;
  const plotX = padLeft;
  const plotY = padTop;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = height - padTop - padBottom;
  const rowGap = 12;
  const rowH = Math.max(18, (plotH - rowGap) / 2);
  const bidRowY = plotY;
  const askRowY = plotY + rowH + rowGap;

  let domainMin = 0;
  let domainMax = 1;
  if (data.hasQuotes && data.bestBid !== null && data.bestAsk !== null) {
    const bid = data.bestBid;
    const ask = data.bestAsk;
    let min = bid * (1 - DEPTH_HEATMAP_RANGE_PCT);
    let max = ask * (1 + DEPTH_HEATMAP_RANGE_PCT);
    if (!(max > min)) {
      // Defensive fallback for inverted/garbage quotes.
      min = Math.min(bid, ask) * (1 - DEPTH_HEATMAP_RANGE_PCT);
      max = Math.max(bid, ask) * (1 + DEPTH_HEATMAP_RANGE_PCT);
    }
    domainMin = min;
    domainMax = max;
  }

  const step = (domainMax - domainMin) / columns;
  const cellLows = Array.from({ length: columns }, (_, c) => domainMin + c * step);
  const cellHighs = cellLows.map((low) => low + step);

  const bidVolumes =
    data.hasQuotes && data.bestBid !== null
      ? mapCellVolumes(
          cellLows,
          cellHighs,
          buildSlices("bid", data.bestBid, data.thresholds),
        )
      : cellLows.map(() => 0);
  const askVolumes =
    data.hasQuotes && data.bestAsk !== null
      ? mapCellVolumes(
          cellLows,
          cellHighs,
          buildSlices("ask", data.bestAsk, data.thresholds),
        )
      : cellLows.map(() => 0);

  const maxVolume = Math.max(0, ...bidVolumes, ...askVolumes);
  const cellW = plotW / columns;
  const cellInsetX = 1;
  const cellInsetY = 1;

  const toCells = (
    volumes: number[],
    rowY: number,
    side: HeatSide,
  ): HeatCell[] =>
    volumes.map((volume, col) => {
      const intensity = maxVolume > 0 ? Math.min(1, volume / maxVolume) : 0;
      return {
        col,
        x: plotX + col * cellW + cellInsetX,
        y: rowY + cellInsetY,
        w: Math.max(2, cellW - cellInsetX * 2),
        h: Math.max(2, rowH - cellInsetY * 2),
        priceLow: cellLows[col],
        priceHigh: cellHighs[col],
        priceMid: (cellLows[col] + cellHighs[col]) / 2,
        volume,
        intensity,
        color: heatCellColor(volume, maxVolume, side, data.hasQuotes),
        neutral: !data.hasQuotes || !(volume > 0),
      };
    });

  const tickCount = 5;
  const tickPrices = Array.from({ length: tickCount }, (_, i) =>
    domainMin + ((domainMax - domainMin) * i) / (tickCount - 1),
  );

  return {
    width,
    height,
    columns,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotX,
    plotY,
    plotW,
    plotH,
    rowGap,
    rowH,
    bidRowY,
    askRowY,
    domainMin,
    domainMax,
    data,
    bidCells: toCells(bidVolumes, bidRowY, "bid"),
    askCells: toCells(askVolumes, askRowY, "ask"),
    maxVolume,
    tickPrices,
  };
}

/**
 * Paints the model onto a 2D canvas context. The caller is responsible for
 * sizing the backing store and applying the device-pixel-ratio transform;
 * all coordinates here are CSS pixels.
 */
export function paintDepthHeatmap(
  ctx: CanvasRenderingContext2D,
  model: DepthHeatmapModel,
): void {
  const { width, height } = model;
  ctx.clearRect(0, 0, width, height);

  // Row tracks give the two sides a clearly separated lane.
  ctx.fillStyle = "rgba(255,255,255,0.035)";
  ctx.fillRect(model.plotX, model.bidRowY, model.plotW, model.rowH);
  ctx.fillRect(model.plotX, model.askRowY, model.plotW, model.rowH);

  const paintRow = (cells: HeatCell[]) => {
    for (const cell of cells) {
      ctx.fillStyle = cell.color;
      ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
    }
  };
  paintRow(model.bidCells);
  paintRow(model.askCells);

  // Y-axis row labels (买盘 / 卖盘).
  ctx.font = '600 11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = `rgb(${HEAT_BID_RGB.join(",")})`;
  ctx.fillText("买盘", model.padLeft - 8, model.bidRowY + model.rowH / 2);
  ctx.fillStyle = `rgb(${HEAT_ASK_RGB.join(",")})`;
  ctx.fillText("卖盘", model.padLeft - 8, model.askRowY + model.rowH / 2);

  if (model.data.hasQuotes) {
    // X-axis price ticks.
    ctx.font = '9px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = HEAT_AXIS_TEXT;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    for (const price of model.tickPrices) {
      const x = model.plotX + ((price - model.domainMin) / (model.domainMax - model.domainMin)) * model.plotW;
      ctx.fillText(formatAxisPrice(price), x, height - 8);
    }
  } else {
    // Explicit neutral "no quote" annotation inside the canvas.
    ctx.font = '600 15px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = "rgba(156,163,175,0.92)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      "无报价",
      model.plotX + model.plotW / 2,
      model.plotY + model.plotH / 2,
    );
  }
}
