import { ACCOUNT_PASSKEY_RP_ID, ACCOUNT_PASSKEY_WEB_ORIGINS } from '@aglit-ai/types';
import { createAuthorizationService } from '../services/authorization-service';
import { truncateIpAddress, type SessionObservation } from '../services/passkey-service';
import { publishSessionPolicy, readKnownAccountSessionValidity, registerAccountSession } from '../services/session-authority';
import type { DurableObjectState } from '@cloudflare/workers-types';
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';

const LOGIN_TTL = 5 * 60_000;
const ENROLLMENT_TTL = 10 * 60_000;
const MAX_KEYS = 8;
const MAX_TICKETS = 12;
type Credential = Omit<WebAuthnCredential, 'publicKey'> & { publicKey: number[] };
type Policy = { enabled: boolean; version: string; credentials: Credential[]; rpID?: string; enrollmentSessionId?: string };
type SessionCutoff = { generation: string; retainedSessionId: string };
type OAuthRefreshBinding = { provider: string; digest: string };
type OAuthRefreshOwner = { sessionId: string; generation?: string; expiresAt: string } | { sessionId: null };
type ObservedSession = SessionObservation & { sessionId: string; generation?: string; lastActivityAt: string };
const SESSION_OBSERVATION_PREFIX = 'observed-session:';
const SESSION_ACTIVITY_INTERVAL = 5 * 60_000;
const sessionAllowed = (cutoff: SessionCutoff | undefined, proof: { generation?: unknown; sessionId?: unknown }) =>
  !cutoff || proof.generation === cutoff.generation || proof.sessionId === cutoff.retainedSessionId;
type Ticket = {
  browserSecret: string; pollSecret: string; expires: number; attempts: number;
  mode: 'login' | 'enroll'; origin: string; email: string; sessionId: string; sessionToken: string;
  generation?: string;
  policyVersion: string; payload: Record<string, unknown>; challenge?: string; challengeExpires?: number; verified?: boolean;
};
const emptyPolicy = (): Policy => ({ enabled: false, version: '', credentials: [] });
const json = (body: unknown, status = 200) => Response.json(body, { status });
const invalid = () => json({ error: 'Passkey request expired or invalid. Start sign-in again.' }, 401);

/** Account-partitioned authority. Challenges, counters and ticket consumption are serialized. */
export class PasskeyState {
  constructor(private readonly ctx: DurableObjectState, private readonly env: Parameters<typeof createAuthorizationService>[0] & { ENVIRONMENT?: string }) {}
  fetch(request: Request): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(() => this.handle(request));
  }
  private async handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = await request.json() as Record<string, any>;
    const policy = await this.ctx.storage.get<Policy>('policy') ?? emptyPolicy();
    const authority = this.env.SESSION_AUTHORITY;
    const accountId = request.headers.get('X-Aglit-Passkey-Account');
    if (authority && (!accountId || !/^[a-f0-9]{64}$/.test(accountId))) return invalid();
    // Email sign-in codes: KV cannot count concurrent requests, so the account's serialized
    // authority owns the per-email request and guess windows.
    if (path === '/email-login/limit') {
      const kind = ['request', 'request_day', 'verify', 'review'].includes(body.kind as string) ? body.kind as string : null;
      const windowMs = Number(body.windowMs), max = Number(body.max);
      if (!kind || !Number.isInteger(windowMs) || windowMs < 1000 || windowMs > 86_400_000 || !Number.isInteger(max) || max < 1)
        return json({ error: 'invalid_email_login_limit' }, 400);
      const key = `email-login-limit:${kind}`, now = Date.now();
      const stored = await this.ctx.storage.get<{ start: number; count: number }>(key);
      const current = stored && now - stored.start < windowMs ? stored : { start: now, count: 0 };
      if (body.checkOnly === true) return json({ allowed: current.count < max });
      current.count += 1;
      await this.ctx.storage.put(key, current);
      return json({ allowed: current.count <= max, retryAfterSeconds: Math.max(1, Math.ceil((current.start + windowMs - now) / 1000)) });
    }
    const publishPolicy = async (current: Policy) => {
      if (authority && accountId)
        await publishSessionPolicy(authority, accountId, current.version, current.enrollmentSessionId);
    };
    const knownSessionValidity = async (sessionId: unknown) =>
      authority && accountId && typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 256
        ? await readKnownAccountSessionValidity(authority, accountId, sessionId) : undefined;
    const cutoffAllows = async (proof: { sessionId?: unknown; generation?: unknown }) =>
      sessionAllowed(await this.ctx.storage.get<SessionCutoff>('session-cutoff'), proof);
    const policyForSession = async (sessionId: unknown, version: unknown, generation: unknown) => {
      const sessionValid = await knownSessionValidity(sessionId);
      return {
        enabled: policy.enabled, version: policy.version, count: policy.credentials.length,
        allowed: sessionValid !== false && (!policy.enabled || version === policy.version || sessionId === policy.enrollmentSessionId),
        sessionValid, sessionAllowed: await cutoffAllows({ sessionId, generation }),
      };
    };
    const observe = async () => {
      const observation = body.observation as SessionObservation | undefined;
      if (!accountId || typeof body.sessionId !== 'string' || !observation ||
          !Number.isFinite(Date.parse(observation.createdAt)) || Date.parse(observation.expiresAt) <= Date.now()) return;
      const key = SESSION_OBSERVATION_PREFIX + body.sessionId;
      const previous = await this.ctx.storage.get<ObservedSession>(key);
      const expiresAt = previous && Date.parse(previous.expiresAt) >= Date.parse(observation.expiresAt)
        ? previous.expiresAt : observation.expiresAt;
      if (!previous || previous.expiresAt !== expiresAt || previous.generation !== body.generation ||
          Date.now() - Date.parse(previous.lastActivityAt) >= SESSION_ACTIVITY_INTERVAL) {
        await this.ctx.storage.put<ObservedSession>(key, {
          ...previous, ...observation, ipAddress: truncateIpAddress(observation.ipAddress),
          sessionId: body.sessionId, generation: body.generation,
          createdAt: previous?.createdAt ?? observation.createdAt,
          expiresAt, lastActivityAt: new Date().toISOString(),
        });
      }
    };
    if (path === '/session') {
      if (!authority || !accountId || typeof body.sessionId !== 'string' ||
          !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= Date.now()) return invalid();
      await publishPolicy(policy);
      await registerAccountSession(authority, accountId, body.sessionId, body.expiresAt);
      return json({ registered: true });
    }
    if (path === '/session/activity') {
      if (authority ? await knownSessionValidity(body.sessionId) !== true : !await cutoffAllows(body)) return invalid();
      await observe();
      return json({ observed: true });
    }
    if (path === '/policy') {
      // Reconcile an interrupted enrollment before reporting its current policy.
      await publishPolicy(policy);
      const current = await policyForSession(body.sessionId, body.version, body.generation);
      if (current.allowed && current.sessionAllowed) await observe();
      return json(current);
    }
    if (path === '/observed-sessions' || path === '/observed-sessions/team-admin') {
      // The team-admin path is reached only after the worker has checked current team administrator authority.
      const teamAdmin = path === '/observed-sessions/team-admin';
      if (!accountId || !/^[a-f0-9]{64}$/.test(accountId) || (!teamAdmin && typeof body.sessionId !== 'string')) return invalid();
      const cutoff = await this.ctx.storage.get<SessionCutoff>('session-cutoff');
      if (!authority && !teamAdmin && !sessionAllowed(cutoff, body)) return invalid();
      const records = await this.ctx.storage.list<ObservedSession>({ prefix: SESSION_OBSERVATION_PREFIX });
      const sessions: Array<Omit<ObservedSession, 'generation'> & { current: boolean }> = [];
      const expired: string[] = [];
      for (const [key, record] of records) {
        if (Date.parse(record.expiresAt) <= Date.now() || !authority && !sessionAllowed(cutoff, record)) {
          expired.push(key);
          continue;
        }
        const { generation: _generation, ...details } = record;
        // Records written before truncation are shortened on the way out.
        sessions.push({ ...details, ipAddress: truncateIpAddress(details.ipAddress), current: !teamAdmin && record.sessionId === body.sessionId });
      }
      for (let offset = 0; offset < expired.length; offset += 100) {
        await this.ctx.storage.delete(expired.slice(offset, offset + 100));
      }
      return json({ sessions });
    }
    if (path === '/session-cutoff' || path === '/session-cutoff/revoke-others') {
      if (!accountId || !/^[a-f0-9]{64}$/.test(accountId)) return invalid();
      if (path === '/session-cutoff') {
        const cutoff = await this.ctx.storage.get<SessionCutoff>('session-cutoff');
        return json({ allowed: sessionAllowed(cutoff, body), generation: cutoff?.generation });
      }
      const retainedSessionId = body.sessionId;
      if (typeof retainedSessionId !== 'string' || !retainedSessionId) return invalid();
      const generation = await this.ctx.storage.transaction(async storage => {
        const cutoff = await storage.get<SessionCutoff>('session-cutoff');
        if (!sessionAllowed(cutoff, body)) return null;
        const nextGeneration = crypto.randomUUID();
        await storage.put<SessionCutoff>('session-cutoff', { generation: nextGeneration, retainedSessionId });
        return nextGeneration;
      });
      return generation ? json({ generation }) : invalid();
    }
    if (path === '/session-oauth-refresh') {
      if (!accountId || !/^[a-f0-9]{64}$/.test(accountId) ||
          !['google', 'apple', 'microsoft', 'x'].includes(body.provider) ||
          typeof body.digest !== 'string' || !/^[a-f0-9]{64}$/.test(body.digest) ||
          (body.nextDigest !== undefined && !/^[a-f0-9]{64}$/.test(body.nextDigest))) return invalid();
      const cutoff = await this.ctx.storage.get<SessionCutoff>('session-cutoff');
      const hasSession = typeof body.sessionId === 'string' && body.sessionId.length > 0 && body.sessionId.length <= 128;
      const digestKey = (digest: string) => `session-oauth-owner:${body.provider}:${digest}`;
      const indexed = await this.ctx.storage.get<OAuthRefreshOwner>(digestKey(body.digest));
      const owner = hasSession ? { sessionId: body.sessionId as string, generation: body.generation, expiresAt: body.expiresAt } : indexed;
      if (!owner?.sessionId) return json({ allowed: body.operation === 'refresh' && !indexed && !cutoff });
      if ((cutoff && !hasSession && !owner.generation) || !sessionAllowed(cutoff, owner) ||
          !Number.isFinite(Date.parse(owner.expiresAt)) || Date.parse(owner.expiresAt) <= Date.now()) {
        return json({ allowed: false });
      }
      const key = `session-oauth-refresh:${owner.sessionId}`;
      const previous = await this.ctx.storage.get<OAuthRefreshBinding>(key);
      const ownerForDigest = (existing?: OAuthRefreshOwner): OAuthRefreshOwner =>
        existing && existing.sessionId !== owner.sessionId ? { sessionId: null } : owner;
      if (body.operation === 'issue') {
        if (!hasSession || previous) return json({ allowed: false });
        await this.ctx.storage.put({
          [key]: { provider: body.provider, digest: body.digest },
          [digestKey(body.digest)]: ownerForDigest(indexed),
        });
        return json({ allowed: true });
      }
      if (body.operation !== 'refresh') return invalid();
      if (!previous) {
        const retainedSession = cutoff?.retainedSessionId === owner.sessionId;
        if (indexed || (cutoff && (!retainedSession || body.verifiedIdentity !== true))) return json({ allowed: false });
        if (!hasSession || body.verifiedIdentity !== true) return json({ allowed: true });
        const nextDigest = body.nextDigest ?? body.digest;
        const nextKey = digestKey(nextDigest);
        if (nextDigest !== body.digest && await this.ctx.storage.get<OAuthRefreshOwner>(nextKey)) {
          return json({ allowed: false });
        }
        await this.ctx.storage.put({
          [key]: { provider: body.provider, digest: nextDigest },
          [digestKey(body.digest)]: owner,
          [nextKey]: owner,
        });
        return json({ allowed: true, sessionId: owner.sessionId, sessionGeneration: owner.generation });
      }
      if (previous.provider !== body.provider || previous.digest !== body.digest)
        return json({ allowed: false });
      if (body.nextDigest && body.nextDigest !== previous.digest) {
        const nextKey = digestKey(body.nextDigest);
        const nextOwner = await this.ctx.storage.get<OAuthRefreshOwner>(nextKey);
        await this.ctx.storage.put({
          [key]: { provider: previous.provider, digest: body.nextDigest },
          [digestKey(body.digest)]: ownerForDigest(indexed),
          [nextKey]: ownerForDigest(nextOwner),
        });
      } else if (!indexed || (indexed.sessionId === owner.sessionId &&
          Date.parse(indexed.expiresAt) < Date.parse(owner.expiresAt))) {
        await this.ctx.storage.put(digestKey(body.digest), owner);
      }
      return json({ allowed: true, sessionId: owner.sessionId, sessionGeneration: owner.generation });
    }
    if (path === '/disable') {
      if (await knownSessionValidity(body.sessionId) === false || !await cutoffAllows(body)) return invalid();
      // The worker already proved a fresh, non-impersonated account session.
      if (policy.enabled && body.version !== policy.version && body.sessionId !== policy.enrollmentSessionId) return invalid();
      const tickets = await this.ctx.storage.list({ prefix: 'ticket:' });
      await this.ctx.storage.delete(['policy', 'webauthn-user', ...tickets.keys()]);
      await publishPolicy(emptyPolicy());
      return json({ enabled: false, count: 0 });
    }
    if (path === '/issue') {
      if (!['login', 'enroll'].includes(body.mode) || typeof body.origin !== 'string' ||
          typeof body.email !== 'string' || typeof body.sessionId !== 'string' || typeof body.sessionToken !== 'string' || !body.payload) return invalid();
      if (await knownSessionValidity(body.sessionId) === false || !await cutoffAllows(body)) return invalid();
      if (body.mode === 'enroll' && (policy.credentials.length >= MAX_KEYS ||
          (policy.enabled && body.version !== policy.version && body.sessionId !== policy.enrollmentSessionId))) return invalid();
      const tickets = await this.ctx.storage.list<Ticket>({ prefix: 'ticket:', limit: MAX_TICKETS + 1 });
      for (const [key, ticket] of tickets) if (ticket.expires <= Date.now()) await this.ctx.storage.delete(key);
      const live = [...tickets.values()].filter(t => t.expires > Date.now());
      if (live.length >= MAX_TICKETS) return json({ error: 'Too many sign-in attempts. Wait five minutes.' }, 429);
      const nonce = crypto.randomUUID();
      const browserSecret = crypto.randomUUID();
      const pollSecret = crypto.randomUUID();
      const ticket: Ticket = { browserSecret, pollSecret, expires: Date.now() + (body.mode === 'enroll' ? ENROLLMENT_TTL : LOGIN_TTL), attempts: 0,
        mode: body.mode, origin: body.origin, email: body.email, sessionId: body.sessionId, sessionToken: body.sessionToken,
        generation: typeof body.generation === 'string' ? body.generation : undefined,
        policyVersion: policy.version, payload: body.payload };
      if (await knownSessionValidity(ticket.sessionId) === false) return invalid();
      await this.ctx.storage.put(`ticket:${nonce}`, ticket);
      await this.ctx.storage.setAlarm(ticket.expires);
      return json({ nonce, browserSecret, pollSecret });
    }
    const { nonce, secret } = body;
    if (typeof nonce !== 'string' || typeof secret !== 'string') return invalid();
    const key = `ticket:${nonce}`;
    const ticket = await this.ctx.storage.get<Ticket>(key);
    if (!ticket || ticket.expires <= Date.now() || ticket.policyVersion !== policy.version) return invalid();
    if (['/options', '/verify', '/complete'].includes(path) &&
        (await knownSessionValidity(ticket.sessionId) === false || !await cutoffAllows(ticket))) return invalid();
    if (path === '/complete') {
      if (secret !== ticket.pollSecret) return invalid();
      if (!ticket.verified) return json({ pending: true }, 202);
      if (await knownSessionValidity(ticket.sessionId) === false) return invalid();
      if (ticket.mode === 'enroll') await publishPolicy(policy);
      await this.ctx.storage.delete(key);
      return json({ payload: ticket.payload, version: policy.version, mode: ticket.mode });
    }
    if (secret !== ticket.browserSecret) return invalid();
    if (ticket.verified) {
      if (path !== '/verify' || ticket.mode !== 'enroll' || !authority) return invalid();
      await publishPolicy(policy);
      return json({ verified: true });
    }
    if (path === '/options') {
      if (ticket.attempts >= 5) return invalid();
      ticket.attempts++;
      const rpID = policy.rpID ?? (this.env.ENVIRONMENT === 'production' && policy.credentials.length === 0
        ? ACCOUNT_PASSKEY_RP_ID : new URL(ticket.origin).hostname);
      const webauthnUserId = await this.ctx.storage.get<string>('webauthn-user') ?? crypto.randomUUID();
      const options = ticket.mode === 'enroll'
        ? await generateRegistrationOptions({ rpID, rpName: 'Aglit', userName: ticket.email,
            userID: new TextEncoder().encode(webauthnUserId),
            attestationType: 'none', excludeCredentials: policy.credentials.map(c => ({ id: c.id, transports: c.transports })),
            authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' } })
        : await generateAuthenticationOptions({ rpID, userVerification: 'required',
            allowCredentials: policy.credentials.map(c => ({ id: c.id, transports: c.transports })) });
      if (ticket.mode === 'enroll') await this.ctx.storage.put('webauthn-user', webauthnUserId);
      ticket.challenge = options.challenge;
      ticket.challengeExpires = Date.now() + 2 * 60_000;
      await this.ctx.storage.put(key, ticket);
      // Prefer built-in or synced passkeys without excluding security keys.
      // authenticatorAttachment would restrict enrollment rather than just guide it.
      return json({ mode: ticket.mode, options: { ...options, hints: ['client-device', 'hybrid', 'security-key'] } });
    }
    if (path !== '/verify' || !ticket.challenge || !ticket.challengeExpires || ticket.challengeExpires <= Date.now() || !body.credential || typeof body.credential !== 'object') return invalid();
    const challenge = ticket.challenge;
    delete ticket.challenge;
    delete ticket.challengeExpires;
    // Consume before crypto: failed responses cannot replay the same challenge.
    await this.ctx.storage.put(key, ticket);
    try {
      const expected = { expectedChallenge: challenge, expectedOrigin: this.env.ENVIRONMENT === 'production' ? [...ACCOUNT_PASSKEY_WEB_ORIGINS] : ticket.origin,
        expectedRPID: policy.rpID ?? (this.env.ENVIRONMENT === 'production' && policy.credentials.length === 0
          ? ACCOUNT_PASSKEY_RP_ID : new URL(ticket.origin).hostname), requireUserVerification: true };
      if (ticket.mode === 'enroll') {
        // Logout or expiry must revoke enrollment grants before a credential is saved.
        // Policy is checked in this same serialized object; avoid a call back to itself.
        const session = await createAuthorizationService(this.env).validateSession(ticket.sessionToken,
          { allowUnverifiedPasskey: true, throwOnUnavailable: true,
            readPasskeyPolicy: session => policyForSession(session.sessionId, session.passkeyVersion, session.sessionGeneration) });
        if (!session || session.sessionId !== ticket.sessionId || session.email !== ticket.email) return invalid();
        if (policy.credentials.length >= MAX_KEYS) return invalid();
        const result = await verifyRegistrationResponse({ ...expected, response: body.credential as RegistrationResponseJSON });
        if (!result.verified || !result.registrationInfo) return invalid();
        const credential = result.registrationInfo.credential;
        if (policy.credentials.some(c => c.id === credential.id)) return invalid();
        policy.credentials.push({ ...credential, publicKey: Array.from(credential.publicKey) });
        policy.rpID = expected.expectedRPID;
        if (!policy.enabled) {
          policy.enabled = true;
          policy.version = crypto.randomUUID();
          policy.enrollmentSessionId = ticket.sessionId;
        }
      } else {
        const stored = policy.credentials.find(c => c.id === body.credential.id);
        if (!policy.enabled || !stored) return invalid();
        const result = await verifyAuthenticationResponse({ ...expected,
          response: body.credential as AuthenticationResponseJSON,
          credential: { ...stored, publicKey: new Uint8Array(stored.publicKey) } });
        if (!result.verified) return invalid();
        stored.counter = result.authenticationInfo.newCounter;
      }
      if (await knownSessionValidity(ticket.sessionId) === false) return invalid();
      ticket.verified = true;
      ticket.policyVersion = policy.version;
      await this.ctx.storage.put({ policy, [key]: ticket });
    } catch (error) {
      if (this.env.ENVIRONMENT === 'development') console.warn('[PasskeyVerification]', error instanceof Error ? error.message.replace(/[A-Za-z0-9_=-]{24,}/g, '[redacted]') : 'Verification error');
      return json({ error: 'Passkey verification failed. Try again.' }, 400);
    }
    if (ticket.mode === 'enroll') await publishPolicy(policy);
    return json({ verified: true });
  }
  async alarm(): Promise<void> {
    const tickets = await this.ctx.storage.list<Ticket>({ prefix: 'ticket:', limit: MAX_TICKETS + 1 });
    let next = Infinity;
    for (const [key, ticket] of tickets) {
      if (ticket.expires <= Date.now()) await this.ctx.storage.delete(key);
      else next = Math.min(next, ticket.expires);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
}
