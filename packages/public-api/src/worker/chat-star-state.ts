import type { DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types';
import { chatStarKey, parseChatStarChoice, parsePersistedChatStarChoice, type PublicApiChatStarChoice } from './chat-star-choice';

export type ChatStarStateEnv = { USER_CHAT_STARS?: DurableObjectNamespace };

/** Private per-user binding. Authentication and current scope checks run in the public worker. */
export class UserChatStarState {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== '/choices')
      return new Response('Not found', { status: 404 });
    if (request.method === 'GET') {
      const choices = new Map<string, { choice: PublicApiChatStarChoice; canonical: boolean }>();
      let startAfter: string | undefined;
      do {
        const page = await this.ctx.storage.list<PublicApiChatStarChoice>({
          prefix: 'choice:',
          limit: 100,
          ...(startAfter ? { startAfter } : {}),
        });
        for (const [storageKey, raw] of page) {
          const choice = parsePersistedChatStarChoice(raw);
          if (!choice) throw new Error('Invalid persisted chat-star choice');
          const key = chatStarKey(choice);
          const canonical = storageKey === 'choice:' + key;
          if (canonical || !choices.has(key)) choices.set(key, { choice, canonical });
        }
        startAfter = page.size === 100 ? [...page.keys()].pop() : undefined;
      } while (startAfter);
      return Response.json({ choices: [...choices.values()].map(entry => entry.choice) });
    }
    if (request.method === 'PUT') {
      const choice = parseChatStarChoice(await request.json().catch(() => null));
      if (!choice) return new Response('Invalid choice', { status: 400 });
      // Single-key writes preserve concurrent choices. No TTL or alarm may erase false.
      await this.ctx.storage.put('choice:' + chatStarKey(choice), choice);
      return Response.json(choice);
    }
    return new Response('Method not allowed', { status: 405 });
  }
}

async function requestState(
  env: ChatStarStateEnv,
  userId: string,
  choice?: PublicApiChatStarChoice
): Promise<Response> {
  const namespace = env.USER_CHAT_STARS;
  if (!namespace) throw new Error('Consistent chat-star storage unavailable');
  const response = await namespace
    .get(namespace.idFromName('chat-stars:v1:' + userId))
    .fetch('https://chat-stars.internal/choices', {
      method: choice ? 'PUT' : 'GET',
      ...(choice
        ? { body: JSON.stringify(choice), headers: { 'content-type': 'application/json' } }
        : {}),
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

export async function writeChatStarChoice(
  env: ChatStarStateEnv,
  userId: string,
  choice: PublicApiChatStarChoice
): Promise<PublicApiChatStarChoice> {
  const saved = parseChatStarChoice(await (await requestState(env, userId, choice)).json());
  if (!saved || chatStarKey(saved) !== chatStarKey(choice) || saved.starred !== choice.starred)
    throw new Error('Mismatched consistent chat-star write');
  return saved;
}
