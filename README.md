<div align="center">
  <img src="./public/logo.svg" width="76" height="76" alt="OpenSerial Studio Logo"/>
  <br/>
  <h1>OpenSerial Studio</h1>
  <p>Browser hardware workstation for Web Serial telemetry, Web Bluetooth RF testing, DSP metrology, virtual peripherals, binary framebuffers, multi-chip ESP flashing, and MCP.</p>

  <p>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.2-61DAFB.svg?logo=react" alt="React 19"></a>
    <a href="https://vitejs.dev/"><img src="https://img.shields.io/badge/Vite-8.1-646CFF.svg?logo=vite" alt="Vite 8"></a>
    <a href="https://tailwindcss.com/"><img src="https://img.shields.io/badge/TailwindCSS-v4.3-38B2AC.svg?logo=tailwind-css" alt="Tailwind CSS v4"></a>
    <a href="https://openserial-studio.pages.dev/"><img src="https://img.shields.io/badge/Live_App-pages.dev-0ea5e9.svg?logo=cloudflarepages" alt="Live App on Cloudflare Pages"></a>
    <a href="https://modelcontextprotocol.io/"><img src="https://img.shields.io/badge/MCP-Compatible-green.svg" alt="MCP Compatible"></a>
    <a href="https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps"><img src="https://img.shields.io/badge/PWA-Ready-5A0FC8.svg?logo=pwa" alt="PWA Ready"></a>
    <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  </p>

  <p><strong>Live App:</strong> <a href="https://openserial-studio.pages.dev/">https://openserial-studio.pages.dev/</a> (HTTPS, Web Serial and Web Bluetooth enabled)</p>

  <img src="screenshot.png" width="100%" alt="OpenSerial Studio running live ESP32-S3 All-in-One Studio telemetry, FFT spectrum, and Auto-Sync pill"/>
</div>

---

## Overview

[OpenSerial Studio](https://openserial-studio.pages.dev/) runs in Chromium browsers as an engineering console for microcontrollers and embedded boards. You can plot live sensor telemetry, measure spectral distortion, scan and benchmark 2.4 GHz Wi-Fi and BLE links, wire up a virtual peripheral breadboard over UART, inspect binary pixel streams, and flash seven ESP chip families from one tab.

All-in-One firmware links the tabs together. Flash once, connect your board, and let `os_studio` / `tab_mode` Auto-Sync switch the microcontroller output as you move across Telemetry, Wireless & RF, Virtual Shield, and Framebuffer.

Two connection modes cover desk debugging and remote or AI-assisted labs:

1. **Direct Browser Mode:** Open any COM or tty port over the Web Serial API, auto-detect and flash ESP chips through `esptool-js`, or benchmark ESP32 BLE GATT peripherals over Web Bluetooth with zero local software installed.
2. **Bridge Daemon and MCP Mode:** Run a local Node daemon that shares one physical UART port (or six built-in virtual MCU simulators) between the web UI (`ws://127.0.0.1:8765`) and AI coding clients (Claude, Cursor, Antigravity) over the Model Context Protocol (MCP).

```mermaid
flowchart TD
    subgraph Hardware ["Hardware / Virtual MCU"]
        MCU["Physical Microcontroller\n(ESP32 Family / ESP8266 / Arduino / STM32 / RP2040)"]
        SIM["Virtual MCU Simulator\n(DSP / PID / IoT / Framebuffer / Wireless RF / Virtual Shield)"]
    end

    subgraph BridgeDaemon ["OpenSerial Bridge Daemon"]
        DEMUX["Binary & Text Stream Demuxer\n(8-Byte Pixel Stripper + UTF-8 Line Parser)"]
        MUX["Single-Owner Serial Multiplexer\n(Rate Limiter / Flash Release Lock / Linux Port Filter)"]
        MCP["MCP Server (JSON-RPC stdio)\n6 Hardware Tools"]
        WSS["Unified HTTP + WebSocket Server\n(Static dist/ + /api/health + /ws Origin/Token Guard)"]
        RFBENCH["Opt-in LAN Wi-Fi iperf-mini (--rf-bench)\nTCP :8766 / UDP :8767 (OSB2, RFC 1918 LAN)"]
    end

    subgraph ClientLayer ["Clients & AI Tools"]
        WebUI["OpenSerial Studio Web App\n(PWA / React 19 / Canvas / Web Serial / Web Bluetooth / Auto-Sync)"]
        AI["AI Coding Agent\n(Claude / Cursor / Antigravity)"]
    end

    MCU <-->|"USB CDC, ESP Web Flasher & os_studio Auto-Sync"| WebUI
    MCU <-->|"BLE 5.0 NUS GATT"| WebUI
    MCU <-->|"2.4 GHz LAN Wi-Fi (OSB2)"| RFBENCH
    MCU -->|"Physical Serial"| DEMUX
    SIM -->|"In-Memory Stream"| DEMUX
    DEMUX --> MUX
    MUX <-->|"stdio JSON-RPC"| MCP <-->|"Tools"| AI
    MUX <-->|"Telemetry, Raw Hex & TX Echo"| WSS <-->|"WebSocket"| WebUI
```

---

## Workstation and Features

### Six-Tab Layout and Runtime Auto-Sync

Switch between six focused tabs with number keys `1` through `6`. Press `]` to toggle the 320 px Inspector on the right side for tuning pinned controls next to live plots.

When your board runs an **All-in-One Studio** sketch or prebuilt binary, it answers with an `os_studio` capability announcement (`proto`, `board`, `caps`, `mode`). The Tab Rail displays a pill (`Auto -> All -> Off`) next to the Inspector button, sends a debounced `tab_mode` command when you change tabs, dims unsupported tabs for hardware that lacks a radio (such as ESP32-S2 without BLE, ESP32-H2 without Wi-Fi, or Arduino AVR/STM32 without wireless), and provides a manual `Sync` button when no handshake has arrived yet.

1. **`1 · Telemetry & DSP`**: Multi-column waveform grid (1, 2, or 3 columns), numeric gauges, live FFT plots, and signal metrology readouts.
2. **`2 · Wireless & RF`**: 2.4 GHz Wi-Fi channel spectrum and RSSI analyzer (`2400` to `2486 MHz`, Ch 1 to 13, `HT20`/`HT40+`/`HT40-` spectral masks, `1/6/11` and `1/5/9/13` channel plan scoring), BLE advertiser scanner, split coexistence view, formula-safe CSV export, and **RF Bench**. RF Bench pairs zero-USB Web Bluetooth NUS GATT tests (`ATT MTU` up to `247 B`, Echo RTT, TX Burst, RX Stream, RFC 3550 jitter) with an opt-in LAN Wi-Fi `iperf`-mini server (`bridge/rfBenchServer.ts`), 2.4 GHz coexistence stress, and RSSI-vs-Throughput Pearson correlation. RF NDJSON envelopes (`{"rf":...}`) stay isolated from Tab 1 telemetry widgets.
   <p><img src="screenshot-rf-ble-gatt.png" width="100%" alt="OpenSerial Studio RF Bench running live ESP32-S3 Web Bluetooth GATT Echo RTT"/></p>
3. **`3 · Virtual Shield`**: Bidirectional hardware-in-the-loop (HIL) breadboard over flat UART NDJSON (`{"vs":...}` RX and `{"vs_in":...}` TX). Renders an HD44780 `16x2` or `20x4` character LCD (array overwrite and cursor `op:"print"` modes), 4-digit 7-segment display, 8-channel LED bank (`led_mask` or RGB `leds`), servo dial (`angle` / `pulse_us`), muted-by-default WebAudio buzzer, 4-key push button pad (`Q/W/E/R`, Active-Low or Active-High pin mask, zero-delay TX, auto-release on `blur`/`visibilitychange`), and a sensor injector (`phys`, `adc12`, `adc10`, `hum`, `dist`, and `echo_us` with Sine, Triangle, or Step waveforms). Ships with four presets (`Lab Starter`, `LCD Menu`, `PWM Actuator`, `IoT Sensor`), `*.shield.json` import/export, and the closed-loop `sim://virtual_shield` simulator.
   <p><img src="screenshot-virtual-shield.png" width="100%" alt="OpenSerial Studio Virtual Shield running live closed-loop LCD, 7-Segment, LED, and Servo HIL on ESP32-S3"/></p>
4. **`4 · Framebuffer`**: `requestAnimationFrame` canvas reading typed pixel memory (`framebufferStore`) outside the React render path. Supports `80x60`, `160x120`, and `320x240` presets (protocol addresses up to `512x512`); switching resolution preserves the existing picture by nearest-neighbor resampling into a fresh grid (out-of-range cells dropped) while pixel count, active cores, and fill rate refresh atomically, and in-flight packets are clipped to the new grid instead of writing the retired one. Also supports `1x`/`2x`/`4x`/`Fit` zoom, RGB and 64-Core Heatmap views sharing one live buffer, cursor pixel readout (`X, Y -> #RRGGBB · CoreID`) backed by the resampled grid with the shared background color on uncovered cells, and overlay-free PNG export rendered from the same RGBA snapshot as the display (pixel-identical). Coverage tests live in `tests/v3_9_framebuffer_resample.test.ts` (and the `v3_8_3` contract suite).
5. **`5 · Console & Sniffer`**: 10,000-line virtualized ring buffer (`@tanstack/react-virtual`), plain and regex search with match stepping, stream filters (`All | RX | TX | MCP`), ASCII and raw HEX byte views, timestamps toggle, autoscroll lock, and `.log` export.
6. **`6 · Control Panel`**: Drag-and-drop control groups (`@dnd-kit/sortable`) with Button (momentary), Slider (range), Toggle (latched), and Numeric controls. Pin any control to any tab Inspector.

The header switches between `USB` (Web Serial) and `Bridge` (WebSocket). The bottom Status Bar reports the detected USB bridge chip (`Espressif Native USB`, `WCH CH343/CH9102`, `CP210x`, `FTDI`, `ST-Link`, `RP2040`, `Arduino`), baud rate, active protocol, `lines/s`, `kB/s`, dropped frames, and the latest RX line.

- **Scalable UI Text:** Adjust interface scale in **Settings -> UI Text Size** (`Compact 15px`, `Default 17px`, `Large 18px`) with live log row re-measurement.
- **Baud Suggestion Banner:** Flags framing noise after a 1.5 s boot grace window and offers one-click reconnect pills without reopening the port, preventing unwanted ESP32 DTR/RTS resets. Skips binary `0xAA 0x55` pixel streams and native USB CDC (`0x303A`) devices.

### ESP Web Flasher and Runtime NVS Wi-Fi

Click **`Flasher`** in the top header to open the `esptool-js` Web Serial flasher modal.

<p><img src="screenshot-flasher-all-in-one.png" width="100%" alt="OpenSerial Studio ESP Web Flasher showing Auto-Detect All-in-One Studio across 7 ESP chips"/></p>

- **All-in-One Studio (`Auto-Detect Chip`) across 7 ESP Chips:** Flash SHA-256-verified prebuilt binaries for **ESP32**, **ESP32-S3**, **ESP32-C3**, **ESP32-C6**, **ESP32-S2**, **ESP32-H2**, and **ESP8266** (`16` prebuilt targets, covering both UART USB bridges and Native USB CDC on ESP32-S3, C3, C6, S2, and H2, plus standalone ESP32-S3 RF Lab and Virtual Shield builds). Connect your board and let the flasher inspect the ROM chip ID and load matching flash offsets (`0x0`, `0x1000`, `0x8000`, `0xe000`, `0x10000`), or pick a chip pill to inspect and download raw `.bin` files.
- **Local `.bin` (All ESP Chips):** Flash custom firmware images to any of the seven ESP chip families. Use `Auto-detect` or lock a target chip guard, inspect `0xE9` headers, and pick `0x10000`, `0x1000`, or `0x0` offset presets. Handles Windows `usbser.sys` / CH343 `RTS -> DTR` reset timing and releases active Bridge or USB port locks before syncing.
- **USB NVS Wi-Fi Provisioning:** Write or clear Wi-Fi STA credentials (`wifi_set` / `wifi_clear`, NVS namespace `os_wifi`) over local USB Web Serial without recompiling firmware (Wi-Fi-capable ESP targets only; BLE-only ESP32-H2 shows an inline notice). Bridge WebSocket blocks these commands, and Console and HEX logs redact passphrases.

### Telemetry Parsing, Hardware Timebase, and Binary Demuxing

- **Multi-Protocol Parser:** Reads flat and nested JSON (`{"Temp": 25.4, "IMU": {"roll": 1.2}}`) with unit inference and `{value, unit}` unwrapping, key-value plotter output (`Temp:25.4,Humid:60,Status:READY`), whitespace/CSV/TSV numeric columns (`CH1`..`CHn`), and raw `Uint8Array` binary HEX TX/RX (`tx_raw_hex`) preserving bytes `>= 0x80` for binary protocols and Modbus RTU.
- **Hardware Timebase:** USB CDC host controllers poll bulk transfers in 1 ms to 16 ms frames, injecting timing jitter above 100 Hz if you rely on browser arrival timestamps. OpenSerial Studio extracts microcontroller timestamp fields (`t_us`, `time_us`, `t_ms`, `micros`, `millis`, `seq`, `n`), hides timer keys from dashboard widgets, and tracks 32-bit `micros()` rollovers at $2^{32} \approx 4294.9\text{ s}$.
- **8-Byte Pixel Protocol & Stateful Demuxer:** Encodes pixels up to $512 \times 512$ with a 6-bit node ID:
  - `Byte 0..1`: Magic header `[0xAA, 0x55]`
  - `Byte 2..3`: `X & 0xFF`, `Y & 0xFF`
  - `Byte 4..6`: `R`, `G`, `B` (`0..255`)
  - `Byte 7`: `(nodeId & 0x3F) | (((X >> 8) & 0x01) << 6) | (((Y >> 8) & 0x01) << 7)`
  - `StatefulBinaryDemuxer` reassembles packets split across 64-byte USB transfers and strips pixel frames before UTF-8 line splitting so `0x0A` coordinate or color bytes never break text lines.

### DSP and Spectral Metrology

- **Radix-2 Cooley-Tukey FFT:** In-place $O(N \log_2 N)$ transform over $N \in \{64, 128, 256, 512, 1024\}$. Pick a fixed size in Settings or enable **Auto FFT `N`**, which tracks measured sampling rate $F_s$ with $\pm 15\%$ hysteresis and a 3 s debounce.
- **Windowing:** Hann ($-31.5\text{ dB}$ sidelobes), Hamming ($-42.7\text{ dB}$), and Rectangular.
- **Sub-Bin Peak Interpolation:** Gaussian log-parabolic fit on $\ln|X[k]|$ and 3-point Lagrange quadratic fit on $|X[k]|$.
- **Distortion & Noise Metrics:** IEEE-1241 SNR, THD (up to the 5th harmonic), SINAD, and ENOB; IEEE-1057 3-parameter least-squares sine fit; and 50%-overlapping Hann Welch PSD.

### Auto Firmware Code Generator

Click **`</>`** in the top header to generate 13 firmware templates (`src/lib/codegen/`) matched to your active workspace, sensors, and pins:

- **All-in-One: ESP32-Family:** Unified Arduino sketch for ESP32, ESP32-S3, ESP32-C3, ESP32-C6, ESP32-S2 (no BLE), and ESP32-H2 (no Wi-Fi) with `os_studio` / `tab_mode` Auto-Sync across Telemetry, Wireless & RF, Virtual Shield, and Framebuffer.
- **All-in-One: ESP8266:** Unified NodeMCU / D1 Mini sketch covering Telemetry, async 2.4 GHz Wi-Fi scanning, Virtual Shield, and Framebuffer without BLE.
- **All-in-One: Arduino AVR:** Fixed-buffer zero-heap sketch for Uno, Nano, and Mega with `os_studio` Auto-Sync over Telemetry, Virtual Shield, and Framebuffer.
- **All-in-One: STM32 HAL:** DMA idle-line UART C implementation (`HAL_UARTEx_ReceiveToIdle_DMA`, zero `malloc`) switching between Telemetry, Virtual Shield, and Framebuffer.
- **All-in-One: MicroPython:** Non-blocking `select.poll()` script for RP2040 Pico, Pico W, and ESP32 that probes `network.WLAN` to advertise `rf_wifi` on Wi-Fi-capable boards.
- **Focused Templates (8 additional targets):** Arduino/ESP32 JSON (`ArduinoJson` v7, static `rxBuffer[256]`), Arduino Zero-Lib Plotter, STM32 HAL + DMA Telemetry, MicroPython Telemetry, standalone ESP32-S3 Wireless & RF, and standalone Virtual Shield HAL shims (STM32 HAL C, Arduino/ESP32, MicroPython).

### Bridge Daemon, Homelab Server, and MCP Tools

- **Single-Port HTTP + WS Server:** Pass `--static-dir ./dist` to serve the built web app, `/api/health`, and WebSocket bridge (`/ws` and legacy `/`) from one port (`127.0.0.1:8765`). Pairs with reverse proxies like `tailscale serve --bg 8765`, enforcing `--allow-origin` CSWSH checks and constant-time Bearer or query token auth (`--token` / `OPENSERIAL_BRIDGE_TOKEN`).
- **Single-Owner Serial Multiplexer:** Shares one physical UART port between the web dashboard and MCP clients, adding a Header port selector and one-click **Flash Unlock (`released_for_flash`)**.
- **Linux Port Filtering:** Resolves Linux USB/ACM ports to stable `/dev/serial/by-id/*` symlinks and hides unpopulated legacy x86 8250 `/dev/ttyS*` nodes while keeping SBC DeviceTree/SoC/PCI UARTs (override with `--show-all-ports` or `OPENSERIAL_SHOW_ALL_PORTS=1`).
- **Virtual Simulators:** Six closed-loop channels (`sim://dsp_harmonics`, `sim://pid_motor`, `sim://iot_env`, `sim://raymarcher_gpu`, `sim://wireless_rf`, `sim://virtual_shield`).
- **MCP Tools (stdio JSON-RPC):**
  - `serial_list_ports`: Lists physical serial ports and virtual simulation channels.
  - `serial_connect`: Connects to a hardware port or virtual simulator.
  - `serial_release_port`: Drops the port lock for external flashers (`arduino-cli`, `esptool`, `stm32cubeprog`).
  - `serial_read_telemetry`: Returns `summary` or `complete` telemetry payloads with coverage metadata and `_meta.provenance.untrusted_content = true` prompt-injection tagging.
  - `serial_send_command`: Sends a command to hardware and broadcasts an `[MCP TX]` badge to connected dashboards.
  - `serial_generate_firmware`: Generates starter firmware for all 13 Code Generator targets.

---

## DSP Mathematical Reference

### Radix-2 Cooley-Tukey DFT

For a discrete sequence $x[n]$ of length $N = 2^m$:

$$
X[k] = \sum_{n=0}^{N-1} x[n] W_N^{kn}, \quad W_N = e^{-j \frac{2\pi}{N}}
$$

Splitting even and odd samples into two $(N/2)$-point transforms:

$$
X[k] = E[k] + W_N^k O[k], \quad X[k + N/2] = E[k] - W_N^k O[k]
$$

Coherent amplitude scaling for the single-sided spectrum ($k = 1 \dots \frac{N}{2}-1$):

$$
|X_{\text{scaled}}[k]| = \frac{2 \cdot |X[k]|}{N \cdot G_{\text{coh}}}, \quad G_{\text{coh}} = \frac{1}{N}\sum_{n=0}^{N-1} w[n]
$$

### Sub-Bin Peak Frequency Interpolation

Discrete FFT bins sit at integer multiples $\Delta f = f_s / N$, so signal peaks often land between bins $k^*$ and $k^* \pm 1$:

```text
Magnitude |X(k)|
    ^
    |          beta (Peak Bin k*)
    |           /\
    |   alpha  /  \  gamma
    |    (k*-1)    \ (k*+1)
    +------------------------> Frequency Bin k
              <delta>
```

**Gaussian Log-Parabolic (`gaussian_log`)** for Hann and bell-shaped windows:

$$
\delta_{\text{log}} = \frac{1}{2}\frac{\ln(\alpha) - \ln(\gamma)}{\ln(\alpha) - 2\ln(\beta) + \ln(\gamma)}
$$

$$
f_{\text{peak}} = (k^* + \delta_{\text{log}}) \frac{f_s}{N}, \quad A_{\text{peak}} = \exp\left(\ln(\beta) - \frac{1}{4}(\ln(\alpha) - \ln(\gamma))\delta_{\text{log}}\right)
$$

**Lagrange Quadratic (`lagrange_linear`)** on linear amplitude:

$$
\delta_{\text{lin}} = \frac{1}{2}\frac{\alpha - \gamma}{\alpha - 2\beta + \gamma}, \quad f_{\text{peak}} = (k^* + \delta_{\text{lin}}) \frac{f_s}{N}
$$

### IEEE-1057 Three-Parameter Sine Fit

Given $N$ samples $y_n$ at interval $T = 1 / f_s$ and estimated angular frequency $\omega_0 = 2\pi f_0$:

$$
y_n = A_0 \cos(\omega_0 t_n) + B_0 \sin(\omega_0 t_n) + C_0
$$

With $c_n = \cos(\omega_0 t_n)$ and $s_n = \sin(\omega_0 t_n)$, Cramer's rule solves the normal equations $M \cdot \theta = V$ for $\theta = [A_0, B_0, C_0]^T$:

$$
M = \begin{pmatrix} \sum c_n^2 & \sum c_n s_n & \sum c_n \\ \sum c_n s_n & \sum s_n^2 & \sum s_n \\ \sum c_n & \sum s_n & N \end{pmatrix}, \quad \theta = \begin{pmatrix} A_0 \\ B_0 \\ C_0 \end{pmatrix}, \quad V = \begin{pmatrix} \sum y_n c_n \\ \sum y_n s_n \\ \sum y_n \end{pmatrix}
$$

$$
\text{Amplitude} = \sqrt{A_0^2 + B_0^2}, \quad \text{Phase} = \text{atan2}(-B_0, A_0), \quad \text{Offset} = C_0
$$

$$
\text{RMSE} = \sqrt{\frac{1}{N}\sum_{n=0}^{N-1} \left(y_n - [A_0 \cos(\omega_0 t_n) + B_0 \sin(\omega_0 t_n) + C_0]\right)^2}
$$

### IEEE-1241 Spectral Distortion

- $\text{SNR} = 10 \log_{10}(P_{\text{fund}} / P_{\text{noise}})$
- $\text{THD} = 10 \log_{10}(P_{\text{harm}} / P_{\text{fund}})$ (harmonics 2 through 5)
- $\text{ENOB} = (\text{SINAD}_{\text{dB}} - 1.76) / 6.02$

---

## Quick Start

### Requirements

- **Browser:** Chromium-based browser (Chrome, Edge, Opera, Brave) for Web Serial and Web Bluetooth. Open the hosted app at [openserial-studio.pages.dev](https://openserial-studio.pages.dev/) with zero local setup.
- **Node.js (`v20+`, `v24+` recommended):** Required for the local Bridge daemon, MCP server, virtual simulators, or building from source.
- **Firmware Toolchain (optional):** Use **`Flasher`** in the header to auto-detect and flash prebuilt binaries across 7 ESP chips or upload local `.bin` images in the browser, and **`</>`** to generate starter firmware across 13 platform targets. Install [`arduino-cli`](https://arduino.github.io/arduino-cli/) (`winget install ArduinoSA.CLI` on Windows, `brew install arduino-cli` on macOS/Linux) with `esp32:esp32` and `esp8266:esp8266` if you want to compile firmware from source.

### Local Development

```bash
git clone https://github.com/ptai-eng/OpenSerial-Studio.git
cd OpenSerial-Studio
npm install
npm run dev
```

### Bridge Daemon, Homelab, and MCP

```bash
# Closed-loop Virtual Shield simulator (LCD, 7-Seg, LEDs, Servo, Buzzer, Buttons, Sensors)
npm run bridge -- --sim virtual_shield --no-mcp

# Virtual Wireless & RF simulator (12 Wi-Fi APs + 8 BLE advertisers)
npm run bridge -- --sim wireless_rf --no-mcp

# Virtual PID motor simulator with stdio MCP enabled
npm run bridge -- --sim pid_motor

# Physical COM / tty port
npm run bridge -- --port COM3 --baud 115200

# Opt-in LAN Wi-Fi iperf-mini server (TCP 8766 / UDP 8767, RFC 1918 LAN)
npm run bridge -- --no-mcp --rf-bench --rf-bench-host 0.0.0.0 --allow-origin https://openserial-studio.pages.dev

# Single-port Homelab server (static dist/ + /api/health + /ws)
npm run build
npm run bridge -- --no-mcp --static-dir ./dist --ws-host 127.0.0.1 --ws-port 8765
# Optional flags/env: OPENSERIAL_BRIDGE_TOKEN=<secret> --allow-origin https://openserial-studio.pages.dev --show-all-ports

# Rebuild all 16 prebuilt firmware targets across 7 ESP chip families into public/firmware/
npm run firmware:build -- --version 3.8.2

# Deploy static frontend (including prebuilt firmware binaries) to Cloudflare Pages
npm run build && npx wrangler pages deploy dist --branch main
```

MCP client configuration (Claude Desktop / Cursor `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "openserial": {
      "command": "node",
      "args": ["/path/to/OpenSerial-Studio/bridge/cli.ts", "--sim", "dsp_harmonics"]
    }
  }
}
```

### Compiling All-in-One Firmware from Source

Open **`</>` -> All-in-One: ESP32-Family** or **`All-in-One: ESP8266`** in the app, save the `.ino` inside a folder of the same name, and compile with `arduino-cli`:

```bash
arduino-cli core update-index
arduino-cli core install esp32:esp32
arduino-cli core install esp8266:esp8266

# Example 1: ESP32-S3 with Huge APP partition scheme
arduino-cli compile --fqbn esp32:esp32:esp32s3:PartitionScheme=huge_app openserial_esp32_all_in_one
arduino-cli upload -p <SERIAL_PORT> --fqbn esp32:esp32:esp32s3:PartitionScheme=huge_app openserial_esp32_all_in_one

# Example 2: ESP8266 NodeMCU / D1 Mini
arduino-cli compile --fqbn esp8266:esp8266:nodemcuv2:eesz=4M2M,xtal=80 openserial_esp8266_all_in_one
arduino-cli upload -p <SERIAL_PORT> --fqbn esp8266:esp8266:nodemcuv2:eesz=4M2M,xtal=80 openserial_esp8266_all_in_one
```

> **LAN Wi-Fi Benchmark Firewall (`--rf-bench`):** The `iperf`-mini server stays off by default and rejects non-RFC 1918 clients. Allow inbound TCP `8766` and UDP `8767` on your Private/LAN firewall profile when binding `--rf-bench-host 0.0.0.0` for LAN testing (`node.exe` in Windows Defender Firewall, or subnet rules in `ufw` on Linux).

> **Hosted HTTPS and Remote Bridges:** Web Serial (`USB` mode) and Web Bluetooth (`BLE GATT` RF Bench) work over HTTPS at [openserial-studio.pages.dev](https://openserial-studio.pages.dev/). Click **Allow** if Chrome or Edge prompts for Local Network Access on a local Bridge connection (`ws://127.0.0.1:8765`) from HTTPS. For a remote Tailscale Bridge, pass `--allow-origin https://openserial-studio.pages.dev` on the host and set `wss://<your-host>.ts.net/ws` in Settings.

---

## License

MIT License.
