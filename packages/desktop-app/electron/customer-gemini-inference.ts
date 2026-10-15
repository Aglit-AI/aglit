import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { toCustomerGeminiRequest, fromCustomerGeminiResponse, customerGeminiSse, type GeminiCall } from './customer-gemini-responses';

type Item = Record<string, any>;
type History = { sessionId: string; input: Item[]; output: Item[]; expiresAt: number };

/** Native enrolled account/session composition, never mounted directly on HTTP/IPC.
 * The SDK runs with one private OAuth copy and a closed environment. */
export function createCustomerGeminiInference(deps: {
  root: string; node: string; workerPath: string; ownerId: string; model: string;
  assertOwner(): Promise<unknown>;
  authorizeGuestSession(sessionId: string): Promise<{ ownerId: string; sessionId: string }>;
  credential(): Buffer; rotateCredential(bytes: Buffer): void;
}) {
  if (![deps.root, deps.node, deps.workerPath].every(value => path.isAbsolute(value)) || !deps.ownerId || !deps.model)
    throw new Error('Gemini inference unavailable');
  let closed = false;
  const lifetime = new AbortController();
  const children = new Set<ReturnType<typeof spawn>>();
  const pending = new Set<Promise<unknown>>();
  const histories = new Map<string, History>();
  const calls = new Map<string, Map<string, GeminiCall>>();
  const sessions = new Set<string>();
  const readPrivate = (file: string, maximum: number): Buffer => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let bytes: Buffer | undefined;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() ||
          (stat.mode & 0o077) || stat.size < 1 || stat.size > maximum) throw new Error('Gemini data unavailable');
      bytes = Buffer.alloc(stat.size); let offset = 0;
      while (offset < bytes.length) {
        const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!n) throw new Error('Gemini data unavailable'); offset += n;
      }
      const after = fs.fstatSync(fd);
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
        throw new Error('Gemini data changed');
      return bytes;
    } catch { bytes?.fill(0); throw new Error('Gemini data unavailable'); }
    finally { fs.closeSync(fd); }
  };
  const dispatch = async (sessionId: string, requestPath: '/v1/responses' | '/v1/chat/completions', body: Buffer, callerSignal?: AbortSignal) => {
    if (closed || callerSignal?.aborted || requestPath !== '/v1/responses' || !Buffer.isBuffer(body) || body.length > 1024 * 1024)
      throw new Error('Gemini inference unavailable');
    const live = async () => {
      await deps.assertOwner();
      const owner = await deps.authorizeGuestSession(sessionId);
      if (closed || callerSignal?.aborted || owner.ownerId !== deps.ownerId || owner.sessionId !== sessionId) throw new Error('Gemini session unavailable');
    };
    await live();
    // One OAuth copy at a time per account avoids competing refreshes overwriting
    // the owner's vault with a stale token from another guest session.
    if (sessions.size) throw new Error('Gemini request already pending');
    const request = JSON.parse(body.toString('utf8'));
    if (!request || typeof request !== 'object' || Array.isArray(request) || request.model !== deps.model ||
        (request.stream !== undefined && typeof request.stream !== 'boolean')) throw new Error('Gemini request unavailable');
    let input: Item[] = typeof request.input === 'string' ? [{ type: 'message', role: 'user', content: request.input }] : request.input;
    if (!Array.isArray(input)) throw new Error('Gemini input unavailable');
    for (const [id, history] of histories) if (history.expiresAt <= Date.now()) histories.delete(id);
    if (request.previous_response_id !== undefined) {
      const previous = histories.get(request.previous_response_id);
      if (!previous || previous.sessionId !== sessionId) throw new Error('Gemini conversation unavailable');
      input = [...previous.input, ...previous.output, ...input];
    }
    if (input.length > 4096 || JSON.stringify(input).length > 4 * 1024 * 1024) throw new Error('Gemini conversation too large');
    const requestCalls = calls.get(sessionId) ?? new Map<string, GeminiCall>();
    // Validate input and tool declarations before any provider/credential side effect.
    const converted = toCustomerGeminiRequest(request, input, requestCalls);
    sessions.add(sessionId);
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, controller.signal, ...(callerSignal ? [callerSignal] : [])]);
    let directory: string | undefined;
    let checking = false;
    const ownerPoll = setInterval(() => {
      if (checking) return; checking = true;
      void live().catch(() => controller.abort()).finally(() => { checking = false; });
    }, 1000);
    try {
      await live();
      fs.mkdirSync(deps.root, { recursive: true, mode: 0o700 });
      const root = fs.lstatSync(deps.root);
      if (!root.isDirectory() || root.isSymbolicLink() || root.uid !== process.getuid?.() || (root.mode & 0o077) ||
          fs.realpathSync(deps.root) !== deps.root) throw new Error('Private Gemini directory required');
      directory = fs.mkdtempSync(path.join(deps.root, 'request-'));
      const home = path.join(directory, 'home'); fs.mkdirSync(home, { mode: 0o700 });
      const gemini = path.join(home, '.gemini'); fs.mkdirSync(gemini, { mode: 0o700 });
      const authFile = path.join(gemini, 'oauth_creds.json');
      const credential = deps.credential();
      try { if (!credential.length || credential.length > 65536) throw new Error('Gemini account unavailable');
        fs.writeFileSync(authFile, credential, { mode: 0o600, flag: 'wx' }); }
      finally { credential.fill(0); }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(deps.node, [deps.workerPath], {
          cwd: home, shell: false, stdio: ['pipe', 'ignore', 'ignore'], signal,
          env: { HOME: home, GEMINI_CLI_HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'),
            TMPDIR: directory, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
            NO_BROWSER: 'true', GEMINI_TELEMETRY_ENABLED: 'false' },
        });
        children.add(child);
        let failed = false; let kill: ReturnType<typeof setTimeout> | undefined;
        const stop = () => { kill = setTimeout(() => child.kill('SIGKILL'), 2000); };
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        const timer = setTimeout(() => controller.abort(), 120000);
        child.on('error', () => { failed = true; }); child.stdin.on('error', () => { failed = true; });
        child.once('close', code => {
          children.delete(child); clearTimeout(timer); if (kill) clearTimeout(kill);
          signal.removeEventListener('abort', stop);
          if (failed || code !== 0 || signal.aborted) reject(new Error('Gemini request failed. Sign in with Gemini CLI and retry.'));
          else resolve();
        });
        child.stdin.end(JSON.stringify({ request: converted.request, sessionId, promptId: randomUUID() }));
      });
      await live();
      const resultBytes = readPrivate(path.join(home, 'result.json'), 4 * 1024 * 1024);
      let translated: ReturnType<typeof fromCustomerGeminiResponse>;
      try { translated = fromCustomerGeminiResponse(JSON.parse(resultBytes.toString('utf8')), deps.model, converted.bindings); }
      finally { resultBytes.fill(0); }
      for (const [id, call] of translated.calls) requestCalls.set(id, call);
      while (requestCalls.size > 256) requestCalls.delete(requestCalls.keys().next().value!);
      calls.set(sessionId, requestCalls);
      while (calls.size > 16) calls.delete(calls.keys().next().value!);
      histories.set(translated.response.id, { sessionId, input, output: translated.response.output, expiresAt: Date.now() + 30 * 60 * 1000 });
      while (histories.size > 16) histories.delete(histories.keys().next().value!);
      const stream = request.stream === true;
      const response = new Response(stream ? customerGeminiSse(translated.response) : JSON.stringify(translated.response), {
        status: 200, headers: { 'content-type': stream ? 'text/event-stream' : 'application/json', 'cache-control': 'no-store' },
      });
      return { response, release: async () => {} };
    } finally {
      clearInterval(ownerPoll);
      if (directory) {
        let refreshed: Buffer | undefined;
        try {
          const file = path.join(directory, 'home/refreshed.json');
          if (fs.existsSync(file)) { refreshed = readPrivate(file, 65536); await live(); deps.rotateCredential(refreshed); }
        } finally { refreshed?.fill(0); fs.rmSync(directory, { recursive: true, force: true }); sessions.delete(sessionId); }
      }
      else sessions.delete(sessionId);
    }
  };
  return {
    dispatch: (...args: Parameters<typeof dispatch>) => {
      const request = dispatch(...args); pending.add(request);
      void request.finally(() => pending.delete(request)).catch(() => undefined);
      return request;
    },
    dispose: async () => {
      if (closed) return; closed = true; lifetime.abort();
      await Promise.allSettled([...pending]);
      histories.clear(); calls.clear(); sessions.clear();
    },
  };
}
