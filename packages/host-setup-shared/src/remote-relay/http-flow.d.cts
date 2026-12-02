import type { RelayBytes } from './http-frames.cjs';

export declare function relaySender(send: (bytes: RelayBytes) => void): {
  write(bytes: Uint8Array): Promise<void>;
  acknowledge(): void;
  abort(error: Error): void;
};
