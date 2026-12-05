import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { realpath } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { VirtualMcuSimulator, type SimulationScenario } from './virtualMcu.ts';
import { BRIDGE_VERSION } from './version.ts';
import {
  RF_BENCH_DEFAULT_HOST,
  RF_BENCH_DEFAULT_TCP_PORT,
  RF_BENCH_DEFAULT_UDP_PORT,
  RfBenchServer,
  type RfBenchServerStatus,
} from './rfBenchServer.ts';
import {
  ALLOWED_SIM_SCENARIOS,
  filterPhysicalLinuxPorts,
  isAllowedLinuxRealDevicePath,
  isHostAllowed,
  isOriginAllowed,
  isTokenValid,
  isValidBaudRate,
  mergeLinuxByIdPorts,
  probeLinuxTtySRealDriverSet,
  readLinuxSerialById,
  sendJson,
  serveStatic,
  type HostTrustOptions,
} from './httpServer.ts';
import {
  parseSerialPayloadDetailed,
  extractWidgetsFromBatch,
  splitSerialFrames,
  shouldFlushUnframedBuffer,
  toHexString,
  parseHexInput,
  type ParsedTelemetryFrame,
  type WidgetConfig,
} from '../src/lib/parser.ts';
import {
  analyzeSignalAndSpectrum,
  type SignalMetrics,
} from '../src/lib/dsp.ts';
import { StatefulBinaryDemuxer } from '../src/lib/framebuffer.ts';
import { redactSensitiveSerialText } from '../src/lib/firmwareManifest.ts';

export interface SerialPortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  vendorId?: string;
  productId?: string;
  pnpId?: string;
  isVirtual?: boolean;
  byIdPath?: string;
  label?: string;
}

export interface SerialMultiplexerOptions {
  wsPort?: number;
  wsHost?: string;
  staticDir?: string | null;
  authToken?: string | null;
  allowedOrigins?: string[];
  publicHosts?: string[];
  showAllPorts?: boolean;
  maxWsClients?: number;
  maxWsPayloadBytes?: number;
  rfBenchEnabled?: boolean;
  rfBenchHost?: string;
  rfBenchTcpPort?: number;
  rfBenchUdpPort?: number;
}

export interface MultiplexerStatus {
  activePort: string | null;
  baudRate: number;
  status: 'disconnected' | 'connecting' | 'connected' | 'released_for_flash' | 'error';
  isVirtual: boolean;
  clientCount: number;
  totalFramesReceived: number;
  totalCommandsSent: number;
  droppedFrames: number;
  availablePorts?: SerialPortInfo[];
  rfBench?: RfBenchServerStatus;
}

export interface TelemetrySummaryResponse {
  activePort: string | null;
  status: string;
  channels: Record<string, {
    latestValue: number | string | boolean;
    unit?: string;
    metrics?: SignalMetrics;
    sampleCount: number;
  }>;
  recentFrames?: ParsedTelemetryFrame[];
  coverage: {
    completeness: 'complete' | 'partial';
    bufferedFrames: number;
    droppedFrames: number;
  };
  residual_unknowns: string[];
  _meta: {
    provenance: {
      untrusted_content: boolean;
      source: string;
    };
  };
}

export class SerialMultiplexer {
  public status: MultiplexerStatus['status'] = 'disconnected';
  public activePort: string | null = null;
  public baudRate = 115200;
  public isVirtual = false;

  private httpServer: Server | null = null;
  private wss: WebSocketServer | null = null;
  private wsClients: Set<WebSocket> = new Set();
  private simulator: VirtualMcuSimulator | null = null;
  private physicalPort: any = null;
  private demuxer: StatefulBinaryDemuxer = new StatefulBinaryDemuxer();
  private cachedPorts: SerialPortInfo[] = [
    { path: 'sim://dsp_harmonics', manufacturer: 'OpenSerial Simulation', isVirtual: true },
    { path: 'sim://pid_motor', manufacturer: 'OpenSerial Simulation', isVirtual: true },
    { path: 'sim://iot_env', manufacturer: 'OpenSerial Simulation', isVirtual: true },
    { path: 'sim://raymarcher_gpu', manufacturer: 'OpenSerial Simulation', isVirtual: true },
    { path: 'sim://wireless_rf', manufacturer: 'OpenSerial Simulation', isVirtual: true },
    { path: 'sim://virtual_shield', manufacturer: 'OpenSerial Simulation', isVirtual: true },
  ];

  private frameBuffer: ParsedTelemetryFrame[] = [];
  private widgetsMap: Map<string, WidgetConfig> = new Map();
  private rawBytesBuffer: Uint8Array[] = [];

  private totalFramesReceived = 0;
  private totalCommandsSent = 0;
  private droppedFrames = 0;
  private maxBufferedFrames = 256;
  private connectSeq = 0;

  // Rate Limiting & DoS caps
  private lastCommandTimestamp = 0;
  private minCommandIntervalMs = 20; // max 50 commands/sec to prevent UART FIFO overrun
  private readonly maxWsClients: number;
  private readonly maxWsPayloadBytes: number;
  private static readonly MAX_TX_BYTES = 4096;
  private static readonly MAX_TX_ECHO_CHARS = 512;
  private static readonly MAX_CLIENT_BUFFERED_BYTES = 1024 * 1024;
  private static readonly MAX_BRIDGE_WIDGETS = 256;
  private static readonly MAX_INCOMING_LINE_CHARS = 8192;

  public wsPort: number;
  public wsHost: string;
  public staticDir: string | null;
  public authToken: string | null;
  public allowedOrigins: string[];
  public publicHosts: string[];
  public showAllPorts: boolean;
  public rfBenchEnabled: boolean;
  public rfBenchHost: string;
  public rfBenchTcpPort: number;
  public rfBenchUdpPort: number;
  private rfBenchServer: RfBenchServer | null = null;

  constructor(portOrOptions: number | SerialMultiplexerOptions = 8765) {
    if (typeof portOrOptions === 'number') {
      this.wsPort = portOrOptions;
      this.wsHost = '127.0.0.1';
      this.staticDir = null;
      this.authToken = null;
      this.allowedOrigins = [];
      this.publicHosts = [];
      this.showAllPorts = false;
      this.maxWsClients = 32;
      this.maxWsPayloadBytes = 64 * 1024;
      this.rfBenchEnabled = false;
      this.rfBenchHost = RF_BENCH_DEFAULT_HOST;
      this.rfBenchTcpPort = RF_BENCH_DEFAULT_TCP_PORT;
      this.rfBenchUdpPort = RF_BENCH_DEFAULT_UDP_PORT;
    } else {
      this.wsPort = portOrOptions.wsPort ?? 8765;
      this.wsHost = portOrOptions.wsHost ?? '127.0.0.1';
      this.staticDir = portOrOptions.staticDir ?? null;
      this.authToken = portOrOptions.authToken ?? null;
      this.allowedOrigins = [...(portOrOptions.allowedOrigins ?? [])];
      this.publicHosts = [...(portOrOptions.publicHosts ?? [])];
      this.showAllPorts = Boolean(portOrOptions.showAllPorts);
      this.maxWsClients = Math.max(1, portOrOptions.maxWsClients ?? 32);
      this.maxWsPayloadBytes = Math.max(1024, portOrOptions.maxWsPayloadBytes ?? 64 * 1024);
      this.rfBenchEnabled = Boolean(portOrOptions.rfBenchEnabled);
      this.rfBenchHost = portOrOptions.rfBenchHost?.trim() || RF_BENCH_DEFAULT_HOST;
      this.rfBenchTcpPort = portOrOptions.rfBenchTcpPort ?? RF_BENCH_DEFAULT_TCP_PORT;
      this.rfBenchUdpPort = portOrOptions.rfBenchUdpPort ?? RF_BENCH_DEFAULT_UDP_PORT;
    }
  }

  private getHostTrustOptions(): HostTrustOptions {
    const trustedHosts = [...this.publicHosts];
    for (const origin of this.allowedOrigins) {
      try {
        trustedHosts.push(new URL(origin).hostname);
      } catch {
        // Ignore malformed configured origins
      }
    }
    if (this.wsHost && this.wsHost !== '0.0.0.0' && this.wsHost !== '::') {
      trustedHosts.push(this.wsHost);
    }
    return {
      trustedHosts,
      allowPrivateIpHosts: this.wsHost === '0.0.0.0' || this.wsHost === '::',
    };
  }

  private isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
    if (!remoteAddress) return false;
    return (
      remoteAddress === '127.0.0.1' ||
      remoteAddress === '::1' ||
      remoteAddress === '::ffff:127.0.0.1'
    );
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isHostAllowed(req.headers.host, this.getHostTrustOptions())) {
      sendJson(res, 403, { ok: false, error: 'Forbidden Host' }, req.method === 'HEAD');
      return;
    }

    const rawPath = (req.url ?? '/').split('?')[0] || '/';

    if (rawPath === '/api/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        return;
      }
      const isAuthed = !this.authToken || isTokenValid(this.authToken, null, req.headers.authorization);
      if (!isAuthed) {
        sendJson(res, 200, { ok: true }, req.method === 'HEAD');
        return;
      }
      sendJson(
        res,
        200,
        {
          ok: true,
          version: BRIDGE_VERSION,
          status: this.status,
          activePort: this.activePort,
          clients: this.wsClients.size,
          rfBench: this.getRfBenchStatus(),
        },
        req.method === 'HEAD',
      );
      return;
    }

    if (this.staticDir) {
      await serveStatic(req, res, this.staticDir, rawPath);
      return;
    }

    sendJson(
      res,
      404,
      {
        ok: false,
        error: 'Not Found',
        hint: 'Pass --static-dir dist to serve the Web UI on this port, or connect via WebSocket on /ws.',
      },
      req.method === 'HEAD',
    );
  }

  /**
   * Starts unified HTTP + WebSocket server for Web UI clients and health checks.
   */
  public startServer(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      try {
        this.wss = new WebSocketServer({
          noServer: true,
          maxPayload: this.maxWsPayloadBytes,
        });
        this.wss.on('error', () => {
          // Prevent unhandled WS server errors from terminating the bridge daemon
        });
        this.httpServer = createServer((req, res) => {
          this.handleHttpRequest(req, res).catch(() => {
            if (!res.headersSent) {
              sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
            } else {
              res.destroy();
            }
          });
        });

        this.wss.on('connection', (ws) => {
          this.wsClients.add(ws);

          ws.on('error', () => {
            this.wsClients.delete(ws);
            try {
              ws.terminate();
            } catch {
              // Ignore socket teardown errors
            }
          });

          // Send immediate handshake with current status and enumerated ports
          this.listPorts().then(() => {
            this.sendToClient(ws, {
              type: 'status',
              data: this.getStatus(),
            });
          });

          ws.on('message', (data) => {
            try {
              const msg = JSON.parse(data.toString());
              if (!msg || typeof msg !== 'object') return;
              if (msg.type === 'tx_command' && typeof msg.payload === 'string') {
                this.sendCommand(msg.payload, 'web');
              } else if (msg.type === 'tx_raw_hex' && typeof msg.hex === 'string') {
                if (msg.hex.length <= SerialMultiplexer.MAX_TX_BYTES * 3 + 64) {
                  const rawBytes = parseHexInput(msg.hex);
                  if (rawBytes) {
                    this.sendRawBytes(rawBytes, 'web');
                  }
                }
              } else if (msg.type === 'connect' && typeof msg.port === 'string') {
                const baud = typeof msg.baudRate === 'number' ? msg.baudRate : 115200;
                this.connectPort(msg.port, baud);
              } else if (msg.type === 'release_port') {
                this.releasePort();
              } else if (msg.type === 'list_ports') {
                this.listPorts().then((ports) => {
                  this.sendToClient(ws, { type: 'ports_list', ports });
                  this.broadcastStatus();
                });
              } else if (msg.type === 'disconnect') {
                this.disconnect();
              }
            } catch {
              // Ignore invalid client messages
            }
          });

          ws.on('close', () => {
            this.wsClients.delete(ws);
          });
        });

        this.httpServer.on('upgrade', (req, socket, head) => {
          socket.on('error', () => {
            try {
              socket.destroy();
            } catch {
              // Ignore teardown errors
            }
          });

          if (this.wsClients.size >= this.maxWsClients) {
            socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          let parsedUrl: URL;
          try {
            parsedUrl = new URL(req.url ?? '/', 'http://localhost');
          } catch {
            socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          if (parsedUrl.pathname !== '/ws' && parsedUrl.pathname !== '/') {
            socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          const hostOptions = this.getHostTrustOptions();
          if (!isHostAllowed(req.headers.host, hostOptions)) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          const rawForwardedHost = this.isLoopbackRemoteAddress(req.socket.remoteAddress)
            ? req.headers['x-forwarded-host']
            : undefined;
          const forwardedHost = Array.isArray(rawForwardedHost)
            ? rawForwardedHost.join(',')
            : rawForwardedHost;

          const allowLoopbackOrigins =
            process.env.NODE_ENV !== 'production' && !forwardedHost;

          if (
            !isOriginAllowed(
              req.headers.origin,
              [req.headers.host, forwardedHost],
              this.allowedOrigins,
              { ...hostOptions, allowLoopbackOrigins },
            )
          ) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          if (!isTokenValid(this.authToken, parsedUrl.searchParams.get('token'), req.headers.authorization)) {
            socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          this.wss?.handleUpgrade(req, socket, head, (ws) => {
            this.wss?.emit('connection', ws, req);
          });
        });

        this.httpServer.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });

        this.httpServer.listen(this.wsPort, this.wsHost, () => {
          const addr = this.httpServer?.address();
          if (addr && typeof addr === 'object') {
            this.wsPort = (addr as AddressInfo).port;
          }
          if (!this.rfBenchEnabled) {
            if (!settled) {
              settled = true;
              resolve();
            }
            return;
          }
          const bench = new RfBenchServer({
            host: this.rfBenchHost,
            tcpPort: this.rfBenchTcpPort,
            udpPort: this.rfBenchUdpPort,
          });
          bench
            .start()
            .then(() => {
              this.rfBenchServer = bench;
              this.rfBenchTcpPort = bench.tcpPort;
              this.rfBenchUdpPort = bench.udpPort;
              if (!settled) {
                settled = true;
                resolve();
              }
            })
            .catch(async (err) => {
              await this.stopServer();
              if (!settled) {
                settled = true;
                reject(err);
              }
            });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  }

  public stopServer(): Promise<void> {
    return new Promise((resolve) => {
      this.disconnect();
      for (const client of this.wsClients) {
        try {
          client.terminate();
        } catch {
          // Ignore close errors during shutdown
        }
      }
      this.wsClients.clear();

      const closeBench = () => {
        if (this.rfBenchServer) {
          const bench = this.rfBenchServer;
          this.rfBenchServer = null;
          bench.stop().finally(() => resolve());
        } else {
          resolve();
        }
      };

      const closeHttp = () => {
        if (this.httpServer) {
          const server = this.httpServer;
          this.httpServer = null;
          server.close(() => closeBench());
          server.closeAllConnections?.();
        } else {
          closeBench();
        }
      };

      if (this.wss) {
        const wss = this.wss;
        this.wss = null;
        wss.close(() => closeHttp());
      } else {
        closeHttp();
      }
    });
  }

  /**
   * Lists available physical COM ports (including stable Linux /dev/serial/by-id symlinks)
   * and virtual simulation channels.
   */
  public async listPorts(): Promise<SerialPortInfo[]> {
    const ports: SerialPortInfo[] = [
      { path: 'sim://dsp_harmonics', manufacturer: 'OpenSerial Simulation', isVirtual: true },
      { path: 'sim://pid_motor', manufacturer: 'OpenSerial Simulation', isVirtual: true },
      { path: 'sim://iot_env', manufacturer: 'OpenSerial Simulation', isVirtual: true },
      { path: 'sim://raymarcher_gpu', manufacturer: 'OpenSerial Simulation', isVirtual: true },
      { path: 'sim://wireless_rf', manufacturer: 'OpenSerial Simulation', isVirtual: true },
      { path: 'sim://virtual_shield', manufacturer: 'OpenSerial Simulation', isVirtual: true },
    ];

    try {
      // Dynamically load serialport if installed in environment
      // @ts-ignore
      const { SerialPort } = await import('serialport').catch(() => ({ SerialPort: null }));
      if (SerialPort && typeof SerialPort.list === 'function') {
        const physical = await SerialPort.list();
        for (const p of physical) {
          ports.push({
            path: p.path,
            manufacturer: p.manufacturer,
            serialNumber: p.serialNumber,
            vendorId: p.vendorId,
            productId: p.productId,
            pnpId: p.pnpId,
            isVirtual: false,
          });
        }
      }
    } catch {
      // serialport not available; virtual ports always available
    }

    const byIdMap = await readLinuxSerialById();
    const realTtyS = this.showAllPorts ? new Set<string>() : await probeLinuxTtySRealDriverSet(ports);
    const filteredPorts = filterPhysicalLinuxPorts(ports, byIdMap, {
      showAll: this.showAllPorts,
      hasRealDriver: (portPath) => realTtyS.has(portPath),
    });
    const mergedPorts = mergeLinuxByIdPorts(filteredPorts, byIdMap);

    this.cachedPorts = mergedPorts;
    return mergedPorts;
  }

  /**
   * Connects to a physical COM port or a virtual simulator channel.
   */
  public async connect(portName: string, baudRate = 115200): Promise<boolean> {
    return this.connectPort(portName, baudRate);
  }

  public async connectPort(portName: string, baudRate = 115200): Promise<boolean> {
    const normalizedPort = typeof portName === 'string' ? portName.trim() : '';
    if (!normalizedPort || !isValidBaudRate(baudRate)) {
      this.status = 'error';
      this.broadcastStatus();
      return false;
    }

    this.disconnect();
    const seq = this.connectSeq;
    this.demuxer.reset();

    if (normalizedPort.startsWith('sim://')) {
      const scenario = normalizedPort.slice('sim://'.length);
      if (!ALLOWED_SIM_SCENARIOS.has(scenario)) {
        this.status = 'error';
        this.broadcastStatus();
        return false;
      }
      this.activePort = normalizedPort;
      this.baudRate = baudRate;
      this.status = 'connecting';
      await this.listPorts();
      if (seq !== this.connectSeq) return false;
      this.isVirtual = true;
      this.simulator = new VirtualMcuSimulator({
        scenario: scenario as SimulationScenario,
        onTxData: (line, rawBytes) => this.handleIncomingData(line, rawBytes),
      });
      this.simulator.start();
      this.status = 'connected';
      this.broadcastStatus();
      return true;
    }

    // Physical Serial Port connection: strictly allowlist against enumerated ports
    const ports = await this.listPorts();
    if (seq !== this.connectSeq) return false;

    const matchedPort = ports.find(
      (p) => !p.isVirtual && (p.path === normalizedPort || p.byIdPath === normalizedPort),
    );
    if (!matchedPort) {
      console.warn('[OpenSerial Bridge] Rejected unenumerated serial port path:', normalizedPort);
      this.status = 'error';
      this.broadcastStatus();
      return false;
    }

    if (process.platform === 'linux') {
      try {
        const realDev = await realpath(normalizedPort);
        if (!isAllowedLinuxRealDevicePath(realDev)) {
          console.warn('[OpenSerial Bridge] Rejected disallowed Linux device target:', realDev);
          this.status = 'error';
          this.broadcastStatus();
          return false;
        }
      } catch {
        this.status = 'error';
        this.broadcastStatus();
        return false;
      }
    }

    if (seq !== this.connectSeq) return false;
    this.activePort = normalizedPort;
    this.baudRate = baudRate;
    this.status = 'connecting';
    this.broadcastStatus();

    try {
      // @ts-ignore
      const { SerialPort } = await import('serialport').catch(() => ({ SerialPort: null }));
      if (!SerialPort) {
        throw new Error('serialport package not installed for physical COM ports');
      }
      if (seq !== this.connectSeq) return false;

      this.isVirtual = false;
      this.physicalPort = new SerialPort({
        path: normalizedPort,
        baudRate,
        autoOpen: true,
      });

      this.physicalPort.on('open', () => {
        this.status = 'connected';
        this.broadcastStatus();
      });

      let lineBuffer = '';
      const textDecoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

      this.physicalPort.on('data', (chunk: Buffer) => {
        const rawBytes = new Uint8Array(chunk);
        const { pixels, cleanTextBytes } = this.demuxer.push(rawBytes);

        // If binary pixel packets were extracted and there are no text lines, broadcast raw chunk immediately
        if (pixels.length > 0 && cleanTextBytes.length === 0) {
          this.broadcast({
            type: 'rx_raw',
            rawHex: toHexString(rawBytes),
            timestamp: Date.now(),
          });
        }

        if (cleanTextBytes.length > 0) {
          lineBuffer += textDecoder.decode(cleanTextBytes, { stream: true });
          const { frames, remainder } = splitSerialFrames(lineBuffer);
          lineBuffer = remainder;

          for (const frameLine of frames) {
            this.handleIncomingData(frameLine, rawBytes);
          }

          if (lineBuffer.length > 0 && shouldFlushUnframedBuffer(lineBuffer)) {
            const flushed = lineBuffer;
            lineBuffer = '';
            this.handleIncomingData(flushed, rawBytes);
          }
        }
      });

      this.physicalPort.on('error', (err: Error) => {
        console.error('Physical Port Error:', err.message);
        this.status = 'error';
        this.broadcastStatus();
      });

      return true;
    } catch (err: any) {
      console.warn('Could not open physical serial port:', err?.message || err);
      this.status = 'error';
      this.broadcastStatus();
      return false;
    }
  }

  /**
   * Releases port lock temporarily (for flashing firmware with external tool)
   * without destroying multiplexer state.
   */
  public async releasePortForFlash(): Promise<boolean> {
    return this.releasePort();
  }

  public async releasePort(): Promise<boolean> {
    if (this.physicalPort) {
      await new Promise<void>((resolve) => {
        this.physicalPort.close(() => {
          this.physicalPort = null;
          resolve();
        });
      });
    }
    if (this.simulator) {
      this.simulator.stop();
    }
    this.status = 'released_for_flash';
    this.broadcastStatus();
    return true;
  }

  public disconnect(): void {
    this.connectSeq++;
    if (this.simulator) {
      this.simulator.stop();
      this.simulator = null;
    }
    if (this.physicalPort) {
      try {
        this.physicalPort.close();
      } catch {
        // Ignore close error
      }
      this.physicalPort = null;
    }
    this.status = 'disconnected';
    this.activePort = null;
    this.broadcastStatus();
  }

  /**
   * Sends command down to device/simulator and notifies all WebSocket clients.
   */
  public sendCommand(commandText: string, origin: 'web' | 'mcp' = 'web'): boolean {
    const now = Date.now();
    if (now - this.lastCommandTimestamp < this.minCommandIntervalMs) {
      // Throttle excessive command bursts
      return false;
    }

    const cleanCommand = commandText.trim();
    if (!cleanCommand || Buffer.byteLength(cleanCommand, 'utf8') > SerialMultiplexer.MAX_TX_BYTES) {
      return false;
    }
    this.lastCommandTimestamp = now;

    this.totalCommandsSent++;

    if (this.isVirtual && this.simulator) {
      this.simulator.receiveCommand(cleanCommand);
    } else if (this.physicalPort && this.status === 'connected') {
      this.physicalPort.write(`${cleanCommand}\n`);
    }

    const redactedCommand = redactSensitiveSerialText(cleanCommand);
    const echoText =
      redactedCommand.length > SerialMultiplexer.MAX_TX_ECHO_CHARS
        ? `${redactedCommand.slice(0, SerialMultiplexer.MAX_TX_ECHO_CHARS)}…`
        : redactedCommand;

    // Broadcast TX notification to all Web UI clients
    this.broadcast({
      type: 'tx_echo',
      origin,
      text: echoText,
      timestamp: now,
    });

    return true;
  }

  /**
   * Sends raw binary bytes (e.g. Modbus RTU, custom bootloader frames) without UTF-8 loss.
   */
  public sendRawBytes(bytes: Uint8Array, origin: 'web' | 'mcp' = 'web'): boolean {
    if (!bytes || bytes.length === 0 || bytes.length > SerialMultiplexer.MAX_TX_BYTES) {
      return false;
    }
    const now = Date.now();
    if (now - this.lastCommandTimestamp < this.minCommandIntervalMs) {
      return false;
    }
    this.lastCommandTimestamp = now;
    this.totalCommandsSent++;

    if (this.physicalPort && this.status === 'connected') {
      this.physicalPort.write(Buffer.from(bytes));
    }

    const previewBytes =
      bytes.length > 128 ? bytes.subarray(0, 128) : bytes;
    const hex = toHexString(previewBytes);
    const suffix = bytes.length > 128 ? ` … (+${bytes.length - 128}B)` : '';
    this.broadcast({
      type: 'tx_echo',
      origin,
      text: `[HEX] ${hex}${suffix}`,
      rawHex: hex,
      timestamp: now,
    });

    return true;
  }

  /**
   * Ingests line of telemetry from physical UART or simulator.
   */
  private handleIncomingData(data: string, rawBytes?: Uint8Array): void {
    this.totalFramesReceived++;

    if (rawBytes) {
      this.rawBytesBuffer.push(rawBytes);
      if (this.rawBytesBuffer.length > 50) {
        this.rawBytesBuffer = this.rawBytesBuffer.slice(-25);
      }
    }

    const safeLine =
      data.length > SerialMultiplexer.MAX_INCOMING_LINE_CHARS
        ? data.slice(0, SerialMultiplexer.MAX_INCOMING_LINE_CHARS)
        : data;

    const frame = parseSerialPayloadDetailed(safeLine);
    if (frame) {
      this.frameBuffer.push(frame);
      if (this.frameBuffer.length > this.maxBufferedFrames) {
        this.frameBuffer = this.frameBuffer.slice(-Math.floor(this.maxBufferedFrames / 2));
        this.droppedFrames += Math.floor(this.maxBufferedFrames / 2);
      }
      this.widgetsMap = extractWidgetsFromBatch(
        [frame],
        this.widgetsMap,
        128,
        SerialMultiplexer.MAX_BRIDGE_WIDGETS,
      );
    }

    // Broadcast raw and line stream to Web UI clients
    this.broadcast({
      type: 'rx_data',
      line: safeLine,
      rawHex: rawBytes ? toHexString(rawBytes) : undefined,
      frame,
      timestamp: Date.now(),
    });
  }

  /**
   * Computes comprehensive telemetry and DSP metrics according to rea-tool-design contract.
   */
  public getTelemetry(detail: 'summary' | 'complete' = 'summary'): TelemetrySummaryResponse {
    const channels: TelemetrySummaryResponse['channels'] = {};

    for (const [key, widget] of this.widgetsMap.entries()) {
      let metrics: SignalMetrics | undefined;
      if (widget.type === 'chart' && widget.history.length >= 8) {
        const dspResult = analyzeSignalAndSpectrum(widget.history, 'hann');
        metrics = dspResult.metrics;
      }

      channels[key] = {
        latestValue: widget.value,
        unit: widget.unit,
        metrics,
        sampleCount: widget.history.length,
      };
    }

    const recentFrames = detail === 'complete' ? this.frameBuffer.slice(-20) : this.frameBuffer.slice(-5);

    return {
      activePort: this.activePort,
      status: this.status,
      channels,
      recentFrames,
      coverage: {
        completeness: this.status === 'connected' ? 'complete' : 'partial',
        bufferedFrames: this.frameBuffer.length,
        droppedFrames: this.droppedFrames,
      },
      residual_unknowns:
        this.status !== 'connected'
          ? ['Device not currently connected; metrics reflect retained historical samples']
          : [],
      _meta: {
        provenance: {
          untrusted_content: true,
          source: 'uart_hardware_stream',
        },
      },
    };
  }

  public getRfBenchStatus(): RfBenchServerStatus {
    if (this.rfBenchServer) {
      return this.rfBenchServer.getStatus();
    }
    return {
      enabled: false,
      host: this.rfBenchHost,
      tcpPort: this.rfBenchTcpPort,
      udpPort: this.rfBenchUdpPort,
      lanHosts: [],
    };
  }

  public getStatus(): MultiplexerStatus {
    return {
      activePort: this.activePort,
      baudRate: this.baudRate,
      status: this.status,
      isVirtual: this.isVirtual,
      clientCount: this.wsClients.size,
      totalFramesReceived: this.totalFramesReceived,
      totalCommandsSent: this.totalCommandsSent,
      droppedFrames: this.droppedFrames,
      availablePorts: this.cachedPorts,
      rfBench: this.getRfBenchStatus(),
    };
  }

  private broadcastStatus(): void {
    this.broadcast({
      type: 'status',
      data: this.getStatus(),
    });
  }

  private broadcast(obj: Record<string, unknown>): void {
    const payload = JSON.stringify(obj);
    for (const client of this.wsClients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > SerialMultiplexer.MAX_CLIENT_BUFFERED_BYTES) {
        this.wsClients.delete(client);
        try {
          client.terminate();
        } catch {
          // Ignore slow-client termination errors
        }
        continue;
      }
      client.send(payload);
    }
  }

  private sendToClient(ws: WebSocket, obj: Record<string, unknown>): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > SerialMultiplexer.MAX_CLIENT_BUFFERED_BYTES) {
      this.wsClients.delete(ws);
      try {
        ws.terminate();
      } catch {
        // Ignore slow-client termination errors
      }
      return;
    }
    ws.send(JSON.stringify(obj));
  }
}
