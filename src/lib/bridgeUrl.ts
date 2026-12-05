export interface LocationLike {
  protocol: string;
  host: string;
  hostname: string;
}

export interface BrowserContextWarning {
  id: 'insecure_context' | 'no_web_serial';
  title: string;
  message: string;
}

export const DEFAULT_LOCAL_BRIDGE_WS_URL = 'ws://127.0.0.1:8765';

const STATIC_PUBLIC_HOST_SUFFIXES = [
  '.pages.dev',
  '.workers.dev',
  '.github.io',
  '.vercel.app',
  '.netlify.app',
];

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Resolves the default WebSocket Bridge URL from the current page origin:
 * - Public static hosts (Cloudflare Pages, GitHub Pages, etc.) -> local bridge on 127.0.0.1:8765.
 * - Everything else (self-hosted Bridge, Tailscale Serve HTTPS, LAN IP, Vite dev/preview proxy)
 *   -> same-origin `${ws|wss}://${host}/ws`.
 */
export function resolveDefaultBridgeWsUrl(loc?: LocationLike | null): string {
  if (!loc || !loc.host || (loc.protocol !== 'http:' && loc.protocol !== 'https:')) {
    return DEFAULT_LOCAL_BRIDGE_WS_URL;
  }

  const hostname = (loc.hostname || '').toLowerCase();
  if (STATIC_PUBLIC_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return DEFAULT_LOCAL_BRIDGE_WS_URL;
  }

  const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${loc.host}/ws`;
}

/**
 * Strictly validates that a Bridge endpoint uses ws:// or wss:// with a non-empty hostname.
 */
export function isValidBridgeWsUrl(wsUrl: string): boolean {
  try {
    const parsed = new URL(wsUrl);
    return (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Returns the user's explicit override if provided, otherwise the auto-resolved default.
 */
export function resolveEffectiveBridgeWsUrl(
  customUrl?: string | null,
  loc?: LocationLike | null,
): string {
  const trimmed = (customUrl ?? '').trim();
  if (trimmed) return trimmed;
  return resolveDefaultBridgeWsUrl(loc);
}

/**
 * Appends `?token=<secret>` to a valid ws:// or wss:// URL when a non-empty auth token is configured.
 */
export function appendBridgeToken(wsUrl: string, token?: string | null): string {
  const trimmed = (token ?? '').trim();
  if (!trimmed) return wsUrl;
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return wsUrl;
    }
    parsed.searchParams.set('token', trimmed);
    return parsed.toString();
  } catch {
    return wsUrl;
  }
}

/**
 * Strips any `token` query parameter before rendering a Bridge URL in UI labels or error messages.
 */
export function redactBridgeUrl(wsUrl: string): string {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.searchParams.has('token')) {
      parsed.searchParams.delete('token');
      return parsed.toString();
    }
    return wsUrl;
  } catch {
    return wsUrl.replace(/([?&])token=[^&]*/gi, '$1token=***');
  }
}

/**
 * Builds an actionable error message distinguishing Mixed Content (HTTPS -> remote ws://),
 * loopback Local Network Access prompts, auth/Origin rejection, and unreachable bridge daemon.
 */
export function describeBridgeConnectionError(
  wsUrl: string,
  pageProtocol?: string,
  hasAuthToken = false,
): string {
  const safeUrl = redactBridgeUrl(wsUrl);
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return `Invalid Bridge WebSocket URL "${safeUrl}". Must start with ws:// or wss://.`;
    }
    const isLoopback = LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());

    if (pageProtocol === 'https:' && parsed.protocol === 'ws:' && !isLoopback) {
      return `Blocked Mixed Content: cannot open insecure "${safeUrl}" from an HTTPS page. Use wss:// (e.g. Tailscale Serve HTTPS) in Settings -> Bridge Endpoint.`;
    }

    if (pageProtocol === 'https:' && parsed.protocol === 'ws:' && isLoopback) {
      return `Cannot connect to local Bridge at ${safeUrl}. Make sure "npm run bridge" is running (pass --allow-origin for static sites) and allow browser Local Network Access if prompted.`;
    }
  } catch {
    return `Invalid Bridge WebSocket URL "${safeUrl}". Check Settings -> Bridge Endpoint.`;
  }

  if (hasAuthToken) {
    return `Cannot connect to Bridge at ${safeUrl}. Check that the Bridge service is running and your Auth Token / allowed Origin matches.`;
  }
  return `Cannot connect to Bridge at ${safeUrl}. Ensure the OpenSerial Bridge service is running (or check Settings -> Bridge Endpoint / Auth Token).`;
}

/**
 * Detects browser context limitations affecting direct USB Web Serial mode.
 */
export function getBrowserContextWarnings(env?: {
  isSecureContext?: boolean;
  hasSerial?: boolean;
  protocol?: string;
}): BrowserContextWarning[] {
  const g = globalThis as unknown as {
    window?: { isSecureContext?: boolean; location?: { protocol?: string } };
    navigator?: object;
  };
  const isSecureContext = env?.isSecureContext ?? (g.window?.isSecureContext ?? true);
  const hasSerial = env?.hasSerial ?? (g.navigator ? 'serial' in g.navigator : true);
  const protocol = env?.protocol ?? (g.window?.location?.protocol ?? 'https:');

  const warnings: BrowserContextWarning[] = [];

  if (!isSecureContext && protocol === 'http:') {
    warnings.push({
      id: 'insecure_context',
      title: 'Insecure HTTP origin detected',
      message:
        'Direct USB (Web Serial) and PWA require HTTPS (e.g. Tailscale Serve https://*.ts.net) or localhost. Use Bridge mode to access MCUs plugged into your homelab.',
    });
  } else if (!hasSerial) {
    warnings.push({
      id: 'no_web_serial',
      title: 'Web Serial API unavailable',
      message:
        'Direct USB mode requires a Chromium browser (Chrome, Edge, or Opera). You can still use Bridge mode to connect to USB devices on your Bridge host.',
    });
  }

  return warnings;
}
