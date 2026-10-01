import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { createHash } from 'node:crypto';

import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { AuthorizationService } from '../../services/authorization-service';
import type { ManagedDeviceRegistryEntry } from '../managed-device-registry-types';
import {
  CloudflareRealtimeApiError,
  CloudflareRealtimeConfigurationError,
  buildCloudflareRealtimeParticipantId,
  callCloudflareRealtime,
  createCloudflareRealtimeSession,
  deleteCloudflareRealtimeSession,
  listCloudflareRealtimeSessionsForScope,
  listCloudflareRealtimeSessionsForSourceScope,
  loadCloudflareRealtimeSession,
  mergeCloudflareRealtimeDataChannels,
  storeCloudflareRealtimeSession,
  type CloudflareRealtimeParticipantRole,
  type CloudflareRealtimeSessionRecord,
} from '../cloudflare-realtime-sfu';
import {
  verifyThirdPartyDeviceRequest,
  type DeviceAuthResult,
} from '../third-party-api/device-signature-auth';
import {
  DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID,
  authorizeRealtimeDataChannelSource,
} from './realtime-source-authorization';
import { employeeProfileForWorkspace } from '../employee-team-presentation';
import {
  resolveCloudflareRealtimeAddedDataChannels,
  resolveCloudflareRealtimeInspectedDataChannels,
} from './realtime-datachannel-ids';
import type { AuthenticatedUser, ProxiedRequestOptions, RemoteChatEnv } from './contracts';

type HonoRequestContext = Context;

type ProxiedRequestBuilder = (
  env: RemoteChatEnv,
  original: Request,
  targetUrl: string,
  user: AuthenticatedUser | null,
  agentId: string | null,
  bodyBuffer?: ArrayBuffer | null,
  options?: ProxiedRequestOptions
) => Promise<Request>;

type UserDeviceAccessAuthorizer = (
  c: HonoRequestContext,
  userId: string,
  requestedDeviceId: string,
  viewerEmail?: string | null
) => Promise<boolean>;

type WorkspaceTunnelResolver = (
  c: HonoRequestContext,
  workspaceId: string | null,
  userId: string,
  requestedDeviceId: string | null,
  requestedDeviceSource: 'query',
  nonce: string,
  viewerEmail?: string | null
) => Promise<string | Response>;

export type RemoteDesktopRealtimeHandlerDependencies = {
  applyCorsHeaders: (headers: Headers, origin: string | undefined, env: RemoteChatEnv) => void;
  applySecurityHeaders: (headers: Headers, nonce: string, allowedOrigins?: string[]) => void;
  asRecord: (value: unknown) => Record<string, unknown> | null;
  authorizeUserDeviceAccess: UserDeviceAccessAuthorizer;
  createProxiedRequest: ProxiedRequestBuilder;
  generateNonce: () => string;
  getRegisteredAuthenticatedUserId: (user: AuthenticatedUser) => string | null;
  getRemoteEnv: (c: HonoRequestContext) => RemoteChatEnv;
  managedDeviceRegistryById: Map<string, ManagedDeviceRegistryEntry>;
  parseAllowedOrigins: (env: RemoteChatEnv) => string[];
  resolveAuthenticatedUser: (c: HonoRequestContext) => Promise<AuthenticatedUser | null>;
  resolveWorkspaceTunnelBaseUrl: WorkspaceTunnelResolver;
  trimOptionalString: (value: unknown) => string | null;
};

export const createRemoteDesktopRealtimeHandlers = (
  dependencies: RemoteDesktopRealtimeHandlerDependencies
) => {
  const {
    applyCorsHeaders,
    applySecurityHeaders,
    asRecord,
    authorizeUserDeviceAccess,
    createProxiedRequest,
    generateNonce,
    getRegisteredAuthenticatedUserId,
    getRemoteEnv,
    managedDeviceRegistryById: MANAGED_DEVICE_REGISTRY_BY_ID,
    parseAllowedOrigins,
    resolveAuthenticatedUser,
    resolveWorkspaceTunnelBaseUrl,
    trimOptionalString,
  } = dependencies;

  const resolveDevicePackId = (deviceId: string | null): string | null => {
    const managed = deviceId ? MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId) : undefined;
    return trimOptionalString(managed?.workspaces?.[0]?.workspaceId);
  };

  const REMOTE_DESKTOP_REALTIME_INPUT_CHANNEL = 'aglit-remote-desktop-viewer-input-v1';
  const resolvePublisherCallbackBaseUrl = (env: RemoteChatEnv): string => {
    const configuredOrigin = trimOptionalString(env.AGLIT_APP_ORIGIN);
    if (!configuredOrigin) {
      throw new Error('AGLIT_APP_ORIGIN is required');
    }

    let parsed: URL;
    try {
      parsed = new URL(configuredOrigin);
    } catch {
      throw new Error('AGLIT_APP_ORIGIN must be a valid HTTPS origin');
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(
        'AGLIT_APP_ORIGIN must be an HTTPS origin without credentials, path, query, or fragment'
      );
    }
    return parsed.href;
  };
  const PUBLISHER_WAKE_SUCCESS_COOLDOWN_MS = 5_000;
  const PUBLISHER_WAKE_FAILURE_COOLDOWN_MS = 30_000;
  const publisherWakeStateByEnvironment = new WeakMap<
    object,
    Map<string, { inFlight: Promise<void> | null; retryAfterMs: number }>
  >();

  const resolveManagedDeviceRequestAuth = async (
    c: HonoRequestContext,
    rawBody: string
  ): Promise<DeviceAuthResult> => {
    const pathname = new URL(c.req.url).pathname;
    const consolidatedAuth = c.get('managedDeviceAuth') as
      | Extract<DeviceAuthResult, { ok: true }>
      | undefined;
    if (consolidatedAuth?.signedPath === pathname) {
      return consolidatedAuth;
    }
    return verifyThirdPartyDeviceRequest({
      request: c.req.raw,
      bodySha256: createHash('sha256').update(rawBody).digest('hex'),
      expectedPath: pathname,
      env: getRemoteEnv(c),
    });
  };

  const orchestratePersistentRemoteDesktopPublisher = async (input: {
    authenticatedUser: AuthenticatedUser;
    env: RemoteChatEnv;
    forceRestart?: boolean;
    record: CloudflareRealtimeSessionRecord;
    registeredUserId: string;
    targetOrigin: string;
    viewerSessionId?: string;
  }): Promise<{ publisherReady: boolean }> => {
    const { authenticatedUser, env, record, registeredUserId, targetOrigin } = input;
    const publicApiBaseUrl = resolvePublisherCallbackBaseUrl(env);
    const orchestrationInput = {
      agentId: record.agentId,
      deviceId: record.deviceId,
      workspaceId: record.workspaceId,
      sessionId: record.chatSessionId,
      streamId: record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID,
      streamType: 'desktop' as const,
      publicApiBaseUrl,
      ...(input.viewerSessionId ? { viewerSessionId: input.viewerSessionId } : {}),
      ...(input.forceRestart ? { forceRestart: true } : {}),
    };
    const orchestrationBody = JSON.stringify(orchestrationInput);
    const orchestrationRuntimeClient = createRuntimeApiClient({
      baseUrl: targetOrigin,
      context: 'remote',
    });
    const runtimeRequest = orchestrationRuntimeClient.prepare(
      RuntimeApiEndpoint.ORCHESTRATE_PERSISTENT_REMOTE_DESKTOP_PUBLISHER,
      orchestrationInput
    );
    const orchestrationRequest = await createProxiedRequest(
      env,
      new Request(runtimeRequest.url, {
        method: runtimeRequest.method,
        headers: { 'content-type': 'application/json' },
        body: orchestrationBody,
      }),
      runtimeRequest.url,
      authenticatedUser,
      record.agentId,
      new TextEncoder().encode(orchestrationBody).buffer,
      {
        workerIdentity: {
          email: authenticatedUser.email,
          userId: authenticatedUser.id ?? registeredUserId,
          deviceId: record.deviceId,
          authMode: 'email',
        },
      }
    );
    const response = await fetch(orchestrationRequest);
    if (response.ok) {
      const payload = asRecord(await response.json().catch(() => null));
      return { publisherReady: asRecord(payload?.persistentPublisher)?.ready === true };
    }
    const payload = asRecord(await response.json().catch(() => null));
    const errorCode =
      trimOptionalString(payload?.code) || trimOptionalString(payload?.error) || 'unknown_error';
    throw new Error(`Persistent publisher orchestration failed (${response.status}: ${errorCode})`);
  };

  const readDevicePublishers = async (
    c: HonoRequestContext,
    record: CloudflareRealtimeSessionRecord
  ): Promise<Array<Record<string, unknown>>> => {
    const targetOrigin = await resolveWorkspaceTunnelBaseUrl(
      c,
      record.workspaceId,
      record.participantSubject,
      record.deviceId,
      'query',
      generateNonce(),
      record.participantEmail ?? null
    );
    if (typeof targetOrigin !== 'string') return [];
    const streamId = record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
    const presenceUrl = new URL(
      '/remote-access/api/system/remote-desktop/realtime/publisher/presence',
      targetOrigin
    );
    presenceUrl.searchParams.set('streamId', streamId);
    const presenceRequest = await createProxiedRequest(
      getRemoteEnv(c),
      new Request(presenceUrl.toString(), { method: 'GET' }),
      presenceUrl.toString(),
      {
        email: record.participantEmail || 'publisher@aglit.ai',
        source: 'public-email-session',
        id: record.participantSubject,
        registeredUserId: record.participantSubject,
      },
      record.agentId,
      null,
      {
        workerIdentity: {
          email: record.participantEmail || 'publisher@aglit.ai',
          userId: record.participantSubject,
          deviceId: record.deviceId,
          authMode: 'email',
        },
      }
    );
    const response = await fetch(presenceRequest);
    if (!response.ok) return [];
    const payload = asRecord(await response.json().catch(() => null));
    return Array.isArray(payload?.publishers)
      ? payload.publishers
          .map(asRecord)
          .filter((item): item is Record<string, unknown> => Boolean(item))
      : [];
  };

  const deviceHasLivePublisher = async (
    c: HonoRequestContext,
    record: CloudflareRealtimeSessionRecord
  ): Promise<boolean> => {
    try {
      const publishers = await readDevicePublishers(c, record);
      if (publishers.length === 0) return true;
      return publishers.some(
        item => typeof item.realtimeSessionId === 'string' && item.realtimeSessionId.trim()
      );
    } catch {
      return true;
    }
  };

  const readLivePublisherSession = async (
    c: HonoRequestContext,
    record: CloudflareRealtimeSessionRecord,
    sourceSessionId: string
  ): Promise<CloudflareRealtimeSessionRecord | null> => {
    try {
      const publishers = await readDevicePublishers(c, record);
      const match = publishers.find(item => item.realtimeSessionId === sourceSessionId);
      if (!match || typeof match.deviceId !== 'string' || match.deviceId !== record.deviceId)
        return null;
      const streamId =
        typeof match.streamId === 'string' && match.streamId.trim()
          ? match.streamId.trim()
          : record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
      return {
        realtimeSessionId: sourceSessionId,
        participantId: sourceSessionId,
        participantRole: 'publisher',
        participantSubject: record.participantSubject,
        deviceId: record.deviceId,
        workspaceId: record.workspaceId,
        chatSessionId: record.chatSessionId,
        agentId: record.agentId,
        streamId,
        createdAt: new Date().toISOString(),
      };
    } catch {
      return null;
    }
  };

  const scheduleBackgroundWork = (c: HonoRequestContext, promise: Promise<unknown>): void => {
    const executionCtx = (() => {
      try {
        return (c.executionCtx as { waitUntil?: (next: Promise<unknown>) => void }) || null;
      } catch {
        return null;
      }
    })();
    if (executionCtx?.waitUntil) {
      executionCtx.waitUntil(promise);
      return;
    }
    void promise;
  };

  const wakePersistentPublisher = async (input: {
    c: HonoRequestContext;
    authenticatedUser: AuthenticatedUser;
    registeredUserId: string;
    record: CloudflareRealtimeSessionRecord;
    forceRestart?: boolean;
    targetOrigin?: string;
    viewerSessionId?: string;
  }): Promise<void> => {
    let targetOrigin = input.targetOrigin;
    if (!targetOrigin) {
      const resolved = await resolveWorkspaceTunnelBaseUrl(
        input.c,
        input.record.workspaceId,
        input.registeredUserId,
        input.record.deviceId,
        'query',
        generateNonce(),
        input.authenticatedUser.email
      );
      if (typeof resolved !== 'string') return;
      targetOrigin = resolved;
    }

    const environment = getRemoteEnv(input.c);
    let publisherWakeStateByScope = publisherWakeStateByEnvironment.get(environment);
    if (!publisherWakeStateByScope) {
      publisherWakeStateByScope = new Map();
      publisherWakeStateByEnvironment.set(environment, publisherWakeStateByScope);
    }
    const now = Date.now();
    for (const [key, state] of publisherWakeStateByScope) {
      if (!state.inFlight && state.retryAfterMs <= now) {
        publisherWakeStateByScope.delete(key);
      }
    }
    const streamId = input.record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
    const wakeKey = [input.record.deviceId, streamId, input.viewerSessionId || 'source'].join(':');
    const existingWake = publisherWakeStateByScope.get(wakeKey);
    if (existingWake?.inFlight || (existingWake?.retryAfterMs ?? 0) > now) {
      return;
    }

    const state = { inFlight: null as Promise<void> | null, retryAfterMs: 0 };
    const promise = orchestratePersistentRemoteDesktopPublisher({
      authenticatedUser: input.authenticatedUser,
      env: environment,
      forceRestart: input.forceRestart,
      record: input.record,
      registeredUserId: input.registeredUserId,
      targetOrigin,
      viewerSessionId: input.viewerSessionId,
    })
      .then(async ({ publisherReady }) => {
        state.retryAfterMs = Date.now() + PUBLISHER_WAKE_SUCCESS_COOLDOWN_MS;
        // Reusing a warm publisher does not add its tracks again. Refresh discovery
        // for this authorized viewer after the short device-side lease has expired.
        let publishers = await listCloudflareRealtimeSessionsForSourceScope(environment, {
          deviceId: input.record.deviceId,
          streamId,
        });
        const deviceAlreadyPublishing =
          publisherReady &&
          publishers.length === 0 &&
          (await deviceHasLivePublisher(input.c, input.record));
        if (
          publisherReady &&
          publishers.length === 0 &&
          !input.forceRestart &&
          !deviceAlreadyPublishing
        ) {
          // A stale supervisor acknowledgement cannot prove that its media session still
          // exists. Recover through the preserving publisher lifecycle, once per wake.
          await orchestratePersistentRemoteDesktopPublisher({
            authenticatedUser: input.authenticatedUser,
            env: environment,
            forceRestart: true,
            record: input.record,
            registeredUserId: input.registeredUserId,
            targetOrigin,
          });
          publishers = await listCloudflareRealtimeSessionsForSourceScope(environment, {
            deviceId: input.record.deviceId,
            streamId,
          });
        }
        const publisher = publishers.find(record => record.participantRole === 'publisher');
        const videoTrack = publisher?.tracks?.find(
          track =>
            track.location === 'local' &&
            track.trackName &&
            (track.kind === undefined || track.kind === 'video')
        );
        if (publisher && typeof videoTrack?.trackName === 'string') {
          await pushVerifiedPublisherPresenceToDevice({
            c: input.c,
            record: publisher,
            videoTrackName: videoTrack.trackName,
            leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            authorizedViewer: input.authenticatedUser,
          });
        }
      })
      .catch(error => {
        state.retryAfterMs = Date.now() + PUBLISHER_WAKE_FAILURE_COOLDOWN_MS;
        console.warn('[RemoteDesktopRealtime] Persistent publisher wake failed', {
          deviceId: input.record.deviceId,
          streamId,
          forceRestart: Boolean(input.forceRestart),
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        state.inFlight = null;
      });
    state.inFlight = promise;
    publisherWakeStateByScope.set(wakeKey, state);
    scheduleBackgroundWork(input.c, promise);
  };

  const handleCreateRemoteDesktopRealtimeSession = async (c: HonoRequestContext) => {
    const nonce = generateNonce();
    const env = getRemoteEnv(c);
    const requestOrigin = c.req.header('Origin');
    const respond = (payload: Record<string, unknown>, status: ContentfulStatusCode): Response => {
      const response = c.json(payload, status);
      const allowedOrigins = parseAllowedOrigins(env);
      applySecurityHeaders(response.headers, nonce, allowedOrigins);
      applyCorsHeaders(response.headers, requestOrigin, env);
      response.headers.set('Cache-Control', 'no-store');
      return response;
    };

    const pathSegments = new URL(c.req.url).pathname.split('/').filter(Boolean);
    const deviceId =
      trimOptionalString(c.req.param('employeeId')) ||
      trimOptionalString(c.req.param('deviceId')) ||
      trimOptionalString(pathSegments[3]);
    const sessionId =
      trimOptionalString(c.req.param('sessionId')) || trimOptionalString(pathSegments[5]);
    const workspaceId = resolveDevicePackId(deviceId);
    const cachedBody = c.get('managedDeviceRawBody');
    const rawBody = typeof cachedBody === 'string' ? cachedBody : await c.req.text();
    let body: Record<string, unknown> = {};
    try {
      body = asRecord(rawBody ? JSON.parse(rawBody) : null) ?? {};
    } catch {
      body = {};
    }
    const participantRole = trimOptionalString(
      body?.participantRole ?? c.req.query('participantRole')
    ) as CloudflareRealtimeParticipantRole | null;
    const streamId =
      trimOptionalString(body?.streamId) ||
      trimOptionalString(c.req.query('streamId')) ||
      DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
    const managedDevice = deviceId ? MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId) : undefined;
    const registryWorkspace = managedDevice?.workspaces?.find(
      workspace => trimOptionalString(workspace.workspaceId) === workspaceId
    );
    // Packaged persistent publishers sign deviceId/workspace/session but historically omit
    // agentId. Desktop identity is device + stream; agentId is orchestration metadata only.
    const agentId =
      trimOptionalString(body.agentId) ||
      trimOptionalString(c.req.query('agentId')) ||
      (participantRole === 'publisher'
        ? trimOptionalString(
            employeeProfileForWorkspace(deviceId ?? '', workspaceId ?? '')?.primaryAssistantAgentId
          ) ||
          trimOptionalString(registryWorkspace?.primaryAssistantAgentId) ||
          'desktop-publisher'
        : null);
    if (
      !deviceId ||
      !workspaceId ||
      !sessionId ||
      !agentId ||
      (participantRole !== 'publisher' && participantRole !== 'viewer')
    ) {
      const missing = [
        !deviceId ? 'deviceId' : null,
        !workspaceId ? 'workspaceId' : null,
        !sessionId ? 'sessionId' : null,
        !agentId ? 'agentId' : null,
        participantRole !== 'publisher' && participantRole !== 'viewer' ? 'participantRole' : null,
      ].filter((value): value is string => Boolean(value));
      return respond(
        {
          error: 'invalid_scope',
          message: `deviceId, workspaceId, sessionId, agentId, and participantRole are required (missing: ${missing.join(', ') || 'unknown'}).`,
        },
        400
      );
    }
    const signedDeviceAuth =
      participantRole === 'publisher' ? await resolveManagedDeviceRequestAuth(c, rawBody) : null;
    if (signedDeviceAuth && !signedDeviceAuth.ok) {
      return respond(
        { error: signedDeviceAuth.code, message: signedDeviceAuth.message },
        signedDeviceAuth.status as ContentfulStatusCode
      );
    }
    if (signedDeviceAuth?.ok && signedDeviceAuth.deviceId !== deviceId) {
      return respond(
        { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
        403
      );
    }

    const authenticatedUser = signedDeviceAuth?.ok ? null : await resolveAuthenticatedUser(c);
    if (!signedDeviceAuth?.ok && !authenticatedUser) {
      return respond(
        { error: 'authentication_required', message: 'Authentication is required.' },
        401
      );
    }
    if (authenticatedUser?.source === 'session') {
      const authService = c.get('authService') as AuthorizationService;
      const requestSessionId = authenticatedUser.sessionId;
      const csrfToken = c.req.header('x-aglit-csrf') ?? c.req.header('X-AGLIT-CSRF') ?? '';
      if (
        !requestSessionId ||
        !authenticatedUser.sessionCsrfToken ||
        !authService.validateCsrfToken(authenticatedUser.sessionCsrfToken, csrfToken)
      ) {
        return respond({ error: 'csrf_invalid', message: 'A valid CSRF token is required.' }, 403);
      }
    }
    type RealtimeRequestIdentity = { userId: string; email: string };
    const resolveRequestIdentity = async (): Promise<RealtimeRequestIdentity | Response> => {
      if (!signedDeviceAuth?.ok) {
        if (!authenticatedUser) {
          return respond(
            { error: 'authentication_required', message: 'Authentication is required.' },
            401
          );
        }
        const registeredUserId = getRegisteredAuthenticatedUserId(authenticatedUser);
        if (!registeredUserId) {
          return respond(
            { error: 'user_not_found', message: 'Authenticated user was not found.' },
            403
          );
        }
        const canAccessDevice = await authorizeUserDeviceAccess(
          c,
          registeredUserId,
          deviceId,
          authenticatedUser.email
        );
        if (!canAccessDevice) {
          return respond(
            {
              error: 'device_forbidden',
              message: 'The authenticated user cannot access this device.',
            },
            403
          );
        }
        return { userId: registeredUserId, email: authenticatedUser.email };
      }

      const managedDevice = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId);
      const ownerUserId = trimOptionalString(managedDevice?.remoteAccess?.ownerUserId);
      const ownerEmail = trimOptionalString(managedDevice?.remoteAccess?.ownerEmail);
      const workspaceRegistered = managedDevice?.workspaces?.some(
        workspace => trimOptionalString(workspace.workspaceId) === workspaceId
      );
      if (!ownerUserId || !ownerEmail || !workspaceRegistered) {
        return respond(
          {
            error: 'managed_device_scope_forbidden',
            message: 'The managed device is not registered for the requested workspace.',
          },
          403
        );
      }
      return { userId: ownerUserId, email: ownerEmail };
    };
    const requestIdentity = await resolveRequestIdentity();
    if (requestIdentity instanceof Response) {
      return requestIdentity;
    }

    const targetOriginOrResponse = await resolveWorkspaceTunnelBaseUrl(
      c,
      workspaceId,
      requestIdentity.userId,
      deviceId,
      'query',
      nonce,
      requestIdentity.email
    );
    if (typeof targetOriginOrResponse !== 'string') {
      return targetOriginOrResponse;
    }

    // Desktop transport identity is intentionally device + stream. The caller has
    // already passed the consolidated device authorization above; chat, workspace,
    // and agent values are orchestration context only and never grant stream access.
    const participantSubject = participantRole === 'publisher' ? deviceId : requestIdentity.userId;
    const participantId = buildCloudflareRealtimeParticipantId({
      deviceId,
      streamId,
      participantRole,
      participantSubject,
    });
    try {
      const replicaRealtimeSessionId =
        signedDeviceAuth?.ok && participantRole === 'publisher'
          ? trimOptionalString(body.realtimeSessionId)
          : null;
      if (replicaRealtimeSessionId) {
        const replicaTracks = Array.isArray(body.tracks)
          ? body.tracks.filter(
              (track): track is Record<string, unknown> =>
                Boolean(track) && typeof track === 'object' && !Array.isArray(track)
            )
          : [];
        const replicaRecord: CloudflareRealtimeSessionRecord = {
          realtimeSessionId: replicaRealtimeSessionId,
          participantId,
          participantRole,
          participantSubject,
          deviceId,
          workspaceId,
          chatSessionId: sessionId,
          agentId,
          streamId,
          createdAt: new Date().toISOString(),
          ...(replicaTracks.length > 0 ? { tracks: replicaTracks } : {}),
          ...(participantRole === 'publisher' && body?.inputChannelMode === 'per-viewer'
            ? { inputChannelMode: 'per-viewer' as const }
            : {}),
        };
        await createCloudflareRealtimeSession(env, replicaRecord, {
          waitUntil: work => scheduleBackgroundWork(c, work),
        });
        if (replicaTracks.length > 0) {
          await storeCloudflareRealtimeSession(env, replicaRecord, {
            waitUntil: work => scheduleBackgroundWork(c, work),
          });
        }
        return respond(
          {
            sessionId: replicaRealtimeSessionId,
            participantId,
            participantRole,
          },
          201
        );
      }
      const providerPayload = await callCloudflareRealtime(env, {
        action: 'create-session',
        // The nonce prevents a reconnect from aliasing the previous peer onto the same provider
        // session while participantId remains the stable authorization and discovery identity.
        correlationId: `${participantId}:${nonce}`,
      });
      const realtimeSessionId = trimOptionalString(providerPayload.sessionId);
      if (!realtimeSessionId) {
        throw new CloudflareRealtimeApiError(502, 'missing_session_id');
      }
      await createCloudflareRealtimeSession(
        env,
        {
          realtimeSessionId,
          participantId,
          participantRole,
          participantSubject,
          deviceId,
          workspaceId,
          chatSessionId: sessionId,
          agentId,
          streamId,
          ...(participantRole === 'publisher' && body?.inputChannelMode === 'per-viewer'
            ? { inputChannelMode: 'per-viewer' as const }
            : {}),
          createdAt: new Date().toISOString(),
        },
        { waitUntil: work => scheduleBackgroundWork(c, work) }
      );
      console.info('[RemoteDesktopRealtime] session-registered', {
        participantRole,
        inputChannelMode: body?.inputChannelMode ?? 'shared',
        realtimeSessionId,
        deviceId,
        workspaceId,
        chatSessionId: sessionId,
        agentId,
        streamId,
        scopeKey: `${deviceId}:${workspaceId}:${sessionId}:${agentId}:${streamId}`,
        timestamp: new Date().toISOString(),
      });
      if (participantRole === 'viewer' && authenticatedUser) {
        await wakePersistentPublisher({
          c,
          authenticatedUser,
          record: {
            realtimeSessionId,
            participantId,
            participantRole,
            participantSubject,
            deviceId,
            workspaceId,
            chatSessionId: sessionId,
            agentId,
            streamId,
            createdAt: new Date().toISOString(),
          },
          registeredUserId: requestIdentity.userId,
          targetOrigin: targetOriginOrResponse,
          // Keep the publisher warm for video, but do not attach this viewer's input yet. The
          // provider-side local DataChannel does not exist until the viewer completes its channel
          // creation and post-channel renegotiation below. Attaching it here races those mutations
          // and Cloudflare rejects one side with not_found_track_error. The renegotiation handler
          // hands this exact viewer id to the publisher only after the local channel is persisted.
        });
      }
      return respond(
        {
          sessionId: realtimeSessionId,
          participantId,
          participantRole,
          ...(asRecord(providerPayload.sessionDescription)
            ? { sessionDescription: providerPayload.sessionDescription }
            : {}),
        },
        201
      );
    } catch (error) {
      if (error instanceof CloudflareRealtimeConfigurationError) {
        return respond(
          {
            error: 'cloudflare_realtime_unconfigured',
            message: 'Cloudflare Realtime SFU is not configured.',
          },
          503
        );
      }
      console.error('[RemoteChatProxy] Cloudflare Realtime session creation failed', {
        message: error instanceof Error ? error.message : String(error),
        providerStatus: error instanceof CloudflareRealtimeApiError ? error.providerStatus : null,
        providerCode: error instanceof CloudflareRealtimeApiError ? error.providerCode : null,
      });
      return respond(
        { error: 'realtime_session_failed', message: 'Unable to create the realtime session.' },
        502
      );
    }
  };

  const createRealtimeResponse = (c: HonoRequestContext) => {
    const env = getRemoteEnv(c);
    const nonce = generateNonce();
    const requestOrigin = c.req.header('Origin');
    return (payload: Record<string, unknown>, status: ContentfulStatusCode): Response => {
      const response = c.json(payload, status);
      const allowedOrigins = parseAllowedOrigins(env);
      applySecurityHeaders(response.headers, nonce, allowedOrigins);
      applyCorsHeaders(response.headers, requestOrigin, env);
      response.headers.set('Cache-Control', 'no-store');
      return response;
    };
  };

  const isRealtimeSessionDescription = (
    value: unknown
  ): value is { sdp: string; type: 'answer' | 'offer' } => {
    const record = asRecord(value);
    return (
      typeof record?.sdp === 'string' &&
      record.sdp.length > 0 &&
      (record.type === 'answer' || record.type === 'offer')
    );
  };

  const realtimeSessionMatchesScope = (
    record: CloudflareRealtimeSessionRecord,
    input: {
      realtimeSessionId: string;
      deviceId: string;
    }
  ): boolean =>
    record.realtimeSessionId === input.realtimeSessionId && record.deviceId === input.deviceId;

  type AuthorizedRealtimeSession = {
    record: CloudflareRealtimeSessionRecord;
    body: Record<string, unknown>;
    rawBody: string;
    authenticatedUser?: AuthenticatedUser;
    registeredUserId?: string;
  };

  const authorizeRealtimeSessionOperation = async (
    c: HonoRequestContext
  ): Promise<AuthorizedRealtimeSession | Response> => {
    const respond = createRealtimeResponse(c);
    const env = getRemoteEnv(c);
    const pathSegments = new URL(c.req.url).pathname.split('/').filter(Boolean);
    const deviceId =
      trimOptionalString(c.req.param('employeeId')) ||
      trimOptionalString(c.req.param('deviceId')) ||
      trimOptionalString(pathSegments[3]);
    const chatSessionId =
      trimOptionalString(c.req.param('sessionId')) || trimOptionalString(pathSegments[5]);
    const workspaceId = resolveDevicePackId(deviceId);
    const realtimeSessionId =
      trimOptionalString(c.req.param('realtimeSessionId')) || trimOptionalString(pathSegments[9]);
    const cachedBody = c.get('managedDeviceRawBody');
    const rawBody = typeof cachedBody === 'string' ? cachedBody : await c.req.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = rawBody ? asRecord(JSON.parse(rawBody)) : {};
    } catch {
      body = null;
    }
    if (!deviceId || !workspaceId || !chatSessionId || !realtimeSessionId || !body) {
      return respond(
        { error: 'invalid_scope', message: 'The complete session scope is required.' },
        400
      );
    }
    const record = await loadCloudflareRealtimeSession(env, realtimeSessionId);
    if (!record) {
      return respond(
        { error: 'realtime_session_not_found', message: 'Realtime session not found.' },
        404
      );
    }
    if (
      !realtimeSessionMatchesScope(record, {
        realtimeSessionId,
        deviceId,
      })
    ) {
      return respond({ error: 'scope_mismatch', message: 'Realtime session scope mismatch.' }, 403);
    }

    if (record.participantRole === 'publisher') {
      const deviceAuth = await resolveManagedDeviceRequestAuth(c, rawBody);
      if (!deviceAuth.ok) {
        return respond(
          { error: deviceAuth.code, message: deviceAuth.message },
          deviceAuth.status as ContentfulStatusCode
        );
      }
      if (deviceAuth.deviceId !== deviceId || record.participantSubject !== deviceId) {
        return respond(
          { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
          403
        );
      }
      return { record, body, rawBody };
    }

    const authenticatedUser = await resolveAuthenticatedUser(c);
    if (!authenticatedUser) {
      return respond(
        { error: 'authentication_required', message: 'Authentication is required.' },
        401
      );
    }
    if (authenticatedUser.source === 'session') {
      const authService = c.get('authService') as AuthorizationService;
      const requestSessionId = authenticatedUser.sessionId;
      const csrfToken = c.req.header('x-aglit-csrf') ?? c.req.header('X-AGLIT-CSRF') ?? '';
      if (
        !requestSessionId ||
        !authenticatedUser.sessionCsrfToken ||
        !authService.validateCsrfToken(authenticatedUser.sessionCsrfToken, csrfToken)
      ) {
        return respond({ error: 'csrf_invalid', message: 'A valid CSRF token is required.' }, 403);
      }
    }
    const registeredUserId = getRegisteredAuthenticatedUserId(authenticatedUser);
    if (!registeredUserId || registeredUserId !== record.participantSubject) {
      return respond(
        { error: 'participant_forbidden', message: 'Participant scope mismatch.' },
        403
      );
    }
    const canAccessDevice = await authorizeUserDeviceAccess(
      c,
      registeredUserId,
      deviceId,
      authenticatedUser.email
    );
    if (!canAccessDevice) {
      return respond(
        { error: 'device_forbidden', message: 'The authenticated user cannot access this device.' },
        403
      );
    }
    return { record, body, rawBody, authenticatedUser, registeredUserId };
  };

  const handleCloseRemoteDesktopRealtimeSession = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;

    const tracks = (authorized.record.tracks ?? []).flatMap(track => {
      const mid = trimOptionalString(track.mid);
      return mid ? [{ mid }] : [];
    });
    const dataChannels = (authorized.record.dataChannels ?? []).flatMap(channel =>
      typeof channel.id === 'number' ? [{ id: channel.id }] : []
    );
    const cleanupOperations: Array<Promise<Record<string, unknown>>> = [];
    if (tracks.length > 0) {
      cleanupOperations.push(
        callCloudflareRealtime(getRemoteEnv(c), {
          action: 'close-tracks',
          realtimeSessionId: authorized.record.realtimeSessionId,
          body: { tracks, force: true },
        })
      );
    }
    if (dataChannels.length > 0) {
      cleanupOperations.push(
        callCloudflareRealtime(getRemoteEnv(c), {
          action: 'close-datachannels',
          realtimeSessionId: authorized.record.realtimeSessionId,
          body: { dataChannels },
        })
      );
    }

    const cleanupResults = await Promise.allSettled(cleanupOperations);
    const failedCleanup = cleanupResults.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failedCleanup) {
      // Cloudflare may already have expired a viewer session or its tracks. The local
      // orchestration record must not keep that dead session discoverable forever: doing so
      // makes every recovery attach to an unavailable source and produces reconnect storms.
      if (
        failedCleanup.reason instanceof CloudflareRealtimeApiError &&
        (failedCleanup.reason.providerStatus === 404 || failedCleanup.reason.providerStatus === 410)
      ) {
        await deleteCloudflareRealtimeSession(getRemoteEnv(c), authorized.record.realtimeSessionId);
        return respond({ success: true, alreadyClosed: true }, 200);
      }
      return handleCloudflareRealtimeError(failedCleanup.reason, respond);
    }
    await deleteCloudflareRealtimeSession(getRemoteEnv(c), authorized.record.realtimeSessionId);
    return respond({ success: true }, 200);
  };
  const normalizeRealtimeTrack = (value: unknown): Record<string, unknown> | null => {
    const track = asRecord(value);
    if (!track || (track.location !== 'local' && track.location !== 'remote')) return null;
    const normalized: Record<string, unknown> = { location: track.location };
    for (const key of ['mid', 'sessionId', 'trackName', 'kind'] as const) {
      const field = trimOptionalString(track[key]);
      if (field) normalized[key] = field;
    }
    if (typeof track.bidirectionalMediaStream === 'boolean') {
      normalized.bidirectionalMediaStream = track.bidirectionalMediaStream;
    }
    const simulcast = asRecord(track.simulcast);
    if (simulcast) {
      normalized.simulcast = {
        ...(trimOptionalString(simulcast.preferredRid)
          ? { preferredRid: trimOptionalString(simulcast.preferredRid) }
          : {}),
        ...(simulcast.priorityOrdering === 'none' || simulcast.priorityOrdering === 'asciibetical'
          ? { priorityOrdering: simulcast.priorityOrdering }
          : {}),
        ...(simulcast.ridNotAvailable === 'none' || simulcast.ridNotAvailable === 'asciibetical'
          ? { ridNotAvailable: simulcast.ridNotAvailable }
          : {}),
      };
    }
    return normalized;
  };

  const mergeRealtimeTrackDescriptors = (
    requestedTracks: Record<string, unknown>[],
    providerTracks: unknown[]
  ): Record<string, unknown>[] =>
    providerTracks.flatMap((value, index) => {
      const providerTrack = asRecord(value);
      if (!providerTrack) return [];
      const providerTrackName = trimOptionalString(providerTrack.trackName);
      const providerMid = trimOptionalString(providerTrack.mid);
      const requestedTrack =
        requestedTracks.find(track => {
          const requestedTrackName = trimOptionalString(track.trackName);
          const requestedMid = trimOptionalString(track.mid);
          return (
            (providerTrackName && requestedTrackName === providerTrackName) ||
            (providerMid && requestedMid === providerMid)
          );
        }) ?? requestedTracks[index];
      if (!requestedTrack) return [providerTrack];
      return [
        {
          ...providerTrack,
          // Cloudflare commonly returns only `mid` and `trackName`. Keep the
          // authenticated scope-bearing request fields so publisher discovery and
          // subsequent viewer authorization do not lose location/session identity.
          ...requestedTrack,
          ...(providerMid ? { mid: providerMid } : {}),
        },
      ];
    });

  const isMissingRemoteRealtimeTrack = (track: Record<string, unknown>): boolean => {
    if (track.location !== 'remote') return false;
    const error = [track.errorCode, track.errorDescription]
      .filter((value): value is string => typeof value === 'string')
      .join(' ')
      .toLowerCase();
    return error.includes('not_found_track') || error.includes('track not found');
  };

  const isMissingRemoteRealtimeTrackError = (error: unknown): boolean => {
    const providerCode =
      error instanceof CloudflareRealtimeApiError ? (error.providerCode ?? '') : '';
    const message = `${providerCode} ${error instanceof Error ? error.message : String(error ?? '')}`;
    const normalized = message.toLowerCase();
    return normalized.includes('not_found_track') || normalized.includes('track not found');
  };

  const shouldInvalidateRemotePublisherAfterProviderError = (
    error: unknown,
    participantRole: CloudflareRealtimeParticipantRole,
    tracks: Record<string, unknown>[]
  ): boolean => {
    if (
      participantRole !== 'viewer' ||
      !tracks.some(track => track.location === 'remote' && trimOptionalString(track.sessionId))
    ) {
      return false;
    }
    if (isMissingRemoteRealtimeTrackError(error)) return true;
    return (
      error instanceof CloudflareRealtimeApiError &&
      (error.providerStatus === 404 ||
        error.providerStatus === 409 ||
        error.providerStatus === 410 ||
        error.providerStatus >= 500)
    );
  };

  const pushVerifiedPublisherPresenceToDevice = async (input: {
    c: HonoRequestContext;
    record: CloudflareRealtimeSessionRecord;
    videoTrackName: string;
    leaseExpiresAt: string;
    rawBody?: string;
    authorizedViewer?: AuthenticatedUser;
  }): Promise<void> => {
    const fromContext = input.c.get('managedDeviceAuth') as
      | Extract<DeviceAuthResult, { ok: true }>
      | undefined;
    const managedAuth = input.authorizedViewer
      ? null
      : fromContext?.ok === true
        ? fromContext
        : await resolveManagedDeviceRequestAuth(input.c, input.rawBody ?? '');
    const ownerUserId = input.authorizedViewer
      ? getRegisteredAuthenticatedUserId(input.authorizedViewer)
      : managedAuth?.ok
        ? managedAuth.ownerUserId
        : null;
    const ownerEmail =
      input.authorizedViewer?.email || (managedAuth?.ok ? managedAuth.ownerEmail : null);
    if (!ownerUserId || !ownerEmail) return;
    const targetOrigin = await resolveWorkspaceTunnelBaseUrl(
      input.c,
      input.record.workspaceId,
      ownerUserId,
      input.record.deviceId,
      'query',
      generateNonce(),
      ownerEmail
    );
    if (typeof targetOrigin !== 'string') return;
    const presenceUrl = new URL(
      '/remote-access/api/system/remote-desktop/realtime/publisher/presence',
      targetOrigin
    );
    const presenceBody = JSON.stringify({
      deviceId: input.record.deviceId,
      streamId: input.record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID,
      realtimeSessionId: input.record.realtimeSessionId,
      videoTrackName: input.videoTrackName,
      leaseExpiresAt: input.leaseExpiresAt,
      ...(input.record.inputChannelMode === 'per-viewer' ? { inputChannelMode: 'per-viewer' } : {}),
    });
    const presenceRequest = await createProxiedRequest(
      getRemoteEnv(input.c),
      new Request(presenceUrl.toString(), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: presenceBody,
      }),
      presenceUrl.toString(),
      {
        email: ownerEmail,
        source: 'public-email-session',
        id: ownerUserId,
        registeredUserId: ownerUserId,
      },
      input.record.agentId,
      new TextEncoder().encode(presenceBody).buffer,
      {
        workerIdentity: {
          email: ownerEmail,
          userId: ownerUserId,
          deviceId: input.record.deviceId,
          authMode: 'email',
        },
      }
    );
    const presenceResponse = await fetch(presenceRequest);
    if (!presenceResponse.ok) {
      console.warn('[RemoteDesktopRealtime] Device presence store rejected lease', {
        status: presenceResponse.status,
        deviceId: input.record.deviceId,
      });
    }
  };

  const handleAddRemoteDesktopRealtimeTracks = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    const rawTracks = Array.isArray(authorized.body.tracks) ? authorized.body.tracks : [];
    const tracks = rawTracks.map(normalizeRealtimeTrack);
    if (tracks.length === 0 || tracks.length > 16 || tracks.some(track => !track)) {
      return respond(
        { error: 'invalid_tracks', message: 'One to sixteen valid tracks are required.' },
        400
      );
    }
    const normalizedTracks = tracks as Record<string, unknown>[];
    if (
      authorized.record.participantRole === 'publisher' &&
      normalizedTracks.some(
        track => track.location !== 'local' || !track.trackName || track.sessionId
      )
    ) {
      return respond(
        {
          error: 'publisher_tracks_invalid',
          message: 'Publishers may add named local tracks only.',
        },
        403
      );
    }
    if (authorized.record.participantRole === 'viewer') {
      for (const track of normalizedTracks) {
        const sourceSessionId = trimOptionalString(track.sessionId);
        if (track.location !== 'remote' || !sourceSessionId || !track.trackName) {
          return respond(
            {
              error: 'viewer_tracks_invalid',
              message: 'Viewers may subscribe to remote tracks only.',
            },
            403
          );
        }
        const storedSource = await loadCloudflareRealtimeSession(getRemoteEnv(c), sourceSessionId, {
          readOnlyCache: true,
          caller: 'realtime-source-track-validation',
        });
        const source =
          storedSource ?? (await readLivePublisherSession(c, authorized.record, sourceSessionId));
        const sourceAuthorization = authorizeRealtimeDataChannelSource({
          source,
          subscriber: authorized.record,
        });
        if (!sourceAuthorization.allowed) {
          console.warn('[RemoteDesktopRealtime] track-source-scope-mismatch', {
            subscriberSessionId: authorized.record.realtimeSessionId,
            subscriberDeviceId: authorized.record.deviceId,
            subscriberStreamId:
              authorized.record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID,
            sourceSessionId,
            sourceFound: Boolean(source),
            sourceRole: source?.participantRole ?? null,
            sourceDeviceId: source?.deviceId ?? null,
            sourceStreamId:
              source?.streamId || (source ? DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID : null),
            disposition: sourceAuthorization.code,
            retryable: sourceAuthorization.retryable,
          });
          return respond(
            sourceAuthorization.retryable
              ? {
                  error: 'source_track_not_ready',
                  message: 'Remote track source is not visible yet. Discover the source again.',
                  retryable: true,
                }
              : {
                  error: 'source_track_forbidden',
                  message: 'Remote track source scope mismatch.',
                },
            sourceAuthorization.status
          );
        }
      }
    }

    try {
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'add-tracks',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: {
          tracks: normalizedTracks,
          ...(isRealtimeSessionDescription(authorized.body.sessionDescription)
            ? { sessionDescription: authorized.body.sessionDescription }
            : {}),
        },
      });
      const responsePayload = Array.isArray(payload.tracks)
        ? {
            ...payload,
            tracks: mergeRealtimeTrackDescriptors(normalizedTracks, payload.tracks),
          }
        : payload;
      const responseTracks = Array.isArray(responsePayload.tracks)
        ? responsePayload.tracks
            .map(asRecord)
            .filter((track): track is Record<string, unknown> => Boolean(track))
        : [];
      const staleSourceSessionIds = new Set(
        responseTracks
          .filter(isMissingRemoteRealtimeTrack)
          .map(track => trimOptionalString(track.sessionId))
          .filter((sessionId): sessionId is string => Boolean(sessionId))
      );
      if (staleSourceSessionIds.size > 0) {
        const publisherStillLive = await deviceHasLivePublisher(c, authorized.record);
        console.warn('[RemoteDesktopRealtime] pruned-stale-publisher-tracks', {
          viewerSessionId: authorized.record.realtimeSessionId,
          staleSourceSessionIds: [...staleSourceSessionIds],
          deviceId: authorized.record.deviceId,
          streamId: authorized.record.streamId,
          publisherStillLive,
          trackErrors: responseTracks.filter(isMissingRemoteRealtimeTrack).map(track => ({
            trackName: track.trackName ?? null,
            errorCode: track.errorCode ?? null,
            errorDescription: track.errorDescription ?? null,
          })),
        });
        if (!publisherStillLive) {
          await Promise.all(
            [...staleSourceSessionIds].map(sessionId =>
              deleteCloudflareRealtimeSession(getRemoteEnv(c), sessionId)
            )
          );
          if (authorized.authenticatedUser && authorized.registeredUserId) {
            await wakePersistentPublisher({
              c,
              authenticatedUser: authorized.authenticatedUser,
              registeredUserId: authorized.registeredUserId,
              record: authorized.record,
              forceRestart: true,
            });
          }
        }
      }
      if (Array.isArray(responsePayload.tracks)) {
        await storeCloudflareRealtimeSession(
          getRemoteEnv(c),
          {
            ...authorized.record,
            tracks: responsePayload.tracks,
          },
          { waitUntil: work => scheduleBackgroundWork(c, work) }
        );
      }
      const publisherVideoTrack = normalizedTracks.find(
        track =>
          authorized.record.participantRole === 'publisher' &&
          track.location === 'local' &&
          typeof track.trackName === 'string' &&
          track.trackName
      );
      if (publisherVideoTrack && typeof publisherVideoTrack.trackName === 'string') {
        try {
          await pushVerifiedPublisherPresenceToDevice({
            c,
            record: {
              ...authorized.record,
              tracks: responseTracks,
            },
            videoTrackName: publisherVideoTrack.trackName,
            leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            rawBody: authorized.rawBody,
          });
        } catch (error) {
          console.warn('[RemoteDesktopRealtime] Device presence store failed after tracks', {
            deviceId: authorized.record.deviceId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return respond(responsePayload, 200);
    } catch (error) {
      if (
        shouldInvalidateRemotePublisherAfterProviderError(
          error,
          authorized.record.participantRole,
          normalizedTracks
        )
      ) {
        const staleSourceSessionIds = new Set(
          normalizedTracks
            .filter(track => track.location === 'remote')
            .map(track => trimOptionalString(track.sessionId))
            .filter((sessionId): sessionId is string => Boolean(sessionId))
        );
        await Promise.all(
          [...staleSourceSessionIds].map(sessionId =>
            deleteCloudflareRealtimeSession(getRemoteEnv(c), sessionId)
          )
        );
        console.warn('[RemoteDesktopRealtime] pruned-stale-publisher-after-provider-error', {
          viewerSessionId: authorized.record.realtimeSessionId,
          staleSourceSessionIds: [...staleSourceSessionIds],
          deviceId: authorized.record.deviceId,
          streamId: authorized.record.streamId,
        });
        if (authorized.authenticatedUser && authorized.registeredUserId) {
          await wakePersistentPublisher({
            c,
            authenticatedUser: authorized.authenticatedUser,
            registeredUserId: authorized.registeredUserId,
            record: authorized.record,
            forceRestart: true,
          });
        }
        return respond(
          {
            error: 'source_track_not_ready',
            message: 'The published desktop track became unavailable and is being restarted.',
            retryable: true,
          },
          409
        );
      }
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const handleRenegotiateRemoteDesktopRealtimeSession = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    if (!isRealtimeSessionDescription(authorized.body.sessionDescription)) {
      return respond(
        {
          error: 'invalid_session_description',
          message: 'A valid session description is required.',
        },
        400
      );
    }
    const viewerInputReady =
      authorized.record.participantRole === 'viewer' &&
      authorized.record.dataChannels?.some(
        channel =>
          channel.location === 'local' &&
          channel.dataChannelName === REMOTE_DESKTOP_REALTIME_INPUT_CHANNEL
      );
    const viewerVideoReady =
      authorized.record.participantRole === 'viewer' &&
      authorized.record.tracks?.some(
        track => track.location === 'remote' && Boolean(trimOptionalString(track.trackName))
      );
    const notifyPublisher = async (): Promise<void> => {
      // A viewer renegotiates once for its local DataChannel transport and again after
      // subscribing to the publisher video. Attaching the publisher to the first negotiation
      // mutates both SFU peers concurrently, which can fail the otherwise healthy publisher and
      // rotate the shared media source before the viewer subscribes. Notify only after both
      // capabilities are persisted; authorization remains device + stream scoped below.
      if (
        !viewerInputReady ||
        !viewerVideoReady ||
        !authorized.authenticatedUser ||
        !authorized.registeredUserId
      )
        return;
      const targetOrigin = await resolveWorkspaceTunnelBaseUrl(
        c,
        authorized.record.workspaceId,
        authorized.registeredUserId,
        authorized.record.deviceId,
        'query',
        generateNonce(),
        authorized.authenticatedUser.email
      );
      if (typeof targetOrigin !== 'string') return;
      const orchestrationPromise = orchestratePersistentRemoteDesktopPublisher({
        authenticatedUser: authorized.authenticatedUser,
        env: getRemoteEnv(c),
        record: authorized.record,
        registeredUserId: authorized.registeredUserId,
        targetOrigin,
        viewerSessionId: authorized.record.realtimeSessionId,
      }).catch(error => {
        console.warn('[RemoteDesktopRealtime] Control-ready orchestration failed', {
          realtimeSessionId: authorized.record.realtimeSessionId,
          deviceId: authorized.record.deviceId,
          message: error instanceof Error ? error.message : String(error),
        });
      });
      const executionCtx = (() => {
        try {
          return (c.executionCtx as { waitUntil?: (promise: Promise<unknown>) => void }) || null;
        } catch {
          return null;
        }
      })();
      if (executionCtx?.waitUntil) executionCtx.waitUntil(orchestrationPromise);
      else await orchestrationPromise;
    };
    try {
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'renegotiate',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: { sessionDescription: authorized.body.sessionDescription },
      });
      await notifyPublisher();
      return respond(payload, 200);
    } catch (error) {
      const isNegotiatedChannelNoOp =
        error instanceof CloudflareRealtimeApiError &&
        error.providerStatus === 406 &&
        error.providerCode === 'invalid_params' &&
        authorized.body.sessionDescription.type === 'offer' &&
        Boolean(authorized.record.dataChannels?.length);
      if (isNegotiatedChannelNoOp) {
        // A negotiated DataChannel does not modify SDP. Cloudflare therefore rejects the
        // post-channel offer as an empty renegotiation even though channel registration succeeded.
        // Keep the explicit synchronization call, but do not tear down a ready control transport.
        await notifyPublisher();
        return respond({}, 200);
      }
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const handleCloseRemoteDesktopRealtimeTracks = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    const tracks = Array.isArray(authorized.body.tracks)
      ? authorized.body.tracks
          .map(track => trimOptionalString(asRecord(track)?.mid))
          .filter((mid): mid is string => Boolean(mid))
          .map(mid => ({ mid }))
      : [];
    if (tracks.length === 0 || tracks.length > 16) {
      return respond({ error: 'invalid_tracks', message: 'Track mids are required.' }, 400);
    }
    try {
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'close-tracks',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: {
          tracks,
          ...(isRealtimeSessionDescription(authorized.body.sessionDescription)
            ? { sessionDescription: authorized.body.sessionDescription }
            : {}),
          ...(typeof authorized.body.force === 'boolean' ? { force: authorized.body.force } : {}),
        },
      });
      return respond(payload, 200);
    } catch (error) {
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const normalizeRealtimeDataChannel = (value: unknown): Record<string, unknown> | null => {
    const channel = asRecord(value);
    if (!channel || (channel.location !== 'local' && channel.location !== 'remote')) return null;
    const dataChannelName = trimOptionalString(channel.dataChannelName);
    if (!dataChannelName) return null;
    return {
      location: channel.location,
      dataChannelName,
      ...(trimOptionalString(channel.sessionId)
        ? { sessionId: trimOptionalString(channel.sessionId) }
        : {}),
      ...(channel.location === 'remote' && typeof channel.waitForAck === 'boolean'
        ? { waitForAck: channel.waitForAck }
        : {}),
      ...(channel.location === 'remote' && typeof channel.canReply === 'boolean'
        ? { canReply: channel.canReply }
        : {}),
    };
  };

  const handleEstablishRemoteDesktopRealtimeDataChannel = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    if (
      authorized.body.sessionDescription !== undefined &&
      !isRealtimeSessionDescription(authorized.body.sessionDescription)
    ) {
      return respond(
        { error: 'invalid_session_description', message: 'Invalid session description.' },
        400
      );
    }
    try {
      // Cloudflare's establish endpoint is transport-only and permits pulling only its reserved
      // remote `server-events` channel. Application channels are created separately through
      // /datachannels/new after the SDP exchange finishes.
      const transportDataChannel = {
        location: 'remote',
        dataChannelName: 'server-events',
      };
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'establish-datachannels',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: {
          dataChannel: transportDataChannel,
          ...(isRealtimeSessionDescription(authorized.body.sessionDescription)
            ? { sessionDescription: authorized.body.sessionDescription }
            : {}),
        },
      });
      console.info('[RemoteDesktopRealtime] datachannel-establish-response', {
        realtimeSessionId: authorized.record.realtimeSessionId,
        responseKeys: Object.keys(payload).sort(),
        hasSessionDescription: Boolean(asRecord(payload.sessionDescription)),
        requiresImmediateRenegotiation: payload.requiresImmediateRenegotiation === true,
        dataChannelKeys: Object.keys(asRecord(payload.dataChannel) ?? {}).sort(),
      });
      return respond(payload, 200);
    } catch (error) {
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const handleAddRemoteDesktopRealtimeDataChannels = async (c: HonoRequestContext) => {
    const startedAt = performance.now();
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    const authorizedAt = performance.now();
    const rawChannels = Array.isArray(authorized.body.dataChannels)
      ? authorized.body.dataChannels
      : [];
    const channels = rawChannels.map(normalizeRealtimeDataChannel);
    if (channels.length === 0 || channels.length > 16 || channels.some(channel => !channel)) {
      return respond(
        {
          error: 'invalid_datachannels',
          message: 'One to sixteen valid DataChannels are required.',
        },
        400
      );
    }
    const normalizedChannels = channels as Record<string, unknown>[];
    for (const channel of normalizedChannels) {
      if (channel.location === 'local') {
        if (channel.sessionId) {
          return respond(
            {
              error: 'local_datachannel_invalid',
              message: 'Local DataChannels cannot name a source session.',
            },
            400
          );
        }
        continue;
      }
      const sourceSessionId = trimOptionalString(channel.sessionId);
      const source = sourceSessionId
        ? await loadCloudflareRealtimeSession(getRemoteEnv(c), sourceSessionId)
        : null;
      const sourceAuthorization = authorizeRealtimeDataChannelSource({
        source,
        subscriber: authorized.record,
      });
      if (!sourceAuthorization.allowed) {
        console.warn('[RemoteDesktopRealtime] datachannel-source-scope-mismatch', {
          subscriberSessionId: authorized.record.realtimeSessionId,
          subscriberRole: authorized.record.participantRole,
          subscriberDeviceId: authorized.record.deviceId,
          subscriberStreamId:
            authorized.record.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID,
          sourceSessionId,
          sourceFound: Boolean(source),
          sourceRole: source?.participantRole ?? null,
          sourceDeviceId: source?.deviceId ?? null,
          sourceStreamId:
            source?.streamId || (source ? DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID : null),
          disposition: sourceAuthorization.code,
          retryable: sourceAuthorization.retryable,
        });
        return respond(
          sourceAuthorization.retryable
            ? {
                error: 'source_datachannel_not_ready',
                message: 'DataChannel source is not visible yet. Retry the same viewer session.',
                retryable: true,
              }
            : {
                error: 'source_datachannel_forbidden',
                message: 'DataChannel source scope mismatch.',
              },
          sourceAuthorization.status
        );
      }
      // The source record is the authorization boundary, but KV is not a safe readiness
      // signal for this handshake. A viewer creates its provider-side local DataChannel and
      // updates this record while the managed publisher is already retrying from another
      // request/colo. Requiring that mutable field here can therefore reject a channel that
      // Cloudflare already considers ready and deadlock the exact-viewer attachment. Let the
      // provider response below be the readiness source of truth while retaining the strict
      // participant/scope checks above.
    }

    const sourceReadyAt = performance.now();
    try {
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'add-datachannels',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: { dataChannels: normalizedChannels },
      });
      const providerReadyAt = performance.now();
      const providerChannels = Array.isArray(payload.dataChannels)
        ? payload.dataChannels
        : asRecord(payload.dataChannel)
          ? [payload.dataChannel]
          : [];
      console.info('[RemoteDesktopRealtime] datachannel-add-response', {
        realtimeSessionId: authorized.record.realtimeSessionId,
        requestedChannels: normalizedChannels.map(channel => ({
          location: channel.location,
          dataChannelName: channel.dataChannelName,
          waitForAck: channel.waitForAck === true,
          canReply: channel.canReply === true,
        })),
        responseKeys: Object.keys(payload).sort(),
        dataChannelsIsArray: Array.isArray(payload.dataChannels),
        dataChannelsCount: Array.isArray(payload.dataChannels) ? payload.dataChannels.length : 0,
        firstDataChannelKeys: Object.keys(asRecord(providerChannels[0]) ?? {}).sort(),
        firstDataChannelIdType: typeof asRecord(providerChannels[0])?.id,
        firstDataChannelErrorCode:
          trimOptionalString(asRecord(providerChannels[0])?.errorCode) || null,
        firstDataChannelErrorDescription:
          trimOptionalString(asRecord(providerChannels[0])?.errorDescription) || null,
        singularDataChannelKeys: Object.keys(asRecord(payload.dataChannel) ?? {}).sort(),
      });
      let responseChannels = resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: normalizedChannels,
        providerChannels,
        existingChannels: authorized.record.dataChannels,
      });
      const persistChannels = async (added: Array<Record<string, unknown>>) => {
        if (added.length === 0) return;
        authorized.record.dataChannels = mergeCloudflareRealtimeDataChannels(
          authorized.record.dataChannels,
          added
        );
        await storeCloudflareRealtimeSession(getRemoteEnv(c), authorized.record, {
          waitUntil: work => scheduleBackgroundWork(c, work),
          dataChannelMutation: { add: added },
        });
      };
      if (responseChannels.length !== normalizedChannels.length) {
        // A batch may have allocated some channels even when another item failed.
        // Keep those IDs before attempting recovery, including when inspection fails.
        await persistChannels(responseChannels);
        try {
          const state = await callCloudflareRealtime(getRemoteEnv(c), {
            action: 'get-session-state',
            realtimeSessionId: authorized.record.realtimeSessionId,
          });
          const recovered = resolveCloudflareRealtimeInspectedDataChannels({
            requestedChannels: normalizedChannels,
            sessionChannels: Array.isArray(state.dataChannels) ? state.dataChannels : [],
          });
          responseChannels = mergeCloudflareRealtimeDataChannels(responseChannels, recovered);
          if (recovered.length > 0) {
            console.info('[RemoteDesktopRealtime] datachannel-allocation-recovered', {
              realtimeSessionId: authorized.record.realtimeSessionId,
              recoveredChannelIds: recovered.map(channel => channel.id),
            });
          }
        } catch {
          console.warn('[RemoteDesktopRealtime] datachannel-allocation-inspection-failed', {
            realtimeSessionId: authorized.record.realtimeSessionId,
          });
        }
      }
      await persistChannels(responseChannels);
      if (responseChannels.length !== normalizedChannels.length) {
        return respond(
          {
            error: 'cloudflare_realtime_datachannel_descriptor_missing',
            message:
              'Cloudflare Realtime did not return a valid numeric ID for every requested DataChannel.',
            providerErrorCode: trimOptionalString(asRecord(providerChannels[0])?.errorCode) || null,
            providerErrorDescription:
              trimOptionalString(asRecord(providerChannels[0])?.errorDescription) || null,
          },
          502
        );
      }
      const responsePayload = { ...payload, dataChannels: responseChannels };
      c.header(
        'Server-Timing',
        [
          `auth;dur=${(authorizedAt - startedAt).toFixed(1)}`,
          `source;dur=${(sourceReadyAt - authorizedAt).toFixed(1)}`,
          `provider;dur=${(providerReadyAt - sourceReadyAt).toFixed(1)}`,
          `persist;dur=${(performance.now() - providerReadyAt).toFixed(1)}`,
        ].join(', ')
      );
      return respond(responsePayload, 200);
    } catch (error) {
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const handleUpdateRemoteDesktopRealtimeDataChannels = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    const rawChannels = Array.isArray(authorized.body.dataChannels)
      ? authorized.body.dataChannels
      : [];
    const channels = rawChannels.map(normalizeRealtimeDataChannel);
    if (channels.length === 0 || channels.length > 16 || channels.some(channel => !channel)) {
      return respond(
        {
          error: 'invalid_datachannels',
          message: 'One to sixteen valid DataChannels are required.',
        },
        400
      );
    }
    try {
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'update-datachannels',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: { dataChannels: channels },
      });
      return respond(payload, 200);
    } catch (error) {
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const handleCloseRemoteDesktopRealtimeDataChannels = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const authorized = await authorizeRealtimeSessionOperation(c);
    if (authorized instanceof Response) return authorized;
    const dataChannels = Array.isArray(authorized.body.dataChannels)
      ? authorized.body.dataChannels
          .map(channel => asRecord(channel)?.id)
          .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 0)
          .map(id => ({ id }))
      : [];
    if (dataChannels.length === 0 || dataChannels.length > 16) {
      return respond(
        { error: 'invalid_datachannels', message: 'DataChannel IDs are required.' },
        400
      );
    }
    try {
      const payload = await callCloudflareRealtime(getRemoteEnv(c), {
        action: 'close-datachannels',
        realtimeSessionId: authorized.record.realtimeSessionId,
        body: { dataChannels },
      });
      const closedIds = new Set(dataChannels.map(channel => channel.id));
      await storeCloudflareRealtimeSession(
        getRemoteEnv(c),
        {
          ...authorized.record,
          dataChannels: authorized.record.dataChannels?.filter(
            channel => typeof channel.id !== 'number' || !closedIds.has(channel.id)
          ),
        },
        {
          waitUntil: work => scheduleBackgroundWork(c, work),
          dataChannelMutation: { removeIds: [...closedIds] },
        }
      );
      return respond(payload, 200);
    } catch (error) {
      return handleCloudflareRealtimeError(error, respond);
    }
  };

  const handleGetRemoteDesktopRealtimeOrchestration = async (c: HonoRequestContext) => {
    const respond = createRealtimeResponse(c);
    const env = getRemoteEnv(c);
    const deviceId =
      trimOptionalString(c.req.param('employeeId')) || trimOptionalString(c.req.param('deviceId'));
    const chatSessionId = trimOptionalString(c.req.param('sessionId'));
    const workspaceId = resolveDevicePackId(deviceId);
    const agentId = trimOptionalString(c.req.param('agentId'));
    const streamId =
      trimOptionalString(c.req.query('streamId')) || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
    if (!deviceId || !workspaceId || !chatSessionId || !agentId) {
      return respond({ error: 'invalid_scope', message: 'The complete scope is required.' }, 400);
    }
    const deviceAuth = await resolveManagedDeviceRequestAuth(c, '');
    if (!deviceAuth.ok) {
      return respond(
        { error: deviceAuth.code, message: deviceAuth.message },
        deviceAuth.status as ContentfulStatusCode
      );
    }
    if (deviceAuth.deviceId !== deviceId) {
      return respond(
        { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
        403
      );
    }
    const managedDevice = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId);
    if (
      !managedDevice?.workspaces?.some(
        workspace => trimOptionalString(workspace.workspaceId) === workspaceId
      )
    ) {
      return respond(
        { error: 'managed_device_scope_forbidden', message: 'Workspace scope is not registered.' },
        403
      );
    }
    const sessions = (
      await listCloudflareRealtimeSessionsForScope(env, {
        agentId,
        chatSessionId,
        deviceId,
        streamId,
        workspaceId,
      })
    )
      .filter(
        session =>
          session.deviceId === deviceId &&
          session.workspaceId === workspaceId &&
          session.chatSessionId === chatSessionId &&
          session.agentId === agentId &&
          (session.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID) === streamId
      )
      .map(session => ({
        sessionId: session.realtimeSessionId,
        participantId: session.participantId,
        participantRole: session.participantRole,
        tracks: session.tracks ?? [],
        dataChannels: session.dataChannels ?? [],
        createdAt: session.createdAt,
      }));
    return respond({ deviceId, workspaceId, sessionId: chatSessionId, agentId, sessions }, 200);
  };

  const handleCloudflareRealtimeError = (
    error: unknown,
    respond: (payload: Record<string, unknown>, status: ContentfulStatusCode) => Response
  ): Response => {
    if (error instanceof CloudflareRealtimeConfigurationError) {
      return respond(
        {
          error: 'cloudflare_realtime_unconfigured',
          message: 'Cloudflare Realtime SFU is not configured.',
        },
        503
      );
    }
    if (error instanceof CloudflareRealtimeApiError) {
      return respond(
        {
          error: 'cloudflare_realtime_rejected',
          message: 'Cloudflare Realtime SFU rejected the operation.',
        },
        502
      );
    }
    console.error('[RemoteChatProxy] Cloudflare Realtime operation failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return respond(
      { error: 'cloudflare_realtime_failed', message: 'Cloudflare Realtime SFU is unavailable.' },
      502
    );
  };

  return {
    createSession: handleCreateRemoteDesktopRealtimeSession,
    closeSession: handleCloseRemoteDesktopRealtimeSession,
    addTracks: handleAddRemoteDesktopRealtimeTracks,
    renegotiateSession: handleRenegotiateRemoteDesktopRealtimeSession,
    closeTracks: handleCloseRemoteDesktopRealtimeTracks,
    establishDataChannel: handleEstablishRemoteDesktopRealtimeDataChannel,
    addDataChannels: handleAddRemoteDesktopRealtimeDataChannels,
    updateDataChannels: handleUpdateRemoteDesktopRealtimeDataChannels,
    closeDataChannels: handleCloseRemoteDesktopRealtimeDataChannels,
    getOrchestration: handleGetRemoteDesktopRealtimeOrchestration,
  };
};
