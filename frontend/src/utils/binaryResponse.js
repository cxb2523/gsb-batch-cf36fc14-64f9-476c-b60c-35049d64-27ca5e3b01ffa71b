/**
 * Shared helpers for the binary response chain:
 *  - image MIME detection from real bytes (magic signatures) with a
 *    content-type fallback, so an image served as `application/octet-stream`
 *    (e.g. the path-traversal lab, where Express sends a PNG buffer as
 *    octet-stream) is still decoded as image/png | image/jpeg | ...
 *  - cancellable reading of a Fetch `Response` body into a Uint8Array so a
 *    read that is superseded by a newer response can be aborted.
 *  - deterministic hex/text row construction that keeps the address, hex and
 *    textual columns aligned (every row has exactly bytesPerLine cells, with
 *    padding for the final partial row).
 */

export const DEFAULT_BYTES_PER_LINE = 16;
export const DEFAULT_LOADING_STEP = 1600;

/** Normalize a Content-Type header / swagger media type to `type/subtype`. */
export function normalizeContentType(contentType) {
  if (!contentType || typeof contentType !== "string") {
    return "";
  }
  return contentType.split(";")[0].trim().toLowerCase();
}

function readAscii(bytes, start, length) {
  let result = "";
  for (let i = 0; i < length; i += 1) {
    result += String.fromCharCode(bytes[start + i] ?? 0);
  }
  return result;
}

const IMAGE_SIGNATURES = [
  {
    mimeType: "image/png",
    matches: (bytes) =>
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 && // P
      bytes[2] === 0x4e && // N
      bytes[3] === 0x47 && // G
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a,
  },
  {
    mimeType: "image/jpeg",
    matches: (bytes) =>
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff,
  },
  {
    mimeType: "image/gif",
    matches: (bytes) =>
      bytes.length >= 6 &&
      (readAscii(bytes, 0, 6) === "GIF87a" ||
        readAscii(bytes, 0, 6) === "GIF89a"),
  },
  {
    mimeType: "image/webp",
    matches: (bytes) =>
      bytes.length >= 12 &&
      readAscii(bytes, 0, 4) === "RIFF" &&
      readAscii(bytes, 8, 4) === "WEBP",
  },
  {
    mimeType: "image/bmp",
    matches: (bytes) => bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d, // BM
  },
];

/**
 * Resolve the real image MIME type of a binary payload.
 * Magic bytes are authoritative; the declared content type is only used as a
 * fallback when no signature matches. Returns `null` when the payload is not
 * recognizably an image.
 */
export function sniffImageMimeType(bytes, declaredContentType = "") {
  if (bytes && bytes.length > 0) {
    for (const signature of IMAGE_SIGNATURES) {
      if (signature.matches(bytes)) {
        return signature.mimeType;
      }
    }
  }
  const declared = normalizeContentType(declaredContentType);
  if (declared.startsWith("image/")) {
    return declared;
  }
  return null;
}

export function isAbortError(error) {
  return (
    !!error &&
    (error.name === "AbortError" ||
      error.name === "AbortError" ||
      (typeof error.code === "number" && error.code === 20))
  );
}

function createAbortError() {
  if (typeof DOMException === "function") {
    return new DOMException(
      "Binary read was cancelled because a newer response superseded it.",
      "AbortError"
    );
  }
  const error = new Error("Binary read aborted");
  error.name = "AbortError";
  return error;
}

function concatChunks(chunks, totalLength) {
  const bytes = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    const part =
      chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/**
 * Read a fetch `Response` body as a `Uint8Array`.
 *
 * When an `AbortSignal` is provided, aborting it cancels the underlying body
 * reader (where the Streams API is available) and the returned promise rejects
 * with an AbortError. The caller still owns the generation check that discards
 * stale results.
 */
export async function readResponseBytes(response, signal) {
  if (signal && signal.aborted) {
    throw createAbortError();
  }

  // Streaming path: lets a superseded read actually release the body stream.
  if (
    response &&
    response.body &&
    typeof response.body.getReader === "function"
  ) {
    const reader = response.body.getReader();
    const chunks = [];
    let totalLength = 0;

    const cancelReader = () => {
      reader.cancel().catch(() => {
        /* reader may already be closed; cancellation is best-effort */
      });
    };
    const onAbort = () => cancelReader();
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          chunks.push(value);
          totalLength += value.length;
        }
        if (signal && signal.aborted) {
          cancelReader();
          throw createAbortError();
        }
      }
      if (signal && signal.aborted) {
        throw createAbortError();
      }
      return concatChunks(chunks, totalLength);
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  // Fallback for environments without a readable body stream.
  const buffer = await response.arrayBuffer();
  if (signal && signal.aborted) {
    throw createAbortError();
  }
  return new Uint8Array(buffer);
}

/**
 * Build aligned hex-dump rows for the first `visibleByteCount` bytes.
 *
 * Each row is `{ key, address, hex, text }`; `hex` always contains exactly
 * `bytesPerLine` three-character slots and `text` exactly `bytesPerLine`
 * characters (missing bytes are padded with spaces), so the three columns line
 * up row by row regardless of the payload length.
 */
export function buildHexRows(
  bytes,
  visibleByteCount,
  bytesPerLine = DEFAULT_BYTES_PER_LINE
) {
  const lineWidth = Math.max(1, Number(bytesPerLine) || DEFAULT_BYTES_PER_LINE);
  const totalLength = bytes && typeof bytes.length === "number" ? bytes.length : 0;
  const requested = Number(visibleByteCount) || 0;
  const visibleCount = Math.max(0, Math.min(requested, totalLength));
  const rowCount = Math.ceil(visibleCount / lineWidth);
  const rows = [];

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const offset = rowIndex * lineWidth;
    const hexSlots = new Array(lineWidth);
    const textChars = new Array(lineWidth);

    for (let column = 0; column < lineWidth; column += 1) {
      const byteIndex = offset + column;
      if (byteIndex < visibleCount && byteIndex < totalLength) {
        const byte = bytes[byteIndex] & 0xff;
        hexSlots[column] = byte.toString(16).padStart(2, "0");
        textChars[column] =
          byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".";
      } else {
        hexSlots[column] = "  ";
        textChars[column] = " ";
      }
    }

    rows.push({
      key: rowIndex,
      address: offset.toString(16).padStart(8, "0"),
      hex: hexSlots.join(" "),
      text: textChars.join(""),
    });
  }

  return rows;
}

/** Format a byte count as a human readable size for the image meta line. */
export function formatByteSize(byteCount) {
  const size = Number(byteCount) || 0;
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}
