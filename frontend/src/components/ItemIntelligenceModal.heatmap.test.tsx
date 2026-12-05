/* @vitest-environment jsdom */

import { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "./Toast";
import { ItemIntelligenceModal } from "./ItemIntelligenceModal";
import type { ItemIntelligence } from "../lib/types";
import {
  fireLatestResize,
  installCanvasMock,
  installResizeObserverMock,
  latestResizeObserver,
  type MockCanvasCtx,
} from "./heatmapTestMocks";

const harnessData = vi.hoisted(() => {
  const intel = {
    type_id: 2001,
    type_name: "Controlled Tritium",
    volume: 12,
    group_id: 123,
    group_name: "Minerals",
    category_id: 4,
    market: {
      region_id: 10000002,
      region_name: "The Forge",
      best_ask: 102,
      best_ask_volume: 50,
      best_bid: 100,
      best_bid_volume: 30,
      spread: 2,
      spread_percent: 1.96,
      sell_order_count: 3,
      buy_order_count: 3,
      sell_units: 500,
      buy_units: 300,
      sell_value_isk: 51000,
      buy_value_isk: 30000,
      sell_units_within_5_pct: 400,
      buy_units_within_5_pct: 100,
      buy_pressure_pct: 25,
      liquidity_score: 80,
      estimated_spread_value: 800,
      depth_bands: [
        { band: "1%", sell_units: 10, sell_value_isk: 1020, buy_units: 10, buy_value_isk: 1000 },
        { band: "5%", sell_units: 400, sell_value_isk: 40800, buy_units: 100, buy_value_isk: 9900 },
        { band: "10%", sell_units: 1000, sell_value_isk: 102000, buy_units: 1000, buy_value_isk: 98000 },
      ],
    },
    history: {
      days: 30,
      avg_price: 100,
      avg_volume: 1000,
      avg_value_isk: 100000,
      low_price: 90,
      high_price: 110,
      price_change_pct: 2,
      volume_change_pct: 5,
      volatility_pct: 3,
      liquidity_days_5_pct: 28,
    },
    character: {
      assets: 0,
      active_buy_orders: 0,
      active_sell_orders: 0,
      asset_value_isk: 0,
      active_buy_isk: 0,
      active_sell_isk: 0,
      exposure_isk: 0,
      coverage_days: 0,
    },
    personal: {
      buy_quantity: 10,
      sell_quantity: 5,
      buy_isk: 1000,
      sell_isk: 520,
      matched_quantity: 5,
      realized_pnl: 20,
      realized_roi_pct: 2,
      turnover_isk: 1520,
      last_trade_date: "2026-12-01T10:00:00Z",
      archived_rows_used: 3,
    },
    peer: {
      scope: "group",
      label: "Group",
      archived_rows_used: 2,
      buy_quantity: 1,
      sell_quantity: 1,
      matched_quantity: 1,
      turnover_isk: 100,
      realized_pnl: 5,
      realized_roi_pct: 1,
    },
    edge: {
      label: "good_edge",
      score: 80,
      confidence_pct: 70,
      recommendation: "trade",
      max_position_units: 100,
      max_position_isk: 10000,
      daily_capacity: 50,
      reason: "ok",
    },
    restock: {
      signal: "good_edge",
      reason: "ok",
      suggested_action: "restock",
      recommended_max_units: 100,
      recommended_max_isk: 10000,
      current_coverage: 0,
      coverage_days: 1,
      target_coverage_days: 7,
      missing_units: 100,
      max_entry_price: 100,
      target_sell_price: 110,
      worst_case_exit_price: 90,
      min_spread_pct: 2,
      edge_score: 80,
      confidence_pct: 70,
      risk_flags: ["TEST_FLAG"],
    },
    recent_trades: [
      { date: "2026-12-03T00:00:00Z", side: "buy", quantity: 10, unit_price: 100, value_isk: 1000, location_name: "Jita" },
      { date: "2026-12-01T00:00:00Z", side: "sell", quantity: 50, unit_price: 102, value_isk: 5100, location_name: "Amarr" },
      { date: "2026-12-02T00:00:00Z", side: "buy", quantity: 5, unit_price: 99, value_isk: 495, location_name: "Dodixie" },
    ],
    warnings: ["Test warning"],
  } as unknown as ItemIntelligence;
  const searchResult = {
    type_id: 2001,
    type_name: "Controlled Tritium",
    volume: 12,
    group_id: 123,
    group_name: "Minerals",
    category_id: 4,
  };
  return { intel, searchResult };
});

vi.mock("../lib/api", () => ({
  getItemIntelligence: vi.fn(async () => harnessData.intel),
  searchItems: vi.fn(async () => [harnessData.searchResult]),
  openMarketInGame: vi.fn(async () => undefined),
}));

function ModalHarness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <ToastProvider>
      <ItemIntelligenceModal
        open={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
      />
    </ToastProvider>
  );
}

async function openControlledItem(user: ReturnType<typeof userEvent.setup>) {
  const input = await screen.findByPlaceholderText(
    "Search by item name or type ID",
  );
  await user.type(input, "tri");
  const result = await screen.findByText("Controlled Tritium");
  await user.click(result);
  const canvas = await screen.findByTestId(
    "depth-heatmap-canvas",
  ) as HTMLCanvasElement;
  await act(async () => {
    fireLatestResize(820);
  });
  await waitFor(() => {
    expect(canvas.getAttribute("data-draw-count")).toBe("1");
  });
  return canvas;
}

describe("ItemIntelligenceModal depth heatmap integration", () => {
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

  it("shows the API-driven heatmap annotations and keeps draw count stable across collapse and trade sorting", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ModalHarness onClose={onClose} />);

    const canvas = await openControlledItem(user);

    // Caption below the canvas uses only best_bid/best_ask and the 5% band.
    expect(screen.getByTestId("depth-heatmap-best-bid").textContent).toContain(
      "100",
    );
    expect(screen.getByTestId("depth-heatmap-best-ask").textContent).toContain(
      "102",
    );
    const fivePct = screen.getByTestId("depth-heatmap-five-pct").textContent ?? "";
    expect(fivePct).toContain("买 100");
    expect(fivePct).toContain("卖 400");

    // Collapse a different panel block (30d history).
    const historyToggle = screen.getByTestId("section-toggle-history-30d");
    await user.click(historyToggle);
    await waitFor(() => {
      expect(screen.queryByText("History days")).not.toBeInTheDocument();
    });
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    // Sort recent trades by quantity descending: the qty-50 row moves first.
    const sort = screen.getByTestId("recent-trades-sort") as HTMLSelectElement;
    const tradesTable = screen.getByTestId(
      "recent-trades-table",
    ) as HTMLTableElement;
    await user.selectOptions(sort, "qty-desc");
    let firstRow = tradesTable.querySelector("tbody tr") as HTMLTableRowElement;
    expect(firstRow.textContent).toContain("50");
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    // Sort by unit price descending: the price-102 row moves first.
    await user.selectOptions(sort, "price-desc");
    firstRow = tradesTable.querySelector("tbody tr") as HTMLTableRowElement;
    expect(firstRow.textContent).toContain("102");
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    // Re-expanding the history block still does not repaint.
    await user.click(historyToggle);
    await waitFor(() => {
      expect(screen.getByText("History days")).toBeInTheDocument();
    });
    expect(canvas.getAttribute("data-draw-count")).toBe("1");
    expect(ctx.__rects.length).toBe(26); // exactly one paint: 2 tracks + 24 cells
  });

  it("releases the canvas and resize listener when the panel closes; late resize never paints", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ModalHarness onClose={onClose} />);

    const canvas = await openControlledItem(user);
    const observer = latestResizeObserver();
    const callsBeforeClose = ctx.fillRect.mock.calls.length;
    expect(canvas.getAttribute("data-draw-count")).toBe("1");

    await user.click(screen.getByRole("button", { name: "Close dialog" }));

    await waitFor(() => {
      expect(
        screen.queryByTestId("depth-heatmap-canvas"),
      ).toBeNull();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(observer.disconnect).toHaveBeenCalled();
    expect(document.body.contains(canvas)).toBe(false);

    // Stray resize events after close must not trigger another paint.
    await act(async () => {
      observer.callback([{ contentRect: { width: 1400, height: 176 } }]);
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(canvas.getAttribute("data-draw-count")).toBe("1");
    expect(ctx.fillRect.mock.calls.length).toBe(callsBeforeClose);
  });
});
