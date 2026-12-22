export interface CommandOutputCapture {
    result?: unknown;
    error?: unknown;
}
/** Capture the last emitted result and any failure without changing wire output. */
export declare function captureCommandOutput<T>(capture: CommandOutputCapture, action: () => Promise<T>): Promise<T>;
export declare function emitResult(data: unknown): void;
export declare function emitFailure(error: unknown, exitCode?: number): void;
