import type { MobileFrame } from './computer.cjs';
export function createPhoneController(binding: { device_id: string; bridge_url: string }, options?: {
  bridgeToken?: string; signal?: AbortSignal; assertCurrent?: () => Promise<void>;
}): (input: Record<string, unknown>) => Promise<MobileFrame>;
