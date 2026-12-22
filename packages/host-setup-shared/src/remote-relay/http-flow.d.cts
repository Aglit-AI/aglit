import type { RelayBytes } from './http-frames.cjs';

export declare const RELAY_WINDOW: number;
export declare const WINDOW_HEADER: string;
export declare function relayWindow(value: unknown): number;
export declare function relaySender(send: (bytes: RelayBytes) => void, window?: number): {
  write(bytes: Uint8Array): Promise<void>;
  drain(): Promise<void>;
  acknowledge(): void;
  abort(error: Error): void;
  timing(): { window: number; pieces: number; averageAckMs: number; maxAckMs: number };
};
