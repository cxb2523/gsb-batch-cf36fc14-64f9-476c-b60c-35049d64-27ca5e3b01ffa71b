import {
  getLcdDimensions,
  getPresetLayout,
  type SensorEncodingMode,
  type ShieldLayoutConfig,
} from '../virtualShield.ts';

interface ResolvedShieldParams {
  presetId: string;
  lcdSize: '16x2' | '20x4';
  lcdRows: number;
  lcdCols: number;
  seg7Digits: 4 | 8;
  ledCount: 4 | 8;
  buttonCount: 4 | 8;
  buttonPolarity: 'high' | 'low';
  buttonActiveLow: 0 | 1;
  sensorMode: SensorEncodingMode;
  sensorRateHz: number;
}

function resolveShieldParams(layout?: ShieldLayoutConfig): ResolvedShieldParams {
  const cfg = layout ?? getPresetLayout('lab_starter');
  const dims = getLcdDimensions(cfg.lcdSize);
  const clampedRate = Math.max(10, Math.min(20, Math.round(cfg.sensorRateHz || 10)));
  return {
    presetId: cfg.presetId,
    lcdSize: cfg.lcdSize,
    lcdRows: dims.rows,
    lcdCols: dims.cols,
    seg7Digits: cfg.seg7Digits,
    ledCount: cfg.ledCount,
    buttonCount: cfg.buttonCount,
    buttonPolarity: cfg.buttonPolarity,
    buttonActiveLow: cfg.buttonPolarity === 'low' ? 1 : 0,
    sensorMode: cfg.sensorMode,
    sensorRateHz: clampedRate,
  };
}

/**
 * Virtual Shield HAL Shim (STM32 HAL pure C):
 * Uses static fixed char buffers + strstr/strtol/strtof with zero heap allocations.
 */
export function generateVirtualShieldSTM32Code(layout?: ShieldLayoutConfig): string {
  const p = resolveShieldParams(layout);
  const txIntervalMs = Math.max(50, Math.round(1000 / p.sensorRateHz));
  const extraLcdDecl =
    p.lcdRows === 4
      ? '    "                    ", // Row 2 (20 chars)\n    "                    "  // Row 3 (20 chars)\n'
      : '';
  const extraLcdFmt = p.lcdRows === 4 ? ',"%s","%s"' : '';
  const extraLcdArgs = p.lcdRows === 4 ? ', s->lcd[2], s->lcd[3]' : '';

  return `/*
 * OpenSerial Studio — Virtual Shield HAL Shim (STM32 HAL Pure C)
 * Target: STM32F1 / STM32F4 / STM32G4 / STM32H7 (STM32CubeIDE)
 * Board Preset: ${p.presetId} | LCD: ${p.lcdSize} | 7-Seg: ${p.seg7Digits}D | LEDs: ${p.ledCount} | Buttons: ${p.buttonCount} (Active-${p.buttonPolarity === 'low' ? 'Low' : 'High'})
 * UART Peripheral: huart2 @ 115200-8-N-1 (match OpenSerial Studio UART baudrate)
 *
 * Embedded Guarantees:
 *   - Fixed static buffers only (zero dynamic heap allocation)
 *   - Pure C key scanner via strstr() / strtol() / strtof() (no external JSON library)
 *   - Integer tenths formatting for float fields (zero float printf/scanf linker flags needed)
 */

#include "main.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern UART_HandleTypeDef huart2;
// Optional PWM Timer handle for Servo SG90 (50 Hz, 500..2500 us CCR):
// extern TIM_HandleTypeDef htim1;

#define VS_UART_RX_BUF_SIZE 384U
#define VS_UART_TX_BUF_SIZE 384U
#define VS_LCD_ROWS         ${p.lcdRows}U
#define VS_LCD_COLS         ${p.lcdCols}U
#define VS_SEG7_DIGITS      ${p.seg7Digits}U
#define VS_LED_COUNT        ${p.ledCount}U
#define VS_BTN_COUNT        ${p.buttonCount}U
#define VS_BTN_ACTIVE_LOW   ${p.buttonActiveLow}U
#define VS_TX_INTERVAL_MS   ${txIntervalMs}U

typedef enum {
    VS_MODE_PHYS = 0,
    VS_MODE_ADC12 = 1,
    VS_MODE_ADC10 = 2
} VsSensorMode;

typedef struct {
    float temp_c;
    float hum_pct;
    float lux;
    float dist_cm;
    float p0_pct;
    float p1_pct;
    uint8_t btn_pressed[8];
    uint8_t btn_mask;
    uint8_t led_mask;
    uint8_t rgb[3];
    uint8_t servo_deg;
    uint8_t buzzer_on;
    uint16_t buzzer_freq;
    uint8_t backlight;
    uint8_t alarm_muted;
    uint8_t lcd_page;
    char lcd[VS_LCD_ROWS][VS_LCD_COLS + 1U];
    char seg7[12];
} VirtualShieldState;

static uint8_t vsRxDmaBuf[VS_UART_RX_BUF_SIZE];
static volatile char vsRxLine[VS_UART_RX_BUF_SIZE];
static volatile uint8_t vsRxReady = 0U;
static uint32_t vsLastTxTick = 0U;
static uint8_t vsDirty = 1U;

static VirtualShieldState g_shield = {
    24.8f, 52.0f, 320.0f, 42.0f, 50.0f, 65.0f,
    {0}, 0U, 0x03U, {20U, 200U, 220U}, 90U, 0U, 0U, 1U, 0U, 0U,
    {
        "STM32 SHIELD OK ",
        "P0:50% SRV:090  "${p.lcdRows === 4 ? ',\n' + extraLcdDecl.trimEnd() : ''}
    },
    "${p.seg7Digits === 8 ? '  24.8C ' : '24.8'}"
};

static int vs_parse_long(const char *src, const char *key, long *out) {
    const char *hit = strstr(src, key);
    if (!hit) return 0;
    const char *colon = strchr(hit + strlen(key), ':');
    if (!colon) return 0;
    char *endp = NULL;
    long val = strtol(colon + 1, &endp, 10);
    if (endp == colon + 1) return 0;
    *out = val;
    return 1;
}

static int vs_parse_float(const char *src, const char *key, float *out) {
    const char *hit = strstr(src, key);
    if (!hit) return 0;
    const char *colon = strchr(hit + strlen(key), ':');
    if (!colon) return 0;
    char *endp = NULL;
    float val = strtof(colon + 1, &endp);
    if (endp == colon + 1) return 0;
    *out = val;
    return 1;
}

static VsSensorMode vs_parse_mode(const char *src) {
    const VsSensorMode fallback = ${p.sensorMode === 'adc12' ? 'VS_MODE_ADC12' : p.sensorMode === 'adc10' ? 'VS_MODE_ADC10' : 'VS_MODE_PHYS'};
    const char *hit = strstr(src, "\\"mode\\"");
    if (!hit) return fallback;
    const char *colon = strchr(hit, ':');
    if (!colon) return fallback;
    if (strstr(colon, "\\"adc12\\"") != NULL) return VS_MODE_ADC12;
    if (strstr(colon, "\\"adc10\\"") != NULL) return VS_MODE_ADC10;
    if (strstr(colon, "\\"phys\\"") != NULL) return VS_MODE_PHYS;
    return fallback;
}

static float vs_clampf(float v, float lo, float hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static void vs_format_tenths(char *out, size_t cap, float val) {
    int scaled = (int)(val >= 0.0f ? (val * 10.0f + 0.5f) : (val * 10.0f - 0.5f));
    int whole = scaled / 10;
    int frac = scaled % 10;
    if (frac < 0) frac = -frac;
    snprintf(out, cap, "%s%d.%d", (scaled < 0 && whole == 0) ? "-" : "", whole, frac);
}

static void vs_pad_lcd_row(char *dst, const char *src) {
    size_t i = 0U;
    for (; i < VS_LCD_COLS && src[i] != '\\0'; i++) {
        char ch = src[i];
        dst[i] = (ch == '"' || ch == '\\\\' || (unsigned char)ch < 0x20U) ? ' ' : ch;
    }
    for (; i < VS_LCD_COLS; i++) {
        dst[i] = ' ';
    }
    dst[VS_LCD_COLS] = '\\0';
}

static void vs_recompute_outputs(VirtualShieldState *s) {
    uint8_t barMask = 0U;
    if (s->dist_cm <= 15.0f) barMask = 0x0FU;
    else if (s->dist_cm <= 30.0f) barMask = 0x07U;
    else if (s->dist_cm <= 60.0f) barMask = 0x03U;
    else if (s->dist_cm <= 120.0f) barMask = 0x01U;

    uint8_t pressedMask = 0U;
    for (uint8_t i = 0U; i < VS_BTN_COUNT; i++) {
        if (s->btn_pressed[i]) pressedMask |= (uint8_t)(1U << i);
    }
    uint8_t fullMask = (uint8_t)((barMask ^ (pressedMask & 0x0FU)) | (pressedMask & 0xF0U));
    s->led_mask = (VS_LED_COUNT == 4U) ? (fullMask & 0x0FU) : fullMask;

    float gain = vs_clampf(s->p1_pct / 100.0f, 0.15f, 1.0f);
    uint8_t r = 20U, g = 200U, b = 220U;
    if (s->temp_c >= 38.0f) {
        r = 255U; g = 56U; b = 48U;
    } else if (s->temp_c >= 28.0f) {
        r = 245U; g = 180U; b = 32U;
    }
    s->rgb[0] = (uint8_t)(r * gain);
    s->rgb[1] = (uint8_t)(g * gain);
    s->rgb[2] = (uint8_t)(b * gain);

    if (s->btn_pressed[3]) {
        s->buzzer_on = 1U;
        s->buzzer_freq = 880U;
    } else if (s->temp_c >= 40.0f && !s->alarm_muted) {
        s->buzzer_on = 1U;
        s->buzzer_freq = 1200U;
    } else {
        s->buzzer_on = 0U;
        s->buzzer_freq = 0U;
    }

    char tempStr[12];
    vs_format_tenths(tempStr, sizeof(tempStr), s->temp_c);
    snprintf(s->seg7, sizeof(s->seg7), "%s", tempStr);

    char row0[32], row1[32];
    if (s->lcd_page == 0U) {
        snprintf(row0, sizeof(row0), "T:%sC H:%d%%", tempStr, (int)(s->hum_pct + 0.5f));
        snprintf(row1, sizeof(row1), "D:%dcm SRV:%03u", (int)(s->dist_cm + 0.5f), (unsigned)s->servo_deg);
    } else if (s->lcd_page == 1U) {
        snprintf(row0, sizeof(row0), "P0:%d%% P1:%d%%", (int)(s->p0_pct + 0.5f), (int)(s->p1_pct + 0.5f));
        snprintf(row1, sizeof(row1), "LUX:%d LED:%02X", (int)(s->lux + 0.5f), (unsigned)s->led_mask);
    } else {
        snprintf(row0, sizeof(row0), "ALM:%s BUZ:%uHz", s->alarm_muted ? "MUTED" : "ARMED", (unsigned)s->buzzer_freq);
        snprintf(row1, sizeof(row1), "BTN:%02X %s", (unsigned)pressedMask, VS_BTN_ACTIVE_LOW ? "ACT-LO" : "ACT-HI");
    }
    vs_pad_lcd_row(s->lcd[0], row0);
    vs_pad_lcd_row(s->lcd[1], row1);
${p.lcdRows === 4 ? `    snprintf(row0, sizeof(row0), "LUX:%4d P0:%3d%%", (int)(s->lux + 0.5f), (int)(s->p0_pct + 0.5f));
    snprintf(row1, sizeof(row1), "LED:%02X  ALM:%s", (unsigned)s->led_mask, s->alarm_muted ? "MUTE" : "ON  ");
    vs_pad_lcd_row(s->lcd[2], row0);
    vs_pad_lcd_row(s->lcd[3], row1);
` : ''}    // Example hardware mirror:
    // uint16_t pulse_us = (uint16_t)(500U + ((uint32_t)s->servo_deg * 2000U) / 180U);
    // __HAL_TIM_SET_COMPARE(&htim1, TIM_CHANNEL_1, pulse_us);
}

static void vs_apply_input_line(const char *line, VirtualShieldState *s) {
    if (!strstr(line, "\\"vs_in\\"")) return;

    long lv = 0;
    float fv = 0.0f;
    uint8_t changed = 0U;

    if (vs_parse_long(line, "\\"mask\\"", &lv)) {
        s->btn_mask = (uint8_t)(lv & 0xFF);
        changed = 1U;
    }

    if (vs_parse_long(line, "\\"btn\\"", &lv)) {
        long stateVal = 0;
        if (vs_parse_long(line, "\\"state\\"", &stateVal) && lv >= 0 && lv < 8) {
            uint8_t polLow = VS_BTN_ACTIVE_LOW;
            const char *polHit = strstr(line, "\\"pol\\"");
            if (polHit) {
                if (strstr(polHit, "\\"low\\"")) polLow = 1U;
                else if (strstr(polHit, "\\"high\\"")) polLow = 0U;
            }
            uint8_t prev = s->btn_pressed[lv];
            uint8_t pressed = polLow ? (stateVal == 0 ? 1U : 0U) : (stateVal == 1 ? 1U : 0U);
            s->btn_pressed[lv] = pressed;
            changed = 1U;

            if (!prev && pressed) {
                if (lv == 0) s->lcd_page = (uint8_t)((s->lcd_page + 1U) % 3U);
                else if (lv == 1) s->alarm_muted = (uint8_t)!s->alarm_muted;
                else if (lv == 2) s->servo_deg = (s->servo_deg >= 180U) ? 0U : (uint8_t)(s->servo_deg + 30U);
            }
        }
    }

    VsSensorMode mode = vs_parse_mode(line);
    float maxCounts = (mode == VS_MODE_ADC12) ? 4095.0f : 1023.0f;
    float vref = (mode == VS_MODE_ADC12) ? 3.3f : 5.0f;

    if (vs_parse_float(line, "\\"temp\\"", &fv)) {
        s->temp_c = vs_clampf(mode == VS_MODE_PHYS ? fv : ((fv / maxCounts) * vref) / 0.01f, -10.0f, 150.0f);
        changed = 1U;
    }
    if (vs_parse_float(line, "\\"hum\\"", &fv)) {
        s->hum_pct = vs_clampf(fv, 0.0f, 100.0f);
        changed = 1U;
    }
    if (vs_parse_float(line, "\\"lux\\"", &fv)) {
        s->lux = vs_clampf(mode == VS_MODE_PHYS ? fv : (fv / maxCounts) * 1000.0f, 0.0f, 1000.0f);
        changed = 1U;
    }
    if (vs_parse_float(line, "\\"dist\\"", &fv)) {
        s->dist_cm = vs_clampf(fv, 2.0f, 400.0f);
        changed = 1U;
    }
    if (vs_parse_float(line, "\\"p0\\"", &fv)) {
        s->p0_pct = vs_clampf(mode == VS_MODE_PHYS ? fv : (fv / maxCounts) * 100.0f, 0.0f, 100.0f);
        s->servo_deg = (uint8_t)((s->p0_pct * 180.0f) / 100.0f + 0.5f);
        changed = 1U;
    }
    if (vs_parse_float(line, "\\"p1\\"", &fv)) {
        s->p1_pct = vs_clampf(mode == VS_MODE_PHYS ? fv : (fv / maxCounts) * 100.0f, 0.0f, 100.0f);
        changed = 1U;
    }

    if (changed) {
        vs_recompute_outputs(s);
        vsDirty = 1U;
    }
}

static void vs_emit_state(const VirtualShieldState *s) {
    char txBuf[VS_UART_TX_BUF_SIZE];
    int n = snprintf(
        txBuf,
        sizeof(txBuf),
        "{\\"vs\\":{\\"lcd\\":[\\"%s\\",\\"%s\\"${extraLcdFmt}],\\"backlight\\":%u,\\"seg7\\":\\"%s\\",\\"led_mask\\":%u,\\"rgb\\":[%u,%u,%u],\\"servo\\":%u,\\"buzzer\\":{\\"on\\":%u,\\"freq\\":%u}}}\\n",
        s->lcd[0],
        s->lcd[1]${extraLcdArgs},
        (unsigned)s->backlight,
        s->seg7,
        (unsigned)s->led_mask,
        (unsigned)s->rgb[0],
        (unsigned)s->rgb[1],
        (unsigned)s->rgb[2],
        (unsigned)s->servo_deg,
        (unsigned)s->buzzer_on,
        (unsigned)s->buzzer_freq
    );
    if (n > 0) {
        uint16_t txLen = ((size_t)n >= sizeof(txBuf)) ? (uint16_t)(sizeof(txBuf) - 1U) : (uint16_t)n;
        HAL_UART_Transmit(&huart2, (uint8_t *)txBuf, txLen, 20);
    }
}

void VirtualShield_Init(void) {
    vs_recompute_outputs(&g_shield);
    HAL_UARTEx_ReceiveToIdle_DMA(&huart2, vsRxDmaBuf, VS_UART_RX_BUF_SIZE);
    __HAL_DMA_DISABLE_IT(huart2.hdmarx, DMA_IT_HT);
}

void HAL_UARTEx_RxEventCallback(UART_HandleTypeDef *huart, uint16_t Size) {
    if (huart->Instance == USART2) {
        if (!vsRxReady) {
            uint16_t copyLen = (Size < VS_UART_RX_BUF_SIZE - 1U) ? Size : (uint16_t)(VS_UART_RX_BUF_SIZE - 1U);
            memcpy((void *)vsRxLine, vsRxDmaBuf, copyLen);
            vsRxLine[copyLen] = '\\0';
            vsRxReady = 1U;
        }
        HAL_UARTEx_ReceiveToIdle_DMA(&huart2, vsRxDmaBuf, VS_UART_RX_BUF_SIZE);
        __HAL_DMA_DISABLE_IT(huart2.hdmarx, DMA_IT_HT);
    }
}

void VirtualShield_Task(void) {
    if (vsRxReady) {
        char localLine[VS_UART_RX_BUF_SIZE];
        __disable_irq();
        memcpy(localLine, (const void *)vsRxLine, sizeof(localLine));
        vsRxReady = 0U;
        __enable_irq();
        vs_apply_input_line(localLine, &g_shield);
    }

    uint32_t now = HAL_GetTick();
    if (vsDirty || (now - vsLastTxTick >= VS_TX_INTERVAL_MS)) {
        vsLastTxTick = now;
        vsDirty = 0U;
        vs_emit_state(&g_shield);
    }
}
`;
}

/**
 * Virtual Shield HAL Shim (Arduino / ESP32):
 * Zero heap-allocated text wrappers: uses fixed static char buffers + strstr/strtol/strtof.
 */
export function generateVirtualShieldArduinoCode(layout?: ShieldLayoutConfig): string {
  const p = resolveShieldParams(layout);
  const txIntervalMs = Math.max(50, Math.round(1000 / p.sensorRateHz));
  const extraLcdRows = p.lcdRows === 4 ? `,"", ""` : '';
  const extraLcdFmt = p.lcdRows === 4 ? ',"%s","%s"' : '';
  const extraLcdArgs = p.lcdRows === 4 ? ', gShield.lcd[2], gShield.lcd[3]' : '';

  return `/*
 * OpenSerial Studio — Virtual Shield HAL Shim (Arduino / ESP32)
 * Target: Arduino Uno / Mega / Nano / ESP32 / STM32duino
 * Board Preset: ${p.presetId} | LCD: ${p.lcdSize} | 7-Seg: ${p.seg7Digits}D | LEDs: ${p.ledCount} | Buttons: ${p.buttonCount} (Active-${p.buttonPolarity === 'low' ? 'Low' : 'High'})
 * Baudrate: 115200 bps (match OpenSerial Studio UART baudrate)
 * Memory Safety: Fixed static char buffers + strstr/strtol/strtof (zero heap fragmentation)
 */

#include <Arduino.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define VS_RX_BUF_SIZE     384
#define VS_TX_BUF_SIZE     384
#define VS_LCD_ROWS        ${p.lcdRows}
#define VS_LCD_COLS        ${p.lcdCols}
#define VS_SEG7_DIGITS     ${p.seg7Digits}
#define VS_LED_COUNT       ${p.ledCount}
#define VS_BTN_COUNT       ${p.buttonCount}
#define VS_BTN_ACTIVE_LOW  ${p.buttonActiveLow}
#define VS_TX_INTERVAL_MS  ${txIntervalMs}UL

static const uint8_t VS_SERVO_PIN  = 9;
static const uint8_t VS_BUZZER_PIN = 8;

enum VsSensorMode {
  VS_MODE_PHYS = 0,
  VS_MODE_ADC12 = 1,
  VS_MODE_ADC10 = 2
};

struct VirtualShieldState {
  float tempC;
  float humPct;
  float lux;
  float distCm;
  float p0Pct;
  float p1Pct;
  uint8_t btnPressed[8];
  uint8_t btnMask;
  uint8_t ledMask;
  uint8_t rgb[3];
  uint8_t servoDeg;
  uint8_t buzzerOn;
  uint16_t buzzerFreq;
  uint8_t backlight;
  uint8_t alarmMuted;
  uint8_t lcdPage;
  char lcd[VS_LCD_ROWS][VS_LCD_COLS + 1];
  char seg7[12];
};

static char rxBuffer[VS_RX_BUF_SIZE];
static size_t rxIndex = 0;
static unsigned long lastTxMs = 0;
static bool shieldDirty = true;

static VirtualShieldState gShield = {
  24.8f, 52.0f, 320.0f, 42.0f, 50.0f, 65.0f,
  {0}, 0, 0x03, {20, 200, 220}, 90, 0, 0, 1, 0, 0,
  {"ARDUINO SHIELD", "P0:50% SRV:090"${extraLcdRows}},
  "${p.seg7Digits === 8 ? '  24.8C ' : '24.8'}"
};

static bool vsParseLong(const char* src, const char* key, long* out) {
  const char* hit = strstr(src, key);
  if (!hit) return false;
  const char* colon = strchr(hit + strlen(key), ':');
  if (!colon) return false;
  char* endp = nullptr;
  long val = strtol(colon + 1, &endp, 10);
  if (endp == colon + 1) return false;
  *out = val;
  return true;
}

static bool vsParseFloat(const char* src, const char* key, float* out) {
  const char* hit = strstr(src, key);
  if (!hit) return false;
  const char* colon = strchr(hit + strlen(key), ':');
  if (!colon) return false;
  char* endp = nullptr;
  float val = strtof(colon + 1, &endp);
  if (endp == colon + 1) return false;
  *out = val;
  return true;
}

static VsSensorMode vsParseMode(const char* src) {
  const VsSensorMode fallback = ${p.sensorMode === 'adc12' ? 'VS_MODE_ADC12' : p.sensorMode === 'adc10' ? 'VS_MODE_ADC10' : 'VS_MODE_PHYS'};
  const char* hit = strstr(src, "\\"mode\\"");
  if (!hit) return fallback;
  const char* colon = strchr(hit, ':');
  if (!colon) return fallback;
  if (strstr(colon, "\\"adc12\\"") != nullptr) return VS_MODE_ADC12;
  if (strstr(colon, "\\"adc10\\"") != nullptr) return VS_MODE_ADC10;
  if (strstr(colon, "\\"phys\\"") != nullptr) return VS_MODE_PHYS;
  return fallback;
}

static float vsClamp(float v, float lo, float hi) {
  return (v < lo) ? lo : (v > hi ? hi : v);
}

static void vsFormatTenths(char* out, size_t cap, float val) {
  int scaled = (int)lroundf(val * 10.0f);
  int whole = scaled / 10;
  int frac = abs(scaled % 10);
  snprintf(out, cap, "%s%d.%d", (scaled < 0 && whole == 0) ? "-" : "", whole, frac);
}

static void vsPadLcdRow(char* dst, const char* src) {
  size_t i = 0;
  for (; i < VS_LCD_COLS && src[i] != '\\0'; i++) {
    char ch = src[i];
    dst[i] = (ch == '"' || ch == '\\\\' || (uint8_t)ch < 0x20) ? ' ' : ch;
  }
  for (; i < VS_LCD_COLS; i++) {
    dst[i] = ' ';
  }
  dst[VS_LCD_COLS] = '\\0';
}

static void vsRecomputeOutputs() {
  uint8_t barMask = 0;
  if (gShield.distCm <= 15.0f) barMask = 0x0F;
  else if (gShield.distCm <= 30.0f) barMask = 0x07;
  else if (gShield.distCm <= 60.0f) barMask = 0x03;
  else if (gShield.distCm <= 120.0f) barMask = 0x01;

  uint8_t pressedMask = 0;
  for (uint8_t i = 0; i < VS_BTN_COUNT; i++) {
    if (gShield.btnPressed[i]) pressedMask |= (uint8_t)(1U << i);
  }
  uint8_t fullMask = (uint8_t)((barMask ^ (pressedMask & 0x0F)) | (pressedMask & 0xF0));
  gShield.ledMask = (VS_LED_COUNT == 4) ? (fullMask & 0x0F) : fullMask;

  float gain = vsClamp(gShield.p1Pct / 100.0f, 0.15f, 1.0f);
  uint8_t r = 20, g = 200, b = 220;
  if (gShield.tempC >= 38.0f) {
    r = 255; g = 56; b = 48;
  } else if (gShield.tempC >= 28.0f) {
    r = 245; g = 180; b = 32;
  }
  gShield.rgb[0] = (uint8_t)(r * gain);
  gShield.rgb[1] = (uint8_t)(g * gain);
  gShield.rgb[2] = (uint8_t)(b * gain);

  if (gShield.btnPressed[3]) {
    gShield.buzzerOn = 1;
    gShield.buzzerFreq = 880;
  } else if (gShield.tempC >= 40.0f && !gShield.alarmMuted) {
    gShield.buzzerOn = 1;
    gShield.buzzerFreq = 1200;
  } else {
    gShield.buzzerOn = 0;
    gShield.buzzerFreq = 0;
  }

  char tempStr[12];
  vsFormatTenths(tempStr, sizeof(tempStr), gShield.tempC);
  snprintf(gShield.seg7, sizeof(gShield.seg7), "%s", tempStr);

  char row0[32], row1[32];
  if (gShield.lcdPage == 0) {
    snprintf(row0, sizeof(row0), "T:%sC H:%d%%", tempStr, (int)lroundf(gShield.humPct));
    snprintf(row1, sizeof(row1), "D:%dcm SRV:%03u", (int)lroundf(gShield.distCm), gShield.servoDeg);
  } else if (gShield.lcdPage == 1) {
    snprintf(row0, sizeof(row0), "P0:%d%% P1:%d%%", (int)lroundf(gShield.p0Pct), (int)lroundf(gShield.p1Pct));
    snprintf(row1, sizeof(row1), "LUX:%d LED:%02X", (int)lroundf(gShield.lux), gShield.ledMask);
  } else {
    snprintf(row0, sizeof(row0), "ALM:%s BUZ:%uHz", gShield.alarmMuted ? "MUTED" : "ARMED", gShield.buzzerFreq);
    snprintf(row1, sizeof(row1), "BTN:%02X %s", pressedMask, VS_BTN_ACTIVE_LOW ? "ACT-LO" : "ACT-HI");
  }
  vsPadLcdRow(gShield.lcd[0], row0);
  vsPadLcdRow(gShield.lcd[1], row1);
${p.lcdRows === 4 ? `  snprintf(row0, sizeof(row0), "LUX:%4d P0:%3d%%", (int)lroundf(gShield.lux), (int)lroundf(gShield.p0Pct));
  snprintf(row1, sizeof(row1), "LED:%02X  ALM:%s", gShield.ledMask, gShield.alarmMuted ? "MUTE" : "ON  ");
  vsPadLcdRow(gShield.lcd[2], row0);
  vsPadLcdRow(gShield.lcd[3], row1);
` : ''}
#if defined(ARDUINO_ARCH_AVR)
  if (gShield.buzzerOn && gShield.buzzerFreq >= 20) {
    tone(VS_BUZZER_PIN, gShield.buzzerFreq);
  } else {
    noTone(VS_BUZZER_PIN);
  }
#endif
}

static void vsApplyInputLine(const char* line) {
  if (!strstr(line, "\\"vs_in\\"")) return;

  long lv = 0;
  float fv = 0.0f;
  bool changed = false;

  if (vsParseLong(line, "\\"mask\\"", &lv)) {
    gShield.btnMask = (uint8_t)(lv & 0xFF);
    changed = true;
  }

  if (vsParseLong(line, "\\"btn\\"", &lv)) {
    long stateVal = 0;
    if (vsParseLong(line, "\\"state\\"", &stateVal) && lv >= 0 && lv < 8) {
      uint8_t polLow = VS_BTN_ACTIVE_LOW;
      const char* polHit = strstr(line, "\\"pol\\"");
      if (polHit) {
        if (strstr(polHit, "\\"low\\"")) polLow = 1;
        else if (strstr(polHit, "\\"high\\"")) polLow = 0;
      }
      uint8_t prev = gShield.btnPressed[lv];
      uint8_t pressed = polLow ? (stateVal == 0 ? 1 : 0) : (stateVal == 1 ? 1 : 0);
      gShield.btnPressed[lv] = pressed;
      changed = true;

      if (!prev && pressed) {
        if (lv == 0) gShield.lcdPage = (uint8_t)((gShield.lcdPage + 1) % 3);
        else if (lv == 1) gShield.alarmMuted = (uint8_t)!gShield.alarmMuted;
        else if (lv == 2) gShield.servoDeg = (gShield.servoDeg >= 180) ? 0 : (uint8_t)(gShield.servoDeg + 30);
      }
    }
  }

  VsSensorMode mode = vsParseMode(line);
  float maxCounts = (mode == VS_MODE_ADC12) ? 4095.0f : 1023.0f;
  float vref = (mode == VS_MODE_ADC12) ? 3.3f : 5.0f;

  if (vsParseFloat(line, "\\"temp\\"", &fv)) {
    gShield.tempC = vsClamp(mode == VS_MODE_PHYS ? fv : ((fv / maxCounts) * vref) / 0.01f, -10.0f, 150.0f);
    changed = true;
  }
  if (vsParseFloat(line, "\\"hum\\"", &fv)) {
    gShield.humPct = vsClamp(fv, 0.0f, 100.0f);
    changed = true;
  }
  if (vsParseFloat(line, "\\"lux\\"", &fv)) {
    gShield.lux = vsClamp(mode == VS_MODE_PHYS ? fv : (fv / maxCounts) * 1000.0f, 0.0f, 1000.0f);
    changed = true;
  }
  if (vsParseFloat(line, "\\"dist\\"", &fv)) {
    gShield.distCm = vsClamp(fv, 2.0f, 400.0f);
    changed = true;
  }
  if (vsParseFloat(line, "\\"p0\\"", &fv)) {
    gShield.p0Pct = vsClamp(mode == VS_MODE_PHYS ? fv : (fv / maxCounts) * 100.0f, 0.0f, 100.0f);
    gShield.servoDeg = (uint8_t)lroundf((gShield.p0Pct * 180.0f) / 100.0f);
    changed = true;
  }
  if (vsParseFloat(line, "\\"p1\\"", &fv)) {
    gShield.p1Pct = vsClamp(mode == VS_MODE_PHYS ? fv : (fv / maxCounts) * 100.0f, 0.0f, 100.0f);
    changed = true;
  }

  if (changed) {
    vsRecomputeOutputs();
    shieldDirty = true;
  }
}

static void vsEmitState() {
  char txBuf[VS_TX_BUF_SIZE];
  snprintf(
    txBuf,
    sizeof(txBuf),
    "{\\"vs\\":{\\"lcd\\":[\\"%s\\",\\"%s\\"${extraLcdFmt}],\\"backlight\\":%u,\\"seg7\\":\\"%s\\",\\"led_mask\\":%u,\\"rgb\\":[%u,%u,%u],\\"servo\\":%u,\\"buzzer\\":{\\"on\\":%u,\\"freq\\":%u}}}",
    gShield.lcd[0],
    gShield.lcd[1]${extraLcdArgs},
    gShield.backlight,
    gShield.seg7,
    gShield.ledMask,
    gShield.rgb[0],
    gShield.rgb[1],
    gShield.rgb[2],
    gShield.servoDeg,
    gShield.buzzerOn,
    gShield.buzzerFreq
  );
  Serial.println(txBuf);
}

void setup() {
  Serial.begin(115200);
  pinMode(VS_SERVO_PIN, OUTPUT);
  pinMode(VS_BUZZER_PIN, OUTPUT);
  unsigned long serialWaitStart = millis();
  while (!Serial && (millis() - serialWaitStart < 1500UL)) { delay(10); }
  vsRecomputeOutputs();
}

void loop() {
  while (Serial.available() > 0) {
    char ch = (char)Serial.read();
    if (ch == '\\n' || ch == '\\r') {
      if (rxIndex > 0) {
        rxBuffer[rxIndex] = '\\0';
        vsApplyInputLine(rxBuffer);
        rxIndex = 0;
      }
    } else if (rxIndex < sizeof(rxBuffer) - 1) {
      rxBuffer[rxIndex++] = ch;
    } else {
      rxIndex = 0;
    }
  }

  unsigned long now = millis();
  if (shieldDirty || (now - lastTxMs >= VS_TX_INTERVAL_MS)) {
    lastTxMs = now;
    shieldDirty = false;
    vsEmitState();
  }
}
`;
}

/**
 * Virtual Shield HAL Shim (MicroPython):
 * Non-blocking select.poll() stdin loop + ujson/json with bounded line cap.
 */
export function generateVirtualShieldMicroPythonCode(layout?: ShieldLayoutConfig): string {
  const p = resolveShieldParams(layout);
  const txIntervalMs = Math.max(50, Math.round(1000 / p.sensorRateHz));

  return `"""
OpenSerial Studio — Virtual Shield HAL Shim (MicroPython)
Target: Raspberry Pi Pico (RP2040 / RP2350) / ESP32
Board Preset: ${p.presetId} | LCD: ${p.lcdSize} | 7-Seg: ${p.seg7Digits}D | LEDs: ${p.ledCount} | Buttons: ${p.buttonCount} (Active-${p.buttonPolarity === 'low' ? 'Low' : 'High'})
Protocol: USB CDC / UART 115200 bps (match OpenSerial Studio UART baudrate)
"""

import json
import select
import sys
import time

VS_LCD_ROWS = ${p.lcdRows}
VS_LCD_COLS = ${p.lcdCols}
VS_SEG7_DIGITS = ${p.seg7Digits}
VS_LED_COUNT = ${p.ledCount}
VS_BTN_COUNT = ${p.buttonCount}
VS_BTN_ACTIVE_LOW = ${p.buttonActiveLow === 1 ? 'True' : 'False'}
VS_DEFAULT_MODE = "${p.sensorMode}"
VS_TX_INTERVAL_MS = ${txIntervalMs}
MAX_RX_LINE = 1024

state = {
    "temp": 24.8,
    "hum": 52.0,
    "lux": 320.0,
    "dist": 42.0,
    "p0": 50.0,
    "p1": 65.0,
    "btn_pressed": [False] * 8,
    "btn_mask": 0,
    "led_mask": 0x03,
    "rgb": [20, 200, 220],
    "servo": 90,
    "buzzer_on": False,
    "buzzer_freq": 0,
    "backlight": 1,
    "alarm_muted": False,
    "lcd_page": 0,
}

def _clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)

def _pad_row(text):
    clean = "".join(ch if 32 <= ord(ch) < 127 and ch not in ('"', "\\\\") else " " for ch in text)
    if len(clean) >= VS_LCD_COLS:
        return clean[:VS_LCD_COLS]
    return clean + (" " * (VS_LCD_COLS - len(clean)))

def recompute_outputs():
    d = state["dist"]
    bar = 0x0F if d <= 15 else (0x07 if d <= 30 else (0x03 if d <= 60 else (0x01 if d <= 120 else 0)))
    pressed_mask = 0
    for idx in range(VS_BTN_COUNT):
        if state["btn_pressed"][idx]:
            pressed_mask |= (1 << idx)

    full_mask = (bar ^ (pressed_mask & 0x0F)) | (pressed_mask & 0xF0)
    state["led_mask"] = (full_mask & 0x0F) if VS_LED_COUNT == 4 else full_mask

    gain = _clamp(state["p1"] / 100.0, 0.15, 1.0)
    if state["temp"] >= 38.0:
        base_rgb = (255, 56, 48)
    elif state["temp"] >= 28.0:
        base_rgb = (245, 180, 32)
    else:
        base_rgb = (20, 200, 220)
    state["rgb"] = [int(round(c * gain)) for c in base_rgb]

    if state["btn_pressed"][3]:
        state["buzzer_on"] = True
        state["buzzer_freq"] = 880
    elif state["temp"] >= 40.0 and not state["alarm_muted"]:
        state["buzzer_on"] = True
        state["buzzer_freq"] = 1200
    else:
        state["buzzer_on"] = False
        state["buzzer_freq"] = 0

    page = state["lcd_page"]
    if page == 0:
        rows = [
            f"T:{state['temp']:.1f}C H:{int(round(state['hum']))}%",
            f"D:{int(round(state['dist']))}cm SRV:{state['servo']:03d}",
        ]
    elif page == 1:
        rows = [
            f"P0:{int(round(state['p0']))}% P1:{int(round(state['p1']))}%",
            f"LUX:{int(round(state['lux']))} LED:{state['led_mask']:02X}",
        ]
    else:
        alm = "MUTED" if state["alarm_muted"] else "ARMED"
        rows = [
            f"ALM:{alm} BUZ:{state['buzzer_freq']}Hz",
            f"BTN:{pressed_mask:02X} {'ACT-LO' if VS_BTN_ACTIVE_LOW else 'ACT-HI'}",
        ]

    if VS_LCD_ROWS == 4:
        rows.append(f"LUX:{int(round(state['lux'])):4d} P0:{int(round(state['p0'])):3d}%")
        rows.append(f"LED:{state['led_mask']:02X}  ALM:{'MUTE' if state['alarm_muted'] else 'ON  '}")

    return [_pad_row(r) for r in rows]

def apply_vs_in(vs_in):
    if not isinstance(vs_in, dict):
        return False

    changed = False
    if isinstance(vs_in.get("mask"), (int, float)):
        state["btn_mask"] = int(vs_in["mask"]) & 0xFF
        changed = True

    btn = vs_in.get("btn")
    raw_state = vs_in.get("state")
    if isinstance(btn, int) and 0 <= btn < 8 and raw_state in (0, 1):
        pol_low = (vs_in.get("pol") == "low") if vs_in.get("pol") in ("high", "low") else VS_BTN_ACTIVE_LOW
        prev = state["btn_pressed"][btn]
        pressed = (raw_state == 0) if pol_low else (raw_state == 1)
        state["btn_pressed"][btn] = pressed
        changed = True
        if (not prev) and pressed:
            if btn == 0:
                state["lcd_page"] = (state["lcd_page"] + 1) % 3
            elif btn == 1:
                state["alarm_muted"] = not state["alarm_muted"]
            elif btn == 2:
                state["servo"] = 0 if state["servo"] >= 180 else min(180, state["servo"] + 30)

    mode = vs_in.get("mode") if vs_in.get("mode") in ("phys", "adc12", "adc10") else VS_DEFAULT_MODE
    max_counts = 4095.0 if mode == "adc12" else 1023.0
    vref = 3.3 if mode == "adc12" else 5.0

    if isinstance(vs_in.get("temp"), (int, float)):
        v = float(vs_in["temp"])
        state["temp"] = _clamp(v if mode == "phys" else ((v / max_counts) * vref) / 0.01, -10.0, 150.0)
        changed = True
    if isinstance(vs_in.get("hum"), (int, float)):
        state["hum"] = _clamp(float(vs_in["hum"]), 0.0, 100.0)
        changed = True
    if isinstance(vs_in.get("lux"), (int, float)):
        v = float(vs_in["lux"])
        state["lux"] = _clamp(v if mode == "phys" else (v / max_counts) * 1000.0, 0.0, 1000.0)
        changed = True
    if isinstance(vs_in.get("dist"), (int, float)):
        state["dist"] = _clamp(float(vs_in["dist"]), 2.0, 400.0)
        changed = True
    if isinstance(vs_in.get("p0"), (int, float)):
        v = float(vs_in["p0"])
        state["p0"] = _clamp(v if mode == "phys" else (v / max_counts) * 100.0, 0.0, 100.0)
        state["servo"] = int(round((state["p0"] * 180.0) / 100.0))
        changed = True
    if isinstance(vs_in.get("p1"), (int, float)):
        v = float(vs_in["p1"])
        state["p1"] = _clamp(v if mode == "phys" else (v / max_counts) * 100.0, 0.0, 100.0)
        changed = True

    return changed

def emit_shield_state():
    lcd_rows = recompute_outputs()
    seg7 = f"{state['temp']:.1f}"
    frame = {
        "vs": {
            "lcd": lcd_rows,
            "backlight": state["backlight"],
            "seg7": seg7,
            "led_mask": state["led_mask"],
            "rgb": state["rgb"],
            "servo": state["servo"],
            "buzzer": {
                "on": 1 if state["buzzer_on"] else 0,
                "freq": state["buzzer_freq"],
            },
        }
    }
    sys.stdout.write(json.dumps(frame) + "\\n")

poll_obj = select.poll()
poll_obj.register(sys.stdin, select.POLLIN)
last_tx_ms = time.ticks_ms()
dirty = True

while True:
    if poll_obj.poll(0):
        line = sys.stdin.readline()
        if line and len(line) <= MAX_RX_LINE:
            try:
                msg = json.loads(line.strip())
                if isinstance(msg, dict) and "vs_in" in msg:
                    if apply_vs_in(msg["vs_in"]):
                        dirty = True
            except Exception:
                pass

    now_ms = time.ticks_ms()
    if dirty or time.ticks_diff(now_ms, last_tx_ms) >= VS_TX_INTERVAL_MS:
        last_tx_ms = now_ms
        dirty = False
        emit_shield_state()
    time.sleep_ms(5)
`;
}

export function generateVirtualShieldCode(
  platform: 'shield_stm32' | 'shield_arduino' | 'shield_micropython',
  layout?: ShieldLayoutConfig,
): string {
  switch (platform) {
    case 'shield_stm32':
      return generateVirtualShieldSTM32Code(layout);
    case 'shield_arduino':
      return generateVirtualShieldArduinoCode(layout);
    case 'shield_micropython':
      return generateVirtualShieldMicroPythonCode(layout);
  }
}
