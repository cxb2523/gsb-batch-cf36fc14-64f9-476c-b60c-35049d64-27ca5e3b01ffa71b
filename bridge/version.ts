import { readFileSync } from 'node:fs';

/**
 * Reads the project version from package.json so banners, /api/health and the
 * UI never drift from the released version again.
 */
export function readPackageVersion(): string {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const BRIDGE_VERSION = readPackageVersion();
