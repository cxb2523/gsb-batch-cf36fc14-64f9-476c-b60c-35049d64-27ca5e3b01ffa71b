import { vi } from "vitest";

/**
 * Test doubles for the Canvas 2D context and ResizeObserver that jsdom does
 * not provide. Records fillRect geometry + the fillStyle active at call time
 * so tests can assert the painted grid without a real rasterizer.
 */

export interface RecordedRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fillStyle: string;
}

export interface RecordedText {
  text: string;
  x: number;
  y: number;
}

export interface MockCanvasCtx {
  fillStyle: string;
  strokeStyle: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  lineWidth: number;
  __rects: RecordedRect[];
  __texts: RecordedText[];
  setTransform: ReturnType<typeof vi.fn>;
  clearRect: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
  fillText: ReturnType<typeof vi.fn>;
  strokeRect: ReturnType<typeof vi.fn>;
  strokeText: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  closePath: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  measureText: ReturnType<typeof vi.fn>;
}

export function createMockCanvasCtx(): MockCanvasCtx {
  const ctx: MockCanvasCtx = {
    fillStyle: "",
    strokeStyle: "",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    lineWidth: 1,
    __rects: [],
    __texts: [],
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      ctx.__rects.push({ x, y, w, h, fillStyle: String(ctx.fillStyle) });
    }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      ctx.__texts.push({ text: String(text), x, y });
    }),
    strokeRect: vi.fn(),
    strokeText: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    measureText: vi.fn(() => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })),
  };
  return ctx;
}

/** Patches HTMLCanvasElement#getContext to return the shared mock ctx. */
export function installCanvasMock(): MockCanvasCtx {
  const ctx = createMockCanvasCtx();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function mockGetContext(type: string) {
      if (type === "2d") return ctx as unknown as CanvasRenderingContext2D;
      return null;
    },
  );
  return ctx;
}

export interface MockROEntry {
  contentRect: { width: number; height: number };
}

type ROCallback = (entries: MockROEntry[]) => void;

export class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ROCallback;
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();

  constructor(callback: ROCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  static reset(): void {
    MockResizeObserver.instances = [];
  }
}

/** Replaces global ResizeObserver with the controllable mock. */
export function installResizeObserverMock(): typeof MockResizeObserver {
  MockResizeObserver.reset();
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: MockResizeObserver,
  });
  return MockResizeObserver;
}

/** Fires the most recently created observer's callback with a new size. */
export function fireLatestResize(width: number, height = 176): MockResizeObserver {
  const instance =
    MockResizeObserver.instances[MockResizeObserver.instances.length - 1];
  if (!instance) throw new Error("No MockResizeObserver instance was created");
  instance.callback([{ contentRect: { width, height } }]);
  return instance;
}

export function latestResizeObserver(): MockResizeObserver {
  const instance =
    MockResizeObserver.instances[MockResizeObserver.instances.length - 1];
  if (!instance) throw new Error("No MockResizeObserver instance was created");
  return instance;
}
