import { createHash } from 'node:crypto';
import { AuthProviderError, type AccountAuthIdentity } from './provider-spi';
import type { FederatedLoginEnv } from './federated-login';
import { UserInformationService } from '../core/services/user-information-service';
import { accountPasskeyPolicy } from '../services/passkey-service';
import { deploymentPolicy } from './deployment';

export function federatedSubjectId(identity: AccountAuthIdentity): string {
  if (identity.provider !== 'oidc' || !identity.authority || identity.emailVerified !== true)
    throw new AuthProviderError('invalid_federated_identity');
  const id = createHash('sha256').update(JSON.stringify([identity.authority.issuer, identity.authority.subject])).digest('hex');
  if (id !== identity.userId) throw new AuthProviderError('invalid_federated_identity');
  return id;
}
type Link = {version:1; userId:string; email:string; issuer:string; subject:string};
const key = (identity: AccountAuthIdentity) => 'account-auth/oidc-links/' + federatedSubjectId(identity);
/** Existing atomic object storage owns uniqueness. Never resolve a link from email alone. */
export async function linkedFederatedUser(env: FederatedLoginEnv, identity: AccountAuthIdentity) {
  if (!env.AGLIT_ARTIFACTS) return null;
  const object = await env.AGLIT_ARTIFACTS.get(key(identity));
  if (!object) return null;
  const link = await object.json<Link>();
  if (link.version !== 1 || link.issuer !== identity.authority!.issuer || link.subject !== identity.authority!.subject ||
      link.email !== identity.userEmail.trim().toLowerCase() || typeof link.userId !== 'string')
    throw new AuthProviderError('invalid_federated_account');
  const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
  const user = (await users.getUser(link.userId)).user;
  if (!user || user.id !== link.userId || user.email !== link.email) throw new AuthProviderError('invalid_federated_account');
  return user;
}
export async function linkFederatedAccount(env: FederatedLoginEnv, identity: AccountAuthIdentity, userId: string, email: string) {
  if (!env.AGLIT_ARTIFACTS) throw new AuthProviderError('account_link_unavailable',503);
  federatedSubjectId(identity);
  const policy = deploymentPolicy(env);
  if (!policy.selfHosted || (policy.loginDomains.length && !policy.loginDomains.includes(email.slice(email.lastIndexOf('@') + 1))))
    throw new AuthProviderError('login_domain_not_allowed',403);
  if ((identity.tokenExpiresAt ?? 0) * 1000 <= Date.now()) throw new AuthProviderError('identity_expired');
  if (email !== identity.userEmail.trim().toLowerCase()) throw new AuthProviderError('account_link_mismatch',403);
  const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
  const user = (await users.getUser(userId)).user;
  if (!user || user.id !== userId || user.email !== email) throw new AuthProviderError('account_link_mismatch',403);
  if (!(await accountPasskeyPolicy(env,email)).allowed) throw new AuthProviderError('additional_verification_required',403);
  const link:Link = {version:1,userId,email,issuer:identity.authority!.issuer,subject:identity.authority!.subject};
  const created = await env.AGLIT_ARTIFACTS.put(key(identity),JSON.stringify(link),{onlyIf:{etagDoesNotMatch:'*'}});
  if (!created) {
    const existing = await linkedFederatedUser(env,identity);
    if (existing?.id !== userId) throw new AuthProviderError('identity_already_linked',409);
  }
}

/** Only configured names and same-origin paths enter the page; identity proofs stay HttpOnly. */
export function accountLinkPage(providerId:string, nonce:string, loginUrl:string):string {
  const path = JSON.stringify('/auth/providers/' + providerId + '/link');
  return `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect your sign-in | Aglit</title><style>body{font:16px/1.6 system-ui,sans-serif;margin:0;padding:32px 24px;color:#171717;background:#fafafa}main{max-width:400px;margin:6vh auto;padding:28px;background:white;border:1px solid #e5e5e5;border-radius:16px}h1{font-size:24px;line-height:1.25}button,a{box-sizing:border-box;display:block;width:100%;margin-top:24px;padding:12px 16px;border:0;border-radius:8px;background:#171717;color:white;text-align:center;text-decoration:none;font:inherit}button{cursor:pointer}button:disabled{opacity:.6}[hidden]{display:none}</style></head><body><main><h1>Connect your sign-in</h1><p id="message" role="status">Checking your existing account…</p><button id="confirm" hidden>Connect sign-in</button><a id="login" href="${loginUrl.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')}" hidden>Sign in to existing account</a><a href="${loginUrl.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')}">Cancel</a></main><script nonce="${nonce}">
const endpoint=${path},message=document.getElementById('message'),button=document.getElementById('confirm'),login=document.getElementById('login');
(async()=>{try{const response=await fetch(endpoint,{credentials:'same-origin'});if(response.status===401){message.textContent='This email already has an Aglit account. Sign in using your existing method, then choose this provider again to connect it.';login.hidden=false;return;}if(!response.ok)throw Error('Sign in to the matching existing account, then try this provider again.');const review=await response.json();message.textContent='Connect '+review.displayName+' to '+review.email+'? You can then use it to sign in to your existing account.';button.textContent='Connect '+review.displayName;button.hidden=false;button.onclick=async()=>{button.disabled=true;try{const result=await fetch(endpoint,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-AGLIT-CSRF':review.csrfToken},body:JSON.stringify({confirm:true})});if(!result.ok)throw Error('Could not connect this sign-in. Sign in to your existing account and try again.');const completed=await result.json();const target=new URL(completed.redirectUrl,location.origin);if(target.origin!==location.origin)throw Error('Invalid sign-in destination');if(completed.native){message.textContent='Sign-in complete. Return to Aglit. You can close this tab.';button.hidden=true;}else location.replace(target.href);}catch(error){message.textContent=error.message;button.disabled=false;}};}catch(error){message.textContent=error.message;login.hidden=false;}})();
</script></body></html>`;
}
