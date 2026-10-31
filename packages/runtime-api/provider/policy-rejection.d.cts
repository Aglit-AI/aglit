import type { ProviderEventPayload } from './contracts.cjs';
export type ProviderPolicyCategory = 'cybersecurity' | 'safety' | 'policy';
export function classifyProviderPolicyRejection(value: unknown, depth?: number): ProviderPolicyCategory | null;
export function sanitizeProviderPolicyFailure(value: unknown): ProviderEventPayload | null;
export function serializeCodexProtocolOutput(event: Record<string, unknown>): string | null;
