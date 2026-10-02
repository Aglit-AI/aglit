import type { components } from '@aglit-ai/types/generated/public-api-types';
export type PublicApiChatStarChoice = components['schemas']['PublicApiChatStarChoice'];

export const chatStarKey = (choice: Omit<PublicApiChatStarChoice, 'starred'>): string =>
  [choice.workspaceId, choice.deviceId, choice.agentId, choice.sessionId]
    .map(encodeURIComponent)
    .join(':');

export function parseChatStarChoice(value: unknown): PublicApiChatStarChoice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = ['workspaceId', 'deviceId', 'agentId', 'sessionId', 'starred'];
  if (Object.keys(record).some(key => !keys.includes(key))) return null;
  if (typeof record.starred !== 'boolean') return null;
  for (const key of keys.slice(0, 4)) {
    const item = record[key];
    if (
      typeof item !== 'string' ||
      !item.trim() ||
      item.length > 200 ||
      /[\x00-\x1f/\\]/.test(item)
    )
      return null;
  }
  return {
    workspaceId: (record.workspaceId as string).trim(),
    deviceId: (record.deviceId as string).trim(),
    agentId: (record.agentId as string).trim(),
    sessionId: (record.sessionId as string).trim(),
    starred: record.starred,
  };
}
