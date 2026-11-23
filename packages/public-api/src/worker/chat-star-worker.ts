import { Hono, type MiddlewareHandler } from 'hono';
import type { WorkerContext, WorkerEnvironment } from './user-management-worker';
import type { PublicApiChatStarChoice } from './chat-star-choice';
import { readChatStarChoices } from './chat-star-state';
export { chatStarKey, parseChatStarChoice } from './chat-star-choice';

export function createChatStarWorker(deps: {
  requireAuth: MiddlewareHandler;
  authorizeScope: (c: WorkerContext, choice: PublicApiChatStarChoice) => Promise<boolean>;
}) {
  const app = new Hono<WorkerEnvironment>();
  app.use('*', deps.requireAuth);
  app.get('/me/chat-stars', async c => {
    const user = c.get('authenticatedUser') as { id?: string; email?: string } | undefined;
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
    return c.json({ choices, viewerEmail: user.email?.trim().toLowerCase() });
  });
  return app;
}
