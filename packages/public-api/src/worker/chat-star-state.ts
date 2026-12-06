import type { DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types';
import { chatStarKey, parseChatStarChoice, type PublicApiChatStarChoice } from './chat-star-choice';

export type ChatStarStateEnv = { USER_CHAT_STARS?: DurableObjectNamespace };

/** Private per-user binding. Authentication and current scope checks run in the public worker. */
export class UserChatStarState {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== '/choices')
      return new Response('Not found', { status: 404 });
    if (request.method === 'GET') {
      const choices: PublicApiChatStarChoice[] = [];
      let invalidChoices = 0;
      let startAfter: string | undefined;
      do {
        const page = await this.ctx.storage.list<unknown>({
          prefix: 'choice:',
          limit: 100,
          ...(startAfter ? { startAfter } : {}),
        });
        for (const [storageKey, raw] of page) {
          const choice = parseChatStarChoice(raw);
          if (!choice || storageKey !== 'choice:' + chatStarKey(choice)) {
            invalidChoices += 1;
            continue;
          }
          choices.push(choice);
        }
        startAfter = page.size === 100 ? [...page.keys()].pop() : undefined;
      } while (startAfter);
      if (invalidChoices) console.warn('Skipped invalid persisted chat-star choices', { count: invalidChoices });
      return Response.json({ choices });
    }
    return new Response('Method not allowed', { status: 405 });
  }
}

async function requestState(
  env: ChatStarStateEnv,
  userId: string
): Promise<Response> {
  const namespace = env.USER_CHAT_STARS;
  if (!namespace) throw new Error('Consistent chat-star storage unavailable');
  const response = await namespace
    .get(namespace.idFromName('chat-stars:v1:' + userId))
    .fetch('https://chat-stars.internal/choices', {
      signal: AbortSignal.timeout(
        5000
      ) as unknown as import('@cloudflare/workers-types').AbortSignal,
    });
  if (!response.ok)
    throw new Error('Consistent chat-star storage failed (' + response.status + ')');
  return response as unknown as Response;
}

export async function readChatStarChoices(
  env: ChatStarStateEnv,
  userId: string
): Promise<PublicApiChatStarChoice[]> {
  const data = (await (await requestState(env, userId)).json()) as { choices: unknown[] };
  if (!Array.isArray(data.choices)) throw new Error('Invalid consistent chat-star response');
  return data.choices.map(raw => {
    const choice = parseChatStarChoice(raw);
    if (!choice) throw new Error('Invalid consistent chat-star choice');
    return choice;
  });
}
