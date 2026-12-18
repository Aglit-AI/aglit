import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { customerGuestServiceCustody } from './customer-guest-service-custody';
import { customerGuestBrowserHealthPath, guestInferenceMaxBytes, rejectOversizeGuestRequest } from './customer-guest-service-contract';
import type { CustomerGuestModelWorker, CustomerGuestRuntimeWorkerLease, CustomerGuestService, CustomerGuestServiceCapabilities, CustomerGuestModelWorkerFactory, CustomerGuestRuntimeJobObservation } from './customer-guest-service-contract';

type Handle = { worker: CustomerGuestModelWorker; lease: CustomerGuestRuntimeWorkerLease; active: number; jobs: number; retired: boolean; workerClosed?: boolean; closing?: Promise<void> };
type Affinity = { jobId: string; generationId: string; handle: Handle };
/** Private closed diagnostics: never log exception messages, requests or accounts. */
function workerCleanupFailure(phase: 'worker-close' | 'lease-release' | 'startup-worker-close' | 'failed-start-worker-close', error: unknown): void {
  try {
    const value = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    const nativeCode = ['EBADF', 'EINVAL', 'ESRCH', 'EPERM', 'EACCES', 'ENOENT', 'EIO', 'EBUSY', 'ETIMEDOUT', 'ERR_SERVER_NOT_RUNNING'].includes(value) ? value : null;
    const category = error instanceof TypeError ? 'type' : error instanceof SyntaxError ? 'syntax' :
      error instanceof RangeError ? 'range' : error instanceof Error ? 'error' : 'unknown';
    console.warn('[CustomerGuestModelService]', { kind: 'aglit-guest-worker-cleanup-failure-v1', phase, category, nativeCode });
  } catch { /* Diagnostics cannot change retirement or release uncertain custody. */ }
}

type WorkerStartupPhase = 'pending' | 'admit' | 'selected' | 'lease' | 'lease-binding' | 'factory' | 'revalidate' | 'binding' | 'deadline';
function workerStartupFailure(phase: WorkerStartupPhase, error: unknown): void {
  try {
    // Exact code-owned messages select closed reasons; never log exception text.
    const reasons = {
      'Candidate worker startup is still settling': 'prior-start-unsettled',
      'Candidate worker startup expired': 'startup-expired',
      'Original guest broker revoked': 'broker-revoked',
      'Native selected runtime snapshot required': 'selected-snapshot-invalid',
      'Customer runtime owner unavailable': 'runtime-owner-unavailable',
      'Customer runtime not selected or ready': 'runtime-not-ready',
      'Actual selected held worker required': 'lease-selection-mismatch',
      'Customer worker lease unavailable': 'lease-unavailable',
      'Fixed verified worker ABI required': 'worker-abi-missing',
      'Worker generation changed during startup': 'generation-changed',
      'Actual selected native worker binding required': 'worker-binding-mismatch',
      'Actual native guest resources required': 'native-resources-unavailable',
      'Reviewed native guest Codex unavailable': 'native-codex-unavailable',
      'Native Mac VM required': 'native-mac-required',
      'Current native capture setup required; run setup for this computer': 'capture-setup-required',
      'Fixed native guest profile required': 'guest-profile-mismatch',
      'Original native guest enrollment changed': 'guest-owner-changed',
      'Native guest models unavailable': 'model-worker-unavailable',
      'Customer inference unavailable': 'inference-unavailable',
      'Original guest ChatGPT session unavailable': 'codex-session-unavailable',
      'Original copied guest account required': 'copied-account-unavailable',
      'Copied guest account changed': 'copied-account-changed',
      'Selected guest account changed': 'selected-account-changed',
      'Canonical capture Node required': 'capture-node-unavailable',
      'Original capture migration receipt required': 'capture-receipt-invalid',
      'Original development permission receipt required': 'development-permission-receipt-invalid',
      'Protected capture helper directory required': 'capture-helper-unavailable',
      'Capture migration custody changed': 'capture-custody-changed',
      'Admitted capture migration source required': 'capture-source-unavailable',
      'Native capture migration completion unavailable': 'capture-migration-incomplete',
      'Native capture permission helper failed': 'capture-helper-failed',
      'Native capture scope unavailable': 'capture-scope-unavailable',
      'Original development permission scope required': 'development-permission-scope-unavailable',
      'Original development permission image changed': 'development-permission-image-changed',
    } as const;
    const message = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'message')?.value : undefined;
    const reason = typeof message === 'string' && Object.hasOwn(reasons, message) ? reasons[message as keyof typeof reasons] : 'unclassified';
    const code = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    const nativeCode = ['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'ENOENT', 'EIO', 'EROFS', 'EBADF', 'EAGAIN', 'EWOULDBLOCK', 'ETIMEDOUT', 'ECONNREFUSED', 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED', 'CUSTOMER_CODEX_LEGACY_SESSION_PRESERVED', 'CUSTOMER_GROK_LEGACY_SESSION_PRESERVED'].includes(code) ? code : null;
    const category = error instanceof TypeError ? 'type' : error instanceof SyntaxError ? 'syntax' :
      error instanceof RangeError ? 'range' : error instanceof Error ? 'error' : 'unknown';
    console.warn('[CustomerGuestModelService]', { kind: 'aglit-guest-worker-startup-failure-v1', phase, reason, category, nativeCode });
  } catch { /* Diagnostics cannot change admission or original custody. */ }
}
/** Installed native singleton composition only. Provider code is obtained solely
 * from a code-owned admitted runtime lease; it is never inlined into this broker. */
export async function startCustomerGuestService(signal: AbortSignal, capabilities: CustomerGuestServiceCapabilities): Promise<CustomerGuestService> {
  if (!capabilities || Object.keys(capabilities).sort().join(',') !== 'acquireRuntimeWorker,getSelectedRuntime,observeRuntimeJob' ||
      typeof capabilities.acquireRuntimeWorker !== 'function' || typeof capabilities.getSelectedRuntime !== 'function' || typeof capabilities.observeRuntimeJob !== 'function' || signal.aborted)
    throw new Error('Native verified-runtime capabilities required');
  const lifetime = new AbortController(), custody = customerGuestServiceCustody(lifetime.signal);
  let closed = false, closing: Promise<void> | undefined, current: Handle | undefined, acquiring: Promise<Handle | null> | undefined;
  const handles = new Set<Handle>(), retirements = new Set<Promise<void>>(), permits = new WeakMap<http.IncomingMessage, Handle>();
  const failedStarts = new Set<{ lease: CustomerGuestRuntimeWorkerLease; worker: CustomerGuestModelWorker | null; workerClosed: boolean; closing?: Promise<void> }>();
  const pendingStarts = new Set<Promise<Handle | null>>();
  const affinities = new Map<string, Affinity>();
  const token = randomBytes(32).toString('hex'), authorization = Buffer.from('Bearer ' + token), connectionId = randomUUID();
  const selectedRuntime = () => {
    const value = capabilities.getSelectedRuntime();
    if (value !== null && (!value || Object.keys(value).sort().join(',') !== 'generationId,source' ||
        typeof value.generationId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(value.generationId) || typeof value.source !== 'string' || !/^[a-f0-9]{40}$/.test(value.source)))
      throw new Error('Native selected runtime snapshot required');
    return value;
  };
  const assertOwner = async () => { if (closed || signal.aborted || lifetime.signal.aborted) throw new Error('Original guest broker revoked'); await custody.assertOwner(); custody.assertConnection(); };
  const admit = async (request: http.IncomingMessage) => {
    await assertOwner(); const count = request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i].toLowerCase() === 'authorization').length;
    const supplied = typeof request.headers.authorization === 'string' ? Buffer.from(request.headers.authorization) : Buffer.alloc(0);
    try { if (count !== 1 || supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) throw new Error('Private original guest broker required'); }
    finally { supplied.fill(0); }
  };
  const retire = (handle: Handle) => {
    handle.retired = true; if (handle.active || handle.jobs || handle.closing) return;
    const promise = handle.closing = (async () => {
      let phase: 'worker-close' | 'lease-release' = 'worker-close';
      try {
        if (!handle.workerClosed) { await handle.worker.close(); handle.workerClosed = true; }
        phase = 'lease-release'; await handle.lease.release(); handles.delete(handle);
      }
      catch (error) { workerCleanupFailure(phase, error); throw error; }
    })();
    // Keep failed custody in handles, but permit a later owned close to retry.
    retirements.add(promise); void promise.catch(() => { if (handle.closing === promise) handle.closing = undefined; }).finally(() => retirements.delete(promise));
  };
  const refresh = async (): Promise<Handle | null> => {
    if (acquiring) return acquiring;
    // An uncertain candidate keeps its own custody. It never revokes the
    // broker or any old job, and cannot admit a second overlapping startup.
    if (pendingStarts.size || failedStarts.size) { const error = new Error('Candidate worker startup is still settling'); workerStartupFailure('pending', error); throw error; }
    const startup = new AbortController(), startupSignal = AbortSignal.any([lifetime.signal, signal, startup.signal]);
    const assertStarting = () => { if (startupSignal.aborted) throw new Error('Candidate worker startup expired'); };
    let startDeadline: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_resolve, reject) => {
      startDeadline = setTimeout(() => { const error = new Error('Candidate worker startup expired'); workerStartupFailure('deadline', error); startup.abort(); reject(error); }, 45000);
      startDeadline.unref();
    });
    const operation = (async (): Promise<Handle | null> => {
      let phase: WorkerStartupPhase = 'admit';
      let lease: CustomerGuestRuntimeWorkerLease | undefined, worker: CustomerGuestModelWorker | null = null;
      try {
        await assertOwner(); assertStarting(); phase = 'selected'; const snapshot = selectedRuntime();
      if (current && (!snapshot || current.lease.generationId !== snapshot.generationId || current.lease.source !== snapshot.source)) { retire(current); current = undefined; }
      if (!snapshot) return null;
      if (current) { current.lease.assertCurrent();
        if (!custody.matchesWorker(current.worker.binding)) { retire(current); current = undefined; return null; }
        return current; }
        phase = 'lease'; lease = await capabilities.acquireRuntimeWorker(); await assertOwner(); assertStarting();
        phase = 'lease-binding';
        const live = selectedRuntime();
        if (!live || lease.generationId !== live.generationId || lease.source !== live.source || lease.generationId !== snapshot.generationId || lease.source !== snapshot.source ||
            typeof lease.assertCurrent !== 'function' || typeof lease.release !== 'function' ||
            !lease.workerExports || typeof lease.workerExports !== 'object') throw new Error('Actual selected held worker required');
        lease.assertCurrent();
        const factory = lease.workerExports[custody.owner.kind === 'customer-local-guest-owner-v1' ? 'createCustomerMacGuestModelWorker' : 'createCustomerWindowsGuestModelWorker'];
        if (typeof factory !== 'function') throw new Error('Fixed verified worker ABI required');
        phase = 'factory';
        worker = await (factory as CustomerGuestModelWorkerFactory)({ signal: startupSignal, supportsPoolOnly: true,
          admitBrokerRequest: async request => { await admit(request); const permit = permits.get(request); if (!permit || permit.worker !== worker || permit.lease !== lease) throw new Error('Original admitted request handle required'); } });
        phase = 'revalidate'; await assertOwner(); assertStarting(); lease.assertCurrent(); const after = selectedRuntime();
        if (!after || after.generationId !== lease.generationId || after.source !== lease.source) throw new Error('Worker generation changed during startup');
        if (!worker) { await lease.release(); lease = undefined; return null; }
        phase = 'binding';
        if (worker.kind !== (custody.owner.kind === 'customer-local-guest-owner-v1' ? 'customer-mac-guest-model-worker-v1' : 'customer-windows-guest-model-worker-v1') ||
            typeof worker.handle !== 'function' || typeof worker.close !== 'function' || worker.maxRequestBytes !== 1048576 || worker.requestBodyDeadlineMs !== 15000 ||
            (worker.maxInferenceBytes !== undefined && worker.maxInferenceBytes !== guestInferenceMaxBytes) ||
            !custody.matchesWorker(worker.binding)) throw new Error('Actual selected native worker binding required');
        const handle = { worker, lease, active: 0, jobs: 0, retired: false }; handles.add(handle); current = handle; return handle;
      } catch (error) {
        workerStartupFailure(phase, error);
        if (lease) {
          let phase: 'startup-worker-close' | 'lease-release' = 'startup-worker-close', workerClosed = false;
          try {
            if (worker) { if (typeof worker.close !== 'function') throw new Error('Unknown worker cleanup preserved'); await worker.close(); }
            workerClosed = true;
            phase = 'lease-release'; await lease.release();
          } catch (error) { workerCleanupFailure(phase, error); failedStarts.add({ lease, worker, workerClosed }); }
        }
        throw new Error('Verified guest worker unavailable');
      }
    })();
    pendingStarts.add(operation);
    void operation.finally(() => pendingStarts.delete(operation)).catch(() => undefined);
    const boundedStart = Promise.race([operation, deadline]); acquiring = boundedStart;
    try { return await boundedStart; }
    finally { clearTimeout(startDeadline!); if (acquiring === boundedStart) acquiring = undefined; }
  };
  const observe = async (sessionId: string): Promise<CustomerGuestRuntimeJobObservation> => {
    try { const value = await capabilities.observeRuntimeJob(sessionId);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return { state: 'unknown' };
      if (value.state === 'active' && Object.keys(value).sort().join(',') === 'generationId,jobId,state' &&
          typeof value.jobId === 'string' && value.jobId.length >= 1 && value.jobId.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value.jobId) &&
          typeof value.generationId === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value.generationId)) return Object.freeze({ ...value });
      if (Object.keys(value).join(',') === 'state' && ['inactive', 'revoked', 'unknown'].includes(value.state)) return Object.freeze({ ...value });
      return { state: 'unknown' };
    } catch { return { state: 'unknown' }; }
  };
  const forgetAffinity = (sessionId: string, affinity: Affinity) => {
    if (affinities.get(sessionId) !== affinity) return; affinities.delete(sessionId); affinity.handle.jobs--;
    if (affinity.handle.retired) retire(affinity.handle);
  };
  const runtimeJobHandle = async (sessionId: string) => {
    const job = await observe(sessionId), prior = affinities.get(sessionId);
    if (job.state === 'inactive' || job.state === 'revoked') { if (prior) forgetAffinity(sessionId, prior); throw new Error('Actual active guest job required'); }
    if (job.state !== 'active') throw new Error('Actual guest job temporarily unavailable'); // Preserve prior history/lease.
    if (prior && prior.jobId === job.jobId) {
      if (prior.generationId !== job.generationId) throw new Error('Conflicting original guest job preserved');
      prior.handle.lease.assertCurrent(); return { affinity: prior, existing: true };
    }
    // The native observer admits one genuine current job, after old terminal/PID
    // custody recheck. A new job in the same conversation may use current code.
    if (!prior && affinities.size >= 128) throw new Error('Original guest job capacity reached');
    const handle = await refresh(); if (!handle || handle.retired || handle.lease.generationId !== job.generationId) throw new Error('Observed guest job worker unavailable');
    const again = await observe(sessionId); await admitJobOwner();
    if (again.state !== 'active' || again.jobId !== job.jobId || again.generationId !== job.generationId) throw new Error('Actual guest job changed during worker admission');
    const selected = selectedRuntime(); if (!selected || selected.generationId !== handle.lease.generationId || selected.source !== handle.lease.source || handle.retired) throw new Error('Current guest job worker changed');
    const concurrent = affinities.get(sessionId);
    if (concurrent && concurrent !== prior) {
      if (concurrent.jobId === job.jobId && concurrent.generationId === job.generationId) return { affinity: concurrent, existing: true };
      throw new Error('Concurrent original job affinity preserved');
    }
    if (prior) forgetAffinity(sessionId, prior);
    if (affinities.size >= 128) throw new Error('Original guest job capacity reached');
    handle.lease.assertCurrent(); const affinity = { jobId: job.jobId, generationId: job.generationId, handle }; handle.jobs++; affinities.set(sessionId, affinity);
    return { affinity, existing: false };
  };
  const admitJobOwner = () => assertOwner();
  const responses = new Set<http.ServerResponse>();
  const server = http.createServer((request, response) => {
    const ingressAt = new Date().toISOString(), ingressStart = performance.now();
    const traceInference = request.method === 'POST' && ['/v1/responses', '/backend-api/codex/responses', '/v1/chat/completions'].includes(request.url ?? '');
    const timings: Record<string, number> = { ingress: 0 };
    const mark = (name: 'admittedJob' | 'reobservedJob' | 'workerDispatch') => {
      if (traceInference) timings[name] = Math.round(performance.now() - ingressStart);
    };
    responses.add(response); response.once('close', () => responses.delete(response));
    let phase='admission';
    void (async () => {
      await admit(request);
      const browserHealthRequest = request.method === 'GET' && request.url === customerGuestBrowserHealthPath;
      const healthRequest = (request.method === 'GET' && request.url === '/health') || browserHealthRequest;
      const modelsRequest = request.method === 'GET' && ['/v1/models', '/backend-api/codex/models'].includes(request.url ?? '');
      const preflightRequest = request.method === 'POST' && request.url === '/backend-api/codex/preflight';
      if (healthRequest || modelsRequest || preflightRequest) {
        phase='metadata-worker';
        let handle: Handle | null;
        if (browserHealthRequest) {
          phase='browser-job-observation';
          const sessionHeader = 'x-aglit-guest-session-id', rawSession = request.headers[sessionHeader];
          const sessionCount = request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i].toLowerCase() === sessionHeader).length;
          if (sessionCount !== 1 || typeof rawSession !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(rawSession)) throw new Error('Actual browser job lookup required');
          const admittedJob = await runtimeJobHandle(rawSession);
          const observed = await observe(rawSession); await admit(request);
          if (affinities.get(rawSession) !== admittedJob.affinity || observed.state !== 'active' || observed.jobId !== admittedJob.affinity.jobId || observed.generationId !== admittedJob.affinity.generationId) throw new Error('Original active browser job unavailable');
          handle = admittedJob.affinity.handle; handle.lease.assertCurrent();
          if ('poolOnly' in handle.worker.binding) throw new Error('Original browser account required');
          const selected = custody.selection();
          if (Object.entries(handle.worker.binding).some(([key, value]) => selected[key] !== value)) throw new Error('Original browser job account changed');
        } else {
          handle = await refresh(); await admit(request);
          if (handle) { const selected = selectedRuntime(); if (handle.retired || !selected || selected.generationId !== handle.lease.generationId || selected.source !== handle.lease.source) throw new Error('Original health generation changed'); handle.lease.assertCurrent(); }
        }
        // A pool worker cannot attest local account, browser or preflight readiness.
        if (handle && 'poolOnly' in handle.worker.binding) handle = null;
        // Exact metadata-only native-owner exceptions. The model catalog uses
        // the selected held worker's read route; it never creates a job or grant.
        if (!healthRequest) {
          if (!handle) throw new Error('Selected Codex metadata unavailable');
          if (preflightRequest) { response.writeHead(204); response.end(); return; }
          handle.active++; permits.set(request, handle);
          try { await handle.worker.handle(request, response); }
          finally { permits.delete(request); handle.active--; if (handle.retired) retire(handle); }
          return;
        }
        const selected = handle && custody.selection();
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ kind: custody.owner.kind === 'customer-local-guest-owner-v1' ? 'customer-mac-guest-model-service-v1' : 'customer-windows-guest-model-service-v1',
          connectionId, brokerReady: true, ok: Boolean(handle), authMode: 'customer-local-owner', nativeBrowser: Boolean(handle && selected?.browserAccountId),
          ...(handle ? handle.worker.binding : {}) })); return;
      }
      const sessionHeader = request.method === 'GET' && (request.url ?? '').startsWith('/backend-api/aura/') ? 'x-aglit-guest-session-id' : 'x-aglit-session-id';
      const rawSession = request.headers[sessionHeader], sessionCount = request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i].toLowerCase() === sessionHeader).length;
      if (sessionCount !== 1 || typeof rawSession !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(rawSession)) throw new Error('Actual guest session lookup required');
      phase='job-observation';
      const admittedJob = await runtimeJobHandle(rawSession);
      mark('admittedJob');
      const handle = admittedJob.affinity.handle; await admit(request);
      if (!handle || closed) throw new Error('Selected guest worker unavailable');
      phase='request-size';
      const inference = request.method === 'POST' &&
        ['/v1/responses', '/backend-api/codex/responses', '/v1/chat/completions'].includes(request.url ?? '');
      const limit = inference && handle.worker.maxInferenceBytes === guestInferenceMaxBytes
        ? guestInferenceMaxBytes : handle.worker.maxRequestBytes;
      const contentLength = request.headers['content-length'];
      if (contentLength !== undefined && (typeof contentLength !== 'string' ||
          !/^[0-9]{1,10}$/.test(contentLength) || Number(contentLength) > limit)) {
        console.warn('[CustomerGuestModelService] Request too large', { limit, status: 413 });
        rejectOversizeGuestRequest(request, response, limit);
        return;
      }
      phase='job-revalidation';
      const observed = await observe(rawSession);
      mark('reobservedJob');
      await assertOwner();
      if (affinities.get(rawSession) !== admittedJob.affinity || observed.state !== 'active' || observed.jobId !== admittedJob.affinity.jobId || observed.generationId !== admittedJob.affinity.generationId) throw new Error('Original active guest job unavailable');
      if (!admittedJob.existing) { const selected = selectedRuntime(); if (handle.retired || !selected || selected.generationId !== handle.lease.generationId || selected.source !== handle.lease.source) throw new Error('Original dispatch generation changed'); }
      handle.lease.assertCurrent();
      handle.active++; permits.set(request, handle); let settled = false;
      const bodyDeadline = setTimeout(() => { request.destroy(); response.destroy(); }, handle.worker.requestBodyDeadlineMs); bodyDeadline.unref();
      request.once('end', () => clearTimeout(bodyDeadline)); if (request.method === 'GET' || request.readableEnded) clearTimeout(bodyDeadline);
      const settledResponse = () => { if (settled) return; settled = true; clearTimeout(bodyDeadline); permits.delete(request); handle.active--; if (handle.retired) retire(handle); };
      phase='worker-dispatch';
      mark('workerDispatch');
      if (traceInference) {
        try { console.log(JSON.stringify({ event: 'customer_guest_inference_admission_timing', ingressAt, timings })); }
        catch { /* Diagnostics cannot change admission or dispatch. */ }
      }
      try { await handle.worker.handle(request, response); }
      catch { throw new Error('Original guest dispatch unavailable'); }
      finally { settledResponse(); }
    })().catch((error: unknown) => {
      // The guest only sees the phase. Keep the cause here, or a 503 cannot be traced.
      console.warn('[CustomerGuestModelService] Request unavailable at '+phase, {
        reason: String(error instanceof Error ? error.message : error).slice(0, 300),
        method: request.method, path: (request.url ?? '').split('?')[0].slice(0, 120), status: 503,
      });
      if (!response.headersSent) {
        response.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: { code: 'guest_model_unavailable', message: 'Guest model service unavailable at '+phase } }));
      } else response.end();
    });
  });
  server.headersTimeout = 10000; server.requestTimeout = 15000; server.keepAliveTimeout = 5000;
  const bounded = async (work: Promise<unknown>, milliseconds: number) => { let timer: ReturnType<typeof setTimeout> | undefined; try { await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Original guest broker did not settle')), milliseconds); })]); } finally { if (timer) clearTimeout(timer); } };
  let listenCompletion: Promise<void> | undefined;
  const abort = () => { lifetime.abort(); void close().catch(() => undefined); };
  let jobPoll: Promise<void> | undefined, pollOffset = 0, snapshotUnavailable = false;
  const idle = setInterval(() => { if (closed) return; try { const snapshot = selectedRuntime(); if (current && (!snapshot || current.lease.generationId !== snapshot.generationId || current.lease.source !== snapshot.source)) { retire(current); current = undefined; } snapshotUnavailable = false; } catch {
    // Unknown selected-runtime observations cannot retire the singleton broker or
    // its original job leases. Every request still rechecks native custody; new
    // metadata/work admission fails closed until a selected runtime is observed.
    if (!snapshotUnavailable) console.warn('[CustomerGuestModelService] Runtime observation unavailable', { phase: 'idle', code: 'snapshot-observation-unavailable' });
    snapshotUnavailable = true;
  }
    if (jobPoll || !affinities.size) return; const rows = [...affinities]; const picked = Array.from({ length: Math.min(4, rows.length) }, (_, i) => rows[(pollOffset + i) % rows.length]); pollOffset = (pollOffset + picked.length) % rows.length;
    jobPoll = Promise.all(picked.map(async ([sessionId, affinity]) => { const observation = await observe(sessionId);
      if (observation.state === 'inactive' || observation.state === 'revoked') forgetAffinity(sessionId, affinity);
      // Unknown/conflicting/active preserve the exact old lease; no TTL guess.
    })).then(() => undefined).finally(() => { jobPoll = undefined; });
  }, 1000); idle.unref();
  const close = () => {
    if (closing) return closing;
    const attempt = closing = (async () => {
    closed = true; lifetime.abort(); clearInterval(idle); signal.removeEventListener('abort', abort);
    await bounded(Promise.resolve(listenCompletion?.catch(() => undefined)), 30000);
    for (const response of responses) response.destroy(); server.closeAllConnections();
    const listener = new Promise<void>((resolve, reject) => { if (!server.listening) resolve(); else server.close(error => error ? reject(new Error('Original broker listener did not settle')) : resolve()); });
    await bounded(Promise.all([listener, acquiring?.catch(() => undefined), jobPoll,
      ...[...pendingStarts].map(start => start.catch(() => undefined))]), 30000);
    // Real supervisor shutdown explicitly revokes this broker's job owner.
    for (const [sessionId, affinity] of affinities) forgetAffinity(sessionId, affinity);
    for (const handle of handles) retire(handle);
    await new Promise<void>((resolve, reject) => { let deadline: ReturnType<typeof setTimeout>; const check = setInterval(() => { if ([...handles].every(handle => handle.active === 0)) { clearInterval(check); clearTimeout(deadline); resolve(); } }, 25); deadline = setTimeout(() => { clearInterval(check); reject(new Error('Original worker response did not settle')); }, 30000); });
    await bounded(Promise.all([...retirements]), 30000);
    for (const start of failedStarts) {
      if (!start.workerClosed && (!start.worker || typeof start.worker.close !== 'function')) throw new Error('Original failed worker preserved');
      try {
        if (!start.workerClosed) {
          if (!start.closing) {
            const attempt = start.closing = Promise.resolve().then(() => start.worker!.close());
            void attempt.catch(() => { if (start.closing === attempt) start.closing = undefined; });
          }
          await bounded(start.closing, 30000); start.workerClosed = true;
        }
      }
      catch (error) { workerCleanupFailure('failed-start-worker-close', error); throw error; }
      try { await start.lease.release(); }
      catch (error) { workerCleanupFailure('lease-release', error); throw error; }
      failedStarts.delete(start);
    }
    if (handles.size) throw new Error('Original guest worker cleanup failed'); custody.retireConnection(); authorization.fill(0);
    })();
    void attempt.catch(() => { if (closing === attempt) closing = undefined; });
    return attempt;
  };
  signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
  server.on('error', () => { if (!closed) abort(); });
  try {
    await custody.assertOwner();
    listenCompletion = new Promise<void>((resolve, reject) => { const fail = () => reject(new Error('Original fixed guest broker unavailable')); server.once('error', fail); server.listen(49281, '127.0.0.1', () => { server.removeListener('error', fail); resolve(); }); });
    await listenCompletion;
    await custody.publishConnection({ version: 2, purpose: 'inference', baseUrl: 'http://127.0.0.1:49281', token, connectionId }); await assertOwner();
    const environment: Record<string, string> = { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281', AGLIT_PROXY_DUMMY_TOKEN: token };
    return Object.freeze({ assertOwner, environment: Object.freeze(environment),
      resolveCanaryAgent: async (purpose?: 'runtime-job') => { await assertOwner(); const agent = await custody.resolveCanaryAgent(purpose); await assertOwner(); return agent; }, close });
  } catch { await close(); throw new Error('Original guest service unavailable'); }
}
