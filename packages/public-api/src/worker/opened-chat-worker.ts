import { Hono, type MiddlewareHandler } from 'hono';
import type { WorkerEnvironment } from './user-management-worker';
import type { components } from '@aglit-ai/types/generated/public-api-types';
type Chat = components['schemas']['PublicApiOpenedChat'];

export function parseOpenedChats(value: unknown): Chat[] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some(key => key !== 'chats') ||
    !Array.isArray(record.chats) ||
    record.chats.length > 200
  )
    return null;
  const keys = new Set<string>();
  const chats: Chat[] = [];
  for (const raw of record.chats) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { workspaceId: _legacyWorkspaceId, ...chat } = raw as Record<string, unknown>;
    if (
      Object.keys(chat).some(
        key =>
          !['sessionId', 'employeeId', 'deviceId', 'title', 'minimized'].includes(key)
      )
    )
      return null;
    if (
      ['sessionId', 'employeeId', 'deviceId'].some(
        key =>
          typeof chat[key] !== 'string' ||
          !(chat[key] as string).trim() ||
          (chat[key] as string).length > 256
      )
    )
      return null;
    if (
      typeof chat.title !== 'string' ||
      chat.title.length > 500 ||
      typeof chat.minimized !== 'boolean'
    )
      return null;
    const key = JSON.stringify([chat.deviceId, chat.employeeId, chat.sessionId]);
    if (keys.has(key)) return null;
    keys.add(key);
    chats.push(chat as Chat);
  }
  return chats;
}

/**
 * A saved layout is only a preference, so one entry an older or newer client
 * wrote in another shape must not lock the user out of every chat (it used to
 * answer 503 "Invalid saved layout" on each load). Keep the valid entries; the
 * next save rewrites the layout in the current shape.
 */
export function salvageOpenedChats(saved: unknown): Chat[] {
  const raw = saved && typeof saved === 'object' && !Array.isArray(saved)
    ? (saved as { chats?: unknown }).chats : undefined;
  if (!Array.isArray(raw)) return [];
  const keys = new Set<string>();
  const chats: Chat[] = [];
  for (const entry of raw) {
    if (chats.length >= 200) break;
    const [chat] = parseOpenedChats({ chats: [entry] }) ?? [];
    if (!chat) continue;
    const key = JSON.stringify([chat.deviceId, chat.employeeId, chat.sessionId]);
    if (keys.has(key)) continue;
    keys.add(key);
    chats.push(chat);
  }
  return chats;
}

/** Layout is a private preference, never an authorization grant or a notification receipt. */
export function createOpenedChatWorker(requireAuth: MiddlewareHandler) {
  const app = new Hono<WorkerEnvironment>();
  app.use('*', requireAuth);
  app.get('/me/opened-chats', async c => {
    const user = c.get('authenticatedUser');
    if (!user?.id) return c.json({ error: 'Unauthorized' }, 401);
    if (!c.env.USER_OPENED_CHATS) return c.json({ error: 'Layout storage unavailable' }, 503);
    try {
      const saved = await c.env.USER_OPENED_CHATS.get('layout:v1:' + user.id, 'json');
      const chats = saved === null ? null : salvageOpenedChats(saved);
      c.header('Cache-Control', 'private, no-store');
      return c.json({ chats });
    } catch {
      return c.json({ error: 'Layout storage unavailable' }, 503);
    }
  });
  app.put('/me/opened-chats', async c => {
    const user = c.get('authenticatedUser');
    if (!user?.id) return c.json({ error: 'Unauthorized' }, 401);
    // Bound the body before parsing, and reject unknown fields before storage writes.
    const text = await c.req.text();
    if (text.length > 250_000) return c.json({ error: 'Layout too large' }, 400);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return c.json({ error: 'Invalid layout' }, 400);
    }
    const chats = parseOpenedChats(value);
    if (!chats) return c.json({ error: 'Invalid layout' }, 400);
    if (!c.env.USER_OPENED_CHATS) return c.json({ error: 'Layout storage unavailable' }, 503);
    try {
      await c.env.USER_OPENED_CHATS.put('layout:v1:' + user.id, JSON.stringify({ chats }));
      c.header('Cache-Control', 'private, no-store');
      return c.json({ saved: true });
    } catch {
      return c.json({ error: 'Layout storage unavailable' }, 503);
    }
  });
  return app;
}
