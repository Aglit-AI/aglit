import type { components } from '@aglit-ai/types/generated/public-api-types';
export type PublicApiChatStarChoice = components['schemas']['PublicApiChatStarChoice'];

export const chatStarKey = (choice: Omit<PublicApiChatStarChoice, 'starred'>): string =>
  [choice.deviceId, choice.employeeId, choice.sessionId]
    .map(encodeURIComponent)
    .join(':');

export function parseChatStarChoice(value: unknown): PublicApiChatStarChoice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { workspaceId: _legacyWorkspaceId, ...record } = value as Record<string, unknown>;
  const keys = ['deviceId', 'employeeId', 'sessionId', 'starred'];
  if (Object.keys(record).some(key => !keys.includes(key))) return null;
  if (typeof record.starred !== 'boolean') return null;
  for (const key of keys.slice(0, 3)) {
    const item = record[key];
    if (
      typeof item !== 'string' ||
      !item.trim() ||
      item.length > 200 ||
      /[\x00-\x1f/\\\uD800-\uDFFF]/u.test(item)
    )
      return null;
  }
  return {
    deviceId: (record.deviceId as string).trim(),
    employeeId: (record.employeeId as string).trim(),
    sessionId: (record.sessionId as string).trim(),
    starred: record.starred,
  };
}

/** Strip only the retired field when reading older private storage records. */
export function parsePersistedChatStarChoice(value: unknown): PublicApiChatStarChoice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { workspaceId: _legacyWorkspaceId, ...choice } = value as Record<string, unknown>;
  return parseChatStarChoice(choice);
}
