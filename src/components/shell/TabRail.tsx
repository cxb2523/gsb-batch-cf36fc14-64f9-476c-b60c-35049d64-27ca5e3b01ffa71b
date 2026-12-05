import React from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  Radio,
  CircuitBoard,
  Camera,
  Terminal,
  SlidersHorizontal,
  PanelRightClose,
  PanelRight,
  RefreshCw,
} from 'lucide-react';
import { useStudioStore } from '../../store/useStudioStore';
import { WORKSPACE_TAB_LABELS, WORKSPACE_TAB_ORDER, type WorkspaceTab } from '../../lib/workspace';
import { isTabSupportedByCaps, type StudioModeOverride } from '../../lib/studioSync';
import { cn } from '../../lib/utils';

interface TabItem {
  id: WorkspaceTab;
  index: number;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const TAB_ICONS: Record<WorkspaceTab, React.ComponentType<{ className?: string }>> = {
  telemetry: Activity,
  wireless: Radio,
  shield: CircuitBoard,
  framebuffer: Camera,
  console: Terminal,
  controls: SlidersHorizontal,
};

const TABS: TabItem[] = WORKSPACE_TAB_ORDER.map((id, idx) => ({
  id,
  index: idx + 1,
  label: WORKSPACE_TAB_LABELS[id],
  icon: TAB_ICONS[id],
}));

const NEXT_OVERRIDE: Record<StudioModeOverride, StudioModeOverride> = {
  auto: 'all',
  all: 'off',
  off: 'auto',
};

const OVERRIDE_LABEL: Record<StudioModeOverride, string> = {
  auto: 'Auto',
  all: 'All',
  off: 'Off',
};

interface TabRailProps {
  onProbeStudio?: () => void;
}

export const TabRail: React.FC<TabRailProps> = ({ onProbeStudio }) => {
  const activeTab = useStudioStore((s) => s.activeTab);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const unreadLogsCount = useStudioStore((s) => s.unreadLogsCount);
  const hasNewPixels = useStudioStore((s) => s.hasNewPixels);
  const hasNewRf = useStudioStore((s) => s.hasNewRf);
  const hasNewShield = useStudioStore((s) => s.hasNewShield);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const toggleInspector = useStudioStore((s) => s.toggleInspector);
  const status = useStudioStore((s) => s.status);
  const studioDevice = useStudioStore((s) => s.studioDevice);
  const studioModeOverride = useStudioStore((s) => s.studioModeOverride);
  const setStudioModeOverride = useStudioStore((s) => s.setStudioModeOverride);

  return (
    <div className="h-11 border-b border-white/[0.08] bg-[#09090b] px-4 flex items-center justify-between select-none overflow-x-auto scrollbar-none">
      <div role="tablist" aria-label="Workspace Tabs" className="flex items-center gap-1 min-w-max">
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          const Icon = tab.icon;
          const supportInfo = studioDevice ? isTabSupportedByCaps(tab.id, studioDevice.caps) : null;
          const isUnsupported = Boolean(supportInfo && !supportInfo.supported);

          return (
            <button
              key={tab.id}
              data-tab={tab.id}
              role="tab"
              aria-selected={isActive}
              type="button"
              title={
                isUnsupported && supportInfo?.reason
                  ? `${tab.index} · ${tab.label} — ${supportInfo.reason}`
                  : `${tab.index} · ${tab.label}`
              }
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'relative flex items-center gap-2 px-2.5 lg:px-3 py-1.5 rounded-lg text-xs font-medium transition-colors outline-none focus-visible:ring-1 focus-visible:ring-cyan-400',
                isActive
                  ? 'text-zinc-100 font-semibold'
                  : isUnsupported
                    ? 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-900/40'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/60'
              )}
            >
              {isActive && (
                <motion.div
                  layoutId="activeTabPill"
                  className="absolute inset-0 rounded-lg bg-zinc-800/80 border border-white/10 shadow-sm"
                  transition={{ type: 'spring', stiffness: 400, damping: 32 }}
                />
              )}

              <span className="relative z-10 flex items-center gap-1.5 lg:gap-2 min-w-0">
                <span className="font-mono text-[0.6875rem] text-zinc-500">{tab.index}</span>
                <Icon className={cn('w-3.5 h-3.5 shrink-0', isActive ? 'text-cyan-400' : 'text-zinc-400')} />
                <span className="max-w-[7.25rem] lg:max-w-none truncate">{tab.label}</span>

                {/* Badges */}
                {tab.id === 'console' && unreadLogsCount > 0 && !isActive && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[0.625rem] font-mono font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                    {unreadLogsCount > 999 ? '999+' : unreadLogsCount}
                  </span>
                )}

                {tab.id === 'framebuffer' && hasNewPixels && !isActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                )}

                {tab.id === 'wireless' && hasNewRf && !isActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                )}

                {tab.id === 'shield' && hasNewShield && !isActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2 pl-4 shrink-0">
        {status === 'connected' && studioDevice && (
          <button
            type="button"
            data-testid="studio-autosync-pill"
            onClick={() => setStudioModeOverride(NEXT_OVERRIDE[studioModeOverride])}
            title={`All-in-One Auto-Sync (${studioDevice.board}, MCU mode: ${studioDevice.mode}). Click to cycle Auto -> All -> Off.`}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono border transition-colors whitespace-nowrap',
              studioModeOverride === 'auto'
                ? 'bg-cyan-500/10 text-cyan-200 border-cyan-500/30 hover:bg-cyan-500/20'
                : studioModeOverride === 'all'
                  ? 'bg-amber-500/10 text-amber-200 border-amber-500/30 hover:bg-amber-500/20'
                  : 'bg-zinc-900 text-zinc-400 border-white/10 hover:text-zinc-200',
            )}
          >
            <span
              className={cn(
                'w-1.5 h-1.5 rounded-full shrink-0',
                studioModeOverride === 'auto'
                  ? 'bg-cyan-400'
                  : studioModeOverride === 'all'
                    ? 'bg-amber-400'
                    : 'bg-zinc-500',
              )}
            />
            <span className="max-w-[8rem] truncate">{studioDevice.board}</span>
            <span className="text-zinc-500">·</span>
            <span>{OVERRIDE_LABEL[studioModeOverride]}</span>
          </button>
        )}

        {status === 'connected' && !studioDevice && onProbeStudio && (
          <button
            type="button"
            data-testid="studio-probe-btn"
            onClick={onProbeStudio}
            title="Send one studio_hello probe to check if connected firmware supports All-in-One Auto-Sync"
            className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-zinc-400 hover:text-zinc-200 bg-zinc-900/60 hover:bg-zinc-800/80 border border-white/10 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3 h-3 text-cyan-400" />
            <span className="hidden md:inline">Sync</span>
          </button>
        )}

        {activeTab !== 'controls' && (
          <button
            type="button"
            onClick={toggleInspector}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors border',
              inspectorOpen
                ? 'bg-zinc-800/80 text-zinc-200 border-white/15'
                : 'bg-transparent text-zinc-500 hover:text-zinc-300 border-transparent hover:border-white/10'
            )}
            title="Toggle Contextual Inspector (Hotkey: ])"
          >
            {inspectorOpen ? (
              <PanelRightClose className="w-3.5 h-3.5 text-cyan-400" />
            ) : (
              <PanelRight className="w-3.5 h-3.5 text-zinc-400" />
            )}
            <span className="hidden sm:inline">Inspector</span>
            <kbd className="hidden sm:inline font-mono text-[0.625rem] px-1 py-0.2 bg-zinc-900 border border-white/10 rounded text-zinc-400">
              ]
            </kbd>
          </button>
        )}
      </div>
    </div>
  );
};
