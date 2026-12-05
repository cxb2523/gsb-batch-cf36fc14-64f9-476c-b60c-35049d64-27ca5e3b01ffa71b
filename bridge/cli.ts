#!/usr/bin/env node

import path from 'node:path';
import { SerialMultiplexer } from './serialMux.ts';
import { OpenSerialMcpServer } from './mcpServer.ts';
import { BRIDGE_VERSION } from './version.ts';

function printHelp(): void {
  console.error(`
OpenSerial-Studio Hybrid Bridge & MCP Server (v${BRIDGE_VERSION})

Usage:
  openserial-bridge [options]

Options:
  --port <path>             Physical serial port (e.g. COM3, /dev/ttyUSB0, /dev/serial/by-id/...)
  --baud <rate>             Baud rate (default: 115200)
  --sim <scenario>          Virtual MCU simulator (dsp_harmonics, pid_motor, iot_env, raymarcher_gpu, wireless_rf, virtual_shield)
  --ws-host <addr>          HTTP/WebSocket bind host (default: 127.0.0.1)
  --ws-port <port>          HTTP/WebSocket server port (default: 8765)
  --static-dir <dir>        Serve built Web UI (e.g. dist) on the same port
  --token <secret>          Require auth token on WebSocket upgrades (prefer OPENSERIAL_BRIDGE_TOKEN env)
  --allow-origin <origin>   Allow extra browser Origin for WebSocket upgrades (repeatable; or OPENSERIAL_ALLOW_ORIGINS)
  --public-host <host>      Allow extra trusted Host/X-Forwarded-Host behind reverse proxy (repeatable)
  --show-all-ports          Include legacy Linux /dev/ttyS* nodes (or OPENSERIAL_SHOW_ALL_PORTS=1)
  --rf-bench                Enable opt-in LAN Wi-Fi iperf-mini server (or OPENSERIAL_RF_BENCH=1; default OFF)
  --rf-bench-host <addr>    RF Bench bind address (default: 127.0.0.1; use 0.0.0.0 for LAN ESP32)
  --rf-bench-tcp-port <n>   RF Bench TCP sink/generator port (default: 8766)
  --rf-bench-udp-port <n>   RF Bench UDP echo port (default: 8767)
  --no-mcp                  Disable stdio MCP server (HTTP/WebSocket bridge only)
  --help, -h                Show this help message

Examples:
  openserial-bridge --sim dsp_harmonics
  openserial-bridge --port COM5 --baud 115200
  openserial-bridge --no-mcp --ws-host 127.0.0.1 --ws-port 8765 --static-dir dist
  openserial-bridge --no-mcp --rf-bench --rf-bench-host 0.0.0.0 --allow-origin https://openserial-studio.pages.dev
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let port: string | null = null;
  let baud = 115200;
  let sim: string | null = null;
  let wsHost = '127.0.0.1';
  let wsPort = 8765;
  let staticDir: string | null = null;
  let authToken: string | null = process.env.OPENSERIAL_BRIDGE_TOKEN?.trim() || null;
  let tokenFromCliArg = false;
  const allowedOrigins: string[] = (process.env.OPENSERIAL_ALLOW_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const publicHosts: string[] = (process.env.OPENSERIAL_PUBLIC_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let showAllPorts =
    process.env.OPENSERIAL_SHOW_ALL_PORTS === '1' ||
    process.env.OPENSERIAL_SHOW_ALL_PORTS === 'true';
  let rfBenchEnabled =
    process.env.OPENSERIAL_RF_BENCH === '1' ||
    process.env.OPENSERIAL_RF_BENCH === 'true';
  let rfBenchHost = process.env.OPENSERIAL_RF_BENCH_HOST?.trim() || '127.0.0.1';
  let rfBenchTcpPort = parseInt(process.env.OPENSERIAL_RF_BENCH_TCP_PORT ?? '', 10) || 8766;
  let rfBenchUdpPort = parseInt(process.env.OPENSERIAL_RF_BENCH_UDP_PORT ?? '', 10) || 8767;
  let enableMcp = true;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--port' && i + 1 < args.length) {
      port = args[++i];
    } else if (arg === '--baud' && i + 1 < args.length) {
      baud = parseInt(args[++i], 10) || 115200;
    } else if (arg === '--sim' && i + 1 < args.length) {
      sim = args[++i];
    } else if (arg === '--ws-host' && i + 1 < args.length) {
      wsHost = args[++i];
    } else if (arg === '--ws-port' && i + 1 < args.length) {
      wsPort = parseInt(args[++i], 10) || 8765;
    } else if (arg === '--static-dir' && i + 1 < args.length) {
      staticDir = path.resolve(args[++i]);
    } else if (arg === '--token' && i + 1 < args.length) {
      authToken = args[++i];
      tokenFromCliArg = true;
    } else if (arg === '--allow-origin' && i + 1 < args.length) {
      allowedOrigins.push(args[++i]);
    } else if (arg === '--public-host' && i + 1 < args.length) {
      publicHosts.push(args[++i]);
    } else if (arg === '--show-all-ports') {
      showAllPorts = true;
    } else if (arg === '--rf-bench') {
      rfBenchEnabled = true;
    } else if (arg === '--rf-bench-host' && i + 1 < args.length) {
      rfBenchHost = args[++i];
    } else if (arg === '--rf-bench-tcp-port' && i + 1 < args.length) {
      rfBenchTcpPort = parseInt(args[++i], 10) || 8766;
    } else if (arg === '--rf-bench-udp-port' && i + 1 < args.length) {
      rfBenchUdpPort = parseInt(args[++i], 10) || 8767;
    } else if (arg === '--no-mcp') {
      enableMcp = false;
    }
  }

  if (tokenFromCliArg) {
    console.error(
      `[OpenSerial Bridge] WARNING: --token on CLI is visible in process listings. Prefer OPENSERIAL_BRIDGE_TOKEN via a 0600 EnvironmentFile.`,
    );
  }

  console.error(`[OpenSerial Bridge] Starting v${BRIDGE_VERSION} daemon...`);
  const mux = new SerialMultiplexer({
    wsHost,
    wsPort,
    staticDir,
    authToken,
    allowedOrigins,
    publicHosts,
    showAllPorts,
    rfBenchEnabled,
    rfBenchHost,
    rfBenchTcpPort,
    rfBenchUdpPort,
  });

  try {
    await mux.startServer();
    console.error(`[OpenSerial Bridge] HTTP + WS listening on http://${wsHost}:${mux.wsPort} (WS: /ws, Health: /api/health)`);
    if (rfBenchEnabled) {
      const benchStatus = mux.getRfBenchStatus();
      console.error(
        `[OpenSerial Bridge] RF Bench iperf-mini enabled on ${benchStatus.host} (TCP:${benchStatus.tcpPort}, UDP:${benchStatus.udpPort}; RFC 1918 LAN + loopback only)`,
      );
      if (benchStatus.lanHosts.length > 0 && benchStatus.host !== '127.0.0.1' && benchStatus.host !== '::1') {
        console.error(
          `[OpenSerial Bridge] RF Bench LAN targets: ${benchStatus.lanHosts.join(', ')} (ensure local firewall allows Private LAN TCP ${benchStatus.tcpPort} & UDP ${benchStatus.udpPort})`,
        );
      }
    }
    if (staticDir) {
      console.error(`[OpenSerial Bridge] Serving static Web UI from: ${staticDir}`);
    }
    if (authToken) {
      console.error(`[OpenSerial Bridge] WebSocket token authentication enabled`);
    }
    if (allowedOrigins.length > 0) {
      console.error(`[OpenSerial Bridge] Extra allowed WS origins: ${allowedOrigins.join(', ')}`);
    }

    if (sim) {
      const simUri = sim.startsWith('sim://') ? sim : `sim://${sim}`;
      console.error(`[OpenSerial Bridge] Auto-connecting to virtual simulator: ${simUri}`);
      await mux.connect(simUri, baud);
    } else if (port) {
      console.error(`[OpenSerial Bridge] Auto-connecting to serial port: ${port} @ ${baud} baud`);
      await mux.connect(port, baud);
    }

    if (enableMcp) {
      const mcp = new OpenSerialMcpServer(mux);
      mcp.listenStdio();
      console.error(`[OpenSerial Bridge] MCP Server listening on stdio (Ready for AI Agent tool calls)`);
    }

    // Graceful shutdown handling
    const shutdown = async () => {
      console.error(`\n[OpenSerial Bridge] Shutting down cleanly...`);
      await mux.stopServer();
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err: any) {
    console.error(`[OpenSerial Bridge] Fatal error starting bridge:`, err?.message || err);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cli.ts') || process.argv[1]?.endsWith('cli.js') || process.argv[1]?.includes('openserial-bridge')) {
  main();
}

export { main };
