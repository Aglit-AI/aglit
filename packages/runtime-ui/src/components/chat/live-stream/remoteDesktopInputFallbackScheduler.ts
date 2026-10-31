type FallbackInput = (payload: Record<string, unknown>) => Promise<void>;
type BuildPayload = (payload: Record<string, unknown>) => Record<string, unknown>;

type FallbackJob = {
  kind: 'reliable' | 'volatile';
  payload: Record<string, unknown>;
  prepared?: boolean;
  queuedAt: number;
  order: number;
  resolves: Array<(sent: boolean) => void>;
};

export type RemoteDesktopInputFallbackTelemetry = {
  event:
    | 'queued'
    | 'coalesced'
    | 'dropped'
    | 'dispatch-start'
    | 'dispatch-complete'
    | 'dispatch-failed';
  kind: 'reliable' | 'volatile';
  inputType: string;
  reliableQueueDepth: number;
  reliableInFlight: boolean;
  volatileInFlight: boolean;
  volatilePending: boolean;
  volatileCoalescedCount: number;
  volatileDroppedCount: number;
  queuedAgeMs?: number;
  inputDebugId?: string;
  seq?: number;
};

type TelemetryHandler = (event: RemoteDesktopInputFallbackTelemetry) => void;

const RELIABLE_FALLBACK_MAX_QUEUE_DEPTH = 32;
const RELIABLE_FALLBACK_MAX_AGE_MS = 3_000;
const FALLBACK_DISPATCH_TIMEOUT_MS = 3_000;
const NON_EXPIRING_RELIABLE_INPUT_TYPES = new Set(['type', 'key', 'clipboard']);
const MAX_KEY_REPEAT = 32;
const VOLATILE_FALLBACK_DISPATCH_INTERVAL_MS = 16;

const isPlainBackspace = (payload: Record<string, unknown>): boolean => {
  if (payload.type !== 'key' || String(payload.key).trim().toLowerCase() !== 'backspace') {
    return false;
  }
  if (!payload.modifiers || typeof payload.modifiers !== 'object') {
    return true;
  }
  return !Object.values(payload.modifiers).some(Boolean);
};

const keyRepeat = (payload: Record<string, unknown>): number =>
  typeof payload.repeat === 'number' && Number.isInteger(payload.repeat) && payload.repeat > 1
    ? Math.min(MAX_KEY_REPEAT, payload.repeat)
    : 1;

export type RemoteDesktopInputFallbackScheduler = {
  update(fallback: FallbackInput | undefined, buildPayload: BuildPayload, targetKey?: string): void;
  sendReliable(payload: Record<string, unknown>): Promise<boolean>;
  sendPreparedReliable(payload: Record<string, unknown>): Promise<boolean>;
  queueVolatile(payload: Record<string, unknown>): boolean;
};

export const createRemoteDesktopInputFallbackScheduler = (
  onTelemetry?: TelemetryHandler
): RemoteDesktopInputFallbackScheduler => {
  const reliableQueue: FallbackJob[] = [];
  let fallback: FallbackInput | undefined;
  let buildPayload: BuildPayload = payload => payload;
  let reliableInFlight = false;
  let volatileInFlight = false;
  let volatileLastDispatchedAt = 0;
  let volatilePending: FallbackJob | null = null;
  let volatileCoalescedCount = 0;
  let volatileDroppedCount = 0;
  let nextOrder = 0;
  let targetKey: string | undefined;

  const inputType = (payload: Record<string, unknown>): string =>
    typeof payload.type === 'string' ? payload.type : 'unknown';

  const emit = (
    event: RemoteDesktopInputFallbackTelemetry['event'],
    job: FallbackJob,
    extra: Pick<RemoteDesktopInputFallbackTelemetry, 'queuedAgeMs' | 'inputDebugId' | 'seq'> = {}
  ): void => {
    onTelemetry?.({
      event,
      kind: job.kind,
      inputType: inputType(job.payload),
      reliableQueueDepth: reliableQueue.length,
      reliableInFlight,
      volatileInFlight,
      volatilePending: volatilePending != null,
      volatileCoalescedCount,
      volatileDroppedCount,
      ...extra,
    });
  };

  const dispatch = async (job: FallbackJob): Promise<boolean> => {
    if (!fallback) {
      job.resolves.forEach(resolve => resolve(false));
      return false;
    }
    const enrichedPayload = job.prepared ? job.payload : buildPayload(job.payload);
    const telemetry = {
      queuedAgeMs: Math.max(0, Date.now() - job.queuedAt),
      inputDebugId:
        typeof enrichedPayload.inputDebugId === 'string' ? enrichedPayload.inputDebugId : undefined,
      seq: typeof enrichedPayload.seq === 'number' ? enrichedPayload.seq : undefined,
    };
    emit('dispatch-start', job, telemetry);
    let slowDispatchTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      slowDispatchTimer = setTimeout(() => {
        console.warn('[VisualStreamInteraction] fallback input dispatch is still pending', {
          type: inputType(job.payload),
          inputDebugId: telemetry.inputDebugId,
          seq: telemetry.seq,
          elapsedMs: FALLBACK_DISPATCH_TIMEOUT_MS,
        });
      }, FALLBACK_DISPATCH_TIMEOUT_MS);
      slowDispatchTimer.unref?.();
      // A timeout must not release this queue while the original HTTP dispatch is
      // still alive. Advancing here creates two concurrent type requests and can
      // scramble otherwise ordered text during retries or host saturation.
      await fallback(enrichedPayload);
      job.resolves.forEach(resolve => resolve(true));
      emit('dispatch-complete', job, telemetry);
      return true;
    } catch (error) {
      const type = inputType(job.payload);
      if (type !== 'move' && type !== 'mouseDrag' && type !== 'scroll') {
        console.warn('[VisualStreamInteraction] fallback input send failed', { type, error });
      }
      job.resolves.forEach(resolve => resolve(false));
      emit('dispatch-failed', job, telemetry);
      return false;
    } finally {
      if (slowDispatchTimer) {
        clearTimeout(slowDispatchTimer);
      }
    }
  };

  const drainReliable = async (): Promise<void> => {
    if (reliableInFlight) return;
    reliableInFlight = true;
    try {
      while (reliableQueue.length > 0) {
        const job = reliableQueue.shift();
        if (!job) continue;
        const queuedAgeMs = Math.max(0, Date.now() - job.queuedAt);
        if (
          queuedAgeMs >= RELIABLE_FALLBACK_MAX_AGE_MS &&
          !NON_EXPIRING_RELIABLE_INPUT_TYPES.has(inputType(job.payload))
        ) {
          job.resolves.forEach(resolve => resolve(false));
          emit('dropped', job, { queuedAgeMs });
          continue;
        }
        await dispatch(job);
      }
    } finally {
      reliableInFlight = false;
    }
  };

  const drainVolatile = (dispatchImmediately = false): void => {
    if (volatileInFlight) return;
    volatileInFlight = true;
    const dispatchLatest = (): void => {
      const waitMs = dispatchImmediately
        ? 0
        : Math.max(
            0,
            volatileLastDispatchedAt + VOLATILE_FALLBACK_DISPATCH_INTERVAL_MS - Date.now()
          );
      if (waitMs > 0) {
        setTimeout(dispatchLatest, waitMs);
        return;
      }
      const job = volatilePending;
      volatilePending = null;
      if (!job) {
        volatileInFlight = false;
        return;
      }
      // Volatile pointer and wheel state must not block reliable clicks and keys, but only one
      // volatile HTTP request may be in flight. While it is pending, keep replacing the queued
      // motion sample so tunnel recovery cannot fan out a stale pointer backlog.
      volatileLastDispatchedAt = Date.now();
      void dispatch(job).finally(() => {
        volatileInFlight = false;
        if (volatilePending) drainVolatile(true);
      });
    };
    dispatchLatest();
  };

  const enqueueReliable = (
    payload: Record<string, unknown>,
    prepared: boolean
  ): Promise<boolean> => {
    if (!fallback) return Promise.resolve(false);
    return new Promise(resolve => {
      const lastJob = reliableQueue[reliableQueue.length - 1];
      if (
        !prepared &&
        !lastJob?.prepared &&
        payload.type === 'type' &&
        typeof payload.text === 'string' &&
        lastJob?.kind === 'reliable' &&
        lastJob.payload.type === 'type' &&
        typeof lastJob.payload.text === 'string' &&
        lastJob.payload.sensitive === payload.sensitive
      ) {
        lastJob.payload = {
          ...lastJob.payload,
          text: `${lastJob.payload.text}${payload.text}`,
        };
        lastJob.resolves.push(resolve);
      } else if (!prepared && !lastJob?.prepared && payload.type === 'mouseDrag' &&
                 lastJob?.payload.type === 'mouseDrag') {
        lastJob.payload = payload;
        lastJob.resolves.push(resolve);
        emit('coalesced', lastJob);
      } else if (
        !prepared &&
        !lastJob?.prepared &&
        isPlainBackspace(payload) &&
        lastJob?.kind === 'reliable' &&
        isPlainBackspace(lastJob.payload) &&
        keyRepeat(lastJob.payload) + keyRepeat(payload) <= MAX_KEY_REPEAT
      ) {
        lastJob.payload = {
          ...lastJob.payload,
          repeat: keyRepeat(lastJob.payload) + keyRepeat(payload),
        };
        lastJob.resolves.push(resolve);
        emit('coalesced', lastJob);
      } else {
        const job: FallbackJob = {
          kind: 'reliable',
          payload,
          prepared,
          queuedAt: Date.now(),
          order: nextOrder++,
          resolves: [resolve],
        };
        if (reliableQueue.length >= RELIABLE_FALLBACK_MAX_QUEUE_DEPTH) {
          resolve(false);
          emit('dropped', job, { queuedAgeMs: 0 });
          return;
        }
        reliableQueue.push(job);
        emit('queued', job);
      }
      void drainReliable();
    });
  };

  return {
    update(nextFallback, nextBuildPayload, nextTargetKey) {
      if (targetKey !== nextTargetKey) {
        // Pending work belongs to the old target. Never rebuild it using a new
        // device/session identity after a selector switch.
        for (const job of reliableQueue.splice(0)) {
          job.resolves.forEach(resolve => resolve(false));
          emit('dropped', job);
        }
        if (volatilePending) {
          emit('dropped', volatilePending);
          volatilePending = null;
        }
        targetKey = nextTargetKey;
      }
      fallback = nextFallback;
      buildPayload = nextBuildPayload;
    },
    sendReliable(payload) {
      return enqueueReliable(payload, false);
    },
    sendPreparedReliable(payload) {
      if (targetKey !== undefined && JSON.stringify(payload.target) !== targetKey) {
        return Promise.resolve(false);
      }
      return enqueueReliable(payload, true);
    },
    queueVolatile(payload) {
      if (!fallback) return false;
      const type = inputType(payload);
      const lastType = volatilePending ? inputType(volatilePending.payload) : 'unknown';
      const isMotion = type === 'move' || type === 'mouseDrag';
      const isLastMotion = lastType === 'move' || lastType === 'mouseDrag';
      if (volatilePending && isMotion && isLastMotion) {
        volatilePending.payload = payload;
        volatileCoalescedCount += 1;
        emit('coalesced', volatilePending);
      } else if (volatilePending && type === 'scroll' && lastType === 'scroll') {
        volatilePending.payload = {
          ...payload,
          deltaX: Number(volatilePending.payload.deltaX ?? 0) + Number(payload.deltaX ?? 0),
          deltaY: Number(volatilePending.payload.deltaY ?? 0) + Number(payload.deltaY ?? 0),
        };
        volatileCoalescedCount += 1;
        emit('coalesced', volatilePending);
      } else {
        if (volatilePending) {
          volatileDroppedCount += 1;
          emit('dropped', volatilePending);
        }
        volatilePending = {
          kind: 'volatile',
          payload,
          queuedAt: Date.now(),
          order: nextOrder++,
          resolves: [],
        };
        emit('queued', volatilePending);
      }
      drainVolatile();
      return true;
    },
  };
};
