import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';

/**
 * HTTP helpers for the unified single-port Bridge (static dist/ + /api + WS upgrade guards).
 * Everything here is either pure or touches only the filesystem, so it is unit-testable
 * without opening sockets.
 */

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/** Files that must always be revalidated so PWA clients pick up new deployments. */
const NO_CACHE_FILES = new Set(['index.html', 'sw.js', 'registerSW.js', 'manifest.webmanifest']);

export type StaticPathResult =
  | { kind: 'ok'; filePath: string; relPath: string }
  | { kind: 'forbidden' }
  | { kind: 'bad_request' };

/**
 * Maps a URL pathname onto a file inside rootDir, rejecting anything that escapes the root
 * (`..%2f`, encoded backslashes, NUL bytes).
 */
export function resolveStaticPath(rootDir: string, urlPathname: string): StaticPathResult {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return { kind: 'bad_request' };
  }
  if (decoded.includes('\0')) return { kind: 'forbidden' };

  const root = path.resolve(rootDir);
  const slashNormalized = decoded.replace(/\\/g, '/');
  const normalized = slashNormalized.startsWith('/') ? slashNormalized : `/${slashNormalized}`;
  const target = path.resolve(root, `.${normalized}`);

  if (target !== root && !target.startsWith(root + path.sep)) {
    return { kind: 'forbidden' };
  }

  const relPath = path.relative(root, target).split(path.sep).join('/');
  return { kind: 'ok', filePath: target, relPath };
}

export function cacheControlFor(relPath: string): string {
  const base = relPath.split('/').pop() ?? '';
  if (NO_CACHE_FILES.has(base) || base.endsWith('.html')) return 'no-cache';
  if (relPath.startsWith('assets/')) return 'public, max-age=31536000, immutable';
  return 'public, max-age=3600';
}

export function contentTypeFor(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const TAILNET_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\.ts\.net$/;
const PRIVATE_IPV4_RE = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;

export const ALLOWED_SIM_SCENARIOS = new Set([
  'dsp_harmonics',
  'pid_motor',
  'iot_env',
  'raymarcher_gpu',
  'wireless_rf',
  'virtual_shield',
]);

const LINUX_SERIAL_DEV_RE = /^\/dev\/(?:tty(?:USB|ACM|AMA|THS)\d+|ttyS\d+)$/;

export const BRIDGE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'serial=(self), bluetooth=(self), camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws://127.0.0.1:* ws://localhost:* wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
};

export interface HostTrustOptions {
  trustedHosts?: readonly string[];
  allowPrivateIpHosts?: boolean;
}

export interface OriginCheckOptions extends HostTrustOptions {
  allowLoopbackOrigins?: boolean;
}

export function extractHostnameFromHostHeader(rawHost: string): string | null {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/\\@#?]/.test(trimmed)) return null;
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']');
    if (endIdx < 0) return null;
    const rest = trimmed.slice(endIdx + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return trimmed.slice(0, endIdx + 1);
  }
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx > -1) {
    const portPart = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    return trimmed.slice(0, colonIdx);
  }
  return trimmed;
}

export function isTrustedHostCandidate(
  rawHost: string | undefined,
  options: HostTrustOptions = {},
): boolean {
  if (!rawHost) return false;
  const hostname = extractHostnameFromHostHeader(rawHost);
  if (!hostname) return false;

  if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
  if (TAILNET_HOST_RE.test(hostname)) return true;

  if (options.trustedHosts) {
    for (const h of options.trustedHosts) {
      const normalized = extractHostnameFromHostHeader(h);
      if (normalized && normalized === hostname) return true;
    }
  }

  if (options.allowPrivateIpHosts && PRIVATE_IPV4_RE.test(hostname)) {
    return true;
  }

  return false;
}

export function isHostAllowed(
  hostHeader: string | undefined,
  options: HostTrustOptions = {},
): boolean {
  if (!hostHeader) return true;
  return isTrustedHostCandidate(hostHeader, options);
}

export function isValidBaudRate(baudRate: unknown): baudRate is number {
  return (
    typeof baudRate === 'number' &&
    Number.isInteger(baudRate) &&
    baudRate >= 300 &&
    baudRate <= 4_000_000
  );
}

export function isAllowedLinuxRealDevicePath(resolvedPath: string): boolean {
  return LINUX_SERIAL_DEV_RE.test(resolvedPath);
}

/**
 * Cross-Site WebSocket Hijacking guard. Browsers always send `Origin` on WS upgrades,
 * so a page on an arbitrary website cannot drive the serial port unless it is:
 *  - explicitly allow-listed via --allow-origin,
 *  - same-origin with a trusted Host / X-Forwarded-Host (blocking DNS rebinding), or
 *  - a loopback dev origin (Vite on localhost) when `allowLoopbackOrigins` is enabled.
 * Requests without an Origin header come from non-browser clients (Node, CLI) and are allowed.
 */
export function isOriginAllowed(
  originHeader: string | undefined,
  hostHeaders: Array<string | undefined>,
  allowedOrigins: readonly string[] = [],
  options: OriginCheckOptions = {},
): boolean {
  if (originHeader === undefined || originHeader === '') return true;

  let origin: URL;
  try {
    origin = new URL(originHeader);
  } catch {
    return false;
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return false;

  const normalizedAllow = allowedOrigins.map((o) => o.trim().replace(/\/+$/, '').toLowerCase());
  if (normalizedAllow.includes(origin.origin.toLowerCase())) return true;

  const originHost = origin.host.toLowerCase();
  const originHostname = origin.hostname.toLowerCase();
  const defaultPort = origin.protocol === 'https:' ? ':443' : ':80';
  const originHostWithDefaultPort = origin.port ? originHost : `${originHost}${defaultPort}`;
  for (const host of hostHeaders) {
    if (!host) continue;
    for (const candidate of host.split(',')) {
      const normalized = candidate.trim().toLowerCase();
      if (!normalized) continue;
      if (normalized !== originHost && normalized !== originHostWithDefaultPort) continue;
      if (!isTrustedHostCandidate(normalized, options)) continue;
      // Tailscale Serve terminates HTTPS; reject plaintext http://*.ts.net spoofing
      if (TAILNET_HOST_RE.test(originHostname) && origin.protocol !== 'https:') continue;
      return true;
    }
  }

  const allowLoopback = options.allowLoopbackOrigins ?? true;
  if (!allowLoopback) return false;
  return LOOPBACK_HOSTNAMES.has(originHostname);
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time token check against `?token=` or `Authorization: Bearer <token>`. */
export function isTokenValid(
  expectedToken: string | null | undefined,
  queryToken: string | null,
  authorizationHeader: string | undefined,
): boolean {
  if (!expectedToken) return true;
  let candidate = queryToken ?? '';
  if (!candidate && authorizationHeader?.toLowerCase().startsWith('bearer ')) {
    candidate = authorizationHeader.slice(7).trim();
  }
  if (!candidate) return false;
  return timingSafeEqual(digest(candidate), digest(expectedToken));
}

/** Pure helper: map resolved device node (/dev/ttyUSB0) -> stable by-id symlink path. */
export function buildSerialByIdMap(
  entries: ReadonlyArray<{ linkPath: string; targetPath: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const { linkPath, targetPath } of entries) {
    if (!map.has(targetPath)) map.set(targetPath, linkPath);
  }
  return map;
}

export interface LinuxSerialPortEntry {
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

const LINUX_LEGACY_TTYS_RE = /^\/dev\/ttyS\d+$/;

export interface FilterLinuxPortsOptions {
  showAll?: boolean;
  hasRealDriver?: (portPath: string) => boolean;
}

/**
 * Pure helper: hides unpopulated Linux 8250/ISA `/dev/ttyS*` placeholder nodes
 * while preserving virtual simulators (`sim://*`), USB/ACM/AMA/THS UARTs,
 * `/dev/serial/by-id/*` symlinks, ports carrying USB/PNP metadata, and real
 * SoC/PCI UARTs detected by `hasRealDriver`.
 */
export function filterPhysicalLinuxPorts(
  ports: readonly LinuxSerialPortEntry[],
  byIdMap: ReadonlyMap<string, string> = new Map(),
  options: FilterLinuxPortsOptions = {},
): LinuxSerialPortEntry[] {
  if (options.showAll) return [...ports];

  return ports.filter((port) => {
    if (port.isVirtual || port.path.startsWith('sim://')) return true;
    if (!LINUX_LEGACY_TTYS_RE.test(port.path)) return true;
    if (port.vendorId || port.productId || port.pnpId || port.byIdPath || byIdMap.has(port.path)) {
      return true;
    }
    return options.hasRealDriver?.(port.path) === true;
  });
}

/**
 * Inspects Linux sysfs for `/dev/ttyS*` nodes to distinguish real SBC/SoC/PCI
 * UARTs (e.g. Raspberry Pi mini-UART `fe215040.serial` with DeviceTree OF_COMPATIBLE)
 * from inactive x86 `serial8250` placeholder slots.
 */
export async function probeLinuxTtySRealDriverSet(
  ports: readonly LinuxSerialPortEntry[],
  sysfsRoot = '/sys/class/tty',
): Promise<Set<string>> {
  const kept = new Set<string>();
  if (process.platform !== 'linux') return kept;

  for (const port of ports) {
    if (!LINUX_LEGACY_TTYS_RE.test(port.path)) continue;
    const name = path.posix.basename(port.path);
    const ttyDir = path.posix.join(sysfsRoot, name);
    try {
      const uartType = (await readFile(path.posix.join(ttyDir, 'type'), 'utf8')).trim();
      if (!uartType || uartType === '0') continue; // PORT_UNKNOWN placeholder slot

      const deviceTarget = await readlink(path.posix.join(ttyDir, 'device'));
      if (deviceTarget.includes('serial8250')) continue;

      const lowerDev = deviceTarget.toLowerCase();
      if (
        lowerDev.includes('.serial') ||
        lowerDev.includes('.uart') ||
        lowerDev.includes('usb') ||
        lowerDev.includes('pci')
      ) {
        kept.add(port.path);
        continue;
      }

      const uevent = await readFile(path.posix.join(ttyDir, 'device', 'uevent'), 'utf8').catch(() => '');
      if (uevent.includes('OF_COMPATIBLE=')) {
        kept.add(port.path);
      }
    } catch {
      // Missing sysfs attributes -> treat as placeholder
    }
  }

  return kept;
}

/**
 * Pure helper: upgrades Linux /dev/ttyUSB* / /dev/ttyACM* entries to stable
 * /dev/serial/by-id/* symlinks while keeping a compact human-readable label.
 */
export function mergeLinuxByIdPorts(
  ports: readonly LinuxSerialPortEntry[],
  byIdMap: ReadonlyMap<string, string>,
): LinuxSerialPortEntry[] {
  if (byIdMap.size === 0) return [...ports];

  const matchedTargets = new Set<string>();
  const result: LinuxSerialPortEntry[] = ports.map((port) => {
    if (port.isVirtual) return port;
    const byId = byIdMap.get(port.path);
    if (!byId) return port;
    matchedTargets.add(port.path);
    const shortDev = path.posix.basename(port.path);
    const shortById = path.posix.basename(byId);
    return {
      ...port,
      path: byId,
      byIdPath: byId,
      label: `${shortDev} · ${shortById}`,
    };
  });

  for (const [targetPath, linkPath] of byIdMap.entries()) {
    if (matchedTargets.has(targetPath)) continue;
    const shortDev = path.posix.basename(targetPath);
    const shortById = path.posix.basename(linkPath);
    result.push({
      path: linkPath,
      byIdPath: linkPath,
      label: `${shortDev} · ${shortById}`,
      isVirtual: false,
    });
  }

  return result;
}

/** Reads /dev/serial/by-id on Linux. Returns an empty map elsewhere or when no device is plugged in. */
export async function readLinuxSerialById(dir = '/dev/serial/by-id'): Promise<Map<string, string>> {
  if (process.platform !== 'linux') return new Map();
  try {
    const names = await readdir(dir);
    const entries: Array<{ linkPath: string; targetPath: string }> = [];
    for (const name of names) {
      const linkPath = path.posix.join(dir, name);
      try {
        entries.push({ linkPath, targetPath: await realpath(linkPath) });
      } catch {
        // Dangling symlink (device unplugged mid-scan)
      }
    }
    return buildSerialByIdMap(entries);
  } catch {
    return new Map();
  }
}

function sendPlain(res: ServerResponse, statusCode: number, body: string): void {
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(body);
}

export function sendJson(res: ServerResponse, statusCode: number, payload: unknown, headOnly = false): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(headOnly ? undefined : body);
}

async function statFileContained(rootDir: string, filePath: string): Promise<{ size: number; realFile: string } | 'forbidden' | null> {
  try {
    const [realRoot, realFile] = await Promise.all([realpath(rootDir), realpath(filePath)]);
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
      return 'forbidden';
    }
    const s = await stat(realFile);
    return s.isFile() ? { size: s.size, realFile } : null;
  } catch {
    return null;
  }
}

/**
 * Serves a built SPA (dist/) with path-traversal and symlink containment protection,
 * correct MIME types, PWA-safe cache headers, browser security headers, and SPA fallback.
 */
export async function serveStatic(req: IncomingMessage, res: ServerResponse, rootDir: string, pathname: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendPlain(res, 405, 'Method Not Allowed');
    return;
  }

  const resolved = resolveStaticPath(rootDir, pathname === '/' ? '/index.html' : pathname);
  if (resolved.kind === 'bad_request') return sendPlain(res, 400, 'Bad Request');
  if (resolved.kind === 'forbidden') return sendPlain(res, 403, 'Forbidden');

  let filePath = resolved.filePath;
  let relPath = resolved.relPath;
  let info = await statFileContained(rootDir, filePath);
  if (info === 'forbidden') return sendPlain(res, 403, 'Forbidden');

  if (!info && path.extname(filePath) === '') {
    // SPA fallback: client-side route such as /workspace/foo
    filePath = path.join(path.resolve(rootDir), 'index.html');
    relPath = 'index.html';
    info = await statFileContained(rootDir, filePath);
    if (info === 'forbidden') return sendPlain(res, 403, 'Forbidden');
  }

  if (!info) return sendPlain(res, 404, 'Not Found');

  res.writeHead(200, {
    'Content-Type': contentTypeFor(info.realFile),
    'Content-Length': info.size,
    'Cache-Control': cacheControlFor(relPath),
    ...BRIDGE_SECURITY_HEADERS,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = createReadStream(info.realFile);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
