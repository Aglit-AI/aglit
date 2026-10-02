import { Hono, type MiddlewareHandler } from 'hono';
import type { WorkerContext, WorkerEnvironment } from './user-management-worker';
import { parseChatStarChoice, type PublicApiChatStarChoice } from './chat-star-choice';
import { readChatStarChoices, writeChatStarChoice } from './chat-star-state';
export { chatStarKey, parseChatStarChoice } from './chat-star-choice';

export function createChatStarWorker(deps: {
  requireAuth: MiddlewareHandler;
  authorizeScope: (c: WorkerContext, choice: PublicApiChatStarChoice) => Promise<boolean>;
}) {
  const app = new Hono<WorkerEnvironment>();
  app.use('*', deps.requireAuth);
  app.get('/me/chat-stars', async c => {
    const user = c.get('authenticatedUser') as { id?: string } | undefined;
    if (!user?.id) return c.json({ error: 'Unauthorized' }, 401);
    const choices: PublicApiChatStarChoice[] = [];
    let saved: PublicApiChatStarChoice[];
    try {
      saved = await readChatStarChoices(c.env, user.id);
    } catch {
      return c.json({ error: 'Chat-star storage unavailable' }, 503);
    }
    for (const choice of saved) {
      if (await deps.authorizeScope(c, choice)) choices.push(choice);
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({ choices });
  });
  app.put('/me/chat-stars', async c => {
    const user = c.get('authenticatedUser') as { id?: string } | undefined;
    if (!user?.id) return c.json({ error: 'Unauthorized' }, 401);
    const choice = parseChatStarChoice(await c.req.json().catch(() => null));
    if (!choice) return c.json({ error: 'Invalid chat star choice' }, 400);
    if (!(await deps.authorizeScope(c, choice))) return c.json({ error: 'Forbidden' }, 403);
    let saved: PublicApiChatStarChoice;
    try {
      saved = await writeChatStarChoice(c.env, user.id, choice);
    } catch {
      return c.json({ error: 'Chat-star storage unavailable' }, 503);
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json(saved);
  });
  return app;
}
