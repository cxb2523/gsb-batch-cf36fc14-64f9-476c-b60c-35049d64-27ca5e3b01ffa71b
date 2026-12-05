import { describe, expect, it } from "vitest";
import {
  buildDepthHeatmapModel,
  buildHeatmapSignature,
  extractThresholds,
  heatCellColor,
  parseBandPercent,
  parseFillColor,
  paintDepthHeatmap,
  summarizeHeatmapData,
  HEAT_BG_RGB,
  type DepthHeatmapModel,
  type HeatCell,
} from "./depthHeatmap";

function bands() {
  return [
    { band: "1%", sell_units: 10, buy_units: 10 },
    { band: "5%", sell_units: 400, buy_units: 100 },
    { band: "10%", sell_units: 1000, buy_units: 1000 },
  ];
}

/** Composite an rgba/rgb fill over the dark canvas background and measure
 *  its color strength (distance from the background). */
function colorStrength(color: string): number {
  const parsed = parseFillColor(color);
  if (!parsed) return -1;
  const a = parsed.a;
  const r = parsed.r * a + HEAT_BG_RGB[0] * (1 - a);
  const g = parsed.g * a + HEAT_BG_RGB[1] * (1 - a);
  const b = parsed.b * a + HEAT_BG_RGB[2] * (1 - a);
  return Math.hypot(r - HEAT_BG_RGB[0], g - HEAT_BG_RGB[1], b - HEAT_BG_RGB[2]);
}

function assertMonotonicByVolume(cells: HeatCell[]) {
  const ordered = [...cells].sort((x, y) => x.volume - y.volume);
  let previous = -Infinity;
  for (const cell of ordered) {
    const strength = colorStrength(cell.color);
    expect(strength).toBeGreaterThanOrEqual(previous - 1e-9);
    previous = strength;
  }
}

describe("depthHeatmap band parsing", () => {
  it("parses percentage labels", () => {
    expect(parseBandPercent("1%")).toBe(1);
    expect(parseBandPercent("5 %")).toBe(5);
    expect(parseBandPercent("10.5%")).toBe(10.5);
    expect(parseBandPercent("")).toBeNull();
    expect(parseBandPercent(undefined)).toBeNull();
    expect(parseBandPercent("n/a")).toBeNull();
  });

  it("extracts sorted cumulative thresholds and tolerates duplicates", () => {
    const thresholds = extractThresholds([
      { band: "10%", buy_units: 9, sell_units: 9 },
      { band: "5%", buy_units: 4, sell_units: 4 },
      { band: "1%", buy_units: 1, sell_units: 1 },
      { band: "5%", buy_units: 7, sell_units: 7 },
      { band: "weird", buy_units: 99, sell_units: 99 },
    ]);
    expect(thresholds.map((t) => t.pct)).toEqual([1, 5, 10]);
    expect(thresholds[1].buyCumulative).toBe(7);
    expect(thresholds[1].sellCumulative).toBe(7);
  });

  it("treats zero/negative/undefined quotes as missing", () => {
    expect(summarizeHeatmapData({ bestBid: 100, bestAsk: 102 }).hasQuotes).toBe(true);
    expect(summarizeHeatmapData({ bestBid: 0, bestAsk: 102 }).hasQuotes).toBe(false);
    expect(summarizeHeatmapData({ bestBid: 100, bestAsk: undefined }).hasQuotes).toBe(false);
    expect(summarizeHeatmapData({ bestBid: -1, bestAsk: 102 }).hasQuotes).toBe(false);
    expect(summarizeHeatmapData({ bestBid: Number.NaN, bestAsk: 102 }).hasQuotes).toBe(false);
  });

  it("takes the 5% tradable quantities from the 5% band only", () => {
    const data = summarizeHeatmapData({ bestBid: 100, bestAsk: 102, bands: bands() });
    expect(data.bid5Volume).toBe(100);
    expect(data.ask5Volume).toBe(400);
  });
});

describe("depthHeatmap cache signature", () => {
  const base = { typeId: 2001, regionId: 10000002, bestBid: 100, bestAsk: 102, bands: bands() };

  it("is equal for equal content regardless of array identity", () => {
    const a = buildHeatmapSignature(base);
    const b = buildHeatmapSignature({ ...base, bands: bands() });
    expect(b).toBe(a);
  });

  it("changes when type_id or region_id changes", () => {
    const key = buildHeatmapSignature(base);
    expect(buildHeatmapSignature({ ...base, typeId: 2002 })).not.toBe(key);
    expect(buildHeatmapSignature({ ...base, regionId: 10000043 })).not.toBe(key);
  });

  it("changes when quotes or band volumes change", () => {
    const key = buildHeatmapSignature(base);
    expect(buildHeatmapSignature({ ...base, bestBid: 99 })).not.toBe(key);
    expect(buildHeatmapSignature({ ...base, bestAsk: 0 })).not.toBe(key);
    expect(
      buildHeatmapSignature({
        ...base,
        bands: [{ band: "5%", buy_units: 100, sell_units: 999 }],
      }),
    ).not.toBe(key);
  });
});

describe("heatCellColor monotonic mapping", () => {
  it("increases color strength with volume for both sides", () => {
    for (const side of ["bid", "ask"] as const) {
      const colors = [0, 1, 2, 4, 8, 16].map((v) => heatCellColor(v, 16, side, true));
      const strengths = colors.map(colorStrength);
      for (let i = 1; i < strengths.length; i++) {
        expect(strengths[i]).toBeGreaterThan(strengths[i - 1]);
      }
    }
  });

  it("returns neutral gray for zero volume or missing quotes", () => {
    const zero = heatCellColor(0, 10, "bid", true);
    const noQuote = heatCellColor(5, 10, "ask", false);
    for (const color of [zero, noQuote]) {
      const parsed = parseFillColor(color);
      expect(parsed).not.toBeNull();
      expect(Math.max(parsed!.r, parsed!.g, parsed!.b) - Math.min(parsed!.r, parsed!.g, parsed!.b)).toBeLessThanOrEqual(16);
      expect(parsed!.a).toBeCloseTo(0.16, 2);
    }
  });
});

describe("buildDepthHeatmapModel grid", () => {
  const model: DepthHeatmapModel = buildDepthHeatmapModel({
    width: 720,
    bestBid: 100,
    bestAsk: 102,
    bands: bands(),
  });

  it("produces 12 equal columns and two separated rows", () => {
    expect(model.bidCells).toHaveLength(12);
    expect(model.askCells).toHaveLength(12);
    expect(model.bidRowY).toBeLessThan(model.askRowY);
    for (const row of [model.bidCells, model.askCells]) {
      const ys = new Set(row.map((c) => c.y));
      expect(ys.size).toBe(1);
      for (let col = 1; col < row.length; col++) {
        expect(row[col].x).toBeGreaterThan(row[col - 1].x);
        expect(row[col].w).toBe(row[0].w);
      }
    }
    // Rows are vertically disjoint.
    expect(model.bidCells[0].y + model.bidCells[0].h).toBeLessThanOrEqual(model.askCells[0].y);
  });

  it("maps cell colors monotonically with mapped volume within each row", () => {
    assertMonotonicByVolume(model.bidCells);
    assertMonotonicByVolume(model.askCells);
    // The controlled sell book is much thicker than the buy book in the 5%
    // slice, so the strongest sell cell must be stronger than the strongest
    // buy cell under the shared global normalization.
    const maxBid = Math.max(...model.bidCells.map((c) => colorStrength(c.color)));
    const maxAsk = Math.max(...model.askCells.map((c) => colorStrength(c.color)));
    expect(maxAsk).toBeGreaterThan(maxBid);
  });

  it("keeps the domain anchored to bid -5% and ask +5%", () => {
    expect(model.domainMin).toBeCloseTo(95, 6);
    expect(model.domainMax).toBeCloseTo(107.1, 6);
  });

  it("renders neutral gray cells and a no-quote model when a quote is missing", () => {
    const missingBid = buildDepthHeatmapModel({
      width: 640,
      bestBid: 0,
      bestAsk: 102,
      bands: bands(),
    });
    expect(missingBid.data.hasQuotes).toBe(false);
    for (const cell of [...missingBid.bidCells, ...missingBid.askCells]) {
      expect(cell.neutral).toBe(true);
      const parsed = parseFillColor(cell.color)!;
      expect(parsed.a).toBeCloseTo(0.16, 2);
    }

    const missingAsk = buildDepthHeatmapModel({
      width: 640,
      bestBid: 100,
      bestAsk: null,
      bands: bands(),
    });
    expect(missingAsk.data.hasQuotes).toBe(false);
    expect(missingAsk.bidCells.every((c) => c.neutral)).toBe(true);
  });
});

describe("paintDepthHeatmap", () => {
  function mockCtx() {
    const texts: Array<{ text: string; x: number; y: number }> = [];
    const rects: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
    const ctx = {
      fillStyle: "",
      font: "",
      textAlign: "",
      textBaseline: "",
      clearRect: () => {},
      fillRect: (x: number, y: number, w: number, h: number) =>
        rects.push({ x, y, w, h, fillStyle: String(ctx.fillStyle) }),
      fillText: (text: string, x: number, y: number) => texts.push({ text, x, y }),
    } as unknown as CanvasRenderingContext2D;
    return { ctx, texts, rects };
  }

  it("draws the 买盘/卖盘 row labels and all 24 cells", () => {
    const model = buildDepthHeatmapModel({ width: 720, bestBid: 100, bestAsk: 102, bands: bands() });
    const { ctx, texts, rects } = mockCtx();
    paintDepthHeatmap(ctx, model);
    expect(texts.some((t) => t.text === "买盘")).toBe(true);
    expect(texts.some((t) => t.text === "卖盘")).toBe(true);
    // 2 row tracks + 12 bid cells + 12 ask cells.
    expect(rects).toHaveLength(26);
    const colors = new Set(rects.map((r) => r.fillStyle));
    for (const cell of [...model.bidCells, ...model.askCells]) {
      expect(colors.has(cell.color)).toBe(true);
    }
  });

  it("draws the 无报价 annotation in the missing-quote state", () => {
    const model = buildDepthHeatmapModel({ width: 720, bestBid: 0, bestAsk: 102, bands: bands() });
    const { ctx, texts } = mockCtx();
    paintDepthHeatmap(ctx, model);
    expect(texts.some((t) => t.text === "无报价")).toBe(true);
  });
});
