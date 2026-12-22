import type { KVNamespace } from '@cloudflare/workers-types';
import { UserInformationService } from '../core/services/user-information-service';
import { teamsForEmail } from './team-access-catalog';
import { requestTeamPolicy, type TeamAccessEnv } from './team-access-state';
import { isFixedReviewLoginEmail } from './review-login-accounts';

type Env = TeamAccessEnv & {
  USER_REGISTRY?: KVNamespace; EMAIL_TO_USER_ID?: KVNamespace;
  AGLIT_APP_REVIEW_LOGIN_EMAILS?: string; AGLIT_APP_REVIEW_LOGIN_CODE?: string;
  AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT?: string;
  AGLIT_INVITE_QA_LOGIN_ACCOUNTS?: string; ENVIRONMENT?: string;
};
/** Existing accounts can sign in; creating an account requires an explicit invitation. */
export async function accountLoginAllowed(env: Env, email: string): Promise<boolean> {
  if (isFixedReviewLoginEmail(env, email)) return true;
  if (env.USER_REGISTRY && env.EMAIL_TO_USER_ID) {
    const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
    if (await users.getUserByEmail(email)) return true;
  }
  for (const team of await teamsForEmail(env, email)) {
    if (await requestTeamPolicy(env, team, { action: 'mine', email })) return true;
  }
  return false;
}
