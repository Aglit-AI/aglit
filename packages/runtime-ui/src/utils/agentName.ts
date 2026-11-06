import { generateEmployeeName } from '@aglit-ai/types';

export function generateDefaultAgentName(): string {
  return generateEmployeeName();
}

export function ensureAgentName(name?: string | null): string {
  const trimmed = name?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : generateDefaultAgentName();
}
