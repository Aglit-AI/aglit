/** Provider refresh protocol only. The native owner retains file custody and writes. */
export function createOriginalGrokCredentialReader(deps: {
  record: string; assertOwner(): Promise<unknown>; read(): Promise<Buffer>;
  rotate(expected: Buffer, replacement: Buffer): Promise<void>; fetch?: typeof fetch;
}) {
  let pending: Promise<void> | undefined;
  const claims = (token: string) => {
    try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); }
    catch { throw Error('Original Grok account refresh unavailable'); }
  };
  const email = (value: unknown) => typeof value === 'string' && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value.toLowerCase() : undefined;
  const refresh = async () => {
    await deps.assertOwner();
    const bytes = await deps.read(); let replacement: Buffer | undefined;
    try {
      const value = JSON.parse(bytes.toString('utf8')), record = value[deps.record];
      if (!record || record.oidc_issuer !== 'https://auth.x.ai' || typeof record.key !== 'string')
        throw Error('Original Grok account refresh unavailable');
      const original = claims(record.key);
      if (typeof original.exp === 'number' && original.exp * 1000 > Date.now() + 60000) return;
      if (typeof record.refresh_token !== 'string' || !record.refresh_token ||
          record.oidc_client_id !== 'b1a00492-073a-47ea-816f-4c329264a828')
        throw Error('Original Grok account refresh unavailable');
      const response = await (deps.fetch ?? fetch)('https://auth.x.ai/oauth2/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: record.refresh_token,
          client_id: record.oidc_client_id }),
      });
      if (!response.ok) { await response.body?.cancel(); throw Error('Original Grok account refresh unavailable'); }
      const text = await response.text();
      if (text.length > 131072) throw Error('Original Grok account refresh unavailable');
      const result = JSON.parse(text);
      if (typeof result.access_token !== 'string' || !result.access_token || result.access_token.length > 65536 ||
          /[\x00-\x20\x7f]/.test(result.access_token)) throw Error('Original Grok account refresh unavailable');
      const next = claims(result.access_token);
      const priorEmail = email(original.email) ?? email(record.email);
      const idToken = result.id_token;
      let nextEmail = email(next.email);
      if (idToken !== undefined) {
        if (typeof idToken !== 'string' || !idToken || idToken.length > 65536 || /[\x00-\x20\x7f]/.test(idToken))
          throw Error('Original Grok account refresh unavailable');
        const identity = claims(idToken);
        if (identity.iss !== next.iss || identity.sub !== next.sub ||
            nextEmail && email(identity.email) && nextEmail !== email(identity.email))
          throw Error('Original Grok account refresh unavailable');
        nextEmail ??= email(identity.email);
      }
      if (!Number.isFinite(next.exp) || next.exp * 1000 <= Date.now() + 30000 ||
          original.sub !== undefined && next.sub !== original.sub ||
          original.iss !== undefined && next.iss !== original.iss ||
          priorEmail && nextEmail && nextEmail !== priorEmail)
        throw Error('Original Grok account refresh unavailable');
      const refreshToken = result.refresh_token === undefined ? record.refresh_token : result.refresh_token;
      if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 65536)
        throw Error('Original Grok account refresh unavailable');
      value[deps.record] = { ...record, key: result.access_token, refresh_token: refreshToken,
        ...(idToken === undefined ? {} : { id_token: idToken }),
        expires_at: new Date(next.exp * 1000).toISOString() };
      replacement = Buffer.from(JSON.stringify(value));
      await deps.assertOwner(); await deps.rotate(bytes, replacement); await deps.assertOwner();
    } catch { throw Error('Original Grok account refresh unavailable'); }
    finally { bytes.fill(0); replacement?.fill(0); }
  };
  return async (): Promise<Buffer> => {
    if (!pending) pending = refresh().finally(() => { pending = undefined; });
    await pending; await deps.assertOwner(); return deps.read();
  };
}
