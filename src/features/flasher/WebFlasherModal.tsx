import React, { Suspense, lazy, useEffect, useState } from 'react';
import { Code2, Loader2, X, Zap } from 'lucide-react';
import type { CodegenPlatform } from '../../lib/codegen';
import type {
  AcquiredFlashPort,
  ConnectionStatus,
  FlashPortReleaseOptions,
  FlashPortReleaseResult,
  UsbPortInfo,
} from '../../hooks/useWebSerial';
import type { SourceMode } from '../../store/useStudioStore';

const WebFlasherPanel = lazy(() => import('./WebFlasherPanel'));

export interface FlasherModalSession {
  status: ConnectionStatus;
  sourceMode: SourceMode;
  baudRate: number;
  usbPortInfo: UsbPortInfo | null;
  bridgeActivePort: string | null;
  acquirePortForFlash: () => Promise<AcquiredFlashPort | null>;
  releasePortFromFlash: (options?: FlashPortReleaseOptions) => Promise<FlashPortReleaseResult>;
  releaseBridgePort: () => void;
  reconnectUsb: (baudRate?: number) => Promise<boolean>;
  writeRedactedUsb: (
    wireLine: string,
    redactedDisplay: string,
  ) => Promise<{ ok: boolean; error?: string }>;
}

interface WebFlasherModalProps {
  isOpen: boolean;
  onClose: () => void;
  flasherSession?: FlasherModalSession;
  onOpenCodeTab?: (platform: CodegenPlatform) => void;
}

export const WebFlasherModal: React.FC<WebFlasherModalProps> = ({
  isOpen,
  onClose,
  flasherSession,
  onOpenCodeTab,
}) => {
  const [isFlashing, setIsFlashing] = useState(false);

  useEffect(() => {
    if (!isFlashing) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isFlashing]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isFlashing) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isFlashing, onClose]);

  if (!isOpen) return null;

  const handleSafeClose = () => {
    if (!isFlashing) {
      onClose();
    }
  };

  const handleSwitchToCode = (platform: CodegenPlatform) => {
    if (isFlashing) return;
    onClose();
    onOpenCodeTab?.(platform);
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={handleSafeClose}
    >
      <div
        className="bg-zinc-950 border border-white/10 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-white/5 bg-zinc-900/50">
          <div className="flex items-center gap-2.5 min-w-0">
            <Zap className="w-5 h-5 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-zinc-100 truncate">
                ESP Web Flasher &amp; NVS Wi-Fi
              </h2>
              <p className="text-xs text-zinc-400 truncate">
                Auto-detect &amp; flash All-in-One Studio across 7 ESP chips, or flash local .bin images over Web Serial
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenCodeTab && (
              <button
                type="button"
                disabled={isFlashing}
                onClick={() => handleSwitchToCode('esp32_all')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-zinc-900 text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium transition-colors"
                title="Open Auto Firmware Code Generator"
              >
                <Code2 className="w-3.5 h-3.5 text-accent-blue" />
                <span className="hidden sm:inline">Code Generator</span>
              </button>
            )}
            <button
              type="button"
              aria-label="Close flasher modal"
              disabled={isFlashing}
              onClick={handleSafeClose}
              title={isFlashing ? 'Cannot close while flashing firmware' : 'Close flasher modal'}
              className="text-zinc-500 hover:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors p-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-6 relative bg-[#0d0d0f]">
          <Suspense
            fallback={
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
                <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                Loading ESP Web Flasher UI...
              </div>
            }
          >
            <WebFlasherPanel
              flasherSession={flasherSession}
              isFlashing={isFlashing}
              onFlashingChange={setIsFlashing}
              onSwitchToCodeTab={onOpenCodeTab ? handleSwitchToCode : undefined}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
};
