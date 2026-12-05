import net, { type AddressInfo, type Server as TcpServer, type Socket } from 'node:net';
import dgram, { type Socket as UdpSocket } from 'node:dgram';
import os from 'node:os';

/**
 * Opt-in LAN Wi-Fi iperf-mini benchmark server (v3.5.0).
 *
 * Security invariants:
 * - Strictly opt-in (disabled by default in CLI & SerialMultiplexer).
 * - Default bind host is `127.0.0.1` (`--rf-bench-host` required for LAN).
 * - Client IP allowlist permits ONLY loopback, RFC 1918 private IPv4, IPv6 link-local (fe80::/10),
 *   and IPv6 ULA (fc00::/7). Tailscale CGNAT (100.64.0.0/10) and public IPs are rejected.
 * - UDP echo enforces 4-byte "OSB2" magic, length [12..1472], global 4000 pps cap,
 *   and exact 1:1 echo (zero amplification; malformed datagrams dropped with 0 bytes sent).
 * - TCP enforces maxClients=2, headerTimeout=2000ms, idleTimeout=5000ms, maxDuration=30s,
 *   and hard 64 MB per-session byte cap with O(1) memory footprint.
 */

export const RF_BENCH_DEFAULT_HOST = '127.0.0.1';
export const RF_BENCH_DEFAULT_TCP_PORT = 8766;
export const RF_BENCH_DEFAULT_UDP_PORT = 8767;
export const RF_BENCH_DEFAULT_MAX_TCP_CLIENTS = 2;
export const RF_BENCH_DEFAULT_MAX_SESSION_BYTES = 64 * 1024 * 1024; // 64 MB
export const RF_BENCH_DEFAULT_HEADER_TIMEOUT_MS = 2000;
export const RF_BENCH_DEFAULT_IDLE_TIMEOUT_MS = 5000;
export const RF_BENCH_MIN_DURATION_MS = 1000;
export const RF_BENCH_MAX_DURATION_MS = 30_000;
export const RF_BENCH_MIN_TCP_CHUNK = 256;
export const RF_BENCH_MAX_TCP_CHUNK = 16_384;
export const RF_BENCH_MIN_UDP_BYTES = 12;
export const RF_BENCH_MAX_UDP_BYTES = 1472;
export const RF_BENCH_DEFAULT_MAX_UDP_PPS = 4000;

export interface RfBenchServerOptions {
  host?: string;
  tcpPort?: number;
  udpPort?: number;
  maxTcpClients?: number;
  maxSessionBytes?: number;
  headerTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxUdpPps?: number;
}

export interface RfBenchServerStatus {
  enabled: boolean;
  host: string;
  tcpPort: number;
  udpPort: number;
  lanHosts: string[];
}

function parseIpv4Octets(addr: string): [number, number, number, number] | null {
  const parts = addr.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isRfc1918Ipv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Permits ONLY loopback (127/8, ::1), RFC 1918 private IPv4 (10/8, 172.16/12, 192.168/16),
 * IPv6 link-local (fe80::/10), and IPv6 ULA (fc00::/7).
 * Intentionally excludes Tailscale CGNAT (100.64.0.0/10), IPv4 link-local (169.254/16), and public IPs.
 */
export function isAllowedRfBenchClientIp(rawAddr: string | undefined): boolean {
  if (!rawAddr || typeof rawAddr !== 'string') return false;
  let addr = rawAddr.trim().toLowerCase();
  if (!addr) return false;

  // Strip IPv6 zone identifier (e.g., fe80::1%eth0)
  const pctIdx = addr.indexOf('%');
  if (pctIdx >= 0) {
    addr = addr.slice(0, pctIdx);
  }

  // Unwrap IPv4-mapped IPv6 addresses (::ffff:a.b.c.d)
  if (addr.startsWith('::ffff:')) {
    addr = addr.slice(7);
  }

  if (net.isIPv4(addr)) {
    const octets = parseIpv4Octets(addr);
    if (!octets) return false;
    if (octets[0] === 127) return true; // Loopback 127.0.0.0/8
    return isRfc1918Ipv4(octets);
  }

  if (net.isIPv6(addr)) {
    if (addr === '::1' || addr === '0:0:0:0:0:0:0:1') return true;
    const groups = addr.split(':');
    const firstGroupHex = groups[0] ?? '';
    if (!firstGroupHex) return false;
    const firstGroup = Number.parseInt(firstGroupHex, 16);
    if (!Number.isFinite(firstGroup)) return false;
    // Link-local fe80::/10 (0xfe80 .. 0xfebf)
    if (firstGroup >= 0xfe80 && firstGroup <= 0xfebf) return true;
    // Unique Local Address fc00::/7 (0xfc00 .. 0xfdff), excluding Tailscale IPv6 ULA fd7a:115c:a1e0::/48
    if (firstGroup >= 0xfc00 && firstGroup <= 0xfdff) {
      if (groups.length >= 3 && groups[1] && groups[2]) {
        const g1 = Number.parseInt(groups[1], 16);
        const g2 = Number.parseInt(groups[2], 16);
        if (firstGroup === 0xfd7a && g1 === 0x115c && g2 === 0xa1e0) {
          return false;
        }
      }
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Enumerates local RFC 1918 IPv4 addresses for UI target prefill.
 * Excludes loopback, link-local (169.254.x.x), and Tailscale CGNAT (100.64.0.0/10).
 */
export function detectPrivateLanIpv4s(): string[] {
  const ifaces = os.networkInterfaces();
  const seen = new Set<string>();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== 'IPv4') continue;
      const octets = parseIpv4Octets(entry.address);
      if (octets && isRfc1918Ipv4(octets)) {
        seen.add(entry.address);
      }
    }
  }
  const rank = (ip: string): number => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    return 2;
  };
  return Array.from(seen).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

function buildOsb2Ack(rxBytes: number, elapsedMs: number): Buffer {
  const ack = Buffer.alloc(16);
  ack.write('OSB2OK', 0, 'ascii');
  ack.writeUInt16LE(0, 6);
  ack.writeUInt32LE(Math.max(0, Math.min(0xffffffff, Math.floor(rxBytes))) >>> 0, 8);
  ack.writeUInt32LE(Math.max(0, Math.min(0xffffffff, Math.floor(elapsedMs))) >>> 0, 12);
  return ack;
}

export class RfBenchServer {
  public readonly host: string;
  public tcpPort: number;
  public udpPort: number;
  private readonly maxTcpClients: number;
  private readonly maxSessionBytes: number;
  private readonly headerTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly maxUdpPps: number;

  private tcpServer: TcpServer | null = null;
  private udpServer: UdpSocket | null = null;
  private activeTcpSockets = new Set<Socket>();
  private running = false;

  // Global 1-second UDP rate limiter bucket
  private udpWindowSec = 0;
  private udpWindowCount = 0;

  constructor(options: RfBenchServerOptions = {}) {
    this.host = options.host?.trim() || RF_BENCH_DEFAULT_HOST;
    this.tcpPort = options.tcpPort ?? RF_BENCH_DEFAULT_TCP_PORT;
    this.udpPort = options.udpPort ?? RF_BENCH_DEFAULT_UDP_PORT;
    this.maxTcpClients = clampInt(options.maxTcpClients ?? RF_BENCH_DEFAULT_MAX_TCP_CLIENTS, 1, 8);
    this.maxSessionBytes = clampInt(
      options.maxSessionBytes ?? RF_BENCH_DEFAULT_MAX_SESSION_BYTES,
      1024,
      RF_BENCH_DEFAULT_MAX_SESSION_BYTES,
    );
    this.headerTimeoutMs = clampInt(
      options.headerTimeoutMs ?? RF_BENCH_DEFAULT_HEADER_TIMEOUT_MS,
      250,
      10_000,
    );
    this.idleTimeoutMs = clampInt(
      options.idleTimeoutMs ?? RF_BENCH_DEFAULT_IDLE_TIMEOUT_MS,
      500,
      30_000,
    );
    this.maxUdpPps = clampInt(options.maxUdpPps ?? RF_BENCH_DEFAULT_MAX_UDP_PPS, 10, 10_000);
  }

  public get isRunning(): boolean {
    return this.running;
  }

  public getStatus(): RfBenchServerStatus {
    return {
      enabled: this.running,
      host: this.host,
      tcpPort: this.tcpPort,
      udpPort: this.udpPort,
      lanHosts: this.running ? detectPrivateLanIpv4s() : [],
    };
  }

  public async start(): Promise<void> {
    if (this.running) return;
    await this.startTcp();
    try {
      await this.startUdp();
    } catch (err) {
      await this.stop();
      throw err;
    }
    this.running = true;
  }

  private startTcp(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const server = net.createServer({ allowHalfOpen: true }, (socket) => {
        this.handleTcpConnection(socket);
      });
      this.tcpServer = server;

      server.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      server.listen(this.tcpPort, this.host, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.tcpPort = (addr as AddressInfo).port;
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      });
    });
  }

  private startUdp(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const udpType = this.host.includes(':') ? 'udp6' : 'udp4';
      const sock = dgram.createSocket(udpType);
      this.udpServer = sock;

      sock.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      sock.on('message', (msg, rinfo) => {
        if (!isAllowedRfBenchClientIp(rinfo.address)) return;
        if (msg.length < RF_BENCH_MIN_UDP_BYTES || msg.length > RF_BENCH_MAX_UDP_BYTES) return;
        // Require 4-byte ASCII magic "OSB2" to prevent amplification / arbitrary echo abuse
        if (msg[0] !== 0x4f || msg[1] !== 0x53 || msg[2] !== 0x42 || msg[3] !== 0x32) return;

        const nowSec = Math.floor(Date.now() / 1000);
        if (nowSec !== this.udpWindowSec) {
          this.udpWindowSec = nowSec;
          this.udpWindowCount = 0;
        }
        if (this.udpWindowCount >= this.maxUdpPps) return;
        this.udpWindowCount += 1;

        // Exact 1:1 echo (zero amplification)
        sock.send(msg, rinfo.port, rinfo.address, () => {
          // Swallow transient socket/ICMP errors so daemon never crashes
        });
      });

      sock.bind(this.udpPort, this.host, () => {
        const addr = sock.address();
        if (addr && typeof addr === 'object') {
          this.udpPort = addr.port;
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      });
    });
  }

  private handleTcpConnection(socket: Socket): void {
    const rejectSocket = () => {
      try {
        if (typeof socket.resetAndDestroy === 'function') {
          socket.resetAndDestroy();
        } else {
          socket.destroy();
        }
      } catch {
        socket.destroy();
      }
    };

    if (!isAllowedRfBenchClientIp(socket.remoteAddress)) {
      rejectSocket();
      return;
    }
    if (this.activeTcpSockets.size >= this.maxTcpClients) {
      rejectSocket();
      return;
    }

    this.activeTcpSockets.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(this.idleTimeoutMs);

    let mode: 'HEADER' | 'TX' | 'RX' | 'DONE' = 'HEADER';
    let headerAcc: Buffer = Buffer.alloc(0);
    let rxBytes = 0;
    let startedAtMs = Date.now();
    let durationTimer: NodeJS.Timeout | null = null;
    let rxStopFlag = false;

    const headerTimer = setTimeout(() => {
      if (mode === 'HEADER') {
        mode = 'DONE';
        socket.destroy();
      }
    }, this.headerTimeoutMs);

    const cleanup = () => {
      clearTimeout(headerTimer);
      if (durationTimer) {
        clearTimeout(durationTimer);
        durationTimer = null;
      }
      rxStopFlag = true;
      this.activeTcpSockets.delete(socket);
    };

    const finalizeTx = () => {
      if (mode !== 'TX') return;
      mode = 'DONE';
      if (durationTimer) {
        clearTimeout(durationTimer);
        durationTimer = null;
      }
      const elapsedMs = Math.max(1, Date.now() - startedAtMs);
      const ack = buildOsb2Ack(Math.min(rxBytes, this.maxSessionBytes), elapsedMs);
      try {
        if (!socket.destroyed && socket.writable) {
          socket.setTimeout(1000);
          socket.end(ack);
        } else {
          socket.destroy();
        }
      } catch {
        socket.destroy();
      }
    };

    const startRxGenerator = (durationMs: number, chunkBytes: number) => {
      const deadlineMs = Date.now() + durationMs;
      const chunkBuf = Buffer.alloc(chunkBytes, 0xa5);
      let sentBytes = 0;

      const pump = () => {
        if (rxStopFlag || mode !== 'RX' || socket.destroyed || !socket.writable) return;
        while (Date.now() < deadlineMs && sentBytes < this.maxSessionBytes) {
          const remaining = this.maxSessionBytes - sentBytes;
          const slice = remaining >= chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, remaining);
          sentBytes += slice.length;
          const ok = socket.write(slice);
          if (!ok) {
            socket.once('drain', pump);
            return;
          }
        }
        mode = 'DONE';
        if (durationTimer) {
          clearTimeout(durationTimer);
          durationTimer = null;
        }
        try {
          if (!socket.destroyed && socket.writable) {
            socket.setTimeout(1000);
            socket.end();
          }
        } catch {
          socket.destroy();
        }
      };

      durationTimer = setTimeout(() => {
        rxStopFlag = true;
        if (mode === 'RX') {
          mode = 'DONE';
          try {
            if (!socket.destroyed && socket.writable) socket.end();
          } catch {
            socket.destroy();
          }
        }
      }, durationMs + 50);

      pump();
    };

    socket.on('timeout', () => {
      mode = 'DONE';
      rxStopFlag = true;
      socket.destroy();
    });

    socket.on('error', () => {
      mode = 'DONE';
      rxStopFlag = true;
      socket.destroy();
    });

    socket.on('end', () => {
      if (mode === 'TX') {
        finalizeTx();
      } else if (mode === 'HEADER') {
        mode = 'DONE';
        socket.destroy();
      }
    });

    socket.on('close', cleanup);

    socket.on('data', (chunk: Buffer) => {
      if (mode === 'DONE') return;

      if (mode === 'HEADER') {
        headerAcc = headerAcc.length === 0 ? chunk : Buffer.concat([headerAcc, chunk]);
        if (headerAcc.length < 16) return;

        clearTimeout(headerTimer);
        const magic = headerAcc.subarray(0, 4).toString('ascii');
        const dir = headerAcc.subarray(4, 6).toString('ascii');
        if (magic !== 'OSB2' || (dir !== 'TX' && dir !== 'RX')) {
          mode = 'DONE';
          socket.destroy();
          return;
        }

        const durationMs = clampInt(
          headerAcc.readUInt32LE(8),
          RF_BENCH_MIN_DURATION_MS,
          RF_BENCH_MAX_DURATION_MS,
        );
        const chunkBytes = clampInt(
          headerAcc.readUInt32LE(12),
          RF_BENCH_MIN_TCP_CHUNK,
          RF_BENCH_MAX_TCP_CHUNK,
        );
        const trailingLen = headerAcc.length - 16;
        headerAcc = Buffer.alloc(0);
        startedAtMs = Date.now();

        if (dir === 'TX') {
          mode = 'TX';
          rxBytes = trailingLen;
          if (rxBytes >= this.maxSessionBytes) {
            finalizeTx();
            return;
          }
          durationTimer = setTimeout(() => finalizeTx(), durationMs + 500);
        } else {
          mode = 'RX';
          startRxGenerator(durationMs, chunkBytes);
        }
        return;
      }

      if (mode === 'TX') {
        rxBytes += chunk.length;
        if (rxBytes >= this.maxSessionBytes) {
          finalizeTx();
        }
      }
    });
  }

  public async stop(): Promise<void> {
    this.running = false;
    for (const sock of this.activeTcpSockets) {
      try {
        sock.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
    this.activeTcpSockets.clear();

    const closeTcp = new Promise<void>((resolve) => {
      if (!this.tcpServer) {
        resolve();
        return;
      }
      const s = this.tcpServer;
      this.tcpServer = null;
      s.close(() => resolve());
    });

    const closeUdp = new Promise<void>((resolve) => {
      if (!this.udpServer) {
        resolve();
        return;
      }
      const u = this.udpServer;
      this.udpServer = null;
      try {
        u.close(() => resolve());
      } catch {
        resolve();
      }
    });

    await Promise.all([closeTcp, closeUdp]);
  }
}
