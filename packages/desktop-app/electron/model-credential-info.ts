/** Presentation only. Claims do not admit an account or grant device access. */
export function modelCredentialEmail(value: unknown): string | null {
  const auth = value as any;
  const email = (value: unknown) => typeof value === 'string' && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
  for (const candidate of [auth?.email, auth?.auth?.email, auth?.account?.email]) {
    const found = email(candidate); if (found) return found;
  }
  for (const token of [auth?.tokens?.id_token, auth?.tokens?.access_token, auth?.auth?.id_token, auth?.auth?.access_token, auth?.id_token, auth?.access_token, auth?.key]) {
    if (typeof token !== 'string' || token.length > 65536) continue;
    try {
      const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      const found = email(claims.email) ?? email(claims['https://api.openai.com/profile']?.email);
      if (found) return found;
    } catch { /* Missing identity metadata remains null. */ }
  }
  return null;
}

/** Query only the issuer of the already-admitted Grok CLI credential. */
export async function grokCredentialEmail(accessToken: string): Promise<string | null> {
  try {
    const claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8'));
    if (claims.iss !== 'https://auth.x.ai' || typeof claims.sub !== 'string' || !claims.sub) return null;
    const response = await fetch('https://auth.x.ai/oauth2/userinfo', {
      headers: { Authorization: 'Bearer ' + accessToken },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const identity = await response.json();
    return identity && typeof identity === 'object' && 'sub' in identity && identity.sub === claims.sub &&
      'email_verified' in identity && identity.email_verified === true ? modelCredentialEmail(identity) : null;
  } catch {
    return null;
  }
}
