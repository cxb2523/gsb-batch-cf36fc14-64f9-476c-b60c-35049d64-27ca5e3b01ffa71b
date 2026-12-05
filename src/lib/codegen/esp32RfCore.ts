/**
 * Unified ESP32-family firmware builder shared by both:
 *   1) All-in-One Lab (multi-SoC: ESP32, S3, C3, C6, S2, H2 — auto-guarded #if OS_HAS_WIFI / OS_HAS_BLE)
 *   2) Legacy RF Lab (ESP32-S3 standalone Wireless & RF firmware)
 *
 * Uses static buffers only (zero Arduino String variables in runtime loops),
 * Preferences NVS ("os_wifi"), and Core 2.x / 3.x / 4.x BLE auto-adaptation.
 */

export interface Esp32SketchOptions {
  includeStudioSubsystems: boolean;
}

export function renderEsp32UnifiedSketch(options: Esp32SketchOptions): string {
  const studio = options.includeStudioSubsystems;
  const headerBanner = studio
    ? `/*
 * OpenSerial Studio — Unified All-in-One ESP32-Family Lab Firmware
 * Targets: ESP32, ESP32-S3, ESP32-C3, ESP32-C6, ESP32-S2 (no BLE), ESP32-H2 (no Wi-Fi)
 * Baudrate: 115200 bps (Arduino-ESP32 Core 2.x, 3.x & 4.x compatible, zero external libraries)
 *
 * Modes switched automatically in < 5 ms via {"cmd":"tab_mode","tab":...}:
 *   1) telemetry   : 50 Hz multi-harmonic DSP wave (Signal_V) + Heap_KB + Temp_C + RSSI_dBm
 *   2) wireless    : Async Wi-Fi 2.4 GHz + BLE Adv scan + BLE NUS GATT Bench + LAN OSB2 iperf-mini
 *   3) shield      : Bidirectional vs/vs_in Virtual Peripheral Shield (LCD, 7-Seg, LEDs, RGB, Servo)
 *   4) framebuffer : 80x60 8-byte binary pixel stream (<= 4.8 kB/s UART budget)
 *   5) all         : Concurrent low-rate Telemetry (10 Hz) + Shield (4 Hz) + on-demand RF
 *
 * Flash Partition Scheme:
 *   Select Partition Scheme -> "Huge APP (3MB No OTA/1MB SPIFFS)"
 *   Leave WIFI_STA_SSID blank ("") to provision Wi-Fi via USB NVS ("os_wifi") cleanly at runtime.
 */`
    : `/*
 * OpenSerial Studio — Unified ESP32-S3 Wireless & RF Lab Firmware
 * Target: ESP32-S3 / ESP32 (Arduino-ESP32 Core 2.x, 3.x & 4.x)
 * Baudrate: 115200 bps (match OpenSerial Studio UART baudrate)
 * Dependencies: None (uses built-in <WiFi.h> + <WiFiUdp.h> + <BLE.h>/<BLEDevice.h> + FreeRTOS)
 *
 * Includes:
 *   1) Slice 1 RF Scanner: Async 2.4 GHz Wi-Fi AP scan + FreeRTOS-queued BLE adv scan
 *   2) Slice 2 BLE NUS GATT Bench: Web Bluetooth Echo RTT, TX Burst (OSBR ground-truth),
 *      RX Notify Stream, and negotiated ATT MTU report (OSBQ -> OSBM) — works over HTTPS with zero USB
 *   3) Slice 2 LAN Wi-Fi iperf-mini Client: TCP TX (OSB2TX/OSB2OK), TCP RX (OSB2RX),
 *      UDP Echo (OSB2 RTT/P95/RFC 3550 jitter/loss), and BLE Coex Stress mode
 *
 * IMPORTANT — Flash Partition Scheme:
 *   Wi-Fi + Bluedroid exceeds the default 1.2 MB app partition.
 *   Select Partition Scheme -> "Huge APP (3MB No OTA/1MB SPIFFS)"
 *   (CLI: --fqbn esp32:esp32:esp32s3:PartitionScheme=huge_app, or NimBLE-Arduino for smaller flash).
 *
 * Notes:
 *   - Leave WIFI_STA_SSID empty ("") to run Scanner + Web Bluetooth GATT with zero Wi-Fi credentials.
 *   - Runtime NVS Wi-Fi Provisioning: sends {"cmd":"wifi_set","ssid":"...","pass":"..."} or {"cmd":"wifi_clear"} over USB.
 */`;

  const socCapsBlock = studio
    ? `#if defined(__has_include)
  #if __has_include(<sdkconfig.h>)
    #include <sdkconfig.h>
  #endif
  #if __has_include(<soc/soc_caps.h>)
    #include <soc/soc_caps.h>
  #endif
#endif

#if defined(CONFIG_IDF_TARGET_ESP32S3)
  #define OS_BOARD_NAME "ESP32-S3"
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
  #define OS_BOARD_NAME "ESP32-C3"
#elif defined(CONFIG_IDF_TARGET_ESP32C6)
  #define OS_BOARD_NAME "ESP32-C6"
#elif defined(CONFIG_IDF_TARGET_ESP32S2)
  #define OS_BOARD_NAME "ESP32-S2"
#elif defined(CONFIG_IDF_TARGET_ESP32H2)
  #define OS_BOARD_NAME "ESP32-H2"
#else
  #define OS_BOARD_NAME "ESP32"
#endif

#if defined(SOC_WIFI_SUPPORTED)
  #define OS_HAS_WIFI (SOC_WIFI_SUPPORTED ? 1 : 0)
#elif defined(CONFIG_IDF_TARGET_ESP32H2)
  #define OS_HAS_WIFI 0
#else
  #define OS_HAS_WIFI 1
#endif

#if (defined(CONFIG_BT_ENABLED) || (defined(SOC_BLE_SUPPORTED) && SOC_BLE_SUPPORTED)) && !defined(CONFIG_IDF_TARGET_ESP32S2)
  #define OS_HAS_BLE 1
#else
  #define OS_HAS_BLE 0
#endif

#define ENABLE_WIFI_BENCH OS_HAS_WIFI
#define ENABLE_BLE_GATT   OS_HAS_BLE`
    : `#define OS_BOARD_NAME     "ESP32-S3"
#define OS_HAS_WIFI       1
#define OS_HAS_BLE        1
#define ENABLE_WIFI_BENCH 1  // Set 0 to exclude LAN Wi-Fi iperf-mini client
#define ENABLE_BLE_GATT   1  // Set 0 to exclude BLE NUS GATT benchmark server`;

  const studioStateSection = studio
    ? `// ---------------------------------------------------------------------------
// Slice 0: All-in-One Studio Tab Sync + Telemetry + Virtual Shield + Framebuffer
// ---------------------------------------------------------------------------
enum StudioTabMode : uint8_t {
  STUDIO_MODE_TELEMETRY = 0,
  STUDIO_MODE_WIRELESS = 1,
  STUDIO_MODE_SHIELD = 2,
  STUDIO_MODE_FRAMEBUFFER = 3,
  STUDIO_MODE_ALL = 4
};

static StudioTabMode studioMode = STUDIO_MODE_TELEMETRY;
static uint32_t lastStudioAnnounceMs = 0;
static uint32_t lastTelemetryMs = 0;
static float teleFreqHz = 5.0f;
static float teleAmpV = 1.65f;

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
static char vsLcd[2][17] = { "ESP STUDIO OK   ", "P0:50% SRV:090  " };
static char vsSeg7[12] = "24.8";
static uint32_t vsLastTxMs = 0;
static bool vsDirty = true;

// Framebuffer 80x60 sweep state
static uint16_t fbCursorIdx = 0;
static uint16_t fbFrameTick = 0;
static uint32_t fbLastBatchMs = 0;

static const char* studioModeToStr(uint8_t m) {
  switch (m) {
    case STUDIO_MODE_WIRELESS: return "wireless";
    case STUDIO_MODE_SHIELD: return "shield";
    case STUDIO_MODE_FRAMEBUFFER: return "framebuffer";
    case STUDIO_MODE_ALL: return "all";
    default: return "telemetry";
  }
}

static bool studioIsWirelessActive() {
  return (studioMode == STUDIO_MODE_WIRELESS) || (studioMode == STUDIO_MODE_ALL);
}

static void emitStudioAnnouncement() {
  char capsBuf[96];
  snprintf(
    capsBuf,
    sizeof(capsBuf),
    "\\"telemetry\\"%s%s,\\"shield\\",\\"framebuffer\\"",
    OS_HAS_WIFI ? ",\\"rf_wifi\\"" : "",
    OS_HAS_BLE ? ",\\"rf_ble\\"" : ""
  );
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"os_studio\\":{\\"proto\\":1,\\"board\\":\\"%s\\",\\"caps\\":[%s],\\"mode\\":\\"%s\\"}}\\n",
    OS_BOARD_NAME,
    capsBuf,
    studioModeToStr(studioMode)
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  lastStudioAnnounceMs = millis();
}

static void emitTelemetrySample() {
  uint32_t nowUs = (uint32_t)micros();
  float tSec = (float)nowUs * 1.0e-6f;
  float phase = 6.2831853f * teleFreqHz * tSec;
  float sig = 1.65f + teleAmpV * (0.65f * sinf(phase) + 0.25f * sinf(3.0f * phase) + 0.10f * sinf(5.0f * phase));
  float heapKb = (float)ESP.getFreeHeap() / 1024.0f;
#if defined(SOC_TEMP_SENSOR_SUPPORTED) && SOC_TEMP_SENSOR_SUPPORTED && !defined(CONFIG_IDF_TARGET_ESP32)
  float chipTemp = temperatureRead();
  if (!isfinite(chipTemp) || chipTemp < -20.0f || chipTemp > 140.0f) chipTemp = 34.0f;
#else
  float chipTemp = 34.2f + 1.4f * sinf(tSec * 0.4f);
#endif
  int rssi = 0;
#if OS_HAS_WIFI
  if (wifiStaReady && WiFi.status() == WL_CONNECTED) rssi = WiFi.RSSI();
#endif
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"t_us\\":%lu,\\"Signal_V\\":%.4f,\\"Heap_KB\\":%.1f,\\"Temp_C\\":%.1f,\\"RSSI_dBm\\":%d}\\n",
    (unsigned long)nowUs,
    sig,
    heapKb,
    chipTemp,
    rssi
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
}

static float vsClamp(float v, float lo, float hi) {
  return v < lo ? lo : (v > hi ? hi : v);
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
  for (uint8_t i = 0; i < 8; i++) {
    if (vsBtnPressed[i]) pressedMask |= (uint8_t)(1U << i);
  }
  vsLedMask = (uint8_t)((barMask ^ (pressedMask & 0x0FU)) | (pressedMask & 0xF0U));

  float gain = vsClamp(vsP1Pct / 100.0f, 0.15f, 1.0f);
  uint8_t r = 20, g = 200, b = 220;
  if (vsTempC >= 38.0f) { r = 255; g = 56; b = 48; }
  else if (vsTempC >= 28.0f) { r = 245; g = 180; b = 32; }
  vsRgb[0] = (uint8_t)(r * gain);
  vsRgb[1] = (uint8_t)(g * gain);
  vsRgb[2] = (uint8_t)(b * gain);

  if (vsBtnPressed[3]) {
    vsBuzzerOn = 1;
    vsBuzzerFreq = 880;
  } else if (vsTempC >= 40.0f && !vsAlarmMuted) {
    vsBuzzerOn = 1;
    vsBuzzerFreq = 1200;
  } else {
    vsBuzzerOn = 0;
    vsBuzzerFreq = 0;
  }

  snprintf(vsSeg7, sizeof(vsSeg7), "%.1f", vsTempC);
  char row0[32], row1[32];
  if (vsLcdPage == 0) {
    snprintf(row0, sizeof(row0), "T:%sC H:%d%%", vsSeg7, (int)(vsHumPct + 0.5f));
    snprintf(row1, sizeof(row1), "D:%dcm SRV:%03u", (int)(vsDistCm + 0.5f), (unsigned)vsServoDeg);
  } else if (vsLcdPage == 1) {
    snprintf(row0, sizeof(row0), "P0:%d%% P1:%d%%", (int)(vsP0Pct + 0.5f), (int)(vsP1Pct + 0.5f));
    snprintf(row1, sizeof(row1), "LUX:%d LED:%02X", (int)(vsLux + 0.5f), (unsigned)vsLedMask);
  } else {
    snprintf(row0, sizeof(row0), "ALM:%s BUZ:%u", vsAlarmMuted ? "MUTE" : "ARM ", (unsigned)vsBuzzerFreq);
    snprintf(row1, sizeof(row1), "BTN:%02X %s", (unsigned)pressedMask, OS_BOARD_NAME);
  }
  vsPadRow(vsLcd[0], row0);
  vsPadRow(vsLcd[1], row1);
}

static void vsEmitState() {
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"vs\\":{\\"lcd\\":[\\"%s\\",\\"%s\\"],\\"backlight\\":1,\\"seg7\\":\\"%s\\",\\"led_mask\\":%u,\\"rgb\\":[%u,%u,%u],\\"servo\\":%u,\\"buzzer\\":{\\"on\\":%u,\\"freq\\":%u}}}\\n",
    vsLcd[0],
    vsLcd[1],
    vsSeg7,
    (unsigned)vsLedMask,
    (unsigned)vsRgb[0],
    (unsigned)vsRgb[1],
    (unsigned)vsRgb[2],
    (unsigned)vsServoDeg,
    (unsigned)vsBuzzerOn,
    (unsigned)vsBuzzerFreq
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  vsLastTxMs = millis();
  vsDirty = false;
}

static void sendPixel512(uint16_t x, uint16_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t coreId) {
  uint8_t pkt[8] = {
    0xAA,
    0x55,
    (uint8_t)(x & 0xFFU),
    (uint8_t)(y & 0xFFU),
    r,
    g,
    b,
    (uint8_t)((coreId & 0x3FU) | (((x >> 8) & 0x01U) << 6) | (((y >> 8) & 0x01U) << 7))
  };
  Serial.write(pkt, 8);
}

static void stepFramebufferStream() {
  uint32_t now = millis();
  if ((now - fbLastBatchMs) < 20U) return;
  fbLastBatchMs = now;

  const uint16_t W = 80;
  const uint16_t H = 60;
  const uint8_t BATCH = 12; // 96 B / 20 ms = 4.8 kB/s (well below 115200 bps cap)
  float t = (float)fbFrameTick * 0.12f;

  for (uint8_t i = 0; i < BATCH; i++) {
    uint16_t idx = fbCursorIdx++;
    if (fbCursorIdx >= W * H) {
      fbCursorIdx = 0;
      fbFrameTick++;
    }
    uint16_t x = idx % W;
    uint16_t y = idx / W;
    float nx = (float)x / (float)W;
    float ny = (float)y / (float)H;
    float wave = sinf(nx * 6.283f + t) + cosf(ny * 6.283f - t * 0.8f) + sinf((nx + ny) * 4.5f + t * 0.5f);
    float norm = (wave + 3.0f) * (1.0f / 6.0f);
    uint8_t r = (uint8_t)vsClamp(255.0f * sinf(norm * 3.14159f), 0.0f, 255.0f);
    uint8_t g = (uint8_t)vsClamp(255.0f * norm, 0.0f, 255.0f);
    uint8_t b = (uint8_t)vsClamp(255.0f * (1.0f - norm), 0.0f, 255.0f);
    uint8_t core = (uint8_t)((x * 4U) / W + ((y * 4U) / H) * 4U);
    sendPixel512(x, y, r, g, b, core);
  }
}

`
    : '';

  return `${headerBanner}

${socCapsBlock}

// Optional compile-time Wi-Fi STA credentials (prioritized if non-empty; otherwise loaded from NVS "os_wifi").
// Keep blank ("") when using zero-install Web Flasher + runtime USB NVS provisioning.
static const char* WIFI_STA_SSID = "";
static const char* WIFI_STA_PASS = "";

#include <Arduino.h>
#if !defined(ESP_ARDUINO_VERSION_MAJOR) && defined(__has_include)
  #if __has_include(<esp_arduino_version.h>)
    #include <esp_arduino_version.h>
  #endif
#endif
#include <Preferences.h>
#if OS_HAS_WIFI
#include <WiFi.h>
#include <esp_wifi.h>
#if ENABLE_WIFI_BENCH
#include <WiFiUdp.h>
#include <lwip/sockets.h>
#endif
#endif

#if OS_HAS_BLE
#if defined(ESP_ARDUINO_VERSION_MAJOR)
  #if ESP_ARDUINO_VERSION_MAJOR >= 4
    #define OS_BLE_V4 1
  #else
    #define OS_BLE_V4 0
  #endif
#elif defined(__has_include)
  #if __has_include(<BLE.h>)
    #define OS_BLE_V4 1
  #else
    #define OS_BLE_V4 0
  #endif
#else
  #define OS_BLE_V4 0
#endif

#if OS_BLE_V4
#include <BLE.h>
#else
#include <BLEDevice.h>
#include <BLEScan.h>
#include <BLEAdvertisedDevice.h>
#if ENABLE_BLE_GATT
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#endif
#endif
#else
#define OS_BLE_V4 0
#endif // OS_HAS_BLE

#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const uint32_t UART_BAUD = 115200; // Match OpenSerial Studio baudrate
static const size_t BLE_ADV_QUEUE_DEPTH = 32;

// ---------------------------------------------------------------------------
// Portable Little-Endian Helpers
// ---------------------------------------------------------------------------
static inline uint16_t readU16LE(const uint8_t* p) {
  return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static inline uint32_t readU32LE(const uint8_t* p) {
  return (uint32_t)p[0]
    | ((uint32_t)p[1] << 8)
    | ((uint32_t)p[2] << 16)
    | ((uint32_t)p[3] << 24);
}

static inline void writeU16LE(uint8_t* p, uint16_t v) {
  p[0] = (uint8_t)(v & 0xFF);
  p[1] = (uint8_t)((v >> 8) & 0xFF);
}

static inline void writeU32LE(uint8_t* p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xFF);
  p[1] = (uint8_t)((v >> 8) & 0xFF);
  p[2] = (uint8_t)((v >> 16) & 0xFF);
  p[3] = (uint8_t)((v >> 24) & 0xFF);
}

static void secureZeroMemory(void* ptr, size_t len) {
  if (!ptr || len == 0) return;
  volatile uint8_t* p = reinterpret_cast<volatile uint8_t*>(ptr);
  while (len--) {
    *p++ = 0;
  }
}

static char rxLineBuf[384];
static size_t rxLineLen = 0;
static char txLineBuf[512];
#if OS_HAS_WIFI
static bool wifiStaReady = false;
#endif

${studioStateSection}// ---------------------------------------------------------------------------
// Slice 1: RF Scanner State & Queues
// ---------------------------------------------------------------------------
static uint8_t rfMode = ${studio ? '((OS_HAS_WIFI && OS_HAS_BLE) ? 2 : (OS_HAS_WIFI ? 0 : 1))' : '2'}; // 0 = wifi, 1 = ble, 2 = coex
static bool autoEnabled = true;
static uint32_t autoIntervalMs = 4000;
static uint32_t lastAutoTriggerMs = 0;
static uint32_t wifiScanSeq = 0;
static bool wifiScanning = false;
static volatile uint32_t droppedBleCount = 0;
static volatile bool bleScanning = false;
static bool coexBlePending = false;

// Runtime NVS Wi-Fi STA credentials (namespace "os_wifi", zero heap Strings)
static char nvsWifiSsid[33] = { 0 };
static char nvsWifiPass[64] = { 0 };
static bool wifiCredsSaved = false;

static void loadWifiCredentialsFromNvs() {
  secureZeroMemory(nvsWifiSsid, sizeof(nvsWifiSsid));
  secureZeroMemory(nvsWifiPass, sizeof(nvsWifiPass));
  wifiCredsSaved = false;
  Preferences prefs;
  if (prefs.begin("os_wifi", true)) {
    size_t sLen = prefs.getString("ssid", nvsWifiSsid, sizeof(nvsWifiSsid));
    prefs.getString("pass", nvsWifiPass, sizeof(nvsWifiPass));
    prefs.end();
    nvsWifiSsid[sizeof(nvsWifiSsid) - 1] = '\\0';
    nvsWifiPass[sizeof(nvsWifiPass) - 1] = '\\0';
    if (sLen > 0 && nvsWifiSsid[0] != '\\0') {
      wifiCredsSaved = true;
    }
  }
}

static const char* getEffectiveWifiSsid() {
  return (WIFI_STA_SSID[0] != '\\0') ? WIFI_STA_SSID : nvsWifiSsid;
}

static const char* getEffectiveWifiPass() {
  return (WIFI_STA_SSID[0] != '\\0') ? WIFI_STA_PASS : nvsWifiPass;
}

struct OsStrUtil {
  static void copyCstr(char* dst, size_t dstCap, const char* src, const char* fallback) {
    if (!dst || dstCap == 0) return;
    const char* s = (src != nullptr && src[0] != '\\0') ? src : fallback;
    if (!s) {
      dst[0] = '\\0';
      return;
    }
    strncpy(dst, s, dstCap - 1);
    dst[dstCap - 1] = '\\0';
  }

  template <typename TStr>
  static void copyTrunc(char* dst, size_t dstCap, const TStr& src, const char* fallback) {
    copyCstr(dst, dstCap, src.c_str(), fallback);
  }

  static void encodeMfgBytes(char* dst, size_t dstCap, const uint8_t* raw, size_t rawLen) {
    if (!dst || dstCap == 0) return;
    static const char HEX_DIGITS[] = "0123456789ABCDEF";
    size_t outPos = 0;
    if (raw != nullptr) {
      for (size_t i = 0; i < rawLen && outPos + 2 < dstCap; i++) {
        uint8_t b = raw[i];
        dst[outPos++] = HEX_DIGITS[(b >> 4) & 0x0F];
        dst[outPos++] = HEX_DIGITS[b & 0x0F];
      }
    }
    dst[outPos] = '\\0';
  }

  template <typename TStr>
  static void encodeMfgStr(char* dst, size_t dstCap, const TStr& rawStr) {
    encodeMfgBytes(dst, dstCap, reinterpret_cast<const uint8_t*>(rawStr.c_str()), rawStr.length());
  }
};

#if OS_HAS_BLE
struct BleAdvRecord {
  char mac[18];
  uint8_t isRandom;
  char name[65];
  int8_t rssi;
  uint8_t hasTxPwr;
  int8_t txPwr;
  char svc[40];
  char mfg[65];
  uint32_t tMs;
};

static QueueHandle_t bleQueue = nullptr;
static bool bleSubsystemReady = false;
#if OS_BLE_V4
static BLEScan bleScanHandle;
static bool bleScanReady = false;
#else
static BLEScan* pBleScan = nullptr;
#endif
#endif // OS_HAS_BLE

// ---------------------------------------------------------------------------
// Slice 2A: BLE NUS GATT Benchmark State (OSBQ/OSBM/OSBG/OSBT/OSBE/OSBR/OSBS/OSBN/OSBX)
// ---------------------------------------------------------------------------
#if ENABLE_BLE_GATT && OS_HAS_BLE
static const char* BLE_DEVICE_NAME = ${studio ? '"OpenSerial-" OS_BOARD_NAME' : '"OpenSerial-S3"'};
static const char* BLE_NUS_SERVICE_UUID = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
static const char* BLE_NUS_RX_CHAR_UUID = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
static const char* BLE_NUS_TX_CHAR_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
static const size_t BLE_TX_QUEUE_DEPTH = 16;

struct BleTxPacket {
  uint16_t len;
  uint8_t data[244];
};

#if OS_BLE_V4
static BLEServer bleServerHandle;
static BLECharacteristic nusTxChar;
static bool bleGattReady = false;
#else
static BLEServer* pBleServer = nullptr;
static BLECharacteristic* pNusTxChar = nullptr;
#endif
static QueueHandle_t bleTxQueue = nullptr;

static volatile bool bleGattConnected = false;
static volatile uint16_t bleGattConnId = 0;
static volatile uint16_t bleNegotiatedMtu = 23;
static volatile uint16_t bleMaxPayload = 20;
static volatile bool bleRestartAdvPending = false;
static volatile uint32_t bleRestartAdvAtMs = 0;
static volatile bool blePauseScanPending = false;

static volatile bool bleTxBurstActive = false;
static volatile uint32_t bleTxStartMs = 0;
static volatile uint32_t bleTxRxPkts = 0;
static volatile uint32_t bleTxRxBytes = 0;
static volatile uint32_t bleTxLostPkts = 0;
static volatile uint32_t bleTxLastSeq = 0;
static volatile bool bleTxHasSeq = false;

static volatile bool bleRxStreamActive = false;
static volatile uint16_t bleRxStreamLen = 20;
static volatile uint16_t bleRxStreamPaceMs = 15;
static volatile uint32_t bleRxStreamEndMs = 0;
static volatile uint32_t bleRxStreamNextMs = 0;
static volatile uint32_t bleRxStreamSeq = 0;

static void updateNegotiatedMtu(uint16_t rawMtu) {
  uint16_t mtu = rawMtu;
  if (mtu < 23) mtu = 23;
  if (mtu > 517) mtu = 517;
  uint16_t maxP = (mtu > 23) ? (uint16_t)(mtu - 3) : 20;
  if (maxP < 20) maxP = 20;
  if (maxP > 244) maxP = 244;
  bleNegotiatedMtu = mtu;
  bleMaxPayload = maxP;
}

static void enqueueBlePacket(const uint8_t* data, size_t len) {
  if (bleTxQueue == nullptr || !bleGattConnected || len == 0) return;
  BleTxPacket pkt;
  uint16_t cap = bleMaxPayload;
  if (cap < 20) cap = 20;
  if (cap > 244) cap = 244;
  pkt.len = (uint16_t)(len > cap ? cap : len);
  memcpy(pkt.data, data, pkt.len);
  xQueueSend(bleTxQueue, &pkt, 0);
}

static uint16_t bleGetPeerMtu(uint16_t connId) {
#if OS_BLE_V4
  return bleGattReady ? bleServerHandle.getPeerMTU(connId) : 23;
#else
  return (pBleServer != nullptr) ? pBleServer->getPeerMTU(connId) : 23;
#endif
}

static bool bleHasTxHandle() {
#if OS_BLE_V4
  return bleGattReady;
#else
  return pNusTxChar != nullptr;
#endif
}

static void bleNusTxNotify(const uint8_t* data, size_t len) {
  if (!data || len == 0 || !bleGattConnected) return;
#if OS_BLE_V4
  if (bleGattReady) nusTxChar.notify(data, len);
#else
  if (pNusTxChar != nullptr) {
    pNusTxChar->setValue(const_cast<uint8_t*>(data), len);
    pNusTxChar->notify();
  }
#endif
}

static void enqueueBleMtuReport() {
  if (bleGattConnected) {
    uint16_t peerMtu = bleGetPeerMtu(bleGattConnId);
    if (peerMtu >= 23 && peerMtu <= 517) updateNegotiatedMtu(peerMtu);
  }
  uint8_t frame[8];
  frame[0] = 'O'; frame[1] = 'S'; frame[2] = 'B'; frame[3] = 'M';
  writeU16LE(frame + 4, bleNegotiatedMtu);
  writeU16LE(frame + 6, bleMaxPayload);
  enqueueBlePacket(frame, sizeof(frame));
}

static void onBleGattConnect(uint16_t connId, uint16_t peerMtu) {
  bleGattConnected = true;
  bleGattConnId = connId;
  updateNegotiatedMtu(peerMtu);
  bleTxBurstActive = false;
  bleRxStreamActive = false;
  blePauseScanPending = true;
}

static void onBleGattDisconnect() {
  bleGattConnected = false;
  bleTxBurstActive = false;
  bleRxStreamActive = false;
  updateNegotiatedMtu(23);
  bleRestartAdvPending = true;
  bleRestartAdvAtMs = millis() + 150;
}

static void onBleGattMtuChanged(uint16_t mtu) {
  updateNegotiatedMtu(mtu);
  enqueueBleMtuReport();
}

static void handleNusRxWrite(const uint8_t* data, size_t len) {
  if (!data || len < 4) return;
  if (memcmp(data, "OSBQ", 4) == 0) {
    enqueueBleMtuReport();
    return;
  }
  if (memcmp(data, "OSBG", 4) == 0 && len >= 12) {
    enqueueBlePacket(data, len);
    return;
  }
  if (memcmp(data, "OSBT", 4) == 0 && len >= 8) {
    uint32_t seq = readU32LE(data + 4);
    if (!bleTxBurstActive || seq == 0) {
      bleTxBurstActive = true;
      bleTxStartMs = millis();
      bleTxRxPkts = 0;
      bleTxRxBytes = 0;
      bleTxLostPkts = 0;
      bleTxLastSeq = 0;
      bleTxHasSeq = false;
    }
    if (bleTxHasSeq && seq > bleTxLastSeq + 1) {
      bleTxLostPkts += (seq - bleTxLastSeq - 1);
    }
    bleTxLastSeq = seq;
    bleTxHasSeq = true;
    bleTxRxPkts = bleTxRxPkts + 1;
    bleTxRxBytes += (uint32_t)len;
    return;
  }
  if (memcmp(data, "OSBE", 4) == 0 && len >= 8) {
    uint32_t totalSent = readU32LE(data + 4);
    uint32_t durMs = bleTxBurstActive ? (millis() - bleTxStartMs) : 1;
    if (durMs == 0) durMs = 1;
    uint32_t rxPkts = bleTxRxPkts;
    uint32_t rxBytes = bleTxRxBytes;
    uint32_t lostPkts = bleTxLostPkts;
    if (totalSent > rxPkts && (totalSent - rxPkts) > lostPkts) lostPkts = totalSent - rxPkts;
    bleTxBurstActive = false;

    uint8_t report[20];
    report[0] = 'O'; report[1] = 'S'; report[2] = 'B'; report[3] = 'R';
    writeU32LE(report + 4, rxPkts);
    writeU32LE(report + 8, rxBytes);
    writeU32LE(report + 12, lostPkts);
    writeU32LE(report + 16, durMs);
    enqueueBlePacket(report, sizeof(report));
    return;
  }
  if (memcmp(data, "OSBS", 4) == 0 && len >= 10) {
    uint16_t reqLen = readU16LE(data + 4);
    uint16_t durMs = readU16LE(data + 6);
    uint16_t paceMs = readU16LE(data + 8);
    uint16_t maxP = bleMaxPayload;
    if (reqLen < 12) reqLen = 12;
    if (reqLen > maxP) reqLen = maxP;
    if (durMs < 500) durMs = 500;
    if (durMs > 30000) durMs = 30000;
    if (paceMs > 1000) paceMs = 1000;

    bleRxStreamLen = reqLen;
    bleRxStreamPaceMs = paceMs;
    bleRxStreamSeq = 0;
    bleRxStreamEndMs = millis() + (uint32_t)durMs;
    bleRxStreamNextMs = millis();
    bleRxStreamActive = true;
    return;
  }
  if (memcmp(data, "OSBX", 4) == 0) {
    bleRxStreamActive = false;
    const uint8_t stopFrame[4] = { 'O', 'S', 'B', 'X' };
    enqueueBlePacket(stopFrame, sizeof(stopFrame));
  }
}

#if !OS_BLE_V4
class RfGattServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) override {
    uint16_t connId = pServer ? pServer->getConnId() : 0;
    uint16_t peerMtu = pServer ? pServer->getPeerMTU(connId) : 23;
    onBleGattConnect(connId, peerMtu);
  }
  void onDisconnect(BLEServer* pServer) override {
    (void)pServer;
    onBleGattDisconnect();
  }
  void onMtuChanged(BLEServer* pServer, esp_ble_gatts_cb_param_t* param) {
    (void)pServer;
    if (param != nullptr) onBleGattMtuChanged(param->mtu.mtu);
  }
};

class RfNusRxCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    if (!pCharacteristic) return;
    const uint8_t* data = pCharacteristic->getData();
    size_t len = pCharacteristic->getLength();
    handleNusRxWrite(data, len);
  }
};

static RfGattServerCallbacks gattServerCallbacks;
static RfNusRxCallbacks nusRxCallbacks;
#endif // !OS_BLE_V4

static void drainBleTxQueue() {
  if (!bleTxQueue || !bleHasTxHandle()) return;
  BleTxPacket pkt;
  while (xQueueReceive(bleTxQueue, &pkt, 0) == pdTRUE) {
    if (bleGattConnected && pkt.len > 0) bleNusTxNotify(pkt.data, pkt.len);
  }
}

static void stepBleRxStream() {
  if (!bleRxStreamActive) return;
  if (!bleGattConnected || !bleHasTxHandle()) {
    bleRxStreamActive = false;
    return;
  }
  uint32_t now = millis();
  if ((int32_t)(now - bleRxStreamEndMs) >= 0) {
    bleRxStreamActive = false;
    uint8_t stopFrame[4] = { 'O', 'S', 'B', 'X' };
    bleNusTxNotify(stopFrame, sizeof(stopFrame));
    return;
  }
  if ((int32_t)(now - bleRxStreamNextMs) < 0) return;

  uint16_t len = bleRxStreamLen;
  if (len < 12) len = 12;
  if (len > bleMaxPayload) len = bleMaxPayload;
  uint8_t buf[244];
  buf[0] = 'O'; buf[1] = 'S'; buf[2] = 'B'; buf[3] = 'N';
  uint32_t seq = bleRxStreamSeq;
  bleRxStreamSeq = seq + 1;
  writeU32LE(buf + 4, seq);
  writeU32LE(buf + 8, (uint32_t)micros());
  for (uint16_t i = 12; i < len; i++) buf[i] = (uint8_t)(0x55 ^ i);
  bleNusTxNotify(buf, len);
  uint16_t stepMs = bleRxStreamPaceMs > 0 ? bleRxStreamPaceMs : 1;
  bleRxStreamNextMs = now + stepMs;
}
#endif // ENABLE_BLE_GATT && OS_HAS_BLE

// ---------------------------------------------------------------------------
// Slice 2B: LAN Wi-Fi OSB2 iperf-mini Client State Machine
// ---------------------------------------------------------------------------
#if ENABLE_WIFI_BENCH && OS_HAS_WIFI
enum WifiBenchPhase : uint8_t {
  WB_IDLE = 0,
  WB_CONNECT_STA,
  WB_TCP_TX,
  WB_TCP_TX_ACK,
  WB_TCP_RX,
  WB_UDP_ECHO,
  WB_UDP_DRAIN
};

static WifiBenchPhase wbPhase = WB_IDLE;
static uint8_t wbProto = 0;
static char wbHost[64] = { 0 };
static uint16_t wbPort = 8766;
static uint32_t wbDurationMs = 10000;
static uint16_t wbChunkBytes = 1460;
static uint16_t wbPps = 50;
static bool wbCoex = false;
static bool wbSavedAutoEnabled = true;

static WiFiClient wbTcpClient;
static WiFiUDP wbUdp;
static uint8_t wbIoBuf[4096];

static uint32_t wbPhaseStartMs = 0;
static uint32_t wbRunStartMs = 0;
static uint32_t wbLastSampleMs = 0;
static uint32_t wbSampleSeq = 0;
static uint64_t wbWindowBytes = 0;
static uint64_t wbTotalBytes = 0;
static float wbPeakMbps = 0.0f;
static int32_t wbRssiSum = 0;
static uint32_t wbRssiCount = 0;

static uint8_t wbAckBuf[16];
static size_t wbAckLen = 0;

static uint32_t wbUdpNextSendUs = 0;
static uint32_t wbUdpIntervalUs = 20000;
static uint32_t wbUdpTxSeq = 0;
static uint32_t wbUdpRxPkts = 0;
static uint32_t wbUdpWinTxPkts = 0;
static uint32_t wbUdpWinRxPkts = 0;
static float wbRttMinMs = 0.0f;
static double wbRttSumMs = 0.0;
static float wbLastRttMs = 0.0f;
static bool wbHasRtt = false;
static float wbJitterMs = 0.0f;
static float wbPrevTransitMs = 0.0f;
static float wbRttRing[128];
static size_t wbRttRingCount = 0;
static size_t wbRttRingPos = 0;

static const char* wbProtoToStr(uint8_t p) {
  if (p == 1) return "tcp_rx";
  if (p == 2) return "udp_echo";
  return "tcp_tx";
}

static void formatLocalIp(char* dst, size_t cap) {
  if (wifiStaReady && WiFi.status() == WL_CONNECTED) {
    IPAddress ip = WiFi.localIP();
    snprintf(dst, cap, "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
  } else {
    dst[0] = '\\0';
  }
}

static float computeRttP95(const float* samples, size_t count) {
  if (count == 0) return 0.0f;
  float sorted[128];
  size_t n = count > 128 ? 128 : count;
  for (size_t i = 0; i < n; i++) sorted[i] = samples[i];
  for (size_t i = 1; i < n; i++) {
    float key = sorted[i];
    size_t j = i;
    while (j > 0 && sorted[j - 1] > key) {
      sorted[j] = sorted[j - 1];
      j--;
    }
    sorted[j] = key;
  }
  if (n == 1) return sorted[0];
  float idx = (float)(n - 1) * 0.95f;
  size_t lo = (size_t)idx;
  size_t hi = (lo + 1 < n) ? (lo + 1) : lo;
  float frac = idx - (float)lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}
#endif // ENABLE_WIFI_BENCH && OS_HAS_WIFI

static const char* modeToStr(uint8_t m) {
  if (m == 0) return "wifi";
  if (m == 1) return "ble";
  return "coex";
}

#if OS_HAS_WIFI
static const char* authModeToStr(wifi_auth_mode_t auth) {
  switch (auth) {
    case WIFI_AUTH_OPEN: return "OPEN";
    case WIFI_AUTH_WEP: return "WEP";
    case WIFI_AUTH_WPA_PSK: return "WPA";
    case WIFI_AUTH_WPA2_PSK: return "WPA2";
    case WIFI_AUTH_WPA_WPA2_PSK: return "WPA/WPA2";
    case WIFI_AUTH_WPA3_PSK: return "WPA3";
    case WIFI_AUTH_WPA2_WPA3_PSK: return "WPA2/WPA3";
    default: return "WPA2-ENT";
  }
}

static const char* secondChanToStr(wifi_second_chan_t sec) {
  if (sec == WIFI_SECOND_CHAN_ABOVE) return "above";
  if (sec == WIFI_SECOND_CHAN_BELOW) return "below";
  return "none";
}
#endif // OS_HAS_WIFI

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

static void emitRfStatus() {
  const char* effSsid = getEffectiveWifiSsid();
  bool hasSaved = (WIFI_STA_SSID[0] != '\\0') || wifiCredsSaved;
  char escapedSsid[200];
  escapedSsid[0] = '\\0';
  if (effSsid != nullptr && effSsid[0] != '\\0') {
    writeJsonEscaped(escapedSsid, sizeof(escapedSsid), (const uint8_t*)effSsid, strlen(effSsid));
  }
  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"rf\\":\\"rf_status\\",\\"mode\\":\\"%s\\",\\"scanning\\":%s,\\"auto\\":%s,\\"dropped\\":%lu,\\"wifi_saved\\":%s,\\"ssid\\":\\"%s\\",\\"t_ms\\":%lu}\\n",
    modeToStr(rfMode),
    (wifiScanning || bleScanning) ? "true" : "false",
    autoEnabled ? "true" : "false",
    (unsigned long)droppedBleCount,
    hasSaved ? "true" : "false",
    escapedSsid,
    (unsigned long)millis()
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
}

#if ENABLE_WIFI_BENCH && OS_HAS_WIFI
static void emitWifiBenchStatus(const char* stateStr, const char* errMsg) {
  char escapedHost[128];
  char escapedErr[192];
  char ipBuf[20];
  writeJsonEscaped(escapedHost, sizeof(escapedHost), (const uint8_t*)wbHost, strlen(wbHost));
  writeJsonEscaped(escapedErr, sizeof(escapedErr), (const uint8_t*)(errMsg ? errMsg : ""), errMsg ? strlen(errMsg) : 0);
  formatLocalIp(ipBuf, sizeof(ipBuf));
  int rssi = (wifiStaReady && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;

  int n = snprintf(
    txLineBuf,
    sizeof(txLineBuf),
    "{\\"rf\\":\\"rf_bench_status\\",\\"state\\":\\"%s\\",\\"proto\\":\\"%s\\",\\"host\\":\\"%s\\",\\"port\\":%u,\\"wifi_ip\\":\\"%s\\",\\"rssi\\":%d,\\"coex\\":%s,\\"err\\":\\"%s\\",\\"t_ms\\":%lu}\\n",
    stateStr,
    wbProtoToStr(wbProto),
    escapedHost,
    (unsigned)wbPort,
    ipBuf,
    rssi,
    wbCoex ? "true" : "false",
    escapedErr,
    (unsigned long)millis()
  );
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
}

static void emitWifiBenchSample(float mbps, int rssi, uint64_t bytesInWindow) {
  wbSampleSeq++;
  if (mbps > wbPeakMbps) wbPeakMbps = mbps;
  if (rssi < 0 && rssi >= -120) {
    wbRssiSum += rssi;
    wbRssiCount++;
  }

  int n = 0;
  if (wbProto == 2) {
    float lossPct = 0.0f;
    if (wbUdpWinTxPkts > 0) {
      int32_t lost = (int32_t)wbUdpWinTxPkts - (int32_t)wbUdpWinRxPkts;
      if (lost < 0) lost = 0;
      lossPct = (100.0f * (float)lost) / (float)wbUdpWinTxPkts;
    }
    if (wbHasRtt) {
      float p95 = computeRttP95(wbRttRing, wbRttRingCount);
      n = snprintf(
        txLineBuf,
        sizeof(txLineBuf),
        "{\\"rf\\":\\"rf_bench_sample\\",\\"proto\\":\\"udp_echo\\",\\"seq\\":%lu,\\"mbps\\":%.3f,\\"rssi\\":%d,\\"rtt_ms\\":%.2f,\\"rtt_min_ms\\":%.2f,\\"rtt_p95_ms\\":%.2f,\\"jitter_ms\\":%.2f,\\"loss_pct\\":%.2f,\\"bytes\\":%lu,\\"coex\\":%s,\\"t_ms\\":%lu}\\n",
        (unsigned long)wbSampleSeq, mbps, rssi, wbLastRttMs, wbRttMinMs, p95, wbJitterMs, lossPct,
        (unsigned long)bytesInWindow, wbCoex ? "true" : "false", (unsigned long)millis()
      );
    } else {
      n = snprintf(
        txLineBuf,
        sizeof(txLineBuf),
        "{\\"rf\\":\\"rf_bench_sample\\",\\"proto\\":\\"udp_echo\\",\\"seq\\":%lu,\\"mbps\\":%.3f,\\"rssi\\":%d,\\"rtt_ms\\":null,\\"rtt_min_ms\\":null,\\"rtt_p95_ms\\":null,\\"jitter_ms\\":null,\\"loss_pct\\":%.2f,\\"bytes\\":%lu,\\"coex\\":%s,\\"t_ms\\":%lu}\\n",
        (unsigned long)wbSampleSeq, mbps, rssi, lossPct, (unsigned long)bytesInWindow,
        wbCoex ? "true" : "false", (unsigned long)millis()
      );
    }
    wbUdpWinTxPkts = 0;
    wbUdpWinRxPkts = 0;
  } else {
    n = snprintf(
      txLineBuf,
      sizeof(txLineBuf),
      "{\\"rf\\":\\"rf_bench_sample\\",\\"proto\\":\\"%s\\",\\"seq\\":%lu,\\"mbps\\":%.3f,\\"rssi\\":%d,\\"rtt_ms\\":null,\\"rtt_min_ms\\":null,\\"rtt_p95_ms\\":null,\\"jitter_ms\\":null,\\"loss_pct\\":0.00,\\"bytes\\":%lu,\\"coex\\":%s,\\"t_ms\\":%lu}\\n",
      wbProtoToStr(wbProto), (unsigned long)wbSampleSeq, mbps, rssi,
      (unsigned long)bytesInWindow, wbCoex ? "true" : "false", (unsigned long)millis()
    );
  }
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
}

static void finishWifiBench(bool emitSummary, const char* finalState, const char* errMsg, uint64_t summaryBytes, uint32_t summaryDurMs) {
  wbTcpClient.stop();
  wbUdp.stop();
  wbPhase = WB_IDLE;

  if (emitSummary) {
    uint32_t dur = summaryDurMs > 0 ? summaryDurMs : 1;
    float avgMbps = ((float)summaryBytes * 8.0f) / ((float)dur * 1000.0f);
    if (avgMbps > wbPeakMbps) wbPeakMbps = avgMbps;
    int avgRssi = wbRssiCount > 0 ? (int)(wbRssiSum / (int32_t)wbRssiCount) : ((wifiStaReady && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0);

    int n = 0;
    if (wbProto == 2 && wbHasRtt) {
      float avgRtt = wbUdpRxPkts > 0 ? (float)(wbRttSumMs / (double)wbUdpRxPkts) : wbLastRttMs;
      float p95 = computeRttP95(wbRttRing, wbRttRingCount);
      float lossPct = 0.0f;
      if (wbUdpTxSeq > 0) {
        int32_t lost = (int32_t)wbUdpTxSeq - (int32_t)wbUdpRxPkts;
        if (lost < 0) lost = 0;
        lossPct = (100.0f * (float)lost) / (float)wbUdpTxSeq;
      }
      n = snprintf(
        txLineBuf,
        sizeof(txLineBuf),
        "{\\"rf\\":\\"rf_bench_summary\\",\\"proto\\":\\"udp_echo\\",\\"duration_ms\\":%lu,\\"avg_mbps\\":%.3f,\\"peak_mbps\\":%.3f,\\"avg_rssi\\":%d,\\"rtt_min_ms\\":%.2f,\\"rtt_avg_ms\\":%.2f,\\"rtt_p95_ms\\":%.2f,\\"jitter_ms\\":%.2f,\\"loss_pct\\":%.2f,\\"total_bytes\\":%lu,\\"coex\\":%s,\\"t_ms\\":%lu}\\n",
        (unsigned long)dur, avgMbps, wbPeakMbps, avgRssi, wbRttMinMs, avgRtt, p95, wbJitterMs, lossPct,
        (unsigned long)summaryBytes, wbCoex ? "true" : "false", (unsigned long)millis()
      );
    } else {
      float lossPct = (wbProto == 2 && wbUdpTxSeq > 0) ? 100.0f : 0.0f;
      n = snprintf(
        txLineBuf,
        sizeof(txLineBuf),
        "{\\"rf\\":\\"rf_bench_summary\\",\\"proto\\":\\"%s\\",\\"duration_ms\\":%lu,\\"avg_mbps\\":%.3f,\\"peak_mbps\\":%.3f,\\"avg_rssi\\":%d,\\"rtt_min_ms\\":null,\\"rtt_avg_ms\\":null,\\"rtt_p95_ms\\":null,\\"jitter_ms\\":null,\\"loss_pct\\":%.2f,\\"total_bytes\\":%lu,\\"coex\\":%s,\\"t_ms\\":%lu}\\n",
        wbProtoToStr(wbProto), (unsigned long)dur, avgMbps, wbPeakMbps, avgRssi, lossPct,
        (unsigned long)summaryBytes, wbCoex ? "true" : "false", (unsigned long)millis()
      );
    }
    if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  }

  autoEnabled = wbSavedAutoEnabled;
  lastAutoTriggerMs = millis();
  emitWifiBenchStatus(finalState, errMsg);
  emitRfStatus();
}
#endif // ENABLE_WIFI_BENCH && OS_HAS_WIFI

// Low-inrush RF initialization window: steps 160/240 MHz SoCs down to 80 MHz
// (preserving 96 MHz ESP32-H2) so digital core current drops while RF PHY PA
// calibration runs, then lets supply rails settle before restoring CPU clock.
static uint32_t beginLowInrushRfWindow() {
  uint32_t savedMhz = getCpuFrequencyMhz();
  Serial.flush();
  if (savedMhz >= 160U) {
    setCpuFrequencyMhz(80);
  }
  delay(20);
  return savedMhz;
}

static void endLowInrushRfWindow(uint32_t savedMhz) {
  delay(80);
  if (savedMhz >= 160U && getCpuFrequencyMhz() != savedMhz) {
    Serial.flush();
    setCpuFrequencyMhz(savedMhz);
  }
}

#if OS_HAS_BLE
struct OsBleUtil {
  template <typename TDev>
  static void enqueue(TDev& dev) {
    if (bleQueue == nullptr) return;
    BleAdvRecord rec;
    memset(&rec, 0, sizeof(rec));
    rec.tMs = millis();

    OsStrUtil::copyTrunc(rec.mac, sizeof(rec.mac), dev.getAddress().toString(), "00:00:00:00:00:00");
#if OS_BLE_V4
    BTAddress::Type addrType = dev.getAddressType();
    rec.isRandom = (addrType != BTAddress::Public && addrType != BTAddress::PublicID) ? 1 : 0;
#else
    rec.isRandom = (dev.getAddressType() != BLE_ADDR_TYPE_PUBLIC) ? 1 : 0;
#endif

    if (dev.haveName()) OsStrUtil::copyTrunc(rec.name, sizeof(rec.name), dev.getName(), "");
    rec.rssi = (int8_t)dev.getRSSI();
    if (dev.haveTXPower()) {
      rec.hasTxPwr = 1;
      rec.txPwr = (int8_t)dev.getTXPower();
    }
    if (dev.haveServiceUUID()) OsStrUtil::copyTrunc(rec.svc, sizeof(rec.svc), dev.getServiceUUID().toString(), "");
    if (dev.haveManufacturerData()) {
#if OS_BLE_V4
      size_t mfgLen = 0;
      const uint8_t* mfgRaw = dev.getManufacturerData(&mfgLen);
      OsStrUtil::encodeMfgBytes(rec.mfg, sizeof(rec.mfg), mfgRaw, mfgLen);
#else
      OsStrUtil::encodeMfgStr(rec.mfg, sizeof(rec.mfg), dev.getManufacturerData());
#endif
    }
    if (xQueueSend(bleQueue, &rec, 0) != pdTRUE) droppedBleCount = droppedBleCount + 1;
  }
};

#if !OS_BLE_V4
class RfBleCallbacks : public BLEAdvertisedDeviceCallbacks {
  void onResult(BLEAdvertisedDevice dev) override {
    OsBleUtil::enqueue(dev);
  }
};

static RfBleCallbacks bleCallbacks;

static void onBleScanDone(BLEScanResults results) {
  (void)results;
  bleScanning = false;
  if (pBleScan) pBleScan->clearResults();
}
#endif // !OS_BLE_V4

static void stopBleScanNow() {
  if (bleScanning) {
#if OS_BLE_V4
    if (bleScanReady) bleScanHandle.stop();
#else
    if (pBleScan) pBleScan->stop();
#endif
    bleScanning = false;
  }
  if (bleQueue != nullptr) xQueueReset(bleQueue);
}

static void ensureBleReady() {
  if (bleSubsystemReady) return;
  uint32_t savedMhz = beginLowInrushRfWindow();
  if (bleQueue == nullptr) {
    bleQueue = xQueueCreate(BLE_ADV_QUEUE_DEPTH, sizeof(BleAdvRecord));
  }
#if ENABLE_BLE_GATT
#if OS_BLE_V4
  BLE.begin(BLE_DEVICE_NAME);
  BLE.setPower(3); // +3 dBm safe lab TX power (must be called after BLE.begin)
  BLE.setMTU(247);

  if (bleTxQueue == nullptr) {
    bleTxQueue = xQueueCreate(BLE_TX_QUEUE_DEPTH, sizeof(BleTxPacket));
  }
  bleServerHandle = BLE.createServer();
  bleServerHandle.advertiseOnDisconnect(false);
  bleServerHandle.onConnect([](BLEServer &srv, const BLEConnInfo &conn) {
    (void)srv;
    onBleGattConnect(conn.getHandle(), conn.getMTU());
  });
  bleServerHandle.onDisconnect([](BLEServer &srv, const BLEConnInfo &conn, uint8_t reason) {
    (void)srv; (void)conn; (void)reason;
    onBleGattDisconnect();
  });
  bleServerHandle.onMtuChanged([](BLEServer &srv, const BLEConnInfo &conn, uint16_t mtu) {
    (void)srv; (void)conn;
    onBleGattMtuChanged(mtu);
  });

  BLEService nusSvc = bleServerHandle.createService(BLEUUID(BLE_NUS_SERVICE_UUID));
  nusTxChar = nusSvc.createCharacteristic(BLEUUID(BLE_NUS_TX_CHAR_UUID), BLEProperty::Notify, BLEPermission::None);
  BLECharacteristic nusRxChar = nusSvc.createCharacteristic(BLEUUID(BLE_NUS_RX_CHAR_UUID), BLEProperty::Write | BLEProperty::WriteNR, BLEPermission::WriteOpen);
  nusRxChar.onWrite([](BLECharacteristic &chr, const BLEConnInfo &conn) {
    (void)conn;
    size_t len = 0;
    const uint8_t* data = chr.getValue(&len);
    handleNusRxWrite(data, len);
  });
  bleServerHandle.start();
  bleGattReady = true;

  BLEAdvertising adv = BLE.getAdvertising();
  adv.addServiceUUID(BLEUUID(BLE_NUS_SERVICE_UUID));
  adv.setScanResponse(true);
  adv.setMinPreferred(0x06);
  BLE.startAdvertising();
#else
  BLEDevice::init(BLE_DEVICE_NAME);
  BLEDevice::setPower(ESP_PWR_LVL_P3);
  BLEDevice::setMTU(247);

  if (bleTxQueue == nullptr) {
    bleTxQueue = xQueueCreate(BLE_TX_QUEUE_DEPTH, sizeof(BleTxPacket));
  }
  pBleServer = BLEDevice::createServer();
  pBleServer->setCallbacks(&gattServerCallbacks);

  BLEService* pNusService = pBleServer->createService(BLE_NUS_SERVICE_UUID);
  pNusTxChar = pNusService->createCharacteristic(BLE_NUS_TX_CHAR_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  pNusTxChar->addDescriptor(new BLE2902());

  BLECharacteristic* pNusRxChar = pNusService->createCharacteristic(BLE_NUS_RX_CHAR_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  pNusRxChar->setCallbacks(&nusRxCallbacks);
  pNusService->start();

  BLEAdvertising* pAdv = BLEDevice::getAdvertising();
  pAdv->addServiceUUID(BLE_NUS_SERVICE_UUID);
  pAdv->setScanResponse(true);
  pAdv->setMinPreferred(0x06);
  BLEDevice::startAdvertising();
#endif
#else
#if OS_BLE_V4
  BLE.begin("");
  BLE.setPower(3);
#else
  BLEDevice::init("");
  BLEDevice::setPower(ESP_PWR_LVL_P3);
#endif
#endif // ENABLE_BLE_GATT

#if OS_BLE_V4
  bleScanHandle = BLE.getScan();
  bleScanHandle.setActiveScan(true);
  bleScanHandle.setInterval(62);
  bleScanHandle.setWindow(50);
  bleScanHandle.setFilterDuplicates(false);
  bleScanHandle.onResult([](const BLEAdvertisedDevice &dev) {
    OsBleUtil::enqueue(dev);
  });
  bleScanHandle.onComplete([](BLEScan::Results &results) {
    (void)results;
    bleScanning = false;
    bleScanHandle.clearResults();
  });
  bleScanReady = true;
#else
  pBleScan = BLEDevice::getScan();
  pBleScan->setAdvertisedDeviceCallbacks(&bleCallbacks, true);
  pBleScan->setActiveScan(true);
  pBleScan->setInterval(100);
  pBleScan->setWindow(80);
#endif
  bleSubsystemReady = true;
  endLowInrushRfWindow(savedMhz);
}

static void startAsyncBleScan(uint32_t durationMs) {
  ensureBleReady();
#if OS_BLE_V4
  if (!bleScanReady || bleScanning) return;
  uint32_t clampedMs = durationMs < 500 ? 500 : (durationMs > 10000 ? 10000 : durationMs);
  bleScanning = true;
  BTStatus st = bleScanHandle.start(clampedMs, false);
  if (!st) bleScanning = false;
  else emitRfStatus();
#else
  if (!pBleScan || bleScanning) return;
  uint32_t clampedMs = durationMs < 500 ? 500 : (durationMs > 10000 ? 10000 : durationMs);
  uint32_t sec = (clampedMs + 999) / 1000;
  bleScanning = true;
  if (!pBleScan->start(sec, onBleScanDone, false)) bleScanning = false;
  else emitRfStatus();
#endif
}

static void drainBleQueue() {
  if (bleQueue == nullptr) return;
${studio ? `  if (!studioIsWirelessActive()) {
    xQueueReset(bleQueue);
    return;
  }
` : ''}  BleAdvRecord rec;
  char escapedName[260];
  char txPwrField[24];
  char svcField[64];
  uint8_t budget = 8;

  while (budget-- > 0 && xQueueReceive(bleQueue, &rec, 0) == pdTRUE) {
    writeJsonEscaped(escapedName, sizeof(escapedName), (const uint8_t*)rec.name, strlen(rec.name));
    if (rec.hasTxPwr) snprintf(txPwrField, sizeof(txPwrField), ",\\"tx_pwr\\":%d", (int)rec.txPwr);
    else txPwrField[0] = '\\0';
    if (rec.svc[0] != '\\0') snprintf(svcField, sizeof(svcField), "[\\"%s\\"]", rec.svc);
    else strncpy(svcField, "[]", sizeof(svcField));

    int n = snprintf(
      txLineBuf,
      sizeof(txLineBuf),
      "{\\"rf\\":\\"ble_adv\\",\\"mac\\":\\"%s\\",\\"addr_type\\":\\"%s\\",\\"name\\":\\"%s\\",\\"rssi\\":%d%s,\\"adv_type\\":\\"ADV_IND\\",\\"svc\\":%s,\\"mfg\\":\\"%s\\",\\"t_ms\\":%lu}\\n",
      rec.mac, rec.isRandom ? "random" : "public", escapedName, (int)rec.rssi, txPwrField, svcField, rec.mfg, (unsigned long)rec.tMs
    );
    if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  }
}
#else
static void ensureBleReady() {}
static void stopBleScanNow() {}
static void startAsyncBleScan(uint32_t durationMs) { (void)durationMs; }
static void drainBleQueue() {}
#endif // OS_HAS_BLE

static bool isRfBusyBench() {
#if ENABLE_WIFI_BENCH && OS_HAS_WIFI
  if (wbPhase != WB_IDLE) return true;
#endif
#if ENABLE_BLE_GATT && OS_HAS_BLE
  if (bleGattConnected || bleRxStreamActive) return true;
#endif
  return false;
}

static void maybeStartPendingCoexBle() {
  if (!coexBlePending) return;
  coexBlePending = false;
#if OS_HAS_BLE
  if (${studio ? 'studioIsWirelessActive() && ' : ''}autoEnabled && rfMode == 2 && !isRfBusyBench() && !bleScanning) {
    lastAutoTriggerMs = millis();
    startAsyncBleScan(1800);
  }
#endif
}

#if OS_HAS_WIFI
static void ensureWifiStaReady() {
  if (wifiStaReady) return;
  uint32_t savedMhz = beginLowInrushRfWindow();
  WiFi.mode(WIFI_STA);
  WiFi.setTxPower(WIFI_POWER_11dBm);
  WiFi.disconnect(false, false);
  wifiStaReady = true;
  endLowInrushRfWindow(savedMhz);
}

static void startAsyncWifiScan() {
  if (wifiScanning) return;
#if ENABLE_WIFI_BENCH
  if (wbPhase != WB_IDLE) return;
#endif
#if OS_HAS_BLE
  if (bleScanning) stopBleScanNow();
#endif
  ensureWifiStaReady();
  int16_t rc = WiFi.scanNetworks(true /* async */, true /* show_hidden */, false /* passive */, 120 /* max_ms_per_chan */);
  if (rc == WIFI_SCAN_RUNNING) {
    wifiScanning = true;
    emitRfStatus();
  } else {
    maybeStartPendingCoexBle();
  }
}

static void pollWifiScan() {
  if (!wifiScanning) return;
  int16_t count = WiFi.scanComplete();
  if (count == WIFI_SCAN_RUNNING) return;

  wifiScanning = false;
  if (count < 0) {
    WiFi.scanDelete();
    emitRfStatus();
    maybeStartPendingCoexBle();
    return;
  }

  wifiScanSeq++;
  int n = snprintf(txLineBuf, sizeof(txLineBuf), "{\\"rf\\":\\"wifi_scan_start\\",\\"scan\\":%lu,\\"t_ms\\":%lu}\\n", (unsigned long)wifiScanSeq, (unsigned long)millis());
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);

  char escapedSsid[200];
  char bssidStr[18];

  for (int16_t i = 0; i < count; i++) {
    const wifi_ap_record_t* ap = static_cast<const wifi_ap_record_t*>(WiFi.getScanInfoByIndex(i));
    if (!ap || ap->primary < 1 || ap->primary > 13) continue;

    size_t ssidLen = strnlen((const char*)ap->ssid, 32);
    writeJsonEscaped(escapedSsid, sizeof(escapedSsid), ap->ssid, ssidLen);
    snprintf(bssidStr, sizeof(bssidStr), "%02X:%02X:%02X:%02X:%02X:%02X", ap->bssid[0], ap->bssid[1], ap->bssid[2], ap->bssid[3], ap->bssid[4], ap->bssid[5]);

    n = snprintf(
      txLineBuf,
      sizeof(txLineBuf),
      "{\\"rf\\":\\"wifi_ap\\",\\"scan\\":%lu,\\"ssid\\":\\"%s\\",\\"bssid\\":\\"%s\\",\\"ch\\":%u,\\"sec\\":\\"%s\\",\\"rssi\\":%d,\\"auth\\":\\"%s\\",\\"t_ms\\":%lu}\\n",
      (unsigned long)wifiScanSeq, escapedSsid, bssidStr, (unsigned)ap->primary, secondChanToStr(ap->second), (int)ap->rssi, authModeToStr(ap->authmode), (unsigned long)millis()
    );
    if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);
  }

  n = snprintf(txLineBuf, sizeof(txLineBuf), "{\\"rf\\":\\"wifi_scan_end\\",\\"scan\\":%lu,\\"count\\":%d,\\"t_ms\\":%lu}\\n", (unsigned long)wifiScanSeq, (int)count, (unsigned long)millis());
  if (n > 0) Serial.write((const uint8_t*)txLineBuf, (size_t)n);

  WiFi.scanDelete();
  emitRfStatus();
  maybeStartPendingCoexBle();
}
#else
static void startAsyncWifiScan() {}
static void pollWifiScan() {}
#endif // OS_HAS_WIFI

static void ensureActiveRadiosReady() {
#if OS_HAS_WIFI
  bool wifiWasCold = !wifiStaReady;
  if (rfMode == 0 || rfMode == 2) ensureWifiStaReady();
#else
  bool wifiWasCold = false;
#endif
#if OS_HAS_BLE
  if (rfMode == 1 || rfMode == 2) {
    if (rfMode == 2 && wifiWasCold && !bleSubsystemReady) delay(150);
    ensureBleReady();
  }
#endif
  (void)wifiWasCold;
}

// TDM scheduler: finishes Wi-Fi scan cleanly before triggering BLE scan in coex mode
static void triggerScheduledRfCycle() {
#if OS_HAS_WIFI && OS_HAS_BLE
  if (rfMode == 0) {
    coexBlePending = false;
    if (bleScanning) stopBleScanNow();
    if (!wifiScanning) startAsyncWifiScan();
  } else if (rfMode == 1) {
    coexBlePending = false;
    if (!bleScanning) startAsyncBleScan(2000);
  } else {
    if (!wifiScanning && !bleScanning) {
      coexBlePending = true;
      startAsyncWifiScan();
    }
  }
#elif OS_HAS_WIFI
  coexBlePending = false;
  if (!wifiScanning) startAsyncWifiScan();
#elif OS_HAS_BLE
  coexBlePending = false;
  if (!bleScanning) startAsyncBleScan(2000);
#endif
}

#if ENABLE_WIFI_BENCH && OS_HAS_WIFI
static void beginWifiBenchTransport() {
  wbRunStartMs = millis();
  wbLastSampleMs = wbRunStartMs;
  wbSampleSeq = 0;
  wbWindowBytes = 0;
  wbTotalBytes = 0;
  wbPeakMbps = 0.0f;
  wbRssiSum = 0;
  wbRssiCount = 0;
  wbAckLen = 0;

  for (size_t i = 0; i < sizeof(wbIoBuf); i++) wbIoBuf[i] = (uint8_t)(0xA5 ^ (i & 0xFF));
  if (wbCoex && !bleScanning) startAsyncBleScan(2500);

  if (wbProto == 2) {
    wbUdp.stop();
    if (!wbUdp.begin(0)) {
      finishWifiBench(false, "error", "UDP local socket bind failed", 0, 1);
      return;
    }
    wbUdpIntervalUs = wbPps > 0 ? (1000000UL / (uint32_t)wbPps) : 20000UL;
    wbUdpNextSendUs = micros();
    wbUdpTxSeq = 0;
    wbUdpRxPkts = 0;
    wbUdpWinTxPkts = 0;
    wbUdpWinRxPkts = 0;
    wbRttMinMs = 0.0f;
    wbRttSumMs = 0.0;
    wbLastRttMs = 0.0f;
    wbHasRtt = false;
    wbJitterMs = 0.0f;
    wbPrevTransitMs = 0.0f;
    wbRttRingCount = 0;
    wbRttRingPos = 0;
    wbPhase = WB_UDP_ECHO;
    emitWifiBenchStatus("running", "");
    return;
  }

  wbTcpClient.stop();
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION_MAJOR >= 3)
  wbTcpClient.setConnectionTimeout(3000);
  wbTcpClient.setTimeout(3000);
#else
  wbTcpClient.setTimeout(3);
#endif
  if (!wbTcpClient.connect(wbHost, wbPort)) {
    finishWifiBench(false, "error", "TCP connect failed — verify Bridge --rf-bench & LAN firewall", 0, 1);
    return;
  }
  wbTcpClient.setNoDelay(true);

  uint8_t hdr[16];
  hdr[0] = 'O'; hdr[1] = 'S'; hdr[2] = 'B'; hdr[3] = '2';
  hdr[4] = (wbProto == 1) ? 'R' : 'T';
  hdr[5] = 'X';
  hdr[6] = 0; hdr[7] = 0;
  writeU32LE(hdr + 8, wbDurationMs);
  writeU32LE(hdr + 12, (uint32_t)wbChunkBytes);
  if (wbTcpClient.write(hdr, sizeof(hdr)) != sizeof(hdr)) {
    finishWifiBench(false, "error", "TCP OSB2 header write failed", 0, 1);
    return;
  }

  wbPhase = (wbProto == 1) ? WB_TCP_RX : WB_TCP_TX;
  emitWifiBenchStatus("running", "");
}

static bool isValidBenchHost(const char* host) {
  if (!host || host[0] == '\\0' || host[0] == '-' || host[0] == '.') return false;
  size_t len = strlen(host);
  if (len == 0 || len > 63 || host[len - 1] == '.') return false;
  for (size_t i = 0; i < len; i++) {
    char c = host[i];
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-';
    if (!ok) return false;
    if (c == '.' && i + 1 < len && host[i + 1] == '.') return false;
  }
  return true;
}

static void startWifiBenchRequest(uint8_t proto, const char* host, uint16_t port, uint32_t durMs, uint16_t chunk, uint16_t pps, bool coex) {
  if (!isValidBenchHost(host)) {
    emitWifiBenchStatus("error", "Invalid benchmark host");
    return;
  }
  if (wbPhase != WB_IDLE) {
    finishWifiBench(false, "idle", "Replaced by new request", wbTotalBytes, millis() - wbRunStartMs);
  }

  wbSavedAutoEnabled = autoEnabled;
  autoEnabled = false;
  if (wifiScanning) {
    WiFi.scanDelete();
    wifiScanning = false;
  }
  if (!coex && bleScanning) stopBleScanNow();

  wbProto = proto;
  strncpy(wbHost, host, sizeof(wbHost) - 1);
  wbHost[sizeof(wbHost) - 1] = '\\0';
  wbPort = port;
  wbDurationMs = durMs < 1000 ? 1000 : (durMs > 30000 ? 30000 : durMs);
  if (proto == 2) wbChunkBytes = chunk < 12 ? 12 : (chunk > 1472 ? 1472 : chunk);
  else wbChunkBytes = chunk < 256 ? 256 : (chunk > sizeof(wbIoBuf) ? (uint16_t)sizeof(wbIoBuf) : chunk);
  wbPps = pps < 1 ? 1 : (pps > 4000 ? 4000 : pps);
  wbCoex = coex;

  const char* effSsid = getEffectiveWifiSsid();
  const char* effPass = getEffectiveWifiPass();
  if (effSsid[0] == '\\0' && (!wifiStaReady || WiFi.status() != WL_CONNECTED)) {
    finishWifiBench(false, "error", "No Wi-Fi SSID configured — use Web Flasher NVS Provisioning or set WIFI_STA_SSID", 0, 1);
    return;
  }

  emitWifiBenchStatus("connecting", "");
  ensureWifiStaReady();
  if (WiFi.status() == WL_CONNECTED) {
    beginWifiBenchTransport();
  } else {
    WiFi.begin(effSsid, (effPass != nullptr && effPass[0] != '\\0') ? effPass : nullptr);
    wbPhaseStartMs = millis();
    wbPhase = WB_CONNECT_STA;
  }
}

static void stepWifiBench() {
  if (wbPhase == WB_IDLE) return;
  uint32_t now = millis();

  if (wbCoex && wbPhase != WB_CONNECT_STA && !bleScanning) startAsyncBleScan(2500);

  if (wbPhase == WB_CONNECT_STA) {
    if (WiFi.status() == WL_CONNECTED) beginWifiBenchTransport();
    else if (now - wbPhaseStartMs >= 10000) finishWifiBench(false, "error", "Wi-Fi STA connect timeout (check SSID/password)", 0, 1);
    return;
  }

  if (wbPhase == WB_TCP_TX) {
    if (now - wbRunStartMs >= wbDurationMs) {
      int sfd = wbTcpClient.fd();
      if (sfd >= 0) shutdown(sfd, SHUT_WR);
      wbPhaseStartMs = now;
      wbAckLen = 0;
      wbPhase = WB_TCP_TX_ACK;
      return;
    }
    if (!wbTcpClient.connected()) {
      finishWifiBench(true, "done", "", wbTotalBytes, now - wbRunStartMs);
      return;
    }
    for (int i = 0; i < 4; i++) {
      if (millis() - wbRunStartMs >= wbDurationMs) break;
      size_t wrote = wbTcpClient.write(wbIoBuf, wbChunkBytes);
      if (wrote == 0) break;
      wbWindowBytes += wrote;
      wbTotalBytes += wrote;
    }
    if (now - wbLastSampleMs >= 500) {
      uint32_t winMs = now - wbLastSampleMs;
      float mbps = ((float)wbWindowBytes * 8.0f) / ((float)winMs * 1000.0f);
      emitWifiBenchSample(mbps, WiFi.RSSI(), wbWindowBytes);
      wbWindowBytes = 0;
      wbLastSampleMs = now;
    }
    return;
  }

  if (wbPhase == WB_TCP_TX_ACK) {
    while (wbTcpClient.available() > 0 && wbAckLen < sizeof(wbAckBuf)) {
      int b = wbTcpClient.read();
      if (b < 0) break;
      wbAckBuf[wbAckLen++] = (uint8_t)b;
    }
    if (wbAckLen >= 16) {
      if (memcmp(wbAckBuf, "OSB2OK", 6) == 0) {
        uint32_t srvBytes = readU32LE(wbAckBuf + 8);
        uint32_t srvMs = readU32LE(wbAckBuf + 12);
        finishWifiBench(true, "done", "", srvBytes > 0 ? srvBytes : wbTotalBytes, srvMs > 0 ? srvMs : (now - wbRunStartMs));
      } else {
        finishWifiBench(true, "done", "", wbTotalBytes, now - wbRunStartMs);
      }
      return;
    }
    if (!wbTcpClient.connected() || (now - wbPhaseStartMs >= 1200)) {
      finishWifiBench(true, "done", "", wbTotalBytes, now - wbRunStartMs);
    }
    return;
  }

  if (wbPhase == WB_TCP_RX) {
    for (int i = 0; i < 8; i++) {
      int avail = wbTcpClient.available();
      if (avail <= 0) break;
      size_t toRead = (size_t)avail > sizeof(wbIoBuf) ? sizeof(wbIoBuf) : (size_t)avail;
      int got = wbTcpClient.read(wbIoBuf, toRead);
      if (got <= 0) break;
      wbWindowBytes += (uint64_t)got;
      wbTotalBytes += (uint64_t)got;
    }
    if (now - wbLastSampleMs >= 500) {
      uint32_t winMs = now - wbLastSampleMs;
      float mbps = ((float)wbWindowBytes * 8.0f) / ((float)winMs * 1000.0f);
      emitWifiBenchSample(mbps, WiFi.RSSI(), wbWindowBytes);
      wbWindowBytes = 0;
      wbLastSampleMs = now;
    }
    if ((!wbTcpClient.connected() && wbTcpClient.available() <= 0) || (now - wbRunStartMs >= wbDurationMs + 1500)) {
      finishWifiBench(true, "done", "", wbTotalBytes, now - wbRunStartMs);
    }
    return;
  }

  if (wbPhase == WB_UDP_ECHO || wbPhase == WB_UDP_DRAIN) {
    for (int i = 0; i < 8; i++) {
      int pktLen = wbUdp.parsePacket();
      if (pktLen <= 0) break;
      int readLen = wbUdp.read(wbIoBuf, pktLen > (int)sizeof(wbIoBuf) ? (int)sizeof(wbIoBuf) : pktLen);
      if (readLen >= 12 && memcmp(wbIoBuf, "OSB2", 4) == 0) {
        uint32_t sentUs = readU32LE(wbIoBuf + 8);
        uint32_t rttUs = (uint32_t)(micros() - sentUs);
        float rttMs = (float)rttUs / 1000.0f;
        wbUdpRxPkts++;
        wbUdpWinRxPkts++;
        wbWindowBytes += (uint64_t)readLen;
        wbTotalBytes += (uint64_t)readLen;
        wbLastRttMs = rttMs;
        wbRttSumMs += (double)rttMs;
        if (!wbHasRtt || rttMs < wbRttMinMs) wbRttMinMs = rttMs;
        if (wbHasRtt) {
          float delta = fabsf(rttMs - wbPrevTransitMs);
          wbJitterMs += (delta - wbJitterMs) / 16.0f;
        }
        wbPrevTransitMs = rttMs;
        wbHasRtt = true;
        wbRttRing[wbRttRingPos] = rttMs;
        wbRttRingPos = (wbRttRingPos + 1) % 128;
        if (wbRttRingCount < 128) wbRttRingCount++;
      }
    }

    if (wbPhase == WB_UDP_ECHO) {
      if (now - wbRunStartMs >= wbDurationMs) {
        wbPhaseStartMs = now;
        wbPhase = WB_UDP_DRAIN;
        return;
      }
      uint32_t nowUs = micros();
      if ((int32_t)(nowUs - wbUdpNextSendUs) >= 0) {
        uint16_t pktSize = wbChunkBytes;
        wbIoBuf[0] = 'O'; wbIoBuf[1] = 'S'; wbIoBuf[2] = 'B'; wbIoBuf[3] = '2';
        writeU32LE(wbIoBuf + 4, wbUdpTxSeq++);
        writeU32LE(wbIoBuf + 8, nowUs);
        for (uint16_t k = 12; k < pktSize; k++) wbIoBuf[k] = (uint8_t)(0x55 ^ k);
        if (wbUdp.beginPacket(wbHost, wbPort)) {
          wbUdp.write(wbIoBuf, pktSize);
          wbUdp.endPacket();
          wbUdpWinTxPkts++;
        }
        wbUdpNextSendUs = nowUs + wbUdpIntervalUs;
      }
      if (now - wbLastSampleMs >= 500) {
        uint32_t winMs = now - wbLastSampleMs;
        float mbps = ((float)wbWindowBytes * 8.0f) / ((float)winMs * 1000.0f);
        emitWifiBenchSample(mbps, WiFi.RSSI(), wbWindowBytes);
        wbWindowBytes = 0;
        wbLastSampleMs = now;
      }
    } else if (now - wbPhaseStartMs >= 150) {
      finishWifiBench(true, "done", "", wbTotalBytes, wbDurationMs);
    }
  }
}
#endif // ENABLE_WIFI_BENCH && OS_HAS_WIFI

// ---------------------------------------------------------------------------
// Slice 3: Static Serial JSON Command Parser & Dispatcher
// ---------------------------------------------------------------------------
static bool extractIntField(const char* line, const char* key, int32_t* outVal) {
  const char* p = strstr(line, key);
  if (!p) return false;
  p = strchr(p + strlen(key), ':');
  if (!p) return false;
  p++;
  while (*p == ' ' || *p == '\\t') p++;
  char* endPtr = nullptr;
  long v = strtol(p, &endPtr, 10);
  if (endPtr == p) return false;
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
  char* endPtr = nullptr;
  float v = strtof(p, &endPtr);
  if (endPtr == p) return false;
  *outVal = v;
  return true;
}

static const char* findUnescapedJsonKey(const char* line, const char* key) {
  const char* scan = line;
  size_t keyLen = strlen(key);
  while ((scan = strstr(scan, key)) != nullptr) {
    size_t backslashes = 0;
    const char* cur = scan;
    while (cur > line && cur[-1] == '\\\\') {
      backslashes++;
      cur--;
    }
    if ((backslashes & 1U) == 0U) return scan;
    scan += keyLen;
  }
  return nullptr;
}

static bool extractStringField(const char* line, const char* key, char* dst, size_t dstCap, bool allowEmpty = false) {
  if (!dst || dstCap == 0) return false;
  dst[0] = '\\0';
  const char* p = findUnescapedJsonKey(line, key);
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
      if (*p == '\\0') {
        dst[0] = '\\0';
        return false;
      }
      char esc = *p++;
      if (esc == '"' || esc == '\\\\' || esc == '/') dst[out++] = esc;
      else if (esc == 'n') dst[out++] = '\\n';
      else if (esc == 'r') dst[out++] = '\\r';
      else if (esc == 't') dst[out++] = '\\t';
      else if (esc == 'b') dst[out++] = '\\b';
      else if (esc == 'f') dst[out++] = '\\f';
      else dst[out++] = esc;
    } else {
      dst[out++] = *p++;
    }
  }
  if (*p != '"') {
    dst[0] = '\\0';
    return false;
  }
  dst[out] = '\\0';
  return allowEmpty ? true : (out > 0);
}

static bool extractBoolField(const char* line, const char* key, bool* outVal) {
  const char* p = strstr(line, key);
  if (!p) return false;
  p = strchr(p + strlen(key), ':');
  if (!p) return false;
  p++;
  while (*p == ' ' || *p == '\\t') p++;
  if (strncmp(p, "true", 4) == 0) { *outVal = true; return true; }
  if (strncmp(p, "false", 5) == 0) { *outVal = false; return true; }
  return false;
}

static void handleCommandLine(const char* line) {
${studio ? `  if (strstr(line, "\\"studio_hello\\"") != nullptr) {
    emitStudioAnnouncement();
    return;
  }
  if (strstr(line, "\\"tab_mode\\"") != nullptr) {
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
    if (studioIsWirelessActive()) {
      emitRfStatus();
      lastAutoTriggerMs = millis();
      if (autoEnabled) {
        triggerScheduledRfCycle();
      } else {
        ensureActiveRadiosReady();
      }
    } else {
      coexBlePending = false;
#if OS_HAS_WIFI
      if (wifiScanning) { WiFi.scanDelete(); wifiScanning = false; }
#endif
#if OS_HAS_BLE
      stopBleScanNow();
#endif
    }
    emitStudioAnnouncement();
    return;
  }
  if (strstr(line, "\\"vs_in\\"") != nullptr) {
    int32_t lv = 0;
    float fv = 0.0f;
    bool changed = false;
    if (extractIntField(line, "\\"btn\\"", &lv)) {
      int32_t st = 0;
      if (extractIntField(line, "\\"state\\"", &st) && lv >= 0 && lv < 8) {
        uint8_t prev = vsBtnPressed[lv];
        uint8_t pressed = (st == 1) ? 1U : 0U;
        if (strstr(line, "\\"low\\"") != nullptr) pressed = (st == 0) ? 1U : 0U;
        vsBtnPressed[lv] = pressed;
        changed = true;
        if (!prev && pressed) {
          if (lv == 0) vsLcdPage = (uint8_t)((vsLcdPage + 1U) % 3U);
          else if (lv == 1) vsAlarmMuted = (uint8_t)!vsAlarmMuted;
          else if (lv == 2) vsServoDeg = (vsServoDeg >= 180) ? 0 : (uint8_t)(vsServoDeg + 30);
        }
      }
    }
    bool adc12 = strstr(line, "\\"adc12\\"") != nullptr;
    bool adc10 = strstr(line, "\\"adc10\\"") != nullptr;
    float maxC = adc12 ? 4095.0f : 1023.0f;
    float vref = adc12 ? 3.3f : 5.0f;
    bool rawAdc = adc12 || adc10;
    if (extractFloatField(line, "\\"temp\\"", &fv)) { vsTempC = vsClamp(rawAdc ? ((fv / maxC) * vref) / 0.01f : fv, -10.0f, 150.0f); changed = true; }
    if (extractFloatField(line, "\\"hum\\"", &fv)) { vsHumPct = vsClamp(fv, 0.0f, 100.0f); changed = true; }
    if (extractFloatField(line, "\\"lux\\"", &fv)) { vsLux = vsClamp(rawAdc ? (fv / maxC) * 1000.0f : fv, 0.0f, 1000.0f); changed = true; }
    if (extractFloatField(line, "\\"dist\\"", &fv)) { vsDistCm = vsClamp(fv, 2.0f, 400.0f); changed = true; }
    if (extractFloatField(line, "\\"p0\\"", &fv)) { vsP0Pct = vsClamp(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); vsServoDeg = (uint8_t)((vsP0Pct * 180.0f) / 100.0f + 0.5f); changed = true; }
    if (extractFloatField(line, "\\"p1\\"", &fv)) { vsP1Pct = vsClamp(rawAdc ? (fv / maxC) * 100.0f : fv, 0.0f, 100.0f); changed = true; }
    if (changed) { vsRecompute(); vsDirty = true; }
    return;
  }
  {
    float ctrlVal = 0.0f;
    if (extractFloatField(line, "\\"freq_hz\\"", &ctrlVal)) teleFreqHz = vsClamp(ctrlVal, 0.5f, 40.0f);
    if (extractFloatField(line, "\\"amp\\"", &ctrlVal)) teleAmpV = vsClamp(ctrlVal, 0.1f, 3.0f);
  }
` : ''}  if (strstr(line, "\\"rf_scan_wifi\\"") != nullptr) {
#if OS_HAS_WIFI
    startAsyncWifiScan();
#endif
  } else if (strstr(line, "\\"rf_scan_ble\\"") != nullptr) {
    int32_t dur = 3000;
    extractIntField(line, "\\"duration_ms\\"", &dur);
    coexBlePending = false;
#if OS_HAS_WIFI
    if (wifiScanning) { WiFi.scanDelete(); wifiScanning = false; }
#endif
    startAsyncBleScan((uint32_t)(dur < 500 ? 500 : dur));
  } else if (strstr(line, "\\"rf_mode\\"") != nullptr) {
    if (strstr(line, "\\"wifi\\"") != nullptr) rfMode = 0;
    else if (strstr(line, "\\"ble\\"") != nullptr) rfMode = 1;
    else if (strstr(line, "\\"coex\\"") != nullptr) rfMode = 2;
    coexBlePending = false;
#if OS_HAS_BLE
    if (rfMode == 0 && bleScanning) stopBleScanNow();
#endif
#if OS_HAS_WIFI
    if (rfMode == 1 && wifiScanning) { WiFi.scanDelete(); wifiScanning = false; }
#endif
    if (${studio ? 'studioIsWirelessActive()' : 'true'}) ensureActiveRadiosReady();
    emitRfStatus();
  } else if (strstr(line, "\\"rf_auto\\"") != nullptr) {
    if (strstr(line, "true") != nullptr) autoEnabled = true;
    else if (strstr(line, "false") != nullptr) { autoEnabled = false; coexBlePending = false; }
    int32_t iv = (int32_t)autoIntervalMs;
    if (extractIntField(line, "\\"interval_ms\\"", &iv)) {
      if (iv < 2000) iv = 2000;
      if (iv > 60000) iv = 60000;
      autoIntervalMs = (uint32_t)iv;
    }
    emitRfStatus();
#if ENABLE_WIFI_BENCH && OS_HAS_WIFI
  } else if (strstr(line, "\\"rf_bench_wifi\\"") != nullptr) {
    char hostBuf[64] = { 0 };
    char protoBuf[16] = { 0 };
    if (!extractStringField(line, "\\"host\\"", hostBuf, sizeof(hostBuf))) {
      emitWifiBenchStatus("error", "Missing host field");
      return;
    }
    uint8_t proto = 0;
    if (extractStringField(line, "\\"proto\\"", protoBuf, sizeof(protoBuf))) {
      if (strcmp(protoBuf, "tcp_rx") == 0) proto = 1;
      else if (strcmp(protoBuf, "udp_echo") == 0) proto = 2;
    }
    int32_t port = (proto == 2) ? 8767 : 8766;
    int32_t durMs = 10000;
    int32_t chunk = (proto == 2) ? 256 : 1460;
    int32_t pps = 50;
    bool coex = false;
    extractIntField(line, "\\"port\\"", &port);
    extractIntField(line, "\\"duration_ms\\"", &durMs);
    extractIntField(line, "\\"chunk_bytes\\"", &chunk);
    extractIntField(line, "\\"pps\\"", &pps);
    extractBoolField(line, "\\"coex\\"", &coex);
    if (port < 1 || port > 65535) port = (proto == 2) ? 8767 : 8766;
    startWifiBenchRequest(proto, hostBuf, (uint16_t)port, (uint32_t)durMs, (uint16_t)chunk, (uint16_t)pps, coex);
  } else if (strstr(line, "\\"rf_bench_stop\\"") != nullptr) {
    if (wbPhase != WB_IDLE) finishWifiBench(false, "idle", "", wbTotalBytes, millis() - wbRunStartMs);
    else emitWifiBenchStatus("idle", "");
#endif
  } else if (strstr(line, "\\"wifi_set\\"") != nullptr) {
    char ssidBuf[36] = { 0 };
    char passBuf[68] = { 0 };
    bool okSsid = extractStringField(line, "\\"ssid\\"", ssidBuf, sizeof(ssidBuf), false);
    bool okPass = extractStringField(line, "\\"pass\\"", passBuf, sizeof(passBuf), true);
    size_t ssidLen = strlen(ssidBuf);
    size_t passLen = strlen(passBuf);
    bool validPass = okPass && (passLen == 0 || (passLen >= 8 && passLen <= 63));
    if (okSsid && ssidLen >= 1 && ssidLen <= 32 && validPass) {
      Preferences prefs;
      if (prefs.begin("os_wifi", false)) {
        size_t wSsid = prefs.putString("ssid", ssidBuf);
        size_t wPass = prefs.putString("pass", passBuf);
        prefs.end();
        if (wSsid == ssidLen && (passLen == 0 || wPass == passLen)) {
          memcpy(nvsWifiSsid, ssidBuf, ssidLen + 1);
          memcpy(nvsWifiPass, passBuf, passLen + 1);
          wifiCredsSaved = true;
#if OS_HAS_WIFI
          if (wifiScanning) { WiFi.scanDelete(); wifiScanning = false; }
          ensureWifiStaReady();
          WiFi.disconnect(false, false);
          WiFi.setAutoReconnect(true);
          WiFi.begin(nvsWifiSsid, (nvsWifiPass[0] != '\\0') ? nvsWifiPass : nullptr);
#endif
        }
      }
    }
    secureZeroMemory(ssidBuf, sizeof(ssidBuf));
    secureZeroMemory(passBuf, sizeof(passBuf));
    emitRfStatus();
  } else if (strstr(line, "\\"wifi_clear\\"") != nullptr) {
    Preferences prefs;
    if (prefs.begin("os_wifi", false)) {
      prefs.clear();
      prefs.end();
    }
    secureZeroMemory(nvsWifiSsid, sizeof(nvsWifiSsid));
    secureZeroMemory(nvsWifiPass, sizeof(nvsWifiPass));
    wifiCredsSaved = false;
#if OS_HAS_WIFI
    if (wifiScanning) { WiFi.scanDelete(); wifiScanning = false; }
    if (wifiStaReady) WiFi.disconnect(false, false);
#endif
    emitRfStatus();
  }
}

static void pollSerialCommands() {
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
}

void setup() {
  Serial.begin(UART_BAUD);
  delay(${studio ? '150' : '300'});
  Serial.write('\\n');

  loadWifiCredentialsFromNvs();
${studio ? `  // Zero-RF Cold Boot: Wi-Fi and BLE initialize lazily when Wireless/RF is used
  // inside a low-inrush 80 MHz window to eliminate setup() E BOD boot loops.
  vsRecompute();
  emitStudioAnnouncement();
` : `#if OS_HAS_WIFI
  ensureWifiStaReady();
  delay(150);
#endif // OS_HAS_WIFI
#if OS_HAS_BLE
  ensureBleReady();
#endif // OS_HAS_BLE
  bool deferInitialScan = false;
#if OS_HAS_WIFI && ENABLE_WIFI_BENCH
  const char* effSsid = getEffectiveWifiSsid();
  const char* effPass = getEffectiveWifiPass();
  if (effSsid[0] != '\\0') {
    WiFi.setAutoReconnect(true);
    WiFi.begin(effSsid, (effPass != nullptr && effPass[0] != '\\0') ? effPass : nullptr);
    deferInitialScan = true;
  }
#endif
  emitRfStatus();
  lastAutoTriggerMs = millis();
  if (!deferInitialScan) {
    triggerScheduledRfCycle();
  }
`}}

void loop() {
  pollSerialCommands();
  pollWifiScan();
  drainBleQueue();

#if ENABLE_BLE_GATT && OS_HAS_BLE
  if (blePauseScanPending) {
    blePauseScanPending = false;
#if OS_HAS_WIFI
    if (wifiScanning) { WiFi.scanDelete(); wifiScanning = false; }
#endif
    if (bleScanning) stopBleScanNow();
  }
  drainBleTxQueue();
  stepBleRxStream();
  if (bleSubsystemReady && bleRestartAdvPending && (int32_t)(millis() - bleRestartAdvAtMs) >= 0) {
    bleRestartAdvPending = false;
#if OS_BLE_V4
    BLE.startAdvertising();
#else
    BLEDevice::startAdvertising();
#endif
  }
#endif // ENABLE_BLE_GATT && OS_HAS_BLE

#if ENABLE_WIFI_BENCH && OS_HAS_WIFI
  stepWifiBench();
#endif

  bool busyBench = isRfBusyBench();

  uint32_t now = millis();
${studio ? `  if (studioMode != STUDIO_MODE_FRAMEBUFFER && (now - lastStudioAnnounceMs >= 3000U)) {
    emitStudioAnnouncement();
  }

  if (studioMode == STUDIO_MODE_TELEMETRY || studioMode == STUDIO_MODE_ALL) {
    uint32_t teleIv = (studioMode == STUDIO_MODE_ALL) ? 100U : 20U; // 50 Hz solo, 10 Hz concurrent
    if ((now - lastTelemetryMs) >= teleIv) {
      lastTelemetryMs = now;
      emitTelemetrySample();
    }
  }

  if (studioMode == STUDIO_MODE_SHIELD || studioMode == STUDIO_MODE_ALL) {
    uint32_t shieldIv = (studioMode == STUDIO_MODE_ALL) ? 250U : 100U;
    if (vsDirty || (now - vsLastTxMs) >= shieldIv) {
      vsEmitState();
    }
  }

  if (studioMode == STUDIO_MODE_FRAMEBUFFER) {
    stepFramebufferStream();
  }

  if (studioIsWirelessActive() && !busyBench && autoEnabled && (now - lastAutoTriggerMs >= autoIntervalMs)) {
    if (!wifiScanning && !bleScanning) {
      lastAutoTriggerMs = now;
      triggerScheduledRfCycle();
    }
  }
` : `  if (!busyBench && autoEnabled && (now - lastAutoTriggerMs >= autoIntervalMs)) {
    if (!wifiScanning && !bleScanning) {
      lastAutoTriggerMs = now;
      triggerScheduledRfCycle();
    }
  }
`}
  if (busyBench${studio ? ' || studioMode == STUDIO_MODE_FRAMEBUFFER || studioMode == STUDIO_MODE_TELEMETRY' : ''}) {
    yield();
  } else {
    delay(10);
  }
}
`;
}
