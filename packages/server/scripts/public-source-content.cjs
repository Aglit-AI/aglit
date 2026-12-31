'use strict';
const disabledReviewAccounts = [
  '// Hosted store-review accounts are not part of the self-hosted distribution.',
  'export const INVITE_QA_LOGIN_EMAILS = [] as const;',
  'export type ReviewLoginEnv = unknown;',
  'export const isStoreReviewer = (_env: unknown, _email: string): boolean => false;',
  'export const reviewSessionExpired = (_env: unknown, _email: string): boolean => false;',
  'export const reviewDeviceScope = (_env: unknown, _email: string): Set<string> | undefined => undefined;',
  'export const isNoDeviceReviewLoginEmail = (_env: unknown, _email: string): boolean => false;',
  'export const isInviteQaLoginEmail = (_env: unknown, _email: string): boolean => false;',
  'export const isFixedReviewLoginEmail = (_env: unknown, _email: string): boolean => false;',
  'export const isFixedReviewLoginCode = (_env: unknown, _email: string, _code: string): boolean => false;',
].join('\n') + '\n';
function publicSourceContent(file, bytes) {
  const name = file.replaceAll('\\', '/');
  if (name.endsWith('/public-api/src/worker/review-login-accounts.ts')) return disabledReviewAccounts;
  let text = bytes.toString('utf8');
  if (name.endsWith('/public-api/src/worker/public-api-worker.ts')) {
    let count = 0;
    text = text.replace(/(const DEMO_REQUEST_NOTIFICATION_(?:RECIPIENT|FROM)\s*=\s*)(['"])[^'"\r\n]*\2/g,
      (_, declaration) => { count++; return declaration + "''"; });
    if (count !== 2) throw Error('Public demo-mail projection requires review');
  }
  if (name.endsWith('/public-api/src/worker/notification-capability-worker.ts')) {
    let count = 0;
    text = text.replace(/(workerIdentityEmail:\s*)(['"])[^'"\r\n]*\2/g,
      (_, field) => { count++; return field + "'notifications@service.invalid'"; });
    if (count !== 1) throw Error('Public notification identity projection requires review');
  }
  if (name.endsWith('/public-api/src/worker/email-login-shared.ts')) {
    let count = 0;
    text = text.replace(/(const EMAIL_LOGIN_FROM\s*=\s*)(['"])[^'"\r\n]*\2/g,
      (_, declaration) => { count++; return declaration + "'notifications@service.invalid'"; });
    if (count !== 1) throw Error('Public email sender projection requires review');
  }
  return text;
}
const isPrivateIdentitySource = file => /\/public-api\/src\/worker\/(?:review-login-accounts|public-api-worker|notification-capability-worker|email-login-shared)\.ts$/.test(file.replaceAll('\\','/'));
module.exports = { publicSourceContent, isPrivateIdentitySource };
