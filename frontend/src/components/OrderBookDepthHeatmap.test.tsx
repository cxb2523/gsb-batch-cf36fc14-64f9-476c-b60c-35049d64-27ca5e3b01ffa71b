/* @vitest-environment jsdom */

import { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, render, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderBookDepthHeatmap } from "./OrderBookDepthHeatmap";
import {
  buildDepthHeatmapModel,
  parseFillColor,
  HEAT_BG_RGB,
  type HeatBandLike,
} from "./depthHeatmap";
import {
  fireLatestResize,
  installCanvasMock,
  installResizeObserverMock,
  latestResizeObserver,
  type MockCanvasCtx,
} from "./heatmapTestMocks";

const CONTROLLED_BANDS: HeatBandLike[] = [
  { band: "1%", sell_units: 10, buy_units: 10 },
  { band: "5%", sell_units: 400, buy_units: 100 },
  { band: "10%", sell_units: 1000, buy_units: 1000 },
];

function renderHeatmap(props: Partial<Parameters<typeof OrderBookDepthHeatmap>[0]> = {}) {
  return render(
    <OrderBookDepthHeatmap
      typeId={2001}
      regionId={10000002}
      bands={CONTROLLED_BANDS}
      bestBid={100}
      bestAsk={102}
      {...props}
    />,
  );
}

async function pumpWidth(width: number): Promise<void> {
  await act(async () => {
    fireLatestResize(width);
  });
}

async function expectDrawCount(canvas: HTMLCanvasElement, count: string): Promise<void> {
  await vi.waitFor(() => {
    expect(canvas.getAttribute("data-draw-count")).toBe(count);
  });
}

describe("OrderBookDepthHeatmap rendering", () => {
  let ctx: MockCanvasCtx;

  beforeEach(() => {
    ctx = installCanvasMock();
    installResizeObserverMock();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as Partial<typeof globalThis>).ResizeObserver;
  });

  it("paints two separated rows whose cell colors are monotonic in volume, plus annotations", async () => {
    const { getByTestId, getByText } = renderHeatmap();
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;

    await pumpWidth(720);
    await expectDrawCount(canvas, "1");

    // DOM annotations below the chart.
    expect(getByTestId("depth-heatmap-best-bid").textContent).toContain("100");
    expect(getByTestId("depth-heatmap-best-ask").textContent).toContain("102");
    const fivePct = getByTestId("depth-heatmap-five-pct").textContent ?? "";
    expect(fivePct).toContain("买 100");
    expect(fivePct).toContain("卖 400");
    expect(getByText("买盘 Bid")).toBeInTheDocument();
    expect(getByText("卖盘 Ask")).toBeInTheDocument();

    // Canvas drew the Chinese row labels.
    expect(ctx.__texts.some((t) => t.text === "买盘")).toBe(true);
    expect(ctx.__texts.some((t) => t.text === "卖盘")).toBe(true);

    // Match recorded cell rects against the deterministic model at 720px.
    const model = buildDepthHeatmapModel({
      width: 720,
      bestBid: 100,
      bestAsk: 102,
      bands: CONTROLLED_BANDS,
    });
    const allCells = [...model.bidCells, ...model.askCells];
    const cellKeys = new Set(
      allCells.map((cell) => `${cell.x},${cell.y},${cell.w},${cell.h}`),
    );
    const recordedCellRects = ctx.__rects.filter((r) =>
      cellKeys.has(`${r.x},${r.y},${r.w},${r.h}`),
    );
    expect(recordedCellRects).toHaveLength(24);

    const recordedByRect = new Map(
      ctx.__rects.map((r) => [`${r.x},${r.y},${r.w},${r.h}`, r.fillStyle]),
    );
    for (const cell of allCells) {
      const key = `${cell.x},${cell.y},${cell.w},${cell.h}`;
      expect(recordedByRect.get(key)).toBe(cell.color);
    }

    // Two rows are vertically separated and each row shares one y.
    const bidY = model.bidCells[0].y;
    const askY = model.askCells[0].y;
    expect(askY).toBeGreaterThan(bidY);
    expect(model.bidCells.every((c) => c.y === bidY)).toBe(true);
    expect(model.askCells.every((c) => c.y === askY)).toBe(true);
    expect(bidY + model.bidCells[0].h).toBeLessThanOrEqual(askY);

    // Monotonic color strength vs mapped volume for both rows.
    const strength = (color: string) => {
      const p = parseFillColor(color)!;
      // Composite translucent neutral fills over the dark canvas background
      // before measuring color strength.
      const r = p.r * p.a + HEAT_BG_RGB[0] * (1 - p.a);
      const g = p.g * p.a + HEAT_BG_RGB[1] * (1 - p.a);
      const b = p.b * p.a + HEAT_BG_RGB[2] * (1 - p.a);
      return Math.hypot(r - HEAT_BG_RGB[0], g - HEAT_BG_RGB[1], b - HEAT_BG_RGB[2]);
    };
    for (const cells of [model.bidCells, model.askCells]) {
      const sorted = [...cells].sort((a, b) => a.volume - b.volume);
      let prev = -1;
      for (const cell of sorted) {
        const s = strength(cell.color);
        expect(s).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = s;
      }
      const positive = cells.filter((c) => c.volume > 0);
      if (positive.length > 1) {
        const weakest = positive.reduce((a, b) => (a.volume < b.volume ? a : b));
        const strongest = positive.reduce((a, b) => (a.volume > b.volume ? a : b));
        expect(strength(strongest.color)).toBeGreaterThan(strength(weakest.color));
      }
    }
  });

  it("draws neutral gray cells and the 无报价 annotation when best bid is missing", async () => {
    const { getByTestId, queryByTestId } = renderHeatmap({ bestBid: 0 });
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;

    await pumpWidth(640);
    await expectDrawCount(canvas, "1");

    expect(getByTestId("depth-heatmap-no-quote").textContent).toContain("无报价");
    expect(getByTestId("depth-heatmap-best-bid").textContent).toContain("无报价");
    expect(
      queryByTestId("depth-heatmap-no-quote")?.textContent ?? "",
    ).toContain("无报价");
    expect(ctx.__texts.some((t) => t.text === "无报价")).toBe(true);

    const cellRects = ctx.__rects.filter((r) => r.fillStyle.includes("128"));
    expect(cellRects.length).toBe(24);
    for (const rect of cellRects) {
      const parsed = parseFillColor(rect.fillStyle)!;
      expect(parsed.a).toBeCloseTo(0.16, 2);
      expect(Math.max(parsed.r, parsed.g, parsed.b) - Math.min(parsed.r, parsed.g, parsed.b)).toBeLessThanOrEqual(16);
    }
  });

  it("treats a missing best ask the same way", async () => {
    const { getByTestId } = renderHeatmap({ bestAsk: null });
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;

    await pumpWidth(640);
    await expectDrawCount(canvas, "1");

    expect(getByTestId("depth-heatmap-no-quote").textContent).toContain("无报价");
    expect(getByTestId("depth-heatmap-best-ask").textContent).toContain("无报价");
  });
});

describe("OrderBookDepthHeatmap cache and resize", () => {
  let ctx: MockCanvasCtx;

  beforeEach(() => {
    ctx = installCanvasMock();
    installResizeObserverMock();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as Partial<typeof globalThis>).ResizeObserver;
  });

  it("reuses the bitmap for the same width and re-renders at a new width with invalidated cache", async () => {
    const { getByTestId, rerender } = renderHeatmap();
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;

    await pumpWidth(720);
    await expectDrawCount(canvas, "1");
    expect(canvas.width).toBe(720);

    // A duplicate resize callback with the same width must not repaint.
    await pumpWidth(720);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    // A parent re-render with the same props (memoized component) reuses too.
    rerender(
      <OrderBookDepthHeatmap
        typeId={2001}
        regionId={10000002}
        bands={CONTROLLED_BANDS}
        bestBid={100}
        bestAsk={102}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    // Clear recorded ops, then resize wider: cache must miss and repaint.
    ctx.__rects.length = 0;
    ctx.fillRect.mockClear();
    await pumpWidth(900);
    await expectDrawCount(canvas, "2");
    expect(canvas.width).toBe(900);

    const model = buildDepthHeatmapModel({
      width: 900,
      bestBid: 100,
      bestAsk: 102,
      bands: CONTROLLED_BANDS,
    });
    const newCell = model.bidCells[0];
    const recorded = ctx.__rects.find(
      (r) => r.x === newCell.x && r.y === newCell.y && r.w === newCell.w,
    );
    expect(recorded).toBeTruthy();
    // Old-width cell geometry (720px cell width) is gone from the new paint.
    const oldModel = buildDepthHeatmapModel({
      width: 720,
      bestBid: 100,
      bestAsk: 102,
      bands: CONTROLLED_BANDS,
    });
    const oldCell = oldModel.bidCells[0];
    expect(
      ctx.__rects.some((r) => r.w === oldCell.w && r.x === oldCell.x),
    ).toBe(false);
  });

  it("repaints when type_id or region_id changes but not for equal-content new arrays", async () => {
    const { getByTestId, rerender } = renderHeatmap();
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;
    await pumpWidth(720);
    await expectDrawCount(canvas, "1");

    // Equal content, new array identity -> signature unchanged -> cache hit.
    rerender(
      <OrderBookDepthHeatmap
        typeId={2001}
        regionId={10000002}
        bands={CONTROLLED_BANDS.map((b) => ({ ...b }))}
        bestBid={100}
        bestAsk={102}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    rerender(
      <OrderBookDepthHeatmap
        typeId={2002}
        regionId={10000002}
        bands={CONTROLLED_BANDS}
        bestBid={100}
        bestAsk={102}
      />,
    );
    await expectDrawCount(canvas, "2");

    rerender(
      <OrderBookDepthHeatmap
        typeId={2002}
        regionId={10000043}
        bands={CONTROLLED_BANDS}
        bestBid={100}
        bestAsk={102}
      />,
    );
    await expectDrawCount(canvas, "3");

    rerender(
      <OrderBookDepthHeatmap
        typeId={2002}
        regionId={10000043}
        bands={[{ band: "5%", buy_units: 5, sell_units: 5 }]}
        bestBid={100}
        bestAsk={102}
      />,
    );
    await expectDrawCount(canvas, "4");
  });

  it("does not repaint when an unrelated parent block is toggled", async () => {
    function Harness() {
      const [extraOpen, setExtraOpen] = useState(true);
      return (
        <div>
          <button
            type="button"
            data-testid="toggle-extra"
            onClick={() => setExtraOpen((v) => !v)}
          >
            Toggle other block
          </button>
          {extraOpen && <div data-testid="extra-block">Other section</div>}
          <OrderBookDepthHeatmap
            typeId={2001}
            regionId={10000002}
            bands={CONTROLLED_BANDS}
            bestBid={100}
            bestAsk={102}
          />
        </div>
      );
    }

    const { getByTestId, queryByTestId } = render(<Harness />);
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;
    await pumpWidth(720);
    await expectDrawCount(canvas, "1");

    await act(async () => {
      getByTestId("toggle-extra").click();
    });
    expect(queryByTestId("extra-block")).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    await act(async () => {
      getByTestId("toggle-extra").click();
    });
    expect(getByTestId("extra-block")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canvas.getAttribute("data-draw-count")).toBe("1");
  });
});

describe("OrderBookDepthHeatmap unmount lifecycle", () => {
  let ctx: MockCanvasCtx;

  beforeEach(() => {
    ctx = installCanvasMock();
    installResizeObserverMock();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as Partial<typeof globalThis>).ResizeObserver;
  });

  it("disconnects the observer and removes resize listener; stray resize after unmount does not paint", async () => {
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const { getByTestId, unmount } = renderHeatmap();
    const canvas = getByTestId("depth-heatmap-canvas") as HTMLCanvasElement;
    await pumpWidth(720);
    await expectDrawCount(canvas, "1");

    const observer = latestResizeObserver();
    const callsBeforeStray = ctx.fillRect.mock.calls.length;
    const drawCountBefore = canvas.getAttribute("data-draw-count");

    unmount();

    expect(observer.disconnect).toHaveBeenCalled();
    expect(removeSpy).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(document.body.querySelector('[data-testid="depth-heatmap-canvas"]')).toBeNull();

    // Simulate a late/stray resize event reaching the retired observer and
    // a window resize event after the panel is closed.
    await act(async () => {
      observer.callback([{ contentRect: { width: 1400, height: 176 } }]);
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(canvas.getAttribute("data-draw-count")).toBe(drawCountBefore);
    expect(ctx.fillRect.mock.calls.length).toBe(callsBeforeStray);
  });
});
