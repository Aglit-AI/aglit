import { Hono, type MiddlewareHandler } from 'hono';
import type { WorkerContext, WorkerEnvironment } from './user-management-worker';
import type { PublicApiChatStarChoice } from './chat-star-choice';
import { readChatStarChoices } from './chat-star-state';
export { chatStarKey, parseChatStarChoice } from './chat-star-choice';

export function createChatStarWorker(deps: {
  requireAuth: MiddlewareHandler;
  authorizeDevices: (c: WorkerContext, deviceIds: readonly string[]) => Promise<Set<string>>;
}) {
  const app = new Hono<WorkerEnvironment>();
  app.use('*', deps.requireAuth);
  app.get('/me/chat-stars', async c => {
    const user = c.get('authenticatedUser') as { id?: string; email?: string } | undefined;
    if (!user?.id) return c.json({ error: 'Unauthorized' }, 401);
    let saved: PublicApiChatStarChoice[];
    try {
      saved = await readChatStarChoices(c.env, user.id);
    } catch {
      return c.json({ error: 'Chat-star storage unavailable' }, 503);
    }
    const authorized = await deps.authorizeDevices(c, saved.map(choice => choice.deviceId));
    const choices = saved.filter(choice => authorized.has(choice.deviceId));
    c.header('Cache-Control', 'private, no-store');
    return c.json({ choices, viewerEmail: user.email?.trim().toLowerCase() });
  });
  return app;
}
