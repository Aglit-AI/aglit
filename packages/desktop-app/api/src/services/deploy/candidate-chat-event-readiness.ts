import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { container } from 'tsyringe';
import { buildRuntimeApiUrl, RuntimeApiEndpoint } from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';
import { FileStorageManager } from '../core/file-storage-manager';
import {
  getActiveProviderInvocations,
  getSessionEventOwners,
  type SessionEventOwner,
} from '../chat/chat-orchestrator-service';

type Readiness = 'pending' | 'passed' | 'failed' | 'not-applicable';
const DEADLINE_MS = 90_000;
let readiness: Readiness | undefined;
let discoveryStartedAt: number | undefined;
let discoveryInFlight = false;
let generationState: {
  activeGenerationId?: string | null;
  generations?: Record<string, { pid?: number }>;
} | undefined;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const recordProof = (generationId: string, proof: Record<string, unknown>) => {
  const directory = path.join(PathManager.getUserDataPath(), 'deploy-chat-event-proof');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, `${encodeURIComponent(generationId)}.json`);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporary,
    JSON.stringify({ generationId, checkedAt: new Date().toISOString(), ...proof }),
    { mode: 0o600 }
  );
  fs.renameSync(temporary, target);
};

/** Hash evidence, never persist native message text, tool payloads, or credentials. */
const eventDigest = (value: unknown): { digest: string; type: string } | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (
    ![
      'text_delta',
      'message_added',
      'tool_start',
      'tool_started',
      'tool_complete',
      'tool_error',
      'todos_updated',
      'session_stop',
      'session_finalized',
    ].includes(String(event.type))
  )
    return null;
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (!input || typeof input !== 'object') return input;
    return Object.fromEntries(
      Object.entries(input)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, normalize(item)])
    );
  };
  const { agentId: _agent, sessionId: _session, __serverTiming: _timing, ...payload } = event;
  const emittedAt = (_timing as { emittedAt?: unknown } | undefined)?.emittedAt;
  const timestamp =
    event.timestamp ?? (event.data as { timestamp?: unknown } | undefined)?.timestamp;
  if (emittedAt === undefined && timestamp === undefined) return null;
  return {
    digest: createHash('sha256')
      .update(JSON.stringify(normalize({ ...payload, producerEmittedAt: emittedAt })))
      .digest('hex'),
    type: String(event.type),
  };
};

async function readEvents(
  url: string,
  token: string,
  signal: AbortSignal,
  receive: (event: unknown) => Promise<void>
): Promise<never> {
  const response = await fetch(url, {
    headers: { accept: 'text/event-stream', 'x-aglit-sdk-authorization': token },
    signal,
  });
  if (
    response.status !== 200 ||
    !response.body ||
    !response.headers.get('content-type')?.includes('text/event-stream')
  ) {
    throw new Error('candidate_event_stream_rejected');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('candidate_event_stream_closed');
      pending += decoder.decode(chunk.value, { stream: true });
      if (Buffer.byteLength(pending) > 1024 * 1024)
        throw new Error('candidate_event_frame_too_large');
      for (;;) {
        const delimiter = /\r?\n\r?\n/.exec(pending);
        if (!delimiter) break;
        const frame = pending.slice(0, delimiter.index);
        pending = pending.slice(delimiter.index + delimiter[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n');
        if (data) await receive(JSON.parse(data));
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function verifyOwner(
  owner: SessionEventOwner,
  candidatePort: number,
  token: string,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const active = getActiveProviderInvocations();
  const session = [...owner.sessions].sort((a, b) => {
    const activity = (id: string) =>
      active.find(entry => entry.sessionId === id)?.lastActivity ?? 0;
    return activity(b.sessionId) - activity(a.sessionId);
  })[0];
  if (!session || !alive(session.providerPid) || !alive(owner.pid))
    throw new Error('candidate_provider_owner_exited');
  const denied = await fetch(
    buildRuntimeApiUrl(
      RuntimeApiEndpoint.SESSION_EVENTS_STREAM,
      { sessionId: session.sessionId },
      {
        baseUrl: `http://127.0.0.1:${Number(process.env.REMOTE_ACCESS_SERVER_PORT)}`,
        context: 'remote',
        query: { agentId: session.agentId },
      }
    ),
    { signal }
  );
  await denied.body?.cancel();
  if (denied.status !== 401 && denied.status !== 403)
    throw new Error('candidate_event_auth_boundary_failed');
  const control = new AbortController();
  const abort = () => control.abort();
  signal.addEventListener('abort', abort, { once: true });
  const seen = new Map<string, { type: string; streams: Set<string> }>();
  let resolveMatch!: (proof: Record<string, unknown>) => void;
  const matched = new Promise<Record<string, unknown>>(resolve => {
    resolveMatch = resolve;
  });
  const receive = (stream: string, global: boolean) => async (payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const envelope = payload as Record<string, unknown>;
    if (envelope.type === 'error') throw new Error('candidate_event_subscription_failed');
    if (
      global &&
      (envelope.type !== 'session_event' ||
        envelope.sessionId !== session.sessionId ||
        (envelope.agentId !== undefined && envelope.agentId !== session.agentId))
    )
      return;
    const fingerprint = eventDigest(global ? envelope.event : payload);
    if (!fingerprint) return;
    let match = seen.get(fingerprint.digest);
    if (!match) {
      match = { type: fingerprint.type, streams: new Set() };
      seen.set(fingerprint.digest, match);
      if (seen.size > 512) seen.delete(seen.keys().next().value!);
    }
    match.streams.add(stream);
    if (match.streams.size === 4) {
      const stillOwned = (await getSessionEventOwners()).some(
        current =>
          current.pid === owner.pid &&
          current.sessions.some(
            item =>
              item.agentId === session.agentId &&
              item.sessionId === session.sessionId &&
              item.providerPid === session.providerPid
          )
      );
      if (!stillOwned || !alive(session.providerPid) || !alive(owner.pid))
        throw new Error('candidate_provider_owner_changed');
      resolveMatch({
        agentId: session.agentId,
        sessionId: session.sessionId,
        providerPid: session.providerPid,
        ownerPid: owner.pid,
        unauthenticatedStatus: denied.status,
        eventType: match.type,
        eventDigest: fingerprint.digest,
        streams: [...match.streams],
      });
    }
  };
  const jobs = [candidatePort, owner.mainPort].flatMap((port, index) => {
    const baseUrl = `http://127.0.0.1:${port}`;
    const label = index === 0 ? 'candidate' : 'owner';
    return [
      readEvents(
        buildRuntimeApiUrl(
          RuntimeApiEndpoint.SESSION_EVENTS_STREAM,
          { sessionId: session.sessionId },
          { baseUrl, query: { agentId: session.agentId } }
        ),
        token,
        control.signal,
        receive(`${label}:session`, false)
      ),
      readEvents(
        buildRuntimeApiUrl(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM, {}, { baseUrl }),
        token,
        control.signal,
        receive(`${label}:global`, true)
      ),
    ];
  });
  try {
    return await Promise.race([matched, ...jobs]);
  } finally {
    control.abort();
    signal.removeEventListener('abort', abort);
    await Promise.allSettled(jobs);
  }
}

/** Existing candidate health is withheld until actual retained-provider event continuity.
 * Ordinary runtimes and bootstrap without retained providers have no continuity gate.
 * The serving generation never changes readiness because of this deployment-only check.
 */
export function getCandidateChatEventReadiness(): Readiness {
  if (readiness) return readiness;
  const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
  if (!generationId) return 'not-applicable';
  discoveryStartedAt ??= Date.now();
  if (!generationState) {
    if (Date.now() - discoveryStartedAt > DEADLINE_MS) {
      readiness = 'failed';
      return readiness;
    }
    if (!discoveryInFlight) {
      discoveryInFlight = true;
      void Promise.resolve().then(() => container
        .resolve<FileStorageManager>('StorageManager')
        .get<NonNullable<typeof generationState>>('deploy', 'runtime-generations'))
        .then(state => { generationState = state ?? undefined; })
        .catch(() => { /* Keep discovery pending within its bounded deadline. */ })
        .finally(() => { discoveryInFlight = false; });
    }
    return 'pending';
  }
  try {
    const state = generationState;
    const current = state.generations?.[generationId];
    if (!current || current.pid !== process.pid) {
      generationState = undefined;
      if (Date.now() - discoveryStartedAt > DEADLINE_MS) readiness = 'failed';
      return readiness ?? 'pending';
    }
    if (!state.activeGenerationId || state.activeGenerationId === generationId)
      return 'not-applicable';
    readiness = 'pending';
    void validateCandidateEventOwners(generationId);
    return readiness;
  } catch {
    readiness = 'failed';
    return readiness;
  }
}

async function validateCandidateEventOwners(generationId: string): Promise<void> {
  try {
    const owners = await getSessionEventOwners();
    if (owners.length === 0) {
      readiness = 'not-applicable';
      return;
    }
    const candidatePort = Number(process.env.SERVER_PORT);
    const ipc =
      process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(PathManager.getUserDataPath(), 'ipc');
    const token = JSON.parse(fs.readFileSync(path.join(ipc, 'sdk-token.json'), 'utf8')).token;
    if (
      !Number.isInteger(candidatePort) ||
      candidatePort <= 0 ||
      typeof token !== 'string' ||
      !token
    ) {
      throw new Error('candidate_event_auth_unavailable');
    }
    readiness = 'pending';
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), DEADLINE_MS);
    timer.unref();
    void Promise.all(owners.map(owner => verifyOwner(owner, candidatePort, token, control.signal)))
      .then(proofs => {
        recordProof(generationId, { status: 'passed', proofs });
        readiness = 'passed';
        console.log(
          '[CandidateChatEventReadiness] Real retained-provider session/global continuity passed'
        );
      })
      .catch((error: unknown) => {
        readiness = 'failed';
        const reason = error instanceof Error && /^candidate_[a-z_]+$/.test(error.message)
          ? error.message
          : control.signal.aborted ? 'candidate_event_continuity_timed_out'
          : 'candidate_event_transport_failed';
        try {
          recordProof(generationId, {
            status: 'failed',
            error: reason,
          });
        } catch {}
        console.error(
          `[CandidateChatEventReadiness] ${reason}; candidate stays unhealthy`
        );
      })
      .finally(() => {
        clearTimeout(timer);
        control.abort();
      });
    return;
  } catch {
    readiness = 'failed';
    return;
  }
}
