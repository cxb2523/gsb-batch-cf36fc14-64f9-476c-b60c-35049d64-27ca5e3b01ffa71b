import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CircuitBoard,
  Code2,
  Download,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  SHIELD_MODULE_ORDER,
  SHIELD_PRESETS,
  VS_MAX_BUTTONS,
  VS_MAX_SHIELD_JSON_BYTES,
  buildShieldButtonCommand,
  type SensorEncodingMode,
  type ShieldModuleId,
  type ShieldPresetId,
  type ShieldSensorValues,
} from '../../lib/virtualShield';
import type { CodegenPlatform } from '../../lib/codegen';
import { useVirtualShieldStore } from '../../store/virtualShieldStore';
import { CharacterLcd } from './components/CharacterLcd';
import { SevenSegmentDisplay } from './components/SevenSegmentDisplay';
import { LedBank } from './components/LedBank';
import { ServoDial } from './components/ServoDial';
import { VirtualBuzzer } from './components/VirtualBuzzer';
import { PushButtonPad } from './components/PushButtonPad';
import { SensorInjectorPanel } from './components/SensorInjectorPanel';
import { cn } from '../../lib/utils';

interface VirtualShieldTabProps {
  isActive: boolean;
  isConnected: boolean;
  onSendButton: (line: string) => void;
  onScheduleSensors: (
    sensors: ShieldSensorValues,
    mode: SensorEncodingMode,
    rateHz: number,
  ) => void;
  onFlushSensorsNow: (sensors: ShieldSensorValues, mode: SensorEncodingMode) => void;
  onOpenCodeGen: (platform?: CodegenPlatform) => void;
}

const MODULE_LABELS: Record<ShieldModuleId, string> = {
  lcd: 'LCD',
  leds: 'LEDs',
  seg7: '7-Seg',
  servo: 'Servo',
  buttons: 'Buttons',
  sensors: 'Sensors',
  buzzer: 'Buzzer',
};

function downloadShieldJson(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const VirtualShieldTab: React.FC<VirtualShieldTabProps> = ({
  isActive,
  isConnected,
  onSendButton,
  onScheduleSensors,
  onFlushSensorsNow,
  onOpenCodeGen,
}) => {
  const layout = useVirtualShieldStore((s) => s.layout);
  const output = useVirtualShieldStore((s) => s.output);
  const buttonStates = useVirtualShieldStore((s) => s.buttonStates);
  const sensors = useVirtualShieldStore((s) => s.sensors);
  const sensorWaveforms = useVirtualShieldStore((s) => s.sensorWaveforms);
  const sensorAutoStream = useVirtualShieldStore((s) => s.sensorAutoStream);
  const buzzerMuted = useVirtualShieldStore((s) => s.buzzerMuted);
  const txPacketCount = useVirtualShieldStore((s) => s.txPacketCount);
  const lastTxLine = useVirtualShieldStore((s) => s.lastTxLine);

  const applyPreset = useVirtualShieldStore((s) => s.applyPreset);
  const importLayoutJson = useVirtualShieldStore((s) => s.importLayoutJson);
  const exportLayoutJson = useVirtualShieldStore((s) => s.exportLayoutJson);
  const toggleModule = useVirtualShieldStore((s) => s.toggleModule);
  const updateLayout = useVirtualShieldStore((s) => s.updateLayout);
  const setButtonState = useVirtualShieldStore((s) => s.setButtonState);
  const releaseAllButtons = useVirtualShieldStore((s) => s.releaseAllButtons);
  const setSensorValue = useVirtualShieldStore((s) => s.setSensorValue);
  const setSensors = useVirtualShieldStore((s) => s.setSensors);
  const setSensorWaveform = useVirtualShieldStore((s) => s.setSensorWaveform);
  const setSensorAutoStream = useVirtualShieldStore((s) => s.setSensorAutoStream);
  const setBuzzerMuted = useVirtualShieldStore((s) => s.setBuzzerMuted);
  const silenceBuzzer = useVirtualShieldStore((s) => s.silenceBuzzer);
  const resetOutputState = useVirtualShieldStore((s) => s.resetOutputState);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importNotice, setImportNotice] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!importNotice) return;
    const timer = setTimeout(() => setImportNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [importNotice]);

  const handleSetButton = useCallback(
    (index: number, pressed: boolean) => {
      const nextStates = setButtonState(index, pressed);
      if (!isConnected) return;
      const cmd = buildShieldButtonCommand(
        index,
        pressed,
        nextStates,
        layout.buttonCount,
        layout.buttonPolarity,
      );
      onSendButton(cmd);
    },
    [isConnected, layout.buttonCount, layout.buttonPolarity, onSendButton, setButtonState],
  );

  const handleReleaseAll = useCallback(() => {
    const releasedIndices = releaseAllButtons();
    if (!isConnected || releasedIndices.length === 0) return;
    const releasedStates = Array<boolean>(VS_MAX_BUTTONS).fill(false);
    for (const idx of releasedIndices) {
      const cmd = buildShieldButtonCommand(
        idx,
        false,
        releasedStates,
        layout.buttonCount,
        layout.buttonPolarity,
      );
      onSendButton(cmd);
    }
  }, [isConnected, layout.buttonCount, layout.buttonPolarity, onSendButton, releaseAllButtons]);

  const handleExportShield = () => {
    const json = exportLayoutJson();
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadShieldJson(`virtual_shield_${layout.presetId}_${dateStamp}.shield.json`, json);
    setImportNotice({ kind: 'ok', text: 'Exported .shield.json board layout.' });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > VS_MAX_SHIELD_JSON_BYTES) {
      setImportNotice({
        kind: 'error',
        text: `Rejected layout file: size exceeds ${VS_MAX_SHIELD_JSON_BYTES} bytes limit.`,
      });
      return;
    }

    try {
      const text = await file.text();
      const ok = importLayoutJson(text);
      if (ok) {
        setImportNotice({ kind: 'ok', text: `Loaded layout "${file.name}".` });
      } else {
        setImportNotice({
          kind: 'error',
          text: 'Invalid or unsafe .shield.json file rejected (schema or forbidden key check failed).',
        });
      }
    } catch {
      setImportNotice({ kind: 'error', text: 'Unable to read layout file.' });
    }
  };

  const enabled = layout.enabledModules;
  const hasAnyOutput =
    enabled.lcd || enabled.seg7 || enabled.servo || enabled.leds || enabled.buzzer;
  const hasAnyInput = enabled.buttons || enabled.sensors;
  const hasAnyModule = hasAnyOutput || hasAnyInput;
  const currentPreset = SHIELD_PRESETS.find((p) => p.id === layout.presetId) ?? SHIELD_PRESETS[0];

  return (
    <div className="h-full w-full flex flex-col bg-[#09090b] text-zinc-100 overflow-hidden">
      {/* Top Toolbar */}
      <div className="shrink-0 border-b border-white/10 bg-[#111113] px-4 py-2.5 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/25 flex items-center justify-center shrink-0">
              <CircuitBoard className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100 truncate">
                  Virtual Shield (HIL)
                </h2>
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded text-[10px] font-mono border shrink-0',
                    isConnected
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-white/10 bg-zinc-900 text-zinc-400',
                  )}
                >
                  {isConnected ? 'LINK READY' : 'OFFLINE'}
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 truncate">{currentPreset.description}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label className="sr-only" htmlFor="shield-preset-select">
              Virtual Shield Preset
            </label>
            <select
              id="shield-preset-select"
              value={layout.presetId}
              onChange={(e) => applyPreset(e.target.value as ShieldPresetId)}
              className="rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-200 focus:outline-none focus:border-cyan-500/50"
            >
              {SHIELD_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </select>

            <span className="px-2 py-1 rounded-lg border border-white/10 bg-zinc-950 text-[11px] font-mono text-zinc-400">
              RX {output.rxPacketCount} · TX {txPacketCount}
            </span>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.shield.json,application/json"
              className="hidden"
              onChange={handleImportFile}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 bg-zinc-900 text-xs text-zinc-300 hover:bg-zinc-800 transition-colors"
              title="Import .shield.json board layout"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Import</span>
            </button>

            <button
              type="button"
              onClick={handleExportShield}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 bg-zinc-900 text-xs text-zinc-300 hover:bg-zinc-800 transition-colors"
              title="Export .shield.json board layout"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Export</span>
            </button>

            <button
              type="button"
              onClick={() => {
                silenceBuzzer();
                resetOutputState();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 bg-zinc-900 text-xs text-zinc-300 hover:bg-zinc-800 transition-colors"
              title="Clear LCD/LED/7-Seg/Servo/Buzzer output state"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Clear</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onOpenCodeGen(layout.presetId === 'iot_sensor' ? 'shield_arduino' : 'shield_stm32')
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-cyan-500/30 bg-zinc-900 text-xs font-medium text-cyan-300 hover:bg-cyan-500/15 transition-colors"
              title="Open firmware template generator"
            >
              <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Firmware</span>
            </button>
          </div>
        </div>

        {/* 7-Module Visibility Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Virtual Shield module toggles"
            className="flex flex-wrap items-center gap-1.5"
          >
            {SHIELD_MODULE_ORDER.map((modId) => {
              const active = Boolean(enabled[modId]);
              return (
                <button
                  key={modId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleModule(modId)}
                  className={cn(
                    'px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors',
                    active
                      ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
                      : 'border-white/10 bg-zinc-950 text-zinc-500 hover:text-zinc-300',
                  )}
                >
                  {MODULE_LABELS[modId]}
                </button>
              );
            })}
          </div>

          {lastTxLine && (
            <span
              className="text-[11px] font-mono text-zinc-500 truncate max-w-full sm:max-w-xs"
              title={lastTxLine}
            >
              TX: {lastTxLine.trim()}
            </span>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-4">
        {importNotice && (
          <div
            role={importNotice.kind === 'error' ? 'alert' : 'status'}
            className={cn(
              'rounded-xl border px-3 py-2 text-xs flex items-center gap-2',
              importNotice.kind === 'error'
                ? 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200',
            )}
          >
            {importNotice.kind === 'error' && (
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" aria-hidden="true" />
            )}
            <span>{importNotice.text}</span>
          </div>
        )}

        {!isConnected && (
          <div className="rounded-xl border border-white/10 bg-[#111113] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
            <span>
              Connect a board via Web Serial or test live with{' '}
              <span className="font-mono text-cyan-300">Bridge → sim://virtual_shield</span>.
            </span>
            <button
              type="button"
              onClick={() =>
                onOpenCodeGen(layout.presetId === 'iot_sensor' ? 'shield_arduino' : 'shield_stm32')
              }
              className="text-cyan-300 hover:text-cyan-200 font-medium underline underline-offset-4"
            >
              Generate HAL Firmware
            </button>
          </div>
        )}

        {!hasAnyModule ? (
          <div className="min-h-[260px] flex items-center justify-center">
            <div className="max-w-sm rounded-2xl border border-white/10 bg-[#111113] p-6 text-center space-y-3">
              <p className="text-sm font-medium text-zinc-200">
                All Virtual Shield modules are hidden
              </p>
              <p className="text-xs text-zinc-400">
                Enable modules from the strip above or restore the Lab Starter Shield preset.
              </p>
              <button
                type="button"
                onClick={() => applyPreset('lab_starter')}
                className="px-3.5 py-1.5 rounded-xl bg-cyan-500/15 border border-cyan-500/35 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 transition-colors"
              >
                Restore Lab Starter
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Output Hardware Rack */}
            {hasAnyOutput && (
              <div
                className={cn(
                  'flex flex-col gap-4',
                  hasAnyInput ? 'lg:col-span-7' : 'lg:col-span-12',
                )}
              >
                {enabled.lcd && (
                  <CharacterLcd
                    rows={output.lcdRows}
                    size={layout.lcdSize}
                    theme={layout.lcdTheme}
                    backlight={output.lcdBacklight}
                    cursorRow={output.lcdCursorRow}
                    cursorCol={output.lcdCursorCol}
                    cursorVisible={output.lcdCursorVisible}
                    blink={output.lcdBlink}
                    onSizeChange={(lcdSize) => updateLayout({ lcdSize })}
                    onThemeChange={(lcdTheme) => updateLayout({ lcdTheme })}
                  />
                )}

                {(enabled.seg7 || enabled.servo) && (
                  <div
                    className={cn(
                      'grid gap-4',
                      enabled.seg7 && enabled.servo ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1',
                    )}
                  >
                    {enabled.seg7 && (
                      <SevenSegmentDisplay
                        value={output.seg7}
                        digits={layout.seg7Digits}
                        onDigitsChange={(seg7Digits) => updateLayout({ seg7Digits })}
                      />
                    )}
                    {enabled.servo && <ServoDial deg={output.servoDeg} />}
                  </div>
                )}

                {(enabled.leds || enabled.buzzer) && (
                  <div
                    className={cn(
                      'grid gap-4',
                      enabled.leds && enabled.buzzer ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1',
                    )}
                  >
                    {enabled.leds && (
                      <LedBank
                        leds={output.leds}
                        ledCount={layout.ledCount}
                        showRgbLed={layout.showRgbLed}
                        rgb={output.rgb}
                        onLedCountChange={(ledCount) => updateLayout({ ledCount })}
                        onToggleRgb={(showRgbLed) => updateLayout({ showRgbLed })}
                      />
                    )}
                    {enabled.buzzer && (
                      <VirtualBuzzer
                        freq={output.buzzer.freq}
                        on={output.buzzer.on}
                        muted={buzzerMuted}
                        isConnected={isConnected}
                        isActiveTab={isActive}
                        onToggleMute={() => setBuzzerMuted(!buzzerMuted)}
                        onSilence={silenceBuzzer}
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Input Injection Rack */}
            {hasAnyInput && (
              <div
                className={cn(
                  'flex flex-col gap-4',
                  hasAnyOutput ? 'lg:col-span-5' : 'lg:col-span-12',
                )}
              >
                {enabled.buttons && (
                  <PushButtonPad
                    buttonStates={buttonStates}
                    buttonCount={layout.buttonCount}
                    polarity={layout.buttonPolarity}
                    mode={layout.buttonMode}
                    isActiveTab={isActive}
                    isConnected={isConnected}
                    onButtonCountChange={(buttonCount) => updateLayout({ buttonCount })}
                    onPolarityChange={(buttonPolarity) => updateLayout({ buttonPolarity })}
                    onModeChange={(buttonMode) => updateLayout({ buttonMode })}
                    onSetButton={handleSetButton}
                    onReleaseAll={handleReleaseAll}
                  />
                )}

                {enabled.sensors && (
                  <SensorInjectorPanel
                    sensors={sensors}
                    waveforms={sensorWaveforms}
                    sensorMode={layout.sensorMode}
                    sensorRateHz={layout.sensorRateHz}
                    autoStream={sensorAutoStream}
                    isConnected={isConnected}
                    onSensorModeChange={(sensorMode) => updateLayout({ sensorMode })}
                    onRateChange={(sensorRateHz) => updateLayout({ sensorRateHz })}
                    onToggleAutoStream={setSensorAutoStream}
                    onSensorChange={setSensorValue}
                    onSensorsBatchChange={setSensors}
                    onWaveformChange={setSensorWaveform}
                    onScheduleSensors={onScheduleSensors}
                    onFlushSensorsNow={onFlushSensorsNow}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
