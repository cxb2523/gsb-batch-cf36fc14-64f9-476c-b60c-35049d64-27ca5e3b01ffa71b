declare module '@/utils/binaryResponse' {
    export const DEFAULT_BYTES_PER_LINE: number;
    export const DEFAULT_LOADING_STEP: number;

    export function normalizeContentType(contentType?: string): string;

    export function sniffImageMimeType(
        bytes: Uint8Array | null | undefined,
        declaredContentType?: string
    ): string | null;

    export function isAbortError(error: unknown): boolean;

    export function readResponseBytes(
        response: Response,
        signal?: AbortSignal | null
    ): Promise<Uint8Array>;

    export interface HexRow {
        key: number;
        address: string;
        hex: string;
        text: string;
    }

    export function buildHexRows(
        bytes: Uint8Array | null,
        visibleByteCount: number,
        bytesPerLine?: number
    ): HexRow[];

    export function formatByteSize(byteCount: number): string;
}
