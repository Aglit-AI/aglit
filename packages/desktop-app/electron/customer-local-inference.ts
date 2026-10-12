import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, safeStorage } from 'electron';
import { createModelProxyServer } from '../../model-proxy-service/src/server';
import type { LocalModelSessionGrant } from '../../model-proxy-service/src/local-model-dispatch-contract';
import { LocalInferenceKeyStore } from './local-inference-key-store';
import { LocalInferenceDispatch } from './local-inference-dispatch';

/** All dependencies are native composition capabilities, never renderer input. */
export async function createCustomerLocalInference(deps: {
  ownerId: string;
  accountId: string;
  model: string;
  provider: 'codex' | 'grok';
  codexCliPath: string;
  assertOwner: () => Promise<unknown>;
  isManagedHost: () => boolean;
  fleetPublicKeys: readonly string[];
  credential: () => Buffer;
  rotateCredential: (credential: Buffer) => void;
  // Must authenticate through the enrolled guest's consolidated authorization boundary.
  // SSH endpoint identity or claimed request session IDs alone are insufficient.
  authorizeGuestSession: (sessionId: string) => Promise<{ ownerId: string; sessionId: string }>;
}) {
  await deps.assertOwner();
  if (process.platform !== 'darwin' || !app.isReady() || !deps.ownerId || !deps.accountId ||
      !deps.model || !['codex', 'grok'].includes(deps.provider) || !path.isAbsolute(deps.codexCliPath) || !deps.authorizeGuestSession)
    throw new Error('Customer inference unavailable');
  const signerRoot = path.join(app.getPath('userData'), 'protected-local-inference');
  const keyStore = new LocalInferenceKeyStore(signerRoot, safeStorage, deps);
  // An existing signer directory must contain its original identity: never regenerate.
  const signer = fs.existsSync(signerRoot) ? keyStore.load() : keyStore.create();
  const home = fs.mkdtempSync(path.join(signerRoot, 'account-'));
  fs.chmodSync(home, 0o700);
  const authFile = path.join(home, 'auth.json');
  const grants = new Map<string, LocalModelSessionGrant>();
  const resolveGrant = (id: string) => {
    const grant = grants.get(id);
    return grant && grant.expiresAt > Date.now() ? { ...grant } : null;
  };
  const dispatch = new LocalInferenceDispatch({ sign: signer.sign, resolveGrant });
  const server = createModelProxyServer({
    host: '127.0.0.1', port: 0, backend: 'codex', upstreamBaseUrl: null,
    upstreamAuthorization: null, codexCliPath: deps.codexCliPath,
    localSignerPublicKey: signer.publicKey, resolveLocalSessionGrant: resolveGrant,
    localAccountOwners: { [deps.ownerId]: {
      codex: deps.provider === 'codex' ? { [deps.accountId]: home } : {},
      grok: deps.provider === 'grok' ? { [deps.accountId]: home } : {},
    } },
    // Prevent any default HOME credential discovery, including status/catalog paths.
    localAccountScoped: true, codexHomes: [], grokHomes: [],
    grokApiKey: null, localCodexModels: deps.provider === 'codex' ? [deps.model] : [], allowUnsignedRequests: false,
    requestLogPath: null, responsesTransportCacheDir: null,
  });
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const dispose = async () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    dispatch.dispose(); grants.clear(); signer.dispose();
    server.closeAllConnections();
    await new Promise<void>(resolve => { if (!server.listening) resolve(); else server.close(() => resolve()); });
    fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    const credential = deps.credential();
    try { fs.writeFileSync(authFile, credential, { flag: 'wx', mode: 0o600 }); }
    finally { credential.fill(0); }
    await new Promise<void>((resolve, reject) => {
      const failed = () => reject(new Error('Customer inference unavailable'));
      server.once('error', failed);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', failed); resolve(); });
    });
    let checking = false;
    timer = setInterval(() => {
      if (checking || closed) return;
      checking = true;
      void (async () => {
        await deps.assertOwner();
        for (const [id, grant] of grants) {
          try {
            const owner = await deps.authorizeGuestSession(grant.sessionId);
            if (owner.ownerId !== deps.ownerId || owner.sessionId !== grant.sessionId || grant.expiresAt <= Date.now())
              throw new Error('Customer inference denied');
          } catch { dispatch.revoke(id); grants.delete(id); }
        }
      })().catch(() => dispose()).finally(() => { checking = false; });
    }, 1000);
    return {
      // Mount only behind an authenticated, enrolled guest transport. Never raw HTTP/IPC.
      dispatch: async (sessionId: string, requestPath: '/v1/responses' | '/v1/chat/completions', body: Buffer, signal?: AbortSignal) => {
        if (signal?.aborted || !Buffer.isBuffer(body) || body.length > 1024 * 1024) throw new Error('Customer inference denied');
        body = Buffer.from(body);
        await deps.assertOwner();
        const principal = await deps.authorizeGuestSession(sessionId);
        if (closed || principal.ownerId !== deps.ownerId || principal.sessionId !== sessionId)
          throw new Error('Customer inference denied');
        let requestModel: unknown;
        try { requestModel = JSON.parse(body.toString('utf8')).model; } catch {}
        if (requestModel !== deps.model) throw new Error('Customer inference denied');
        await deps.assertOwner();
        const id = randomUUID();
        grants.set(id, { ownerId: deps.ownerId, sessionId, accountId: deps.accountId,
          provider: deps.provider, model: deps.model, expiresAt: Date.now() + 240_000 });
        let prepared: Awaited<ReturnType<LocalInferenceDispatch['prepare']>> | undefined;
        let released = false;
        const release = async () => {
          if (released) return;
          released = true;
          try {
            await deps.assertOwner();
            if (closed) return;
            const handle = fs.openSync(authFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            let credential: Buffer | undefined;
            try {
              const stat = fs.fstatSync(handle);
              if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size < 1 || stat.size > 1024 * 1024)
                throw new Error('Customer inference unavailable');
              credential = fs.readFileSync(handle);
              deps.rotateCredential(credential);
            } finally { credential?.fill(0); fs.closeSync(handle); }
          } finally { prepared?.release(); dispatch.revoke(id); grants.delete(id); }
        };
        try {
          prepared = await dispatch.prepare({ ownerId: deps.ownerId, sessionId, grantId: id, path: requestPath, body });
          const address = server.address();
          if (!address || typeof address === 'string') throw new Error('Customer inference unavailable');
          const response = await fetch(`http://127.0.0.1:${address.port}${requestPath}`, {
            method: 'POST', headers: { ...prepared.headers, 'content-type': 'application/json' },
            body: new Uint8Array(prepared.body), signal: signal ? AbortSignal.any([prepared.signal, signal]) : prepared.signal,
          });
          // Transport must call release in finally after consuming the stream.
          return { response, release };
        } catch { await release().catch(() => undefined); throw new Error('Customer inference unavailable'); }
      },
      // Call after a completed request while owner is still live to retain refreshed OAuth.
      persistRefresh: async () => {
        await deps.assertOwner();
        if (closed) throw new Error('Customer inference unavailable');
        const handle = fs.openSync(authFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        let credential: Buffer | undefined;
        try {
          const stat = fs.fstatSync(handle);
          if (!stat.isFile() || stat.size < 1 || stat.size > 1024 * 1024 || stat.uid !== process.getuid?.())
            throw new Error('Customer inference unavailable');
          credential = fs.readFileSync(handle);
          deps.rotateCredential(credential);
        } finally { credential?.fill(0); fs.closeSync(handle); }
      },
      dispose,
    };
  } catch { await dispose(); throw new Error('Customer inference unavailable'); }
}
