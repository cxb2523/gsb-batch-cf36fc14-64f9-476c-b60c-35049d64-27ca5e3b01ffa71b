import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOTKEY_TO_TAB,
  WORKSPACE_TAB_LABELS,
  WORKSPACE_TAB_ORDER,
  parseWorkspaceProfile,
  serializeWorkspaceProfile,
} from '../src/lib/workspace.ts';
import { migrateControls } from '../src/features/controls/controlsMigration.ts';
import { parseSerialPayloadDetailed } from '../src/lib/parser.ts';
import {
  ShieldTxScheduler,
  VS_MAX_BUZZER_FREQ_HZ,
  VS_MAX_LINE_LEN,
  VS_MIN_BUZZER_FREQ_HZ,
  applyVirtualShieldBatch,
  applyVirtualShieldPatch,
  buildShieldButtonCommand,
  buildShieldButtonPayload,
  buildShieldSensorsCommand,
  computeButtonMask,
  createInitialShieldOutputState,
  encodeShieldSensorsPayload,
  evaluateSensorWaveform,
  getPresetLayout,
  parseSeg7Cells,
  parseShieldLayoutJson,
  parseVirtualShieldEvent,
  serializeShieldLayoutJson,
  servoDegToPulseUs,
} from '../src/lib/virtualShield.ts';
import { useVirtualShieldStore } from '../src/store/virtualShieldStore.ts';
import { VirtualMcuSimulator } from '../bridge/virtualMcu.ts';
import { SerialMultiplexer } from '../bridge/serialMux.ts';
import { ALLOWED_SIM_SCENARIOS } from '../bridge/httpServer.ts';
import {
  ARDUINO_DIGITAL_PINS,
  ARDUINO_PWM_PINS,
  ESP32_ADC1_PINS,
  PICO_ADC_PINS,
  escapeEsp32JsonBytes,
  generateArduinoCode,
  generateArduinoPlotterCode,
  generateEsp32WirelessRfCode,
  generateMicroPythonCode,
  generateSTM32Code,
  generateVirtualShieldArduinoCode,
  generateVirtualShieldCode,
  generateVirtualShieldMicroPythonCode,
  generateVirtualShieldSTM32Code,
} from '../src/lib/codegen/index.ts';

describe('v3.6.0 Task 1: Tab #1-#6 order, hotkeys, and pinTo migration', () => {
  it('orders workspace tabs as #1 telemetry .. #6 controls with hotkeys 1..6', () => {
    assert.deepEqual(WORKSPACE_TAB_ORDER, [
      'telemetry',
      'wireless',
      'shield',
      'framebuffer',
      'console',
      'controls',
    ]);
    assert.equal(HOTKEY_TO_TAB['1'], 'telemetry');
    assert.equal(HOTKEY_TO_TAB['2'], 'wireless');
    assert.equal(HOTKEY_TO_TAB['3'], 'shield');
    assert.equal(HOTKEY_TO_TAB['4'], 'framebuffer');
    assert.equal(HOTKEY_TO_TAB['5'], 'console');
    assert.equal(HOTKEY_TO_TAB['6'], 'controls');
    assert.equal(WORKSPACE_TAB_LABELS.shield, 'Virtual Shield');
  });

  it('preserves wireless and shield pinTo tabs in controlsMigration and workspace persistence', () => {
    const migrated = migrateControls([
      { id: 'RF_SCAN', type: 'button', pinTo: ['wireless'] },
      { id: 'SHIELD_RST', type: 'button', pinTo: ['shield', 'telemetry'] },
      { id: '__proto__', type: 'button', pinTo: ['shield'] },
    ]);
    assert.equal(migrated.length, 2);
    assert.deepEqual(migrated[0].pinTo, ['wireless']);
    assert.deepEqual(migrated[1].pinTo, ['shield', 'telemetry']);

    // Backward compatible with legacy v3.2 / v3.4 profiles + v3.6 'shield'
    const profileJson = serializeWorkspaceProfile({
      baudRate: 115200,
      controls: migrated,
      widgetPrefs: {},
      activeTab: 'shield',
    });
    const parsed = parseWorkspaceProfile(profileJson);
    assert.ok(parsed);
    assert.equal(parsed.activeTab, 'shield');
    assert.deepEqual(parsed.controls[0].pinTo, ['wireless']);
    assert.deepEqual(parsed.controls[1].pinTo, ['shield', 'telemetry']);

    const legacyV32 = parseWorkspaceProfile(
      JSON.stringify({
        version: '3.2',
        name: 'Legacy',
        exportedAt: '2026-01-01T00:00:00Z',
        baudRate: 115200,
        activeTab: 'framebuffer',
        controls: [{ id: 'cam_yaw', type: 'slider', pinTo: ['framebuffer'] }],
        widgetPrefs: {},
      }),
    );
    assert.ok(legacyV32);
    assert.equal(legacyV32.activeTab, 'framebuffer');
    assert.deepEqual(legacyV32.controls[0].pinTo, ['framebuffer']);
  });
});

describe('v3.6.0 Task 2: Virtual Shield protocol parser, LCD engine, ADC math & security', () => {
  it('isolates "vs" object envelopes from Tab 1 telemetry parser while preserving scalar {"vs":5.0}', () => {
    const vsPackets = [
      '{"vs":{"lcd":["Temp: 28.5 C","FAN: ON"]}}',
      '{"vs":{"leds":[1,0,1,0],"rgb":[255,96,0]}}',
      '{"vs":{"seg7":"12.34","servo":90,"buzzer":{"freq":1000,"on":true}}}',
      '{"vs":{"lcd":{"op":"print","row":1,"col":2,"text":"Hi"}}}',
    ];
    for (const line of vsPackets) {
      assert.equal(parseSerialPayloadDetailed(line), null, `Expected null for ${line}`);
    }

    const analogSupply = parseSerialPayloadDetailed('{"vs":5.0,"i":0.42}');
    assert.ok(analogSupply !== null);
    assert.equal(analogSupply.values.vs, 5.0);
    assert.equal(analogSupply.values.i, 0.42);
  });

  it('rejects oversized lines, __proto__ pollution, and NaN/Infinity while stripping control chars & clamping', () => {
    const huge = `{"vs":{"seg7":"${'1'.repeat(VS_MAX_LINE_LEN)}"}}`;
    assert.equal(parseVirtualShieldEvent(huge), null);

    const polluted = '{"vs":{"__proto__":{"pwn":true},"leds":[1,0,1,0]}}';
    assert.equal(parseVirtualShieldEvent(polluted), null);
    assert.equal(parseSerialPayloadDetailed(polluted), null);

    const sanitized = parseVirtualShieldEvent(
      JSON.stringify({
        vs: {
          lcd: ['Temp:\x00\x1b[31m 28\u202e°C', 'Row2'],
          rgb: [-10, 300, 128.6],
          servo: 245,
          buzzer: { freq: 99999, on: true },
        },
      }),
    );
    assert.ok(sanitized);
    assert.deepEqual(sanitized.rgb, [0, 255, 129]);
    assert.equal(sanitized.servoDeg, 180);
    assert.equal(sanitized.buzzer?.freq, VS_MAX_BUZZER_FREQ_HZ);
    assert.equal(sanitized.buzzer?.on, true);
    assert.ok(sanitized.lcd && sanitized.lcd.kind === 'replace');
    assert.equal(sanitized.lcd.lines[0], 'Temp:[31m 28°C');

    const lowFreq = parseVirtualShieldEvent('{"vs":{"buzzer":{"freq":5,"on":true}}}');
    assert.ok(lowFreq?.buzzer);
    assert.equal(lowFreq.buzzer.freq, VS_MIN_BUZZER_FREQ_HZ);
    assert.equal(lowFreq.buzzer.on, true);

    assert.equal(parseVirtualShieldEvent('{"vs":{"servo":null}}'), null);
  });

  it('handles LCD array overwrite vs HD44780 op:"print" in-place update & scroll/clear', () => {
    let state = createInitialShieldOutputState('16x2');
    const p1 = parseVirtualShieldEvent('{"vs":{"lcd":["Temp: 28.5 C","FAN: ON  PWM:80%"]}}');
    assert.ok(p1);
    state = applyVirtualShieldPatch(state, p1, '16x2', 100);
    assert.equal(state.lcdRows[0], 'Temp: 28.5 C    ');
    assert.equal(state.lcdRows[1], 'FAN: ON  PWM:80%');

    const p2 = parseVirtualShieldEvent('{"vs":{"lcd":{"op":"print","row":1,"col":5,"text":"OFF"}}}');
    assert.ok(p2);
    state = applyVirtualShieldPatch(state, p2, '16x2', 200);
    assert.equal(state.lcdRows[0], 'Temp: 28.5 C    ');
    assert.equal(state.lcdRows[1], 'FAN: OFF PWM:80%');

    const p3 = parseVirtualShieldEvent('{"vs":{"lcd":{"op":"scroll_left"}}}');
    assert.ok(p3);
    state = applyVirtualShieldPatch(state, p3, '16x2', 300);
    assert.equal(state.lcdRows[0], 'emp: 28.5 C     ');
    assert.equal(state.lcdRows[1], 'AN: OFF PWM:80% ');

    const p4 = parseVirtualShieldEvent('{"vs":{"lcd":{"op":"clear"}}}');
    assert.ok(p4);
    state = applyVirtualShieldPatch(state, p4, '16x2', 400);
    assert.deepEqual(state.lcdRows, ['                ', '                ']);
  });

  it('supports led_mask, leds array, 7-seg decimal point attachment, and servo pulse width', () => {
    const patch = parseVirtualShieldEvent('{"vs":{"led_mask":11,"seg7":"12.34","servo":90}}');
    assert.ok(patch);
    const state = applyVirtualShieldBatch(createInitialShieldOutputState('16x2'), [patch], '16x2', 10);
    assert.deepEqual(state.leds, [true, true, false, true, false, false, false, false]);
    assert.equal(state.servoDeg, 90);
    assert.equal(servoDegToPulseUs(0), 500);
    assert.equal(servoDegToPulseUs(90), 1500);
    assert.equal(servoDegToPulseUs(180), 2500);

    const cells = parseSeg7Cells('12.34', 4);
    assert.deepEqual(cells, [
      { char: '1', dp: false, colon: false },
      { char: '2', dp: true, colon: false },
      { char: '3', dp: false, colon: false },
      { char: '4', dp: false, colon: false },
    ]);

    const padded = parseSeg7Cells('5.2', 4);
    assert.deepEqual(padded, [
      { char: ' ', dp: false, colon: false },
      { char: ' ', dp: false, colon: false },
      { char: '5', dp: true, colon: false },
      { char: '2', dp: false, colon: false },
    ]);
  });

  it('builds canonical vs_in button payloads with exact Active-High and Active-Low pin-level masks', () => {
    // Active-High
    assert.equal(computeButtonMask([false, false, false, false], 4, 'high'), 0x00);
    assert.equal(computeButtonMask([true, false, true, false], 4, 'high'), 0x05);
    const highCmd = buildShieldButtonCommand(0, true, [true, false, false, false], 4, 'high');
    assert.equal(highCmd, '{"vs_in":{"btn":0,"state":1,"mask":1,"pol":"high"}}\n');

    // Active-Low (GPIO_PULLUP: released=1, pressed=0)
    assert.equal(computeButtonMask([false, false, false, false], 4, 'low'), 0x0f);
    assert.equal(computeButtonMask([true, false, false, false], 4, 'low'), 0x0e);
    assert.equal(computeButtonMask([false, false, false, false, false, false, false, false], 8, 'low'), 0xff);
    assert.equal(computeButtonMask([true, false, false, false, false, false, false, false], 8, 'low'), 0xfe);

    const lowPayload = buildShieldButtonPayload(0, true, [true, false, false, false], 4, 'low');
    assert.deepEqual(lowPayload, { btn: 0, state: 0, mask: 0x0e, pol: 'low' });
  });

  it('converts phys / adc12 / adc10 flat vs_in payloads accurately while preserving digital hum & dist (+ echo_us)', () => {
    const sensors = { temp: 28.5, hum: 62.0, lux: 450, dist: 24.5, p0: 50, p1: 25 };

    const phys = encodeShieldSensorsPayload(sensors, 'phys');
    assert.deepEqual(phys, {
      mode: 'phys',
      temp: 28.5,
      hum: 62.0,
      lux: 450,
      dist: 24.5,
      p0: 50,
      p1: 25,
    });

    const adc12 = encodeShieldSensorsPayload(sensors, 'adc12');
    assert.deepEqual(adc12, {
      mode: 'adc12',
      temp: 354,
      hum: 62.0,
      lux: 1843,
      dist: 24.5,
      echo_us: 1426,
      p0: 2048,
      p1: 1024,
    });

    const adc10 = encodeShieldSensorsPayload(sensors, 'adc10');
    assert.deepEqual(adc10, {
      mode: 'adc10',
      temp: 58,
      hum: 62.0,
      lux: 460,
      dist: 24.5,
      echo_us: 1426,
      p0: 512,
      p1: 256,
    });

    // Negative LM35 temp clamps >= 0 in ADC modes while remaining signed in phys
    const coldAdc12 = encodeShieldSensorsPayload({ ...sensors, temp: -8 }, 'adc12');
    assert.equal(coldAdc12.temp, 0);
    const coldPhys = encodeShieldSensorsPayload({ ...sensors, temp: -8 }, 'phys');
    assert.equal(coldPhys.temp, -8);

    const line = buildShieldSensorsCommand(sensors, 'adc12');
    assert.ok(line.startsWith('{"vs_in":{"mode":"adc12"') && line.endsWith('}\n'));
    assert.equal(parseSerialPayloadDetailed(line), null);
  });

  it('evaluates bounded sensor waveforms and blocks prototype pollution in *.shield.json', () => {
    for (const wf of ['manual', 'sine', 'ramp', 'step', 'noise'] as const) {
      const val = evaluateSensorWaveform(wf, 1.25, 0, 100, 42);
      assert.ok(val >= 0 && val <= 100, `Waveform ${wf} out of bounds: ${val}`);
    }

    const starter = getPresetLayout('lab_starter');
    const json = serializeShieldLayoutJson(starter);
    const roundTrip = parseShieldLayoutJson(json);
    assert.ok(roundTrip);
    assert.equal(roundTrip.presetId, 'lab_starter');
    assert.equal(roundTrip.lcdSize, '16x2');

    const evilLayout = '{"version":1,"presetId":"lab_starter","__proto__":{"polluted":true}}';
    assert.equal(parseShieldLayoutJson(evilLayout), null);
    assert.equal(parseShieldLayoutJson('{"not":"a shield"}'), null);
  });
});

describe('v3.6.0 Task 3: Shield Store & TX Scheduler (0 ms buttons, 10-20 Hz sensors)', () => {
  it('batches patches in virtualShieldStore and keeps buzzer muted by default', () => {
    const store = useVirtualShieldStore.getState();
    store.resetOutputState();
    assert.equal(useVirtualShieldStore.getState().buzzerMuted, true);

    const p1 = parseVirtualShieldEvent('{"vs":{"lcd":["Ready","Mode A"],"servo":45}}');
    const p2 = parseVirtualShieldEvent('{"vs":{"leds":[1,1,0,0],"seg7":"45.0"}}');
    assert.ok(p1 && p2);

    store.ingestBatch([p1, p2], 5000);
    const next = useVirtualShieldStore.getState().output;
    assert.equal(next.rxPacketCount, 2);
    assert.equal(next.servoDeg, 45);
    assert.equal(next.seg7, '45.0');
    assert.equal(next.leds[0], true);
    assert.equal(next.leds[1], true);
    assert.equal(next.lcdRows[0], 'Ready           ');
    assert.equal(next.lcdRows[1], 'Mode A          ');

    store.setButtonState(2, true);
    assert.equal(useVirtualShieldStore.getState().buttonStates[2], true);
    const released = store.releaseAllButtons();
    assert.deepEqual(released, [2]);
    assert.equal(useVirtualShieldStore.getState().buttonStates[2], false);
  });

  it('dispatches button TX immediately (0 ms) and throttles sensor TX to 10-20 Hz with trailing flush', async () => {
    const sent: string[] = [];
    const scheduler = new ShieldTxScheduler((line) => sent.push(line));

    // Leading sensor push fires immediately
    scheduler.scheduleSensors(() => '{"vs_in":{"mode":"phys","p0":10}}\n', 10, 1000);
    assert.equal(sent.length, 1);

    // Burst within 100ms window coalesces to latest trailing frame while buttons jump queue immediately
    scheduler.scheduleSensors(() => '{"vs_in":{"mode":"phys","p0":20}}\n', 10, 1020);
    scheduler.scheduleSensors(() => '{"vs_in":{"mode":"phys","p0":30}}\n', 10, 1040);
    scheduler.sendButton('{"vs_in":{"btn":0,"state":1,"mask":1,"pol":"high"}}\n');

    assert.equal(sent.length, 2);
    assert.ok(sent[1].includes('"btn":0'));

    // Wait past 100ms trailing interval for coalesced latest p0:30
    await new Promise((r) => setTimeout(r, 130));
    assert.equal(sent.length, 3);
    assert.ok(sent[2].includes('"p0":30'));

    scheduler.dispose();
  });
});

describe('v3.6.0 Task 6: Closed-loop sim://virtual_shield across bridge', () => {
  it('simulates closed-loop button & adc12/phys sensor feedback in VirtualMcuSimulator', () => {
    const lines: string[] = [];
    const sim = new VirtualMcuSimulator({
      scenario: 'virtual_shield',
      sampleRateHz: 10,
      onTxData: (line) => lines.push(line),
    });

    // Step 1 emits both vs hardware patch and companion Tab #1 telemetry
    sim.step();
    assert.ok(lines.length >= 2);
    const initialVs = lines.map((l) => parseVirtualShieldEvent(l)).filter(Boolean);
    const initialTelemetry = lines.map((l) => parseSerialPayloadDetailed(l)).filter(Boolean);
    assert.equal(initialVs.length, 1);
    assert.equal(initialTelemetry.length, 1);

    // Push high temperature + P0=100% in adc12 mode -> over-temp buzzer + servo 180 deg + 4 LEDs
    lines.length = 0;
    const sensorCmd = buildShieldSensorsCommand(
      { temp: 50, hum: 68, lux: 600, dist: 10, p0: 100, p1: 100 },
      'adc12',
    );
    sim.receiveCommand(sensorCmd);
    const sensorPatch = lines.map((l) => parseVirtualShieldEvent(l)).filter(Boolean).pop();
    assert.ok(sensorPatch);
    assert.equal(sensorPatch.servoDeg, 180);
    assert.equal(sensorPatch.buzzer?.on, true);
    assert.equal(sensorPatch.buzzer?.freq, 1200);
    assert.deepEqual(sensorPatch.leds?.slice(0, 4), [true, true, true, true]);

    // Active-Low button 0 press switches LCD to PWM page ("SRV:180d")
    lines.length = 0;
    const btn0Cmd = buildShieldButtonCommand(0, true, [true, false, false, false], 4, 'low');
    sim.receiveCommand(btn0Cmd);
    const btn0Patch = lines.map((l) => parseVirtualShieldEvent(l)).filter(Boolean).pop();
    assert.ok(btn0Patch?.lcd && btn0Patch.lcd.kind === 'replace');
    assert.ok(btn0Patch.lcd.lines[0].includes('SRV:180d'));

    // Release button 0, press button 1 -> mutes over-temp alarm buzzer
    sim.receiveCommand(buildShieldButtonCommand(0, false, [false, false, false, false], 4, 'low'));
    lines.length = 0;
    sim.receiveCommand(buildShieldButtonCommand(1, true, [false, true, false, false], 4, 'high'));
    const mutePatch = lines.map((l) => parseVirtualShieldEvent(l)).filter(Boolean).pop();
    assert.ok(mutePatch);
    assert.equal(mutePatch.buzzer?.on, false);
  });

  it('registers sim://virtual_shield across ALLOWED_SIM_SCENARIOS and SerialMultiplexer', async () => {
    assert.equal(ALLOWED_SIM_SCENARIOS.has('virtual_shield'), true);
    const mux = new SerialMultiplexer({ wsPort: 0 });
    try {
      const ports = await mux.listPorts();
      assert.ok(
        ports.some((p) => p.path === 'sim://virtual_shield' && p.isVirtual),
        'sim://virtual_shield must appear in SerialMultiplexer.listPorts()',
      );

      const ok = await mux.connect('sim://virtual_shield', 115200);
      assert.equal(ok, true);
      mux.disconnect();
    } finally {
      mux.disconnect();
      await mux.stopServer();
    }
  });
});
describe('v3.6.0 Task 7: Modular codegen/ split & 3-platform Virtual Shield HAL Shims', () => {
  it('re-exports 100% of legacy telemetry and RF codegen APIs from src/lib/codegen/index.ts', () => {
    assert.ok(ARDUINO_PWM_PINS.length > 0);
    assert.ok(ARDUINO_DIGITAL_PINS.length > 0);
    assert.ok(ESP32_ADC1_PINS.length > 0);
    assert.ok(PICO_ADC_PINS.length > 0);
    assert.ok(generateArduinoCode(['Temp'], []).includes('ArduinoJson.h'));
    assert.ok(generateArduinoPlotterCode(['Temp'], []).includes('Serial.begin(115200)'));
    assert.ok(generateSTM32Code(['Temp'], []).includes('HAL_UARTEx_ReceiveToIdle_DMA'));
    assert.ok(generateMicroPythonCode(['Temp'], []).includes('select.poll()'));
    assert.equal(escapeEsp32JsonBytes(new TextEncoder().encode('A"B')), 'A\\"B');
    assert.ok(generateEsp32WirelessRfCode().includes('OSB2'));
  });

  it('generates STM32 HAL pure-C Virtual Shield shim without malloc, cJSON, or float scanf/printf flags', () => {
    const baseLayout = useVirtualShieldStore.getState().layout;
    const stmCode = generateVirtualShieldSTM32Code({
      ...baseLayout,
      lcdSize: '20x4',
      buttonPolarity: 'low',
      sensorMode: 'adc12',
      ledCount: 8,
      seg7Digits: 8,
    });

    assert.ok(stmCode.includes('115200'));
    assert.ok(stmCode.includes('HAL_UARTEx_ReceiveToIdle_DMA'));
    assert.ok(stmCode.includes('strstr('));
    assert.ok(stmCode.includes('strtol('));
    assert.ok(stmCode.includes('strtof('));
    assert.ok(stmCode.includes('VS_LCD_ROWS         4U'));
    assert.ok(stmCode.includes('VS_LCD_COLS         20U'));
    assert.ok(stmCode.includes('VS_BTN_ACTIVE_LOW   1U'));
    assert.ok(stmCode.includes('VS_MODE_ADC12'));
    assert.ok(stmCode.includes('\\"vs\\"'));
    assert.ok(stmCode.includes('\\"vs_in\\"'));

    assert.equal(/\bmalloc\b|\bcalloc\b|\brealloc\b|\bfree\b/.test(stmCode), false);
    assert.equal(stmCode.includes('cJSON'), false);
    assert.equal(stmCode.includes('_scanf_float'), false);
    assert.equal(stmCode.includes('_printf_float'), false);
  });

  it('generates Arduino/ESP32 Virtual Shield shim with zero String class usage', () => {
    const baseLayout = useVirtualShieldStore.getState().layout;
    const inoCode = generateVirtualShieldArduinoCode({
      ...baseLayout,
      presetId: 'iot_sensor',
      buttonPolarity: 'high',
      sensorMode: 'adc10',
    });

    assert.ok(inoCode.includes('Serial.begin(115200);'));
    assert.ok(inoCode.includes('VS_BTN_ACTIVE_LOW  0'));
    assert.ok(inoCode.includes('VS_MODE_ADC10'));
    assert.ok(inoCode.includes('strstr('));
    assert.ok(inoCode.includes('strtol('));
    assert.ok(inoCode.includes('strtof('));
    assert.ok(inoCode.includes('\\"vs_in\\"'));
    assert.ok(inoCode.includes('\\"vs\\"'));
    assert.equal(/\bString\b/.test(inoCode), false);
  });

  it('generates MicroPython Virtual Shield shim and dispatches all 3 HAL targets cleanly', () => {
    const baseLayout = useVirtualShieldStore.getState().layout;
    const pyCode = generateVirtualShieldMicroPythonCode(baseLayout);

    assert.ok(pyCode.includes('select.poll()'));
    assert.ok(pyCode.includes('115200 bps'));
    assert.ok(pyCode.includes('def apply_vs_in(vs_in):'));
    assert.ok(pyCode.includes('def emit_shield_state():'));
    assert.ok(pyCode.includes('"vs":'));

    assert.equal(generateVirtualShieldCode('shield_stm32', baseLayout), generateVirtualShieldSTM32Code(baseLayout));
    assert.equal(
      generateVirtualShieldCode('shield_arduino', baseLayout),
      generateVirtualShieldArduinoCode(baseLayout),
    );
    assert.equal(
      generateVirtualShieldCode('shield_micropython', baseLayout),
      generateVirtualShieldMicroPythonCode(baseLayout),
    );
    for (const halCode of [stmCodeCheck(baseLayout), generateVirtualShieldArduinoCode(baseLayout), pyCode]) {
      assert.ok(halCode.includes('OpenSerial Studio — Virtual Shield HAL Shim'));
      assert.ok(!/OpenSerial Studio v\d/i.test(halCode));
    }
  });
});

function stmCodeCheck(layout: ReturnType<typeof useVirtualShieldStore.getState>['layout']): string {
  return generateVirtualShieldSTM32Code(layout);
}
