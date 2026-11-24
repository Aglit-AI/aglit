import { ACCOUNT_PASSKEY_RP_ID, ACCOUNT_PASSKEY_WEB_ORIGINS } from '@aglit-ai/types';
import { createAuthorizationService } from '../services/authorization-service';
import { publishSessionPolicy, registerAccountSession, readKnownAccountSessionValidity } from '../services/session-authority';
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
type Ticket = {
  browserSecret: string; pollSecret: string; expires: number; attempts: number;
  mode: 'login' | 'enroll'; origin: string; email: string; sessionId: string; sessionToken: string;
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
    const publishPolicy = async (current: Policy) => {
      if (authority && accountId)
        await publishSessionPolicy(authority, accountId, current.version, current.enrollmentSessionId);
    };
    const policyForSession = async (sessionId: unknown, version: unknown) => {
      const sessionValid = authority && accountId && typeof sessionId === 'string' &&
        sessionId.length > 0 && sessionId.length <= 256
        ? await readKnownAccountSessionValidity(authority, accountId, sessionId) : undefined;
      return { enabled: policy.enabled, version: policy.version, count: policy.credentials.length,
        allowed: sessionValid !== false && (!policy.enabled || version === policy.version || sessionId === policy.enrollmentSessionId),
        ...(sessionValid === undefined ? {} : { sessionValid }) };
    };
    if (path === '/session') {
      if (!authority || !accountId || typeof body.sessionId !== 'string' ||
          !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= Date.now()) return invalid();
      await publishPolicy(policy);
      await registerAccountSession(authority, accountId, body.sessionId, body.expiresAt);
      return json({ registered: true });
    }
    if (path === '/policy') {
      // Reconcile an interrupted enrollment before reporting its current policy.
      await publishPolicy(policy);
      return json(await policyForSession(body.sessionId, body.version));
    }
    if (path === '/disable') {
      if ((await policyForSession(body.sessionId, body.version)).sessionValid === false) return invalid();
      // The worker already proved a fresh, non-impersonated account session.
      if (policy.enabled && body.version !== policy.version && body.sessionId !== policy.enrollmentSessionId) return invalid();
      await this.ctx.storage.put('policy', emptyPolicy());
      await this.ctx.storage.deleteAll();
      await publishPolicy(emptyPolicy());
      return json({ enabled: false, count: 0 });
    }
    if (path === '/issue') {
      if (!['login', 'enroll'].includes(body.mode) || typeof body.origin !== 'string' ||
          typeof body.email !== 'string' || typeof body.sessionId !== 'string' || typeof body.sessionToken !== 'string' || !body.payload) return invalid();
      if ((await policyForSession(body.sessionId, body.version)).sessionValid === false) return invalid();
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
        policyVersion: policy.version, payload: body.payload };
      if ((await policyForSession(ticket.sessionId, undefined)).sessionValid === false) return invalid();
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
        (await policyForSession(ticket.sessionId, undefined)).sessionValid === false) return invalid();
    if (path === '/complete') {
      if (secret !== ticket.pollSecret) return invalid();
      if (!ticket.verified) return json({ pending: true }, 202);
      if (ticket.mode === 'enroll') await publishPolicy(policy);
      if ((await policyForSession(ticket.sessionId, undefined)).sessionValid === false) return invalid();
      await this.ctx.storage.delete(key);
      if ((await policyForSession(ticket.sessionId, undefined)).sessionValid === false) return invalid();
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
      if ((await policyForSession(ticket.sessionId, undefined)).sessionValid === false) return invalid();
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
            // This server-owned callback uses the current serialized policy; never re-enter this same object.
            readPasskeyPolicy: session => policyForSession(session.sessionId, session.passkeyVersion) });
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
      if ((await policyForSession(ticket.sessionId, undefined)).sessionValid === false) return invalid();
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
