/** Private native capability. A local OS owner/selected account never becomes a backend role. */
export function createCustomerNativeBrowserAuthority(deps: {
  ownerId: string; accountId: string; signal: AbortSignal;
  assertLive(): Promise<void>; assertOwner(): Promise<unknown>;
  authorizeGuestSession(sessionId: string): Promise<{ ownerId: string; sessionId: string }>;
  credential(): Buffer|Promise<Buffer>;
  refreshCredential?():Promise<boolean>;
}) {
  let closed = false;
  const affinities = new Map<string, string>();
  const live = async () => {
    if (closed || deps.signal.aborted) throw new Error('Customer browser authority revoked');
    await deps.assertLive(); await deps.assertOwner();
  };
  return {
    close() { closed = true; affinities.clear(); },
    async dispatch(requestPath: string, guestSessionId: string, affinityId: string, signal: AbortSignal): Promise<Response> {
      await live();
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(guestSessionId) || !/^[A-Za-z0-9._-]{1,128}$/.test(affinityId))
        throw new Error('Native browser session unavailable');
      // Affinity is routing context only. Verify the real configured agent session through
      // its private SDK boundary before reading an account or issuing any upstream request.
      const authority = await deps.authorizeGuestSession(guestSessionId);
      if (authority.ownerId !== deps.ownerId || authority.sessionId !== guestSessionId)
        throw new Error('Native browser guest authorization unavailable');
      const bound = affinities.get(affinityId);
      if ((bound && bound !== guestSessionId) || (!bound && affinities.size >= 128))
        throw new Error('Native browser affinity scope unavailable');
      affinities.set(affinityId, guestSessionId);
      const url = new URL(requestPath, 'https://chatgpt.com');
      const identity = url.pathname === '/backend-api/aura/identity';
      const site = url.pathname === '/backend-api/aura/site_status';
      if (url.origin !== 'https://chatgpt.com' || url.username || url.password || url.hash ||
          (!identity && !site) || requestPath.length > 32768 || !requestPath.startsWith('/backend-api/aura/'))
        throw new Error('Unsupported native browser request');
      const keys = [...url.searchParams.keys()];
      if ((identity && keys.length) || new Set(keys).size !== keys.length ||
          keys.some(key => !['site_url', 'url_request_source', 'conversation_id', 'turn_id'].includes(key)))
        throw new Error('Unsupported native browser query');
      if (site) {
        const requested = url.searchParams.get('site_url');
        if (!requested || requested.length > 8192 ||
            !/^codex_browser_use(?::[A-Za-z0-9_-]{1,64})?$/.test(url.searchParams.get('url_request_source') ?? ''))
          throw new Error('Invalid native browser site policy');
        const target = new URL(requested);
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash)
          throw new Error('Invalid native browser site policy');
        for (const key of ['conversation_id', 'turn_id']) {
          const value = url.searchParams.get(key);
          if (value !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('Invalid native browser attribution');
        }
      }
      await live();
      const request=async()=>{
      const credential = await deps.credential();
      let account: { tokens?: { access_token?: unknown; account_id?: unknown }; auth_mode?: unknown; OPENAI_API_KEY?: unknown };
      try {
        if (credential.length < 1 || credential.length > 1024 * 1024) throw new Error('Browser account unavailable');
        account = JSON.parse(credential.toString('utf8'));
      } finally { credential.fill(0); }
      const access = account?.tokens?.access_token;
      const accountId = account?.tokens?.account_id;
      if ((account.auth_mode !== undefined && account.auth_mode !== 'chatgpt') || account.OPENAI_API_KEY ||
          typeof access !== 'string' || !access || access.length > 65536 || /[\x00-\x20\x7f]/.test(access) ||
          (accountId !== undefined && (typeof accountId !== 'string' || !accountId || accountId.length > 256 || /[\x00-\x20\x7f]/.test(accountId))))
        throw new Error('Approved ChatGPT browser account unavailable');
      return fetch(url, { method: 'GET', redirect: 'error',
        headers: { authorization: 'Bearer ' + access, accept: 'application/json', 'accept-encoding': 'identity',
          ...(typeof accountId === 'string' ? { 'chatgpt-account-id': accountId } : {}) },
        signal: AbortSignal.any([deps.signal, signal, AbortSignal.timeout(20000)]) });
      };
      let response=await request();
      if(response.status===401&&deps.refreshCredential){
        await response.body?.cancel();await live();
        if(!await deps.refreshCredential())throw new Error('Original guest ChatGPT session unavailable');
        await live();response=await request();
      }
      const chunks: Uint8Array[] = []; let size = 0;
      if (response.body) {
        const reader = response.body.getReader();
        try {
          while (true) {
            const next = await reader.read(); if (next.done) break;
            size += next.value.length;
            if (size > 1024 * 1024) { await reader.cancel(); throw new Error('Native browser response exceeds limit'); }
            chunks.push(next.value);
          }
        } finally { reader.releaseLock(); }
      }
      await live();
      const headers = new Headers();
      for (const key of ['content-type', 'cache-control', 'www-authenticate', 'retry-after']) {
        const value = response.headers.get(key); if (value) headers.set(key, value);
      }
      // Preserve genuine status/body, including rejection or challenge. Never synthesize
      // identity, entitlement, app approval or site policy from local account identifiers.
      return new Response([204, 205, 304].includes(response.status) ? null : Buffer.concat(chunks),
        { status: response.status, statusText: response.statusText, headers });
    },
  };
}
