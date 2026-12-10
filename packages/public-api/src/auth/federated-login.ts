import { createHash } from 'node:crypto';
import type { KVNamespace } from '@cloudflare/workers-types';
import { UserInformationService } from '../core/services/user-information-service';
import { createAuthorizationService, type SessionPrincipal } from '../services/authorization-service';
import { accountPasskeyPolicy, type PasskeyEnv } from '../services/passkey-service';
import { provisionLoginTeam } from '../worker/team-access-catalog';
import type { TeamAccessEnv } from '../worker/team-access-state';
import { accountLoginAllowed } from '../worker/account-login-access';
import { deploymentPolicy, selfHostedIdentityProvisioningAllowed, type DeploymentEnv } from './deployment';
import { AuthProviderError, type AccountAuthIdentity } from './provider-spi';
import { linkedFederatedUser } from './federated-account-link';

export type FederatedLoginEnv = DeploymentEnv & PasskeyEnv & TeamAccessEnv & {
  AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?:string;
  __aglitReportLogin?: (email: string) => Promise<void>;
  __aglitLoginReporting?: { enabled: boolean; localRetentionDays: number; remoteCollector: boolean };
  AGLIT_ARTIFACTS?: import('@cloudflare/workers-types').R2Bucket;
  USER_REGISTRY: KVNamespace; USER_SESSIONS: KVNamespace; EMAIL_TO_USER_ID?: KVNamespace;
};
/** The issuer/subject pair owns the account. Email never links an OIDC identity
 * to a preexisting account or grants device/team membership. */
export async function completeFederatedLogin(
  env: FederatedLoginEnv, identity: AccountAuthIdentity, persistentNative = false, principal: SessionPrincipal | null = 'human'
) {
  const policy = deploymentPolicy(env);
  if (!policy.selfHosted || identity.provider !== 'oidc' || !identity.authority) throw new AuthProviderError('invalid_federated_identity');
  const subjectId = createHash('sha256').update(JSON.stringify([identity.authority.issuer, identity.authority.subject])).digest('hex');
  if (subjectId !== identity.userId) throw new AuthProviderError('invalid_federated_identity');
  const email = identity.userEmail.trim().toLowerCase();
  const domain = email.slice(email.lastIndexOf('@') + 1);
  if (policy.loginDomains.length && !policy.loginDomains.includes(domain)) throw new AuthProviderError('login_domain_not_allowed', 403);
  const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID, env.TEAM_ACCESS_STATE);
  const internalId = 'oidc_' + subjectId;
  const linked = await linkedFederatedUser(env, identity);
  const byEmail = await users.getUserByEmail(email);
  if (!linked && byEmail && byEmail.id !== internalId) throw new AuthProviderError('explicit_account_link_required', 409);
  let user = linked ?? (await env.USER_REGISTRY.get('user:' + internalId) ? (await users.getUser(internalId)).user : null);
  if (!user) {
    if (!selfHostedIdentityProvisioningAllowed(env, email, identity.emailVerified === true) && !await accountLoginAllowed(env, email))
      throw new AuthProviderError('invitation_required', 403);
    user = (await users.createUser({ email, firstName: identity.firstName ?? '', lastName: identity.lastName ?? '', provider: 'oidc' }, 'oidc', subjectId, identity.emailVerified === true)).user;
  } else if (!linked && (user.provider !== 'oidc' || user.id !== internalId)) {
    throw new AuthProviderError('invalid_federated_account');
  } else if (user.email !== email) {
    // Local second factors and membership may still be bound to the prior
    // email. Migrate them explicitly instead of silently changing that scope.
    throw new AuthProviderError('explicit_email_change_required',409);
  }
  // Existing local second-factor policy remains authoritative. The OIDC browser
  // callback does not bypass enrolled Aglit passkeys or issue a partial session.
  if (!(await accountPasskeyPolicy(env, email)).allowed) throw new AuthProviderError('additional_verification_required', 403);
  const auth = createAuthorizationService(env);
  const expires = Math.min(Date.now() + 3600000, (identity.tokenExpiresAt ?? 0) * 1000);
  if (expires <= Date.now()) throw new AuthProviderError('identity_expired');
  const session = await auth.createSession(user, { persistentNative, principal: principal ?? undefined });
  await provisionLoginTeam(env, session);
  if (!persistentNative) session.expiresAt = new Date(expires).toISOString();
  return { auth, session, cookieValue: auth.toSessionCookieValue(session), maxAge: Math.max(1, Math.floor((expires-Date.now())/1000)) };
}
