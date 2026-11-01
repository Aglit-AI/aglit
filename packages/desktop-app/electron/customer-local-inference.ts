import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import type {CustomerCodexSession} from './customer-codex-session';
import type {CustomerGrokSession} from './customer-grok-session';
import { CodexAccountAuthorizationError, readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import { accountModelDefault } from '../../host-setup-shared/src/contracts/account-model-default';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { app, safeStorage } from 'electron';
import { createModelProxyServer } from '../../model-proxy-service/src/server';
import { startOAuthProxyLibrary } from '../../model-proxy-service/src/oauth-proxy-library';
import type { LocalModelSessionGrant } from '../../model-proxy-service/src/local-model-dispatch-contract';
import { LocalInferenceKeyStore } from './local-inference-key-store';
import { LocalInferenceDispatch } from './local-inference-dispatch';

/** All dependencies are native composition capabilities, never renderer input. */
export async function createCustomerLocalInference(deps: {
  ownerId: string;
  accountId: string;
  model: string;
  provider: 'codex' | 'grok' | 'muse' | 'antigravity' | 'claude';
  codexCliPath: string;
  /** Native admitted resource only; never a renderer or HTTP input. */
  oauthLibraryPath?: string;
  assertOwner: () => Promise<unknown>;
  isManagedHost: () => boolean;
  fleetPublicKeys?: readonly string[];
  credential: () => Buffer;
  rotateCredential: (credential: Buffer) => void;
  /** Held native guest refresh owner; never renderer or HTTP input. */
  codexSession?:CustomerCodexSession;
  /** Shared native pinned helper for this original Grok account. */
  grokSession?:CustomerGrokSession;
  // Must authenticate through the enrolled guest's consolidated authorization boundary.
  // SSH endpoint identity or claimed request session IDs alone are insufficient.
  authorizeGuestSession: (sessionId: string) => Promise<{ ownerId: string; sessionId: string }>;
}) {
  await deps.assertOwner();
  if (process.platform !== 'darwin' || !app.isReady() || !deps.ownerId || !deps.accountId ||
      !deps.model || !['codex', 'grok', 'muse', 'antigravity', 'claude'].includes(deps.provider) || !path.isAbsolute(deps.codexCliPath) || !deps.authorizeGuestSession)
    throw new Error('Customer inference unavailable');
  let usesLibrary = false;
  const originalCredential = deps.credential();
  try {
    if (!Buffer.isBuffer(originalCredential) || originalCredential.length > 1048576) throw new Error('Customer inference unavailable');
    try { usesLibrary = JSON.parse(originalCredential.toString('utf8'))?.kind === 'aglit-oauth-library-credential-v1'; } catch {}
  } finally { originalCredential.fill(0); }
  if (!usesLibrary && deps.provider !== 'codex' && deps.provider !== 'grok') throw new Error('Provider OAuth login required');
  if(deps.codexSession&&(deps.provider!=='codex'||usesLibrary))throw new Error('Original guest Codex session required');
  if(deps.grokSession&&(deps.provider!=='grok'||!usesLibrary))throw new Error('Original guest Grok session required');
  const sourceDevelopment=process.env.NODE_ENV==='development'&&process.env.AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER==='1';
  const signerRoot = path.join(app.getPath('userData'),sourceDevelopment?'protected-local-inference-source-development':'protected-local-inference');
  const keyStore = new LocalInferenceKeyStore(signerRoot, safeStorage, {...deps,customerNative:true,fleetPublicKeys:[]});
  // An existing signer directory must contain its original identity: never regenerate.
  const signer = fs.existsSync(signerRoot) ? keyStore.load() : keyStore.create();
  const home = deps.codexSession?.home??fs.mkdtempSync(path.join(signerRoot, 'account-'));
  if(!deps.codexSession)fs.chmodSync(home, 0o700);
  const authFile = path.join(home, 'auth.json');
  const ownerSessions = new Set<string>();
  let unmountModelConnection: (() => void) | undefined;
  const grants = new Map<string, LocalModelSessionGrant>();
  const resolveGrant = (id: string) => {
    const grant = grants.get(id);
    return grant && grant.expiresAt > Date.now() ? { ...grant } : null;
  };
  const dispatch = new LocalInferenceDispatch({ sign: signer.sign, resolveGrant });
  const libraryLifetime = new AbortController();
  let library: Pick<Awaited<ReturnType<typeof startOAuthProxyLibrary>>,'models'|'dispatch'|'persistRefresh'|'close'> | undefined;
  const admittedCodexModels: string[] = [];
  const server = createModelProxyServer({
    host: '127.0.0.1', port: 0, backend: 'codex', upstreamBaseUrl: null,
    upstreamAuthorization: null, codexCliPath: deps.codexCliPath,
    localSignerPublicKey: signer.publicKey, resolveLocalSessionGrant: resolveGrant,
    ...(usesLibrary ? { localOAuthAccount: { ownerId: deps.ownerId, accountId: deps.accountId, provider: deps.provider,
      library: { dispatch: async (body: Buffer, signal?: AbortSignal) => {
        if (!library) throw new Error('Provider OAuth connection unavailable');
        return library.dispatch(body, signal);
      } } } } : {}),
    localAccountOwners: { [deps.ownerId]: {
      codex: deps.provider === 'codex' ? { [deps.accountId]: home } : {},
      grok: deps.provider === 'grok' ? { [deps.accountId]: home } : {},
    } },
    // Prevent any default HOME credential discovery, including status/catalog paths.
    localAccountScoped: true, codexHomes: [], grokHomes: [],
    ...(deps.codexSession?{localCodexRefresh:{home,refresh:()=>deps.codexSession!.refresh()}}:{}),
    grokApiKey: null, localCodexModels: admittedCodexModels, allowUnsignedRequests: false,
    requestLogPath: null, responsesTransportCacheDir: null,
  });
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const dispose = async () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    unmountModelConnection?.(); ownerSessions.clear();
    dispatch.dispose(); grants.clear(); signer.dispose();
    libraryLifetime.abort();
    server.closeAllConnections();
    await new Promise<void>(resolve => { if (!server.listening) resolve(); else server.close(() => resolve()); });
    if(!deps.grokSession)await library?.close();
    if(!deps.codexSession)fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    const credential = deps.credential();
    try {
      if(deps.grokSession){await deps.grokSession.assertCurrent();library=deps.grokSession;}
      else if (usesLibrary) library = await startOAuthProxyLibrary({ provider: deps.provider,
        executable: deps.oauthLibraryPath ?? path.join(process.resourcesPath, 'cli-proxy-api', 'cli-proxy-api'),
        profileRoot: signerRoot, credential, signal: libraryLifetime.signal, assertOwner: deps.assertOwner,
        persistCredential: async bytes => { await deps.assertOwner(); deps.rotateCredential(bytes); },
      });
      else if(!deps.codexSession)fs.writeFileSync(authFile, credential, { flag: 'wx', mode: 0o600 });
    }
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
            const owner = ownerSessions.has(grant.sessionId)
              ? { ownerId: deps.ownerId, sessionId: grant.sessionId } : await deps.authorizeGuestSession(grant.sessionId);
            if (owner.ownerId !== deps.ownerId || owner.sessionId !== grant.sessionId || grant.expiresAt <= Date.now())
              throw new Error('Customer inference denied');
          } catch { dispatch.revoke(id); grants.delete(id); }
        }
      })().catch(() => dispose()).finally(() => { checking = false; });
    }, 1000);
    const catalog = async (): Promise<{ models: { id: string; name: string }[]; defaultModel: string | null }> => {
      await deps.assertOwner();
      if (closed) throw new Error('Customer inference unavailable');
      if (!library) {
        if (deps.provider !== 'codex') {
          const models = [{ id: deps.model, name: deps.model }];
          return { models, defaultModel: accountModelDefault(deps.provider, models) };
        }
        for(let attempt=0;;attempt++){
          const credential=deps.codexSession?await deps.codexSession.credential():deps.credential();
          try {
            const view = await readCodexAccountModels(credential, libraryLifetime.signal, deps.assertOwner);
            if (closed) throw new Error('Customer inference unavailable');
            admittedCodexModels.splice(0, admittedCodexModels.length, ...view.models.map(model => model.id));
            return view;
          } catch(error) {
            if(attempt!==0||!deps.codexSession||!(error instanceof CodexAccountAuthorizationError)||!await deps.codexSession.refresh())throw error;
          } finally { credential.fill(0); }
        }
      }
      const view = await library.models();
      await deps.assertOwner();
      if (closed) throw new Error('Customer inference unavailable');
      return view.status === 'connected' ? { models: view.models,
        defaultModel: view.defaultModel ?? accountModelDefault(deps.provider, view.models) } : { models: [], defaultModel: null };
    };
    const models = async () => (await catalog()).models;
    const endpoint = {
      catalog,
      models,
      // Mount only behind an authenticated, enrolled guest transport. Never raw HTTP/IPC.
      dispatch: async (sessionId: string, requestPath: '/v1/responses' | '/v1/chat/completions', body: Buffer, signal?: AbortSignal) => {
        if (signal?.aborted || !Buffer.isBuffer(body) || body.length > 1024 * 1024) throw new Error('Customer inference denied');
        body = Buffer.from(body);
        await deps.assertOwner();
        const principal = ownerSessions.has(sessionId) ? { ownerId: deps.ownerId, sessionId } : await deps.authorizeGuestSession(sessionId);
        if (closed || principal.ownerId !== deps.ownerId || principal.sessionId !== sessionId)
          throw new Error('Customer inference denied');
        let requestModel: unknown;
        try { requestModel = JSON.parse(body.toString('utf8')).model; } catch {}
        if (typeof requestModel !== 'string' || !(await models()).some(model => model.id === requestModel))
          throw new Error('Customer inference denied');
        await deps.assertOwner();
        const id = randomUUID();
        grants.set(id, { ownerId: deps.ownerId, sessionId, accountId: deps.accountId,
          provider: deps.provider, model: requestModel, expiresAt: Date.now() + 240_000 });
        let prepared: Awaited<ReturnType<LocalInferenceDispatch['prepare']>> | undefined;
        let released = false;
        const release = async () => {
          if (released) return;
          released = true;
          try {
            await deps.assertOwner();
            if (closed) return;
            if (library) { await library.persistRefresh(); return; }
            if(deps.codexSession){await deps.codexSession.assertCurrent();return;}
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
        if (library) { await library.persistRefresh(); return; }
        if(deps.codexSession){await deps.codexSession.assertCurrent();return;}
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
    const connectionId = 'local:' + deps.provider + ':' + deps.accountId;
    unmountModelConnection = mountLocalModelConnection(deps.ownerId, connectionId, async () => {
      await deps.assertOwner();
      const view = await catalog();
      const credential = deps.credential();
      let accountRevision: string;
      try { accountRevision = createHash('sha256').update(credential).digest('hex'); }
      finally { credential.fill(0); }
      return { id: connectionId, name: deps.provider + ' account', kind: 'local', available: view.models.length > 0,
        accountRevision,
        models: view.models.map(model => ({ ...model, provider: deps.provider })),
        async dispatch(request, signal) {
          await deps.assertOwner();
          const sessionId = randomUUID(); ownerSessions.add(sessionId);
          try {
            const result = await endpoint.dispatch(sessionId, '/v1/responses', Buffer.from(JSON.stringify(request)), signal);
            return { response: result.response, release: async () => { try { await result.release(); } finally { ownerSessions.delete(sessionId); } } };
          } catch (error) { ownerSessions.delete(sessionId); throw error; }
        },
      };
    }, libraryLifetime.signal);
    return endpoint;
  } catch { await dispose(); throw new Error('Customer inference unavailable'); }
}
