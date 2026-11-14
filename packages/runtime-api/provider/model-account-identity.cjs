'use strict';
const { createHash } = require('node:crypto');
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
/** Presentation identity only. Never authorizes a credential or a device. */
function modelAccountKey(ownerId, provider, auth) {
  if (!text(ownerId) || !text(provider) || !auth || auth.OPENAI_API_KEY) return undefined;
  const tokens = [auth.tokens?.id_token, auth.tokens?.access_token, auth.id_token, auth.access_token, auth.auth?.id_token, auth.auth?.access_token, auth.key];
  for (const token of tokens) {
    if (typeof token !== 'string' || token.length > 65536) continue;
    try {
      const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      const openai = claims['https://api.openai.com/auth'];
      const subject = provider === 'codex' ? text(openai?.chatgpt_user_id) ?? text(openai?.user_id) ?? text(claims.sub) : text(claims.sub);
      const workspace = provider === 'codex' ? text(auth.tokens?.account_id) ?? text(openai?.chatgpt_account_id) : '';
      const issuer = text(claims.iss);
      if (!subject || !issuer || provider === 'codex' && !workspace) continue;
      return createHash('sha256').update(JSON.stringify([ownerId, provider, issuer, subject, workspace])).digest('hex');
    } catch { /* Unknown identity stays separate; email alone never merges accounts. */ }
  }
}
module.exports = { modelAccountKey };
