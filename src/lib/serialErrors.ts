/**
 * Classifies Web Serial reader exceptions so intentional disconnects,
 * stream cancellations, and baud-rate reopens do not surface misleading red
 * error banners in the UI.
 */
export function isExpectedReaderReleaseError(err: unknown, keepReading: boolean): boolean {
  if (!keepReading) {
    return true;
  }

  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const message =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err ?? '');

  if (name === 'AbortError') {
    return true;
  }

  const lower = message.toLowerCase();
  if (
    lower.includes('releasing default reader') ||
    lower.includes('reader was released') ||
    lower.includes('cannot be acquired on a locked stream')
  ) {
    return true;
  }

  return false;
}

/**
 * Returns true when an error indicates the USB serial device was physically
 * unplugged or reset out from under an active reader.
 */
export function isDeviceLostError(err: unknown): boolean {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const message =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err ?? '');

  return name === 'NetworkError' || message.toLowerCase().includes('the device has been lost');
}
