import { grokVoiceFromCodexWire } from '../../../provider/codex-voice.cjs';
import { selectProviderRealtimeVoice } from '@aglit-ai/types';
import { randomUUID } from 'node:crypto';
import { openTranslatedVoiceCall, type TranslatedVoiceCall } from './voice-bridge/translated-call';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { NativeVoiceAccount } from './model-connection-service';
import { openAiCallId, openAiRealtimeCallUrl, openAiSidebandUrl } from './voice-bridge/providers/openai';
import { translatedOfferResponse, type TranslatedVoiceProvider } from './voice-bridge/session';

const callIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const allowedQuery = (url: URL) => new Set(url.searchParams.keys()).size === [...url.searchParams].length &&
  [...url.searchParams].every(([key, value]) =>
    key === 'intent' && value === 'quicksilver' || key === 'architecture' && value === 'avas');
const headers = (req: IncomingMessage) => Object.fromEntries(Object.entries(req.headers).filter(([key, value]) =>
  typeof value === 'string' && ['originator', 'user-agent', 'openai-beta', 'openai-alpha', 'x-session-id', 'session_id',
    'conversation_id', 'x-client-request-id', 'x-oai-attestation', 'x-oai-attestation-scope'].includes(key)
).map(([key, value]) => [key, value as string]));

/** Opaque native media/control transport. Codex owns transcripts, handoffs and tools. */
export function createModelConnectionRealtimeBroker(deps: {
  signal: AbortSignal;
  authenticate(req: IncomingMessage): boolean;
  account(req: IncomingMessage, connectionId?: string): Promise<NativeVoiceAccount>;
  /** Omitted or openai keeps the ChatGPT forward. A translated provider is refused until a WebRTC peer exists. */
  voiceProvider?: 'openai' | TranslatedVoiceProvider;
  nodeExecutable?: string;
}) {
  type Call = { account: NativeVoiceAccount; connectionId?: string; timer: ReturnType<typeof setTimeout>;
    native?: WebSocket; upstream?: WebSocket; checking?: boolean; translated?: TranslatedVoiceCall;
    abort?: AbortController; pending?: string[]; pendingBytes?: number };
  const calls = new Map<string, Call>();
  const sockets = new WebSocketServer({ noServer: true, clientTracking: false,
    maxPayload: 1024 * 1024, perMessageDeflate: false });
  let closed = false;
  let starting = 0;
  let revocation: ReturnType<typeof setInterval> | undefined;
  const closeCall = (id: string) => {
    const call = calls.get(id); if (!call) return;
    calls.delete(id); clearTimeout(call.timer); call.abort?.abort(); call.translated?.close();
    call.native?.terminate(); call.upstream?.terminate();
  };
  const close = () => { if (closed) return; closed = true; if (revocation) clearInterval(revocation);
    for (const id of calls.keys()) closeCall(id); sockets.close(); };
  deps.signal.addEventListener('abort', close, { once: true });
  const live = async (account: NativeVoiceAccount) => {
    if (closed || deps.signal.aborted) throw Error('Native voice broker closed');
    await account.assertCurrent();
    if (closed || deps.signal.aborted) throw Error('Native voice broker closed');
  };
  revocation = setInterval(() => {
    for (const [id, call] of calls) if (!call.checking) {
      call.checking = true;
      void live(call.account).catch(() => closeCall(id)).finally(() => { call.checking = false; });
    }
  }, 1000);
  revocation.unref();
  return {
    async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
      let url: URL;
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1'); }
      catch { res.writeHead(400); res.end(); return true; }
      const routed = /^\/connections\/([^/]+)\/backend-api\/codex\/realtime\/calls$/.exec(url.pathname);
      if (!routed && url.pathname !== '/backend-api/codex/realtime/calls') return false;
      const began = Date.now();
      // Closed phase names only. Never include headers, account identity or SDP.
      let phase = 'receive';
      const milestones: Record<string, number> = {};
      const mark = (next: string) => {
        phase = next;
        milestones[next] = Date.now() - began;
        console.info('[VoiceOfferTiming]', { phase, elapsedMs: Date.now() - began });
      };
      const abort = new AbortController();
      let reserved = false, response: Response | undefined;
      const stop = () => abort.abort();
      res.once('close', stop); deps.signal.addEventListener('abort', stop, { once: true });
      // A consumed IncomingMessage can already be destroyed while account
      // resolution is pending. End the response independently of that work.
      const deadline = setTimeout(() => {
        stop();
        if (!req.complete) { req.destroy(); return; }
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(504, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Native voice connection timed out' }));
        }
      }, 30_000);
      try {
        if (closed || !deps.authenticate(req)) { res.writeHead(401); res.end(); return true; }
        if (req.method !== 'POST' || !allowedQuery(url) || calls.size + starting >= 8 ||
            !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw Error('Invalid native call');
        starting++; reserved = true;
        const chunks: Buffer[] = []; let length = 0;
        for await (const chunk of req) { length += chunk.length;
          if (length > 1024 * 1024 || abort.signal.aborted) throw Error('Invalid native call'); chunks.push(chunk); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'sdp,session' ||
            typeof body.sdp !== 'string' || body.sdp.length > 65536 || !body.sdp.startsWith('v=0') ||
            !/^m=audio /m.test(body.sdp) || !body.session || typeof body.session !== 'object' || Array.isArray(body.session))
          throw Error('Invalid native call');
        const translated = translatedOfferResponse(deps.voiceProvider, body.sdp);
        if (translated) {
          res.writeHead(translated.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: translated.error }));
          return true;
        }
        const connectionId = routed ? decodeURIComponent(routed[1]) : undefined;
        if (connectionId && !/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId)) throw Error('Invalid model connection');
        mark('account');
        const acquisitionStarted = Date.now();
        const account = await deps.account(req, connectionId);
        if (process.env.AGLIT_DEV_COMPUTER_USE_ROOT)
          process.stderr.write('[native-voice] ' + JSON.stringify({ event: 'account-acquired', provider: account.provider, elapsedMs: Date.now() - acquisitionStarted }) + '\n');
        mark('acquired');
        abort.signal.throwIfAborted();
        if (account.provider && account.provider !== 'codex') {
          const id = randomUUID(), lifetime = new AbortController();
          const call: Call = { account, connectionId, abort: lifetime, pending: [], pendingBytes: 0,
            timer: setTimeout(() => closeCall(id), 30_000) };
          calls.set(id, call);
          const cancelOffer = () => closeCall(id);
          abort.signal.addEventListener('abort', cancelOffer, { once: true });
          try {
            const requestedVoice = body.session.voice ?? body.session.audio?.output?.voice;
            const voice = account.voice ?? (account.provider === 'grok' ? grokVoiceFromCodexWire(requestedVoice)
              : selectProviderRealtimeVoice({ chatProvider: account.provider, realtimeVoice: requestedVoice }).voice);
            if (typeof voice !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(voice)) throw Error('Provider voice required');
            call.translated = await openTranslatedVoiceCall({ account, sdp: body.sdp, voice,
              nodeExecutable: deps.nodeExecutable, signal: lifetime.signal, onClose: cancelOffer,
              sendToHarness(raw) {
                if (calls.get(id) !== call) return;
                if (call.native?.readyState === WebSocket.OPEN && call.native.bufferedAmount < 4 * 1024 * 1024) call.native.send(raw);
                else if (!call.native && (call.pendingBytes! += Buffer.byteLength(raw)) <= 1024 * 1024) call.pending!.push(raw);
                else closeCall(id);
              },
            });
            await live(account);
            if (calls.get(id) !== call || abort.signal.aborted) throw Error('Translated call closed');
            abort.signal.removeEventListener('abort', cancelOffer);
            res.writeHead(201, { 'content-type': 'application/sdp', location: '/v1/realtime/calls/' + id });
            res.end(call.translated.sdp); return true;
          } catch (error) { closeCall(id); throw error; }
          finally { abort.signal.removeEventListener('abort', cancelOffer); }
        }
        // Both operations validate team membership. Starting together lets
        // them share the in-flight roster read without caching authorization.
        mark('validate');
        const [providerHeaders] = await Promise.all([account.headers(), live(account)]);
        abort.signal.throwIfAborted();
        mark('provider');
        response = await fetch(openAiRealtimeCallUrl(url.search), {
          method: 'POST', redirect: 'error', signal: abort.signal,
          headers: { ...headers(req), ...providerHeaders, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        mark('response');
        abort.signal.throwIfAborted();
        // A successful answer stays private until the final live check below.
        // Reading the bounded body between two serial roster lookups was
        // exhausting the offer deadline even after a successful response.
        if (!response.ok) {
          await live(account);
          abort.signal.throwIfAborted();
          const reader = response.body?.getReader();
          let details = '';
          try { if (reader) for (;;) { const value = await reader.read(); if (value.done) break;
            details += Buffer.from(value.value).toString('utf8'); if (details.length > 8192) { details = ''; break; }
          } } finally { await reader?.cancel().catch(() => {}); reader?.releaseLock(); }
          let reason = '';
          let upstreamType: string | null = null, upstreamCode: string | null = null;
          let limitFlags: string[] = [];
          try {
            const error = JSON.parse(details)?.error;
            const codes = ['invalid_request_error', 'missing_required_parameter', 'unsupported_parameter',
              'invalid_value', 'invalid_model', 'model_not_found', 'invalid_api_key', 'insufficient_quota',
              'rate_limit_exceeded', 'rate_limit_error', 'too_many_requests', 'usage_limit_reached',
              'realtime_session_limit', 'concurrent_session_limit'];
            upstreamType = codes.includes(error?.type) ? error.type : null;
            upstreamCode = codes.includes(error?.code) ? error.code : null;
            const fields = ['model', 'sdp', 'session', 'session.type', 'session.model', 'session.voice',
              'session.audio', 'session.output_modalities', 'session.instructions'];
            reason = [error?.type, error?.code].filter(value => codes.includes(value)).join(',');
            if (fields.includes(error?.param)) reason += ':' + error.param;
            const message = error?.message;
            if (typeof message === 'string') {
              limitFlags = ['quota', 'concurrent', 'daily', 'weekly', 'usage', 'voice', 'rate limit', 'too many']
                .filter(value => message.toLowerCase().includes(value));
              const parameters = [...message.matchAll(/['"]((?:session|audio|model|sdp|voice)(?:\.[a-z_]+)*)['"]/g)]
                .map(value => value[1]).slice(0, 8);
              const issue = ['unknown', 'unsupported', 'missing', 'required', 'invalid']
                .filter(value => message.toLowerCase().includes(value));
              if (parameters.length) reason += '; ' + issue.join(',') + ':' + parameters.join(',');
            }
          } catch { /* Raw upstream payloads never cross the native boundary. */ }
          const retry = response.headers.get('retry-after');
          const retryAfterSeconds = retry && /^\d{1,6}$/.test(retry) ? Number(retry) : null;
          console.error('[NativeVoiceUpstream]', { status: response.status, type: upstreamType,
            code: upstreamCode, limitFlags, retryAfterSeconds,
            challenge: response.headers.get('cf-mitigated') === 'challenge' });
          res.writeHead(response.status, { 'content-type': 'application/json',
            ...(retryAfterSeconds !== null ? { 'retry-after': String(retryAfterSeconds) } : {}) });
          res.end(JSON.stringify({ error: 'Selected native voice account rejected the connection (HTTP ' +
            response.status + (reason ? '; ' + reason : '') + ')' })); return true;
        }
        const location = response.headers.get('location');
        const id = location ? openAiCallId(location) : undefined;
        if (!id || !callIdPattern.test(id) || calls.has(id)) { await response.body?.cancel(); throw Error('Invalid native call'); }
        const reader = response.body?.getReader(); if (!reader) throw Error('Missing voice answer');
        const answer: Uint8Array[] = []; let size = 0;
        try { for (;;) { const value = await reader.read(); if (value.done) break;
          size += value.value.length; if (size > 65536) throw Error('Invalid native answer'); answer.push(value.value); }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        mark('answer-validation');
        await live(account);
        abort.signal.throwIfAborted();
        const sdp = Buffer.concat(answer).toString('utf8'); if (!sdp.startsWith('v=0')) throw Error('Invalid native answer');
        calls.set(id, { account, connectionId, timer: setTimeout(() => closeCall(id), 20000) });
        res.writeHead(response.status, { 'content-type': 'application/sdp', location: '/v1/realtime/calls/' + id });
        res.end(sdp);
        mark('answered');
      } catch (error) {
        // Only fixed stage names and durations. Never include account data or SDP.
        const reason = error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
          ? error.name : 'unavailable';
        console.warn('[VoiceOfferFailed]', { phase, milestones, reason, elapsedMs: Date.now() - began, aborted: abort.signal.aborted });
        const code = (error as { code?: unknown })?.code;
        const nativeCode = typeof code === 'string' && /^NATIVE_VOICE_(?:ACCOUNT_UNAVAILABLE|PEER_UNAVAILABLE|PROVIDER_(?:UNAVAILABLE|REQUEST_FAILED|CONNECTION_FAILED|TIMEOUT|HTTP_[0-9]{3}))$/.test(code) ? code : undefined;
        if (res.writableEnded || res.destroyed) return true;
        if (!res.headersSent) { res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Original native voice account unavailable', ...(nativeCode ? { code: nativeCode } : {}) })); }
        else res.destroy();
      } finally { if (reserved) starting--; clearTimeout(deadline); stop();
        await response?.body?.cancel().catch(() => {});
        res.off('close', stop); deps.signal.removeEventListener('abort', stop); }
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      socket.on('error', () => {});
      void (async () => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const match = /^\/v1\/live\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname);
        const legacy = url.pathname === '/v1/realtime' && url.searchParams.getAll('call_id').length === 1
          ? url.searchParams.get('call_id') : null;
        const query = new URL(url); query.searchParams.delete('call_id');
        const id = match?.[1] ?? legacy;
        if (closed || !deps.authenticate(req) || !id || !callIdPattern.test(id) ||
            !allowedQuery(query) || match && url.searchParams.has('call_id')) throw Error('Native voice denied');
        const call = calls.get(id);
        if (!call || call.native || call.upstream) throw Error('Original native call required');
        socket.once('close', () => closeCall(id));
        // The native sideband URL only carries the opaque call ID. Revalidate
        // against the exact account route admitted by the authenticated offer.
        const current = await deps.account(req, call.connectionId);
        if (current.namespace !== call.account.namespace) throw Error('Native voice account changed');
        const [providerHeaders] = await Promise.all([
          call.translated ? undefined : call.account.headers(), live(call.account),
        ]);
        // The call may have expired during the final account check.
        if (calls.get(id) !== call || call.native || call.upstream || socket.destroyed)
          throw Error('Original native call changed');
        if (call.translated) {
          sockets.handleUpgrade(req, socket, head, native => {
            call.native = native; clearTimeout(call.timer);
            for (const raw of call.pending ?? []) native.send(raw);
            call.pending = []; call.pendingBytes = 0;
            native.on('message', (data, binary) => {
              if (binary) { closeCall(id); return; }
              try { call.translated!.fromHarness(data.toString()); } catch { closeCall(id); }
            });
            native.once('error', () => closeCall(id)); native.once('close', () => closeCall(id));
          }); return;
        }
        const upstreamUrl = openAiSidebandUrl(id, url.search, Boolean(match));
        const upstream = call.upstream = new WebSocket(upstreamUrl, {
          headers: { ...headers(req), ...providerHeaders },
          handshakeTimeout: 10000, maxPayload: 1024 * 1024, perMessageDeflate: false,
        });
        const pending: Array<{ data: RawData; binary: boolean }> = []; let queued = 0;
        upstream.on('message', (data, binary) => {
          if (!call.native) { queued += data instanceof ArrayBuffer ? data.byteLength : Array.isArray(data)
            ? data.reduce((n, value) => n + value.length, 0) : data.length;
            if (queued > 1024 * 1024) closeCall(id); else pending.push({ data, binary });
          } else if (call.native.readyState === WebSocket.OPEN && call.native.bufferedAmount < 4 * 1024 * 1024)
            call.native.send(data, { binary });
          else closeCall(id);
        });
        upstream.once('error', () => { socket.destroy(); closeCall(id); });
        upstream.once('close', () => { socket.destroy(); closeCall(id); });
        upstream.once('open', () => {
          void live(call.account).then(() => {
            if (calls.get(id) !== call || socket.destroyed) { closeCall(id); return; }
            sockets.handleUpgrade(req, socket, head, native => {
              call.native = native; clearTimeout(call.timer);
              for (const value of pending.splice(0)) native.send(value.data, { binary: value.binary });
              native.on('message', (data, binary) => {
                if (upstream.readyState === WebSocket.OPEN && upstream.bufferedAmount < 4 * 1024 * 1024)
                  upstream.send(data, { binary }); else closeCall(id);
              });
              native.once('error', () => closeCall(id)); native.once('close', () => closeCall(id));
            });
          }).catch(() => { socket.destroy(); closeCall(id); });
        });
      })().catch(() => socket.destroy());
    },
    close() { deps.signal.removeEventListener('abort', close); close(); },
  };
}
