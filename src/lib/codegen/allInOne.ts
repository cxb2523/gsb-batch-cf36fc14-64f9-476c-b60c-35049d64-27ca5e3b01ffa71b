import { renderEsp32UnifiedSketch } from './esp32RfCore.ts';

/**
 * Unified All-in-One ESP32-Family Firmware (ESP32, S3, C3, C6, S2, H2).
 * Auto-guards Wi-Fi/BLE peripherals via compile-time SoC macros (#if OS_HAS_WIFI / OS_HAS_BLE)
 * and switches Telemetry / Wireless & RF / Virtual Shield / Framebuffer at runtime in < 5 ms.
 */
export function generateEsp32AllInOneCode(): string {
  return renderEsp32UnifiedSketch({ includeStudioSubsystems: true });
}

/**
 * Unified All-in-One ESP8266 Firmware (NodeMCU / Wemos D1 Mini).
 * Supports Telemetry (50 Hz), Async 2.4 GHz Wi-Fi Scan + EEPROM STA Creds,
 * Bidirectional Virtual Shield (vs/vs_in), Framebuffer (80x60 8-byte binary), and os_studio sync.
 */
export function generateEsp8266AllInOneCode(): string {
  return `/*
 * OpenSerial Studio — Unified All-in-One ESP8266 Lab Firmware
 * Target: ESP8266 (NodeMCU v2 / D1 Mini / Generic ESP8266 Module)
 * Baudrate: 115200 bps (match OpenSerial Studio UART baudrate)
 * Memory Safety: Static fixed char buffers only (zero dynamic String variable declarations)
 * Hardware Note: ESP8266 provides 2.4 GHz Wi-Fi radio only (no BLE hardware).
 */

#include <Arduino.h>
#include <EEPROM.h>
#include <ESP8266WiFi.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const uint32_t UART_BAUD = 115200;

enum StudioTabMode : uint8_t {
  STUDIO_MODE_TELEMETRY = 0,
  STUDIO_MODE_WIRELESS = 1,
  STUDIO_MODE_SHIELD = 2,
  STUDIO_MODE_FRAMEBUFFER = 3,
  STUDIO_MODE_ALL = 4
};

struct WifiCredRecord {
  uint32_t magic;
  char ssid[33];
  char pass[64];
};

static const uint32_t WIFI_EEPROM_MAGIC = 0x4F535731UL;

static StudioTabMode studioMode = STUDIO_MODE_TELEMETRY;
static uint32_t lastStudioAnnounceMs = 0;
static uint32_t lastTelemetryMs = 0;
static float teleFreqHz = 5.0f;
static float teleAmpV = 1.65f;

static char rxLineBuf[320];
static size_t rxLineLen = 0;
static char txLineBuf[448];

static bool wifiCredsSaved = false;
static char savedSsid[33] = { 0 };
static char savedPass[64] = { 0 };
static bool wifiScanning = false;
static bool wifiReady = false;
static bool autoRfEnabled = true;
static uint32_t autoRfIntervalMs = 4000;
static uint32_t lastRfScanMs = 0;
static uint32_t wifiScanSeq = 0;

// Virtual Shield state
static float vsTempC = 24.8f;
static float vsHumPct = 52.0f;
static float vsLux = 320.0f;
static float vsDistCm = 42.0f;
static float vsP0Pct = 50.0f;
static float vsP1Pct = 65.0f;
static uint8_t vsBtnPressed[8] = { 0 };
static uint8_t vsLedMask = 0x03;
static uint8_t vsRgb[3] = { 20, 200, 220 };
static uint8_t vsServoDeg = 90;
static uint8_t vsBuzzerOn = 0;
static uint16_t vsBuzzerFreq = 0;
static uint8_t vsAlarmMuted = 0;
static uint8_t vsLcdPage = 0;
static char vsLcd[2][17] = { "ESP8266 OK      ", "P0:50% SRV:090  " };
static char vsSeg7[12] = "24.8";
static uint32_t vsLastTxMs = 0;
static bool vsDirty = true;

// Framebuffer 80x60 sweep state
static uint16_t fbCursorIdx = 0;
static uint16_t fbFrameTick = 0;
static uint32_t fbLastBatchMs = 0;

static void secureZeroMemory(void* ptr, size_t len) {
  if (!ptr || len == 0) return;
  volatile uint8_t* p = reinterpret_cast<volatile uint8_t*>(ptr);
  while (len--) *p++ = 0;
}

static const char* studioModeToStr(uint8_t m) {
  switch (m) {
    case STUDIO_MODE_WIRELESS: return "wireless";
    case STUDIO_MODE_SHIELD: return "shield";
    case STUDIO_MODE_FRAMEBUFFER: return "framebuffer";
    case STUDIO_MODE_ALL: return "all";
    default: return "telemetry";
  }
}

static size_t writeJsonEscaped(char* dst, size_t dstCap, const uint8_t* src, size_t srcLen) {
  static const char HEX_DIGITS[] = "0123456789ABCDEF";
  size_t pos = 0;
  if (dstCap == 0) return 0;
  for (size_t i = 0; i < srcLen; i++) {
    uint8_t b = src[i];
    if (b == 0x22 || b == 0x5C) {
      if (pos + 2 >= dstCap) break;
      dst[pos++] = '\\\\';
      dst[pos++] = (char)b;
    } else if (b < 0x20 || b >= 0x7F) {
      if (pos + 6 >= dstCap) break;
      dst[pos++] = '\\\\';
      dst[pos++] = 'u';
      dst[pos++] = '0';
      dst[pos++] = '0';
      dst[pos++] = HEX_DIGITS[(b >> 4) & 0x0F];
      dst[pos++] = HEX_DIGITS[b & 0x0F];
    } else {
      if (pos + 1 >= dstCap) break;
      dst[pos++] = (char)b;
    }
  }
  dst[pos] = '\\0';
  return pos;
}

static void loadWifiCreds() {
  WifiCredRecord rec;
  EEPROM.begin(sizeof(WifiCredRecord));
  EEPROM.get(0, rec);
  if (rec.magic == WIFI_EEPROM_MAGIC && rec.ssid[0] != '\\0') {
    rec.ssid[sizeof(rec.ssid) - 1] = '\\0';
    rec.pass[sizeof(rec.pass) - 1] = '\\0';
    memcpy(savedSsid, rec.ssid, sizeof(savedSsid));
    memcpy(savedPass, rec.pass, sizeof(savedPass));
    wifiCredsSaved = true;
  } else {
    secureZeroMemory(savedSsid, sizeof(savedSsid));
    secureZeroMemory(savedPass, sizeof(savedPass));
    wifiCredsSaved = false;
  }
  secureZeroMemory(&rec, sizeof(rec));
}

static void emitStudioAnnouncement() {
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"os_studio\\":{\\"proto\\":1,\\"board\\":\\"ESP8266\\",\\"caps\\":[\\"telemetry\\",\\"rf_wifi\\",\\"shield\\",\\"framebuffer\\"],\\"mode\\":\\"%s\\"}}\\n",
    studioModeToStr(studioMode)
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  lastStudioAnnounceMs = millis();
}

static void emitRfStatus() {
  char escapedSsid[160];
  escapedSsid[0] = '\\0';
  if (savedSsid[0] != '\\0') {
    writeJsonEscaped(escapedSsid, sizeof(escapedSsid), (const uint8_t*)savedSsid, strlen(savedSsid));
  }
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"rf\\":\\"rf_status\\",\\"mode\\":\\"wifi\\",\\"scanning\\":%s,\\"auto\\":%s,\\"dropped\\":0,\\"wifi_saved\\":%s,\\"ssid\\":\\"%s\\",\\"t_ms\\":%lu}\\n",
    wifiScanning ? "true" : "false",
    autoRfEnabled ? "true" : "false",
    wifiCredsSaved ? "true" : "false",
    escapedSsid,
    (unsigned long)millis()
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
}

static float clampF(float v, float lo, float hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

static void emitTelemetrySample() {
  uint32_t nowUs = (uint32_t)micros();
  float tSec = (float)nowUs * 1.0e-6f;
  float phase = 6.2831853f * teleFreqHz * tSec;
  float sig = 1.65f + teleAmpV * (0.65f * sinf(phase) + 0.25f * sinf(3.0f * phase) + 0.10f * sinf(5.0f * phase));
  float heapKb = (float)ESP.getFreeHeap() / 1024.0f;
  int rssi = (wifiReady && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"t_us\\":%lu,\\"Signal_V\\":%.4f,\\"Heap_KB\\":%.1f,\\"RSSI_dBm\\":%d}\\n",
    (unsigned long)nowUs,
    sig,
    heapKb,
    rssi
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
}

static void vsPadRow(char* dst, const char* src) {
  size_t i = 0;
  for (; i < 16 && src[i] != '\\0'; i++) {
    char c = src[i];
    dst[i] = (c == '"' || c == '\\\\' || (unsigned char)c < 0x20U) ? ' ' : c;
  }
  for (; i < 16; i++) dst[i] = ' ';
  dst[16] = '\\0';
}

static void vsRecompute() {
  uint8_t barMask = 0;
  if (vsDistCm <= 15.0f) barMask = 0x0F;
  else if (vsDistCm <= 30.0f) barMask = 0x07;
  else if (vsDistCm <= 60.0f) barMask = 0x03;
  else if (vsDistCm <= 120.0f) barMask = 0x01;

  uint8_t pressedMask = 0;
  for (uint8_t i = 0; i < 8; i++) if (vsBtnPressed[i]) pressedMask |= (uint8_t)(1U << i);
  vsLedMask = (uint8_t)((barMask ^ (pressedMask & 0x0FU)) | (pressedMask & 0xF0U));

  float gain = clampF(vsP1Pct / 100.0f, 0.15f, 1.0f);
  uint8_t r = 20, g = 200, b = 220;
  if (vsTempC >= 38.0f) { r = 255; g = 56; b = 48; }
  else if (vsTempC >= 28.0f) { r = 245; g = 180; b = 32; }
  vsRgb[0] = (uint8_t)(r * gain);
  vsRgb[1] = (uint8_t)(g * gain);
  vsRgb[2] = (uint8_t)(b * gain);

  if (vsBtnPressed[3]) { vsBuzzerOn = 1; vsBuzzerFreq = 880; }
  else if (vsTempC >= 40.0f && !vsAlarmMuted) { vsBuzzerOn = 1; vsBuzzerFreq = 1200; }
  else { vsBuzzerOn = 0; vsBuzzerFreq = 0; }

  snprintf(vsSeg7, sizeof(vsSeg7), "%.1f", vsTempC);
  char row0[32], row1[32];
  if (vsLcdPage == 0) {
    snprintf(row0, sizeof(row0), "T:%sC H:%d%%", vsSeg7, (int)(vsHumPct + 0.5f));
    snprintf(row1, sizeof(row1), "D:%dcm SRV:%03u", (int)(vsDistCm + 0.5f), (unsigned)vsServoDeg);
  } else {
    snprintf(row0, sizeof(row0), "P0:%d%% P1:%d%%", (int)(vsP0Pct + 0.5f), (int)(vsP1Pct + 0.5f));
    snprintf(row1, sizeof(row1), "LUX:%d ESP8266", (int)(vsLux + 0.5f));
  }
  vsPadRow(vsLcd[0], row0);
  vsPadRow(vsLcd[1], row1);
}

static void vsEmitState() {
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"vs\\":{\\"lcd\\":[\\"%s\\",\\"%s\\"],\\"backlight\\":1,\\"seg7\\":\\"%s\\",\\"led_mask\\":%u,\\"rgb\\":[%u,%u,%u],\\"servo\\":%u,\\"buzzer\\":{\\"on\\":%u,\\"freq\\":%u}}}\\n",
    vsLcd[0], vsLcd[1], vsSeg7, (unsigned)vsLedMask,
    (unsigned)vsRgb[0], (unsigned)vsRgb[1], (unsigned)vsRgb[2],
    (unsigned)vsServoDeg, (unsigned)vsBuzzerOn, (unsigned)vsBuzzerFreq
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  vsLastTxMs = millis();
  vsDirty = false;
}

static void sendPixel512(uint16_t x, uint16_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t coreId) {
  uint8_t pkt[8] = {
    0xAA, 0x55, (uint8_t)(x & 0xFFU), (uint8_t)(y & 0xFFU), r, g, b,
    (uint8_t)((coreId & 0x3FU) | (((x >> 8) & 0x01U) << 6) | (((y >> 8) & 0x01U) << 7))
  };
  Serial.write(pkt, 8);
}

static void stepFramebufferStream() {
  uint32_t now = millis();
  if ((now - fbLastBatchMs) < 20U) return;
  fbLastBatchMs = now;
  const uint16_t W = 80, H = 60;
  float t = (float)fbFrameTick * 0.12f;
  for (uint8_t i = 0; i < 10; i++) {
    uint16_t idx = fbCursorIdx++;
    if (fbCursorIdx >= W * H) { fbCursorIdx = 0; fbFrameTick++; }
    uint16_t x = idx % W;
    uint16_t y = idx / W;
    float norm = (sinf(((float)x / (float)W) * 6.283f + t) + cosf(((float)y / (float)H) * 6.283f - t) + 2.0f) * 0.25f;
    uint8_t r = (uint8_t)clampF(255.0f * sinf(norm * 3.14159f), 0.0f, 255.0f);
    uint8_t g = (uint8_t)clampF(255.0f * norm, 0.0f, 255.0f);
    uint8_t b = (uint8_t)clampF(255.0f * (1.0f - norm), 0.0f, 255.0f);
    sendPixel512(x, y, r, g, b, (uint8_t)(x & 0x07U));
  }
}

static const char* authStr8266(uint8_t enc) {
  switch (enc) {
    case ENC_TYPE_NONE: return "OPEN";
    case ENC_TYPE_WEP: return "WEP";
    case ENC_TYPE_TKIP: return "WPA";
    case ENC_TYPE_CCMP: return "WPA2";
    case ENC_TYPE_AUTO: return "WPA/WPA2";
    default: return "WPA2";
  }
}

static void ensureEsp8266WifiReady() {
  if (wifiReady) return;
  WiFi.forceSleepWake();
  delay(1);
  WiFi.mode(WIFI_STA);
  WiFi.setOutputPower(14.0f);
  delay(80);
  WiFi.disconnect(false);
  wifiReady = true;
}

static void startWifiScan() {
  if (wifiScanning) return;
  ensureEsp8266WifiReady();
  int8_t rc = WiFi.scanNetworks(true, true);
  if (rc == WIFI_SCAN_RUNNING) {
    wifiScanning = true;
  } else {
    WiFi.scanDelete();
    wifiScanning = false;
  }
  emitRfStatus();
}

static void pollWifiScan() {
  if (!wifiScanning) return;
  int count = WiFi.scanComplete();
  if (count == WIFI_SCAN_RUNNING) return;
  wifiScanning = false;
  if (count < 0) {
    WiFi.scanDelete();
    emitRfStatus();
    return;
  }
  wifiScanSeq++;
  int n = snprintf(txLineBuf, sizeof(txLineBuf), "{\\"rf\\":\\"wifi_scan_start\\",\\"scan\\":%lu,\\"t_ms\\":%lu}\\n", (unsigned long)wifiScanSeq, (unsigned long)millis());
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);

  char escapedSsid[160];
  char bssidStr[24];
  for (int i = 0; i < count; i++) {
    int32_t ch = WiFi.channel(i);
    if (ch < 1 || ch > 13) continue;
    const uint8_t* mac = WiFi.BSSID(i);
    if (mac) {
      snprintf(bssidStr, sizeof(bssidStr), "%02X:%02X:%02X:%02X:%02X:%02X", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    } else {
      strncpy(bssidStr, "00:00:00:00:00:00", sizeof(bssidStr));
    }
    const char* rawSsid = WiFi.SSID(i).c_str();
    writeJsonEscaped(escapedSsid, sizeof(escapedSsid), (const uint8_t*)rawSsid, strlen(rawSsid));
    n = snprintf(
      txLineBuf,
      sizeof(txLineBuf),
      "{\\"rf\\":\\"wifi_ap\\",\\"scan\\":%lu,\\"ssid\\":\\"%s\\",\\"bssid\\":\\"%s\\",\\"ch\\":%ld,\\"sec\\":\\"none\\",\\"rssi\\":%ld,\\"auth\\":\\"%s\\",\\"t_ms\\":%lu}\\n",
      (unsigned long)wifiScanSeq, escapedSsid, bssidStr, (long)ch, (long)WiFi.RSSI(i), authStr8266(WiFi.encryptionType(i)), (unsigned long)millis()
    );
    if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  }

  n = snprintf(txLineBuf, sizeof(txLineBuf), "{\\"rf\\":\\"wifi_scan_end\\",\\"scan\\":%lu,\\"count\\":%d,\\"t_ms\\":%lu}\\n", (unsigned long)wifiScanSeq, count, (unsigned long)millis());
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  WiFi.scanDelete();
  emitRfStatus();
}

static bool extractIntField(const char* line, const char* key, int32_t* outVal) {
  const char* p = strstr(line, key);
  if (!p) return false;
  p = strchr(p + strlen(key), ':');
  if (!p) return false;
  p++;
  while (*p == ' ' || *p == '\\t') p++;
  char* endp = nullptr;
  long v = strtol(p, &endp, 10);
  if (endp == p) return false;
  *outVal = (int32_t)v;
  return true;
}

static bool extractFloatField(const char* line, const char* key, float* outVal) {
  const char* p = strstr(line, key);
  if (!p) return false;
  p = strchr(p + strlen(key), ':');
  if (!p) return false;
  p++;
  while (*p == ' ' || *p == '\\t') p++;
  char* endp = nullptr;
  float v = strtof(p, &endp);
  if (endp == p) return false;
  *outVal = v;
  return true;
}

static bool extractStringField(const char* line, const char* key, char* dst, size_t dstCap, bool allowEmpty = false) {
  if (!dst || dstCap == 0) return false;
  dst[0] = '\\0';
  const char* p = strstr(line, key);
  if (!p) return false;
  p = strchr(p + strlen(key), ':');
  if (!p) return false;
  p++;
  while (*p == ' ' || *p == '\\t') p++;
  if (*p != '"') return false;
  p++;
  size_t out = 0;
  while (*p && *p != '"' && out + 1 < dstCap) {
    if (*p == '\\\\') {
      p++;
      if (*p == '\\0') { dst[0] = '\\0'; return false; }
      dst[out++] = *p++;
    } else {
      dst[out++] = *p++;
    }
  }
  if (*p != '"') { dst[0] = '\\0'; return false; }
  dst[out] = '\\0';
  return allowEmpty ? true : (out > 0);
}

static void handleCommandLine(const char* line) {
  if (strstr(line, "\\"studio_hello\\"")) {
    emitStudioAnnouncement();
    return;
  }
  if (strstr(line, "\\"tab_mode\\"")) {
    char tabBuf[24] = { 0 };
    if (extractStringField(line, "\\"tab\\"", tabBuf, sizeof(tabBuf))) {
      if (strcmp(tabBuf, "wireless") == 0) studioMode = STUDIO_MODE_WIRELESS;
      else if (strcmp(tabBuf, "shield") == 0) studioMode = STUDIO_MODE_SHIELD;
      else if (strcmp(tabBuf, "framebuffer") == 0) studioMode = STUDIO_MODE_FRAMEBUFFER;
      else if (strcmp(tabBuf, "all") == 0) studioMode = STUDIO_MODE_ALL;
      else studioMode = STUDIO_MODE_TELEMETRY;
    }
    if (studioMode == STUDIO_MODE_SHIELD || studioMode == STUDIO_MODE_ALL) {
      vsRecompute();
      vsDirty = true;
    }
    if (studioMode == STUDIO_MODE_WIRELESS || studioMode == STUDIO_MODE_ALL) {
      emitRfStatus();
      lastRfScanMs = millis();
      startWifiScan();
    } else if (wifiScanning) {
      WiFi.scanDelete();
      wifiScanning = false;
    }
    emitStudioAnnouncement();
    return;
  }
  if (strstr(line, "\\"vs_in\\"")) {
    int32_t lv = 0;
    float fv = 0.0f;
    bool changed = false;
    if (extractIntField(line, "\\"btn\\"", &lv)) {
      int32_t st = 0;
      if (extractIntField(line, "\\"state\\"", &st) && lv >= 0 && lv < 8) {
        uint8_t prev = vsBtnPressed[lv];
        uint8_t pressed = strstr(line, "\\"low\\"") ? (st == 0 ? 1U : 0U) : (st == 1 ? 1U : 0U);
        vsBtnPressed[lv] = pressed;
        changed = true;
        if (!prev && pressed) {
          if (lv == 0) vsLcdPage = (uint8_t)((vsLcdPage + 1U) % 2U);
          else if (lv == 1) vsAlarmMuted = (uint8_t)!vsAlarmMuted;
          else if (lv == 2) vsServoDeg = (vsServoDeg >= 180) ? 0 : (uint8_t)(vsServoDeg + 30);
        }
      }
    }
    bool adc12 = strstr(line, "\\"adc12\\"") != nullptr;
    bool adc10 = strstr(line, "\\"adc10\\"") != nullptr;
    bool rawAdc = adc12 || adc10;
    float maxC = adc12 ? 4095.0f : 1023.0f;
    float vref = adc12 ? 3.3f : 5.0f;
    if (extractFloatField(line, "\\"temp\\"", &fv)) { vsTempC = clampF(rawAdc ? ((fv / maxC) * vref) / 0.01f : fv, -10.0f, 150.0f); changed = true; }
    if (extractFloatField(line, "\\"hum\\"", &fv)) { vsHumPct = clampF(fv, 0.0f, 100.0f); changed = true; }
    if (extractFloatField(line, "\\"lux\\"", &fv)) { vsLux = clampF(rawAdc ? (fv / maxC) * 1000.0f : fv, 0.0f, 1000.0f); changed = true; }
    if (extractFloatField(line, "\\"dist\\"", &fv)) { vsDistCm = clampF(fv, 2.0f, 400.0f); changed = true; }
    if (extractFloatField(line, "\\"p0\\"", &fv)) { vsP0Pct = clampF(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); vsServoDeg = (uint8_t)((vsP0Pct * 180.0f) / 100.0f + 0.5f); changed = true; }
    if (extractFloatField(line, "\\"p1\\"", &fv)) { vsP1Pct = clampF(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); changed = true; }
    if (changed) { vsRecompute(); vsDirty = true; }
    return;
  }
  if (strstr(line, "\\"rf_scan_wifi\\"")) { startWifiScan(); return; }
  if (strstr(line, "\\"rf_auto\\"")) {
    if (strstr(line, "true")) autoRfEnabled = true;
    else if (strstr(line, "false")) autoRfEnabled = false;
    emitRfStatus();
    return;
  }
  if (strstr(line, "\\"wifi_set\\"")) {
    WifiCredRecord rec;
    memset(&rec, 0, sizeof(rec));
    bool okS = extractStringField(line, "\\"ssid\\"", rec.ssid, sizeof(rec.ssid), false);
    bool okP = extractStringField(line, "\\"pass\\"", rec.pass, sizeof(rec.pass), true);
    size_t sLen = strlen(rec.ssid), pLen = strlen(rec.pass);
    if (okS && okP && sLen >= 1 && sLen <= 32 && (pLen == 0 || (pLen >= 8 && pLen <= 63))) {
      rec.magic = WIFI_EEPROM_MAGIC;
      EEPROM.begin(sizeof(WifiCredRecord));
      EEPROM.put(0, rec);
      EEPROM.commit();
      memcpy(savedSsid, rec.ssid, sizeof(savedSsid));
      memcpy(savedPass, rec.pass, sizeof(savedPass));
      wifiCredsSaved = true;
      if (wifiScanning) {
        WiFi.scanDelete();
        wifiScanning = false;
      }
      ensureEsp8266WifiReady();
      WiFi.begin(savedSsid, savedPass[0] ? savedPass : nullptr);
    }
    secureZeroMemory(&rec, sizeof(rec));
    emitRfStatus();
    return;
  }
  if (strstr(line, "\\"wifi_clear\\"")) {
    WifiCredRecord blank;
    memset(&blank, 0, sizeof(blank));
    EEPROM.begin(sizeof(WifiCredRecord));
    EEPROM.put(0, blank);
    EEPROM.commit();
    secureZeroMemory(savedSsid, sizeof(savedSsid));
    secureZeroMemory(savedPass, sizeof(savedPass));
    wifiCredsSaved = false;
    if (wifiScanning) {
      WiFi.scanDelete();
      wifiScanning = false;
    }
    if (wifiReady) WiFi.disconnect(false);
    emitRfStatus();
    return;
  }
  float ctrlVal = 0.0f;
  if (extractFloatField(line, "\\"freq_hz\\"", &ctrlVal)) teleFreqHz = clampF(ctrlVal, 0.5f, 40.0f);
  if (extractFloatField(line, "\\"amp\\"", &ctrlVal)) teleAmpV = clampF(ctrlVal, 0.1f, 3.0f);
}

void setup() {
  Serial.begin(UART_BAUD);
  delay(150);
  Serial.write('\\n');
  // Zero-RF Cold Boot: disable SDK flash writes/auto-connect and keep Wi-Fi asleep until Wireless/RF is used.
  WiFi.persistent(false);
  WiFi.setAutoConnect(false);
  WiFi.mode(WIFI_OFF);
  WiFi.forceSleepBegin();
  delay(1);
  loadWifiCreds();
  vsRecompute();
  emitStudioAnnouncement();
}

void loop() {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\\n' || c == '\\r') {
      if (rxLineLen > 0) {
        rxLineBuf[rxLineLen] = '\\0';
        handleCommandLine(rxLineBuf);
        secureZeroMemory(rxLineBuf, sizeof(rxLineBuf));
        rxLineLen = 0;
      }
    } else if (rxLineLen + 1 < sizeof(rxLineBuf)) {
      rxLineBuf[rxLineLen++] = c;
    } else {
      secureZeroMemory(rxLineBuf, sizeof(rxLineBuf));
      rxLineLen = 0;
    }
  }

  pollWifiScan();
  uint32_t now = millis();

  if (studioMode != STUDIO_MODE_FRAMEBUFFER && (now - lastStudioAnnounceMs >= 3000U)) {
    emitStudioAnnouncement();
  }
  if (studioMode == STUDIO_MODE_TELEMETRY || studioMode == STUDIO_MODE_ALL) {
    uint32_t teleIv = (studioMode == STUDIO_MODE_ALL) ? 100U : 20U;
    if ((now - lastTelemetryMs) >= teleIv) {
      lastTelemetryMs = now;
      emitTelemetrySample();
    }
  }
  if (studioMode == STUDIO_MODE_SHIELD || studioMode == STUDIO_MODE_ALL) {
    uint32_t shieldIv = (studioMode == STUDIO_MODE_ALL) ? 250U : 100U;
    if (vsDirty || (now - vsLastTxMs) >= shieldIv) vsEmitState();
  }
  if (studioMode == STUDIO_MODE_FRAMEBUFFER) stepFramebufferStream();
  if ((studioMode == STUDIO_MODE_WIRELESS || studioMode == STUDIO_MODE_ALL) && autoRfEnabled && !wifiScanning && (now - lastRfScanMs >= autoRfIntervalMs)) {
    lastRfScanMs = now;
    startWifiScan();
  }

  delay((studioMode == STUDIO_MODE_FRAMEBUFFER || studioMode == STUDIO_MODE_TELEMETRY) ? 1 : 10);
}
`;
}

/**
 * Compact All-in-One Arduino AVR Firmware (Uno / Nano / Mega).
 * Static char buffers only, dtostrf float formatting, no external libraries needed.
 */
export function generateArduinoAvrAllInOneCode(): string {
  return `/*
 * OpenSerial Studio — Compact All-in-One Arduino AVR Lab Firmware
 * Target: Arduino Uno / Nano (ATmega328P) / Mega (ATmega2560)
 * Baudrate: 115200 bps | Zero String objects | Zero external libraries
 */

#include <Arduino.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum StudioMode : uint8_t {
  MODE_TELEMETRY = 0,
  MODE_SHIELD = 1,
  MODE_FRAMEBUFFER = 2,
  MODE_ALL = 3
};

static StudioMode currentMode = MODE_TELEMETRY;
static char rxBuf[128];
static uint8_t rxIdx = 0;
static unsigned long lastAnnounceMs = 0;
static unsigned long lastTeleMs = 0;
static unsigned long lastShieldMs = 0;
static unsigned long lastFbMs = 0;

static float teleFreqHz = 2.0f;
static float teleAmpV = 1.8f;
static float vsTempC = 24.5f;
static float vsHumPct = 52.0f;
static float vsLux = 320.0f;
static float vsDistCm = 42.0f;
static float vsP0Pct = 50.0f;
static float vsP1Pct = 65.0f;
static uint8_t vsServoDeg = 90;
static uint8_t vsLedMask = 0x03;
static uint8_t vsLcdPage = 0;
static uint8_t vsBtnPressed[8] = { 0 };
static bool vsDirty = true;

static float clampAvrF(float v, float lo, float hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

static bool extractAvrNum(const char* line, const char* key, float* outVal) {
  const char* p = strstr(line, key);
  if (!p) return false;
  const char* col = strchr(p + strlen(key), ':');
  if (!col) return false;
  *outVal = (float)atof(col + 1);
  return true;
}

static uint16_t fbIdx = 0;
static uint16_t fbTick = 0;

static void emitStudioAnnouncement() {
  const char* m = (currentMode == MODE_SHIELD) ? "shield"
    : (currentMode == MODE_FRAMEBUFFER) ? "framebuffer"
    : (currentMode == MODE_ALL) ? "all" : "telemetry";
  Serial.print("{\\"os_studio\\":{\\"proto\\":1,\\"board\\":\\"Arduino AVR\\",\\"caps\\":[\\"telemetry\\",\\"shield\\",\\"framebuffer\\"],\\"mode\\":\\"");
  Serial.print(m);
  Serial.println("\\"}}");
  lastAnnounceMs = millis();
}

static void emitTelemetry() {
  unsigned long nowUs = micros();
  float tSec = (float)nowUs * 1.0e-6f;
  float sig = 2.5f + teleAmpV * sinf(6.28318f * teleFreqHz * tSec);
  int rawA0 = analogRead(A0);
  char sigStr[12];
  dtostrf(sig, 1, 3, sigStr);
  char tx[112];
  snprintf(tx, sizeof(tx), "{\\"t_us\\":%lu,\\"Signal_V\\":%s,\\"A0_Raw\\":%d}", nowUs, sigStr, rawA0);
  Serial.println(tx);
}

static void emitShield() {
  char tStr[10];
  dtostrf(vsTempC, 1, 1, tStr);
  char row0[17], row1[17];
  if (vsLcdPage) {
    snprintf(row0, sizeof(row0), "H:%3d%% D:%3dcm  ", (int)(vsHumPct + 0.5f), (int)(vsDistCm + 0.5f));
  } else {
    snprintf(row0, sizeof(row0), "T:%sC AVR OK   ", tStr);
  }
  snprintf(row1, sizeof(row1), "P0:%3d%% SRV:%03u ", (int)(vsP0Pct + 0.5f), (unsigned)vsServoDeg);
  char tx[176];
  snprintf(
    tx, sizeof(tx),
    "{\\"vs\\":{\\"lcd\\":[\\"%s\\",\\"%s\\"],\\"backlight\\":1,\\"seg7\\":\\"%s\\",\\"led_mask\\":%u,\\"rgb\\":[20,200,220],\\"servo\\":%u,\\"buzzer\\":{\\"on\\":0,\\"freq\\":0}}}",
    row0, row1, tStr, (unsigned)vsLedMask, (unsigned)vsServoDeg
  );
  Serial.println(tx);
  lastShieldMs = millis();
  vsDirty = false;
}

static void sendPixel512(uint16_t x, uint16_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t coreId) {
  uint8_t pkt[8] = {
    0xAA, 0x55, (uint8_t)(x & 0xFF), (uint8_t)(y & 0xFF), r, g, b,
    (uint8_t)((coreId & 0x3F) | (((x >> 8) & 1) << 6) | (((y >> 8) & 1) << 7))
  };
  Serial.write(pkt, 8);
}

static void stepFramebuffer() {
  unsigned long now = millis();
  if (now - lastFbMs < 25UL) return;
  lastFbMs = now;
  const uint16_t W = 80, H = 60;
  for (uint8_t i = 0; i < 8; i++) {
    uint16_t idx = fbIdx++;
    if (fbIdx >= W * H) { fbIdx = 0; fbTick++; }
    uint16_t x = idx % W;
    uint16_t y = idx / W;
    uint8_t v = (uint8_t)((x * 3U + y * 4U + fbTick * 6U) & 0xFFU);
    sendPixel512(x, y, v, (uint8_t)(255U - v), (uint8_t)((x + fbTick * 3U) & 0xFFU), 0);
  }
}

static void processLine(const char* line) {
  if (strstr(line, "\\"studio_hello\\"")) {
    emitStudioAnnouncement();
    return;
  }
  if (strstr(line, "\\"tab_mode\\"")) {
    if (strstr(line, "\\"shield\\"")) currentMode = MODE_SHIELD;
    else if (strstr(line, "\\"framebuffer\\"")) currentMode = MODE_FRAMEBUFFER;
    else if (strstr(line, "\\"all\\"")) currentMode = MODE_ALL;
    else currentMode = MODE_TELEMETRY;
    if (currentMode == MODE_SHIELD || currentMode == MODE_ALL) vsDirty = true;
    emitStudioAnnouncement();
    return;
  }
  if (strstr(line, "\\"vs_in\\"")) {
    float fv = 0.0f;
    float sv = 0.0f;
    if (extractAvrNum(line, "\\"btn\\"", &fv)) {
      int bIdx = (int)fv;
      if (bIdx >= 0 && bIdx < 8) {
        uint8_t prev = vsBtnPressed[bIdx];
        uint8_t pressed = 1U;
        if (extractAvrNum(line, "\\"state\\"", &sv)) {
          pressed = strstr(line, "\\"low\\"") ? (sv < 0.5f ? 1U : 0U) : (sv >= 0.5f ? 1U : 0U);
        }
        vsBtnPressed[bIdx] = pressed;
        vsDirty = true;
        if (!prev && pressed) {
          if (bIdx == 0) vsLcdPage = (uint8_t)!vsLcdPage;
          vsLedMask ^= (uint8_t)(1U << (bIdx & 0x07));
        }
      }
    }
    bool adc12 = strstr(line, "\\"adc12\\"") != nullptr;
    bool adc10 = strstr(line, "\\"adc10\\"") != nullptr;
    bool rawAdc = adc12 || adc10;
    float maxC = adc12 ? 4095.0f : 1023.0f;
    float vref = adc12 ? 3.3f : 5.0f;
    if (extractAvrNum(line, "\\"temp\\"", &fv)) { vsTempC = clampAvrF(rawAdc ? ((fv / maxC) * vref) / 0.01f : fv, -10.0f, 150.0f); vsDirty = true; }
    if (extractAvrNum(line, "\\"hum\\"", &fv)) { vsHumPct = clampAvrF(fv, 0.0f, 100.0f); vsDirty = true; }
    if (extractAvrNum(line, "\\"lux\\"", &fv)) { vsLux = clampAvrF(rawAdc ? (fv / maxC) * 1000.0f : fv, 0.0f, 1000.0f); vsDirty = true; }
    if (extractAvrNum(line, "\\"dist\\"", &fv)) { vsDistCm = clampAvrF(fv, 2.0f, 400.0f); vsDirty = true; }
    if (extractAvrNum(line, "\\"p0\\"", &fv)) { vsP0Pct = clampAvrF(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); vsServoDeg = (uint8_t)((vsP0Pct * 180.0f) / 100.0f + 0.5f); vsDirty = true; }
    if (extractAvrNum(line, "\\"p1\\"", &fv)) { vsP1Pct = clampAvrF(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); vsDirty = true; }
    return;
  }
  float ctrlVal = 0.0f;
  if (extractAvrNum(line, "\\"freq_hz\\"", &ctrlVal)) teleFreqHz = clampAvrF(ctrlVal, 0.5f, 40.0f);
  if (extractAvrNum(line, "\\"amp\\"", &ctrlVal)) teleAmpV = clampAvrF(ctrlVal, 0.1f, 3.0f);
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.write('\\n');
  emitStudioAnnouncement();
}

void loop() {
  while (Serial.available() > 0) {
    char ch = (char)Serial.read();
    if (ch == '\\n' || ch == '\\r') {
      if (rxIdx > 0) { rxBuf[rxIdx] = '\\0'; processLine(rxBuf); rxIdx = 0; }
    } else if (rxIdx + 1 < sizeof(rxBuf)) {
      rxBuf[rxIdx++] = ch;
    } else {
      rxIdx = 0;
    }
  }

  unsigned long now = millis();
  if (currentMode != MODE_FRAMEBUFFER && (now - lastAnnounceMs >= 3000UL)) emitStudioAnnouncement();
  if (currentMode == MODE_TELEMETRY || currentMode == MODE_ALL) {
    unsigned long iv = (currentMode == MODE_ALL) ? 100UL : 40UL;
    if (now - lastTeleMs >= iv) { lastTeleMs = now; emitTelemetry(); }
  }
  if (currentMode == MODE_SHIELD || currentMode == MODE_ALL) {
    unsigned long iv = (currentMode == MODE_ALL) ? 250UL : 100UL;
    if (vsDirty || (now - lastShieldMs >= iv)) emitShield();
  }
  if (currentMode == MODE_FRAMEBUFFER) stepFramebuffer();
}
`;
}

/**
 * Unified All-in-One STM32 HAL Pure C Module (Zero malloc, DMA UART Idle RX).
 */
export function generateStm32AllInOneCode(): string {
  return `/*
 * OpenSerial Studio — Unified All-in-One STM32 HAL Lab Module (Pure C)
 * Target: STM32F1 / STM32F4 / STM32G4 / STM32H7 (STM32CubeIDE)
 * UART: huart2 @ 115200-8-N-1 | Zero malloc | Integer-tenths formatting
 */

#include "main.h"
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern UART_HandleTypeDef huart2;

#define OS_RX_BUF_SIZE 320U
#define OS_TX_BUF_SIZE 320U

typedef enum {
    OS_MODE_TELEMETRY = 0,
    OS_MODE_SHIELD = 1,
    OS_MODE_FRAMEBUFFER = 2,
    OS_MODE_ALL = 3
} OsStudioMode;

static uint8_t osRxDmaBuf[OS_RX_BUF_SIZE];
static volatile char osRxLine[OS_RX_BUF_SIZE];
static volatile uint8_t osRxReady = 0U;

static OsStudioMode g_mode = OS_MODE_TELEMETRY;
static uint32_t g_lastAnnounceTick = 0U;
static uint32_t g_lastTeleTick = 0U;
static uint32_t g_lastShieldTick = 0U;
static uint32_t g_lastFbTick = 0U;
static float g_teleFreqHz = 5.0f;
static float g_teleAmpV = 1.40f;

static float g_vsTempC = 24.8f;
static float g_vsHumPct = 52.0f;
static float g_vsLux = 320.0f;
static float g_vsDistCm = 42.0f;
static float g_vsP0Pct = 50.0f;
static float g_vsP1Pct = 65.0f;
static uint8_t g_vsServoDeg = 90U;
static uint8_t g_vsLedMask = 0x03U;
static uint8_t g_vsLcdPage = 0U;
static uint8_t g_vsBtnPressed[8] = { 0 };
static uint8_t g_vsDirty = 1U;
static uint16_t g_fbIdx = 0U;
static uint16_t g_fbTick = 0U;

static float os_clamp_f(float v, float lo, float hi) {
    return (v < lo) ? lo : ((v > hi) ? hi : v);
}

static uint8_t os_extract_f(const char *line, const char *key, float *outVal) {
    const char *p = strstr(line, key);
    if (!p) return 0U;
    const char *col = strchr(p + strlen(key), ':');
    if (!col) return 0U;
    const char *vstart = col + 1;
    while (*vstart == ' ' || *vstart == '\\t') vstart++;
    char *endp = NULL;
    float v = strtof(vstart, &endp);
    if (endp == vstart) return 0U;
    *outVal = v;
    return 1U;
}

static void os_uart_write_str(const char *s, size_t len) {
    if (s && len > 0U) {
        HAL_UART_Transmit(&huart2, (uint8_t *)s, (uint16_t)len, 20);
    }
}

static void os_format_tenths(char *out, size_t cap, float val) {
    int scaled = (int)(val >= 0.0f ? (val * 10.0f + 0.5f) : (val * 10.0f - 0.5f));
    int whole = scaled / 10;
    int frac = scaled % 10;
    if (frac < 0) frac = -frac;
    snprintf(out, cap, "%s%d.%d", (scaled < 0 && whole == 0) ? "-" : "", whole, frac);
}

static void os_emit_announcement(void) {
    char tx[OS_TX_BUF_SIZE];
    const char *m = (g_mode == OS_MODE_SHIELD) ? "shield"
                  : (g_mode == OS_MODE_FRAMEBUFFER) ? "framebuffer"
                  : (g_mode == OS_MODE_ALL) ? "all" : "telemetry";
    int n = snprintf(
        tx, sizeof(tx),
        "{\\"os_studio\\":{\\"proto\\":1,\\"board\\":\\"STM32 HAL\\",\\"caps\\":[\\"telemetry\\",\\"shield\\",\\"framebuffer\\"],\\"mode\\":\\"%s\\"}}\\r\\n",
        m
    );
    if (n > 0) os_uart_write_str(tx, ((size_t)n < sizeof(tx)) ? (size_t)n : (sizeof(tx) - 1U));
    g_lastAnnounceTick = HAL_GetTick();
}

static void os_emit_telemetry(void) {
    char tx[OS_TX_BUF_SIZE];
    uint32_t ms = HAL_GetTick();
    float tSec = (float)ms * 0.001f;
    float sig = 1.65f + g_teleAmpV * sinf(6.2831853f * g_teleFreqHz * tSec);
    int mv = (int)(sig * 1000.0f);
    int n = snprintf(
        tx, sizeof(tx),
        "{\\"t_us\\":%lu,\\"Signal_V\\":%d.%03d,\\"SysTick_ms\\":%lu}\\r\\n",
        (unsigned long)(ms * 1000UL), mv / 1000, abs(mv % 1000), (unsigned long)ms
    );
    if (n > 0) os_uart_write_str(tx, ((size_t)n < sizeof(tx)) ? (size_t)n : (sizeof(tx) - 1U));
}

static void os_emit_shield(void) {
    char tx[OS_TX_BUF_SIZE];
    char tStr[12];
    char row0[17], row1[17];
    os_format_tenths(tStr, sizeof(tStr), g_vsTempC);
    if (g_vsLcdPage) {
        snprintf(row0, sizeof(row0), "H:%3d%% D:%3dcm  ", (int)(g_vsHumPct + 0.5f), (int)(g_vsDistCm + 0.5f));
    } else {
        snprintf(row0, sizeof(row0), "T:%sC STM32    ", tStr);
    }
    snprintf(row1, sizeof(row1), "P0:%3d%% SRV:%03u ", (int)(g_vsP0Pct + 0.5f), (unsigned)g_vsServoDeg);
    int n = snprintf(
        tx, sizeof(tx),
        "{\\"vs\\":{\\"lcd\\":[\\"%s\\",\\"%s\\"],\\"backlight\\":1,\\"seg7\\":\\"%s\\",\\"led_mask\\":%u,\\"rgb\\":[20,200,220],\\"servo\\":%u,\\"buzzer\\":{\\"on\\":0,\\"freq\\":0}}}\\r\\n",
        row0, row1, tStr, (unsigned)g_vsLedMask, (unsigned)g_vsServoDeg
    );
    if (n > 0) os_uart_write_str(tx, ((size_t)n < sizeof(tx)) ? (size_t)n : (sizeof(tx) - 1U));
    g_lastShieldTick = HAL_GetTick();
    g_vsDirty = 0U;
}

static void os_send_pixel512(uint16_t x, uint16_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t coreId) {
    uint8_t pkt[8] = {
        0xAA, 0x55, (uint8_t)(x & 0xFFU), (uint8_t)(y & 0xFFU), r, g, b,
        (uint8_t)((coreId & 0x3FU) | (((x >> 8) & 0x01U) << 6) | (((y >> 8) & 0x01U) << 7))
    };
    HAL_UART_Transmit(&huart2, pkt, 8, 10);
}

static void os_process_rx(const char *line) {
    if (strstr(line, "\\"studio_hello\\"")) {
        os_emit_announcement();
        return;
    }
    if (strstr(line, "\\"tab_mode\\"")) {
        if (strstr(line, "\\"shield\\"")) g_mode = OS_MODE_SHIELD;
        else if (strstr(line, "\\"framebuffer\\"")) g_mode = OS_MODE_FRAMEBUFFER;
        else if (strstr(line, "\\"all\\"")) g_mode = OS_MODE_ALL;
        else g_mode = OS_MODE_TELEMETRY;
        if (g_mode == OS_MODE_SHIELD || g_mode == OS_MODE_ALL) g_vsDirty = 1U;
        os_emit_announcement();
        return;
    }
    if (strstr(line, "\\"vs_in\\"")) {
        float fv = 0.0f;
        float sv = 0.0f;
        if (os_extract_f(line, "\\"btn\\"", &fv)) {
            int bIdx = (int)fv;
            if (bIdx >= 0 && bIdx < 8) {
                uint8_t prev = g_vsBtnPressed[bIdx];
                uint8_t pressed = 1U;
                if (os_extract_f(line, "\\"state\\"", &sv)) {
                    pressed = strstr(line, "\\"low\\"") ? (sv < 0.5f ? 1U : 0U) : (sv >= 0.5f ? 1U : 0U);
                }
                g_vsBtnPressed[bIdx] = pressed;
                g_vsDirty = 1U;
                if (!prev && pressed) {
                    if (bIdx == 0) g_vsLcdPage = (uint8_t)!g_vsLcdPage;
                    g_vsLedMask ^= (uint8_t)(1U << (bIdx & 0x07));
                }
            }
        }
        uint8_t adc12 = strstr(line, "\\"adc12\\"") != NULL ? 1U : 0U;
        uint8_t adc10 = strstr(line, "\\"adc10\\"") != NULL ? 1U : 0U;
        uint8_t rawAdc = (uint8_t)(adc12 || adc10);
        float maxC = adc12 ? 4095.0f : 1023.0f;
        float vref = adc12 ? 3.3f : 5.0f;
        if (os_extract_f(line, "\\"temp\\"", &fv)) { g_vsTempC = os_clamp_f(rawAdc ? ((fv / maxC) * vref) / 0.01f : fv, -10.0f, 150.0f); g_vsDirty = 1U; }
        if (os_extract_f(line, "\\"hum\\"", &fv)) { g_vsHumPct = os_clamp_f(fv, 0.0f, 100.0f); g_vsDirty = 1U; }
        if (os_extract_f(line, "\\"lux\\"", &fv)) { g_vsLux = os_clamp_f(rawAdc ? (fv / maxC) * 1000.0f : fv, 0.0f, 1000.0f); g_vsDirty = 1U; }
        if (os_extract_f(line, "\\"dist\\"", &fv)) { g_vsDistCm = os_clamp_f(fv, 2.0f, 400.0f); g_vsDirty = 1U; }
        if (os_extract_f(line, "\\"p0\\"", &fv)) { g_vsP0Pct = os_clamp_f(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); g_vsServoDeg = (uint8_t)((g_vsP0Pct * 180.0f) / 100.0f + 0.5f); g_vsDirty = 1U; }
        if (os_extract_f(line, "\\"p1\\"", &fv)) { g_vsP1Pct = os_clamp_f(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); g_vsDirty = 1U; }
        return;
    }
    {
        float ctrlVal = 0.0f;
        if (os_extract_f(line, "\\"freq_hz\\"", &ctrlVal)) g_teleFreqHz = os_clamp_f(ctrlVal, 0.5f, 40.0f);
        if (os_extract_f(line, "\\"amp\\"", &ctrlVal)) g_teleAmpV = os_clamp_f(ctrlVal, 0.1f, 3.0f);
    }
}

void OpenSerial_AllInOne_Init(void) {
    HAL_UARTEx_ReceiveToIdle_DMA(&huart2, osRxDmaBuf, OS_RX_BUF_SIZE);
    __HAL_DMA_DISABLE_IT(huart2.hdmarx, DMA_IT_HT);
    os_emit_announcement();
}

void HAL_UARTEx_RxEventCallback(UART_HandleTypeDef *huart, uint16_t Size) {
    if (huart->Instance == USART2) {
        if (!osRxReady) {
            uint16_t copyLen = (Size < OS_RX_BUF_SIZE - 1U) ? Size : (uint16_t)(OS_RX_BUF_SIZE - 1U);
            memcpy((void *)osRxLine, osRxDmaBuf, copyLen);
            osRxLine[copyLen] = '\\0';
            osRxReady = 1U;
        }
        HAL_UARTEx_ReceiveToIdle_DMA(&huart2, osRxDmaBuf, OS_RX_BUF_SIZE);
        __HAL_DMA_DISABLE_IT(huart2.hdmarx, DMA_IT_HT);
    }
}

void OpenSerial_AllInOne_Task(void) {
    if (osRxReady) {
        char localBuf[OS_RX_BUF_SIZE];
        __disable_irq();
        memcpy(localBuf, (const void *)osRxLine, sizeof(localBuf));
        osRxReady = 0U;
        __enable_irq();
        os_process_rx(localBuf);
    }

    uint32_t now = HAL_GetTick();
    if (g_mode != OS_MODE_FRAMEBUFFER && (now - g_lastAnnounceTick >= 3000U)) os_emit_announcement();
    if (g_mode == OS_MODE_TELEMETRY || g_mode == OS_MODE_ALL) {
        uint32_t iv = (g_mode == OS_MODE_ALL) ? 100U : 20U;
        if (now - g_lastTeleTick >= iv) { g_lastTeleTick = now; os_emit_telemetry(); }
    }
    if (g_mode == OS_MODE_SHIELD || g_mode == OS_MODE_ALL) {
        uint32_t iv = (g_mode == OS_MODE_ALL) ? 250U : 100U;
        if (g_vsDirty || (now - g_lastShieldTick >= iv)) os_emit_shield();
    }
    if (g_mode == OS_MODE_FRAMEBUFFER && (now - g_lastFbTick >= 20U)) {
        g_lastFbTick = now;
        for (uint8_t i = 0; i < 12; i++) {
            uint16_t idx = g_fbIdx++;
            if (g_fbIdx >= 4800U) { g_fbIdx = 0U; g_fbTick++; }
            uint16_t x = idx % 80U, y = idx / 80U;
            uint8_t v = (uint8_t)((x * 3U + y * 4U + g_fbTick * 5U) & 0xFFU);
            os_send_pixel512(x, y, v, (uint8_t)(255U - v), (uint8_t)(y * 4U), 0U);
        }
    }
}
`;
}

/**
 * Unified All-in-One MicroPython Firmware (RP2040 Pico / Pico W / ESP32).
 * Auto-detects network.WLAN at boot to advertise optional "rf_wifi" capability cleanly.
 */
export function generateMicroPythonAllInOneCode(): string {
  return `"""
OpenSerial Studio — Unified All-in-One MicroPython Firmware
Target: Raspberry Pi Pico / Pico W (RP2040/RP2350) & ESP32 MicroPython
Protocol: JSON + 8-byte binary Framebuffer over USB CDC (115200 bps)
"""

import json
import math
import select
import sys
import time

try:
    import network
    _WLAN = network.WLAN(network.STA_IF)
    _WLAN.active(True)
    HAS_WIFI = True
except Exception:
    _WLAN = None
    HAS_WIFI = False

CAPS = ["telemetry", "shield", "framebuffer"]
if HAS_WIFI:
    CAPS.insert(1, "rf_wifi")

BOARD_NAME = "MicroPython + Wi-Fi" if HAS_WIFI else "MicroPython MCU"
current_mode = "telemetry"
tele_freq_hz = 5.0
tele_amp_v = 1.35
rf_auto = True
rf_mode = "wifi" if HAS_WIFI else "ble"
vs_state = {"temp": 24.8, "hum": 52.0, "lux": 320.0, "dist": 42.0, "p0": 50.0, "p1": 65.0, "servo": 90, "led_mask": 3, "page": 0, "btn": [0] * 8}
vs_dirty = True
fb_idx = 0
fb_tick = 0
AUTH_MAP = {0: "OPEN", 1: "WEP", 2: "WPA", 3: "WPA2", 4: "WPA/WPA2", 5: "WPA2_EAP"}

def emit_announcement():
    env = {"os_studio": {"proto": 1, "board": BOARD_NAME, "caps": CAPS, "mode": current_mode}}
    sys.stdout.write(json.dumps(env) + "\\n")

def emit_rf_status():
    sys.stdout.write(json.dumps({
        "rf": "status",
        "mode": rf_mode,
        "auto": rf_auto,
        "interval_ms": 4000,
        "wifi_scanning": False,
        "ble_scanning": False,
        "wifi_capable": HAS_WIFI,
        "ble_capable": False,
    }) + "\\n")

def send_pixel_512(x, y, r, g, b, core_id=0):
    packed = (int(core_id) & 0x3F) | (((int(x) >> 8) & 0x01) << 6) | (((int(y) >> 8) & 0x01) << 7)
    sys.stdout.buffer.write(bytes([0xAA, 0x55, int(x) & 0xFF, int(y) & 0xFF, int(r) & 0xFF, int(g) & 0xFF, int(b) & 0xFF, packed]))

def emit_telemetry():
    now_us = time.ticks_us()
    t_sec = now_us * 1.0e-6
    sig = 1.65 + tele_amp_v * math.sin(6.283185 * tele_freq_hz * t_sec)
    sys.stdout.write(json.dumps({"t_us": now_us, "Signal_V": round(sig, 4)}) + "\\n")

def emit_shield():
    global vs_dirty
    t_str = "%.1f" % vs_state["temp"]
    if vs_state["page"]:
        r0 = ("H:%d%% D:%dcm" % (int(vs_state["hum"]), int(vs_state["dist"]))).ljust(16)[:16]
    else:
        r0 = ("T:%sC H:%d%%" % (t_str, int(vs_state["hum"]))).ljust(16)[:16]
    r1 = ("P0:%d%% SRV:%03d" % (int(vs_state["p0"]), int(vs_state["servo"]))).ljust(16)[:16]
    pkt = {
        "vs": {
            "lcd": [r0, r1],
            "backlight": 1,
            "seg7": t_str,
            "led_mask": vs_state["led_mask"],
            "rgb": [20, 200, 220],
            "servo": vs_state["servo"],
            "buzzer": {"on": 0, "freq": 0},
        }
    }
    sys.stdout.write(json.dumps(pkt) + "\\n")
    vs_dirty = False

def scan_wifi_once():
    if not HAS_WIFI or _WLAN is None:
        return
    seq = int(time.ticks_ms() // 1000)
    sys.stdout.write(json.dumps({"rf": "wifi_scan_start", "scan": seq, "t_ms": time.ticks_ms()}) + "\\n")
    try:
        nets = _WLAN.scan()
    except Exception:
        nets = []
    for item in nets:
        ssid = item[0].decode("utf-8", "replace") if isinstance(item[0], bytes) else str(item[0])
        bssid = ":".join("%02X" % b for b in item[1])
        auth_code = int(item[4]) if len(item) > 4 else 3
        auth_label = AUTH_MAP.get(auth_code, "WPA2")
        sys.stdout.write(json.dumps({
            "rf": "wifi_ap", "scan": seq, "ssid": ssid, "bssid": bssid,
            "ch": int(item[2]), "sec": "none", "rssi": int(item[3]), "auth": auth_label, "t_ms": time.ticks_ms()
        }) + "\\n")
    sys.stdout.write(json.dumps({"rf": "wifi_scan_end", "scan": seq, "count": len(nets), "t_ms": time.ticks_ms()}) + "\\n")

poll_obj = select.poll()
poll_obj.register(sys.stdin, select.POLLIN)
emit_announcement()
last_announce = time.ticks_ms()
last_tele = last_announce
last_shield = last_announce
last_fb = last_announce
last_rf = 0

while True:
    if poll_obj.poll(0):
        line = sys.stdin.readline()
        if line:
            try:
                cmd = json.loads(line.strip())
                cname = cmd.get("cmd")
                if cname == "studio_hello":
                    emit_announcement()
                elif cname == "tab_mode":
                    tab = cmd.get("tab", "telemetry")
                    if tab in ("telemetry", "wireless", "shield", "framebuffer", "all"):
                        current_mode = tab
                    if current_mode in ("shield", "all"):
                        vs_dirty = True
                    if current_mode in ("wireless", "all") and HAS_WIFI:
                        emit_rf_status()
                        last_rf = 0
                    emit_announcement()
                elif cname == "rf_scan_wifi":
                    scan_wifi_once()
                elif cname == "rf_auto":
                    rf_auto = bool(cmd.get("enabled", True))
                    emit_rf_status()
                elif cname == "rf_mode":
                    rm = str(cmd.get("mode", rf_mode))
                    if rm in ("wifi", "ble", "coex"):
                        rf_mode = rm
                    emit_rf_status()
                elif "vs_in" in cmd:
                    vin = cmd["vs_in"]
                    if "btn" in vin:
                        b_idx = int(vin["btn"])
                        if 0 <= b_idx < 8:
                            prev = vs_state["btn"][b_idx]
                            pol_low = str(vin.get("pol", "high")) == "low"
                            st_val = int(vin.get("state", 0 if pol_low else 1))
                            pressed = 1 if ((st_val == 0) if pol_low else (st_val == 1)) else 0
                            vs_state["btn"][b_idx] = pressed
                            if not prev and pressed:
                                if b_idx == 0:
                                    vs_state["page"] = 1 - vs_state["page"]
                                vs_state["led_mask"] ^= (1 << (b_idx & 0x07))
                    mode = str(vin.get("mode", "phys"))
                    raw_adc = mode in ("adc12", "adc10")
                    max_c = 4095.0 if mode == "adc12" else 1023.0
                    vref = 3.3 if mode == "adc12" else 5.0
                    if "temp" in vin:
                        fv = float(vin["temp"])
                        vs_state["temp"] = max(-10.0, min(150.0, ((fv / max_c) * vref) / 0.01 if raw_adc else fv))
                    if "hum" in vin:
                        vs_state["hum"] = max(0.0, min(100.0, float(vin["hum"])))
                    if "lux" in vin:
                        fv = float(vin["lux"])
                        vs_state["lux"] = max(0.0, min(1000.0, (fv / max_c) * 1000.0 if raw_adc else fv))
                    if "dist" in vin:
                        vs_state["dist"] = max(2.0, min(400.0, float(vin["dist"])))
                    if "p0" in vin:
                        fv = float(vin["p0"])
                        vs_state["p0"] = max(0.0, min(100.0, (fv / max_c) * 100.0 if raw_adc else fv))
                        vs_state["servo"] = int((vs_state["p0"] * 180.0) / 100.0)
                    if "p1" in vin:
                        fv = float(vin["p1"])
                        vs_state["p1"] = max(0.0, min(100.0, (fv / max_c) * 100.0 if raw_adc else fv))
                    vs_dirty = True
                else:
                    if "freq_hz" in cmd:
                        tele_freq_hz = max(0.5, min(40.0, float(cmd["freq_hz"])))
                    if "amp" in cmd:
                        tele_amp_v = max(0.1, min(3.0, float(cmd["amp"])))
            except Exception:
                pass

    now = time.ticks_ms()
    if current_mode != "framebuffer" and time.ticks_diff(now, last_announce) >= 3000:
        last_announce = now
        emit_announcement()
    if current_mode in ("telemetry", "all") and time.ticks_diff(now, last_tele) >= (100 if current_mode == "all" else 20):
        last_tele = now
        emit_telemetry()
    if current_mode in ("shield", "all") and (vs_dirty or time.ticks_diff(now, last_shield) >= (250 if current_mode == "all" else 100)):
        last_shield = now
        emit_shield()
    if current_mode in ("wireless", "all") and HAS_WIFI and rf_auto and rf_mode != "ble" and time.ticks_diff(now, last_rf) >= 4000:
        last_rf = now
        scan_wifi_once()
    if current_mode == "framebuffer" and time.ticks_diff(now, last_fb) >= 20:
        last_fb = now
        for _ in range(12):
            idx = fb_idx
            fb_idx += 1
            if fb_idx >= 4800:
                fb_idx = 0
                fb_tick += 1
            x = idx % 80
            y = idx // 80
            v = (x * 3 + y * 4 + fb_tick * 5) & 0xFF
            send_pixel_512(x, y, v, 255 - v, (y * 4) & 0xFF, 0)
    time.sleep_ms(1 if current_mode in ("framebuffer", "telemetry") else 10)
`;
}
