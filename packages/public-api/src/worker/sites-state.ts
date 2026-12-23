import { gameGrants } from './game-grants';
import type { DurableObjectState } from '@cloudflare/workers-types';

export type SitesPrincipal = Readonly<{
  userId: string;
  email: string;
  /** Canonical Aglit session, retained server-side for revocation checks. */
  sessionId: string;
}>;
export type SitesSession = {
  principal: SitesPrincipal;
  binding: string;
  expiresAt: number;
};
type LoginCode = SitesSession & { challenge: string; returnTo: string };
type Records = { codes: Record<string, LoginCode>; sessions: Record<string, SitesSession> };
const SESSION_LIFETIME = 8 * 60 * 60_000;
const CODE_LIFETIME = 60_000;
const MAX_SESSIONS = 256;
const MAX_CODES = 64;
const HASH = /^[a-f0-9]{64}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validPrincipal = (value: unknown): value is SitesPrincipal =>
  isObject(value) && exactKeys(value, ['userId', 'email', 'sessionId']) &&
  typeof value.userId === 'string' && value.userId.length > 0 && value.userId.length <= 256 &&
  typeof value.email === 'string' && value.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) &&
  typeof value.sessionId === 'string' && value.sessionId.length > 0 && value.sessionId.length <= 8192;

/** Private, strongly consistent namespace: no public HTTP route exposes this object.
 * Code consumption and creation of its site session happen in one transaction. */
export class SitesState {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (new URL(request.url).pathname === '/game') return gameGrants(this.ctx, request);
    const text = await request.text();
    if (text.length > 16_384) return new Response(null, { status: 413 });
    let body: unknown;
    try { body = JSON.parse(text); } catch { return new Response(null, { status: 400 }); }
    if (!isObject(body)) return new Response(null, { status: 400 });
    const op = body.action;
    const keys = op === 'issue'
      ? ['action', 'hash', 'binding', 'challenge', 'principal', 'returnTo']
      : op === 'redeem' ? ['action', 'hash', 'binding', 'challenge', 'sessionHash']
        : op === 'read' || op === 'revoke' ? ['action', 'hash', 'binding'] : [];
    if (!keys.length || !exactKeys(body, keys) || typeof body.hash !== 'string' || !HASH.test(body.hash) ||
      typeof body.binding !== 'string' || body.binding.length > 512 || !body.binding.length ||
      (op === 'issue' || op === 'redeem') && (typeof body.challenge !== 'string' || !HASH.test(body.challenge)) ||
      op === 'issue' && (!validPrincipal(body.principal) || typeof body.returnTo !== 'string' ||
        !body.returnTo.startsWith('/') || body.returnTo.startsWith('//') || /[\\\r\n]/.test(body.returnTo) || body.returnTo.length > 2048) ||
      op === 'redeem' && (typeof body.sessionHash !== 'string' || !HASH.test(body.sessionHash)))
      return new Response(null, { status: 400 });

    const input = body;
    const now = Date.now();
    return this.ctx.storage.transaction(async transaction => {
      const records = (await transaction.get<Records>('records')) ?? { codes: {}, sessions: {} };
      for (const [key, value] of Object.entries(records.codes)) if (value.expiresAt <= now) delete records.codes[key];
      for (const [key, value] of Object.entries(records.sessions)) if (value.expiresAt <= now) delete records.sessions[key];
      const hash = input.hash as string;
      const binding = input.binding as string;
      let result: unknown = null;
      let status = 200;
      if (op === 'issue') {
        if (Object.keys(records.codes).length >= MAX_CODES) return new Response(null, { status: 429 });
        if (Object.hasOwn(records.codes, hash)) return new Response(null, { status: 409 });
        records.codes[hash] = {
          binding, principal: input.principal as SitesPrincipal, challenge: input.challenge as string,
          returnTo: input.returnTo as string, expiresAt: now + CODE_LIFETIME,
        };
        result = { issued: true };
      } else if (op === 'redeem') {
        const code = records.codes[hash];
        if (!code || code.binding !== binding || code.challenge !== input.challenge)
          return new Response(null, { status: 403 });
        if (Object.keys(records.sessions).length >= MAX_SESSIONS) return new Response(null, { status: 429 });
        const sessionHash = input.sessionHash as string;
        if (Object.hasOwn(records.sessions, sessionHash)) return new Response(null, { status: 409 });
        delete records.codes[hash];
        const session: SitesSession = { binding, principal: code.principal, expiresAt: now + SESSION_LIFETIME };
        records.sessions[sessionHash] = session;
        result = { session, returnTo: code.returnTo };
      } else {
        const session = records.sessions[hash];
        if (session?.binding !== binding) status = 401;
        else if (op === 'read') result = session;
        else { delete records.sessions[hash]; result = { revoked: true }; }
      }
      await transaction.put('records', records);
      return Response.json(result, { status });
    });
  }
}
