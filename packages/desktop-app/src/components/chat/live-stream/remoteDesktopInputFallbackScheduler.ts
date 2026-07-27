type FallbackInput = (payload: Record<string, unknown>) => Promise<void>;
type BuildPayload = (payload: Record<string, unknown>) => Record<string, unknown>;

type FallbackJob = {
  kind: 'reliable' | 'volatile';
  payload: Record<string, unknown>;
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

export type RemoteDesktopInputFallbackScheduler = {
  update(fallback: FallbackInput | undefined, buildPayload: BuildPayload): void;
  sendReliable(payload: Record<string, unknown>): Promise<boolean>;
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
  let drainInFlight = false;
  let volatilePending: FallbackJob | null = null;
  let volatileCoalescedCount = 0;
  let volatileDroppedCount = 0;
  let nextOrder = 0;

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
    const enrichedPayload = buildPayload(job.payload);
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

  const drain = async (): Promise<void> => {
    if (drainInFlight) return;
    drainInFlight = true;
    try {
      while (reliableQueue.length > 0 || volatilePending) {
        const nextReliable = reliableQueue[0];
        const nextVolatile = volatilePending;
        const useReliable =
          nextReliable != null && (nextVolatile == null || nextReliable.order < nextVolatile.order);
        const job = useReliable ? reliableQueue.shift() : nextVolatile;
        if (!job) {
          continue;
        }
        if (!useReliable) {
          volatilePending = null;
        }
        reliableInFlight = job.kind === 'reliable';
        volatileInFlight = job.kind === 'volatile';
        try {
          const queuedAgeMs = Math.max(0, Date.now() - job.queuedAt);
          if (job.kind === 'reliable' && queuedAgeMs >= RELIABLE_FALLBACK_MAX_AGE_MS) {
            job.resolves.forEach(resolve => resolve(false));
            emit('dropped', job, { queuedAgeMs });
            continue;
          }
          await dispatch(job);
        } finally {
          reliableInFlight = false;
          volatileInFlight = false;
        }
      }
    } finally {
      drainInFlight = false;
    }
  };

  return {
    update(nextFallback, nextBuildPayload) {
      fallback = nextFallback;
      buildPayload = nextBuildPayload;
    },
    sendReliable(payload) {
      if (!fallback) return Promise.resolve(false);
      return new Promise(resolve => {
        const lastJob = reliableQueue[reliableQueue.length - 1];
        if (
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
        } else {
          const job: FallbackJob = {
            kind: 'reliable',
            payload,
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
        void drain();
      });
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
      void drain();
      return true;
    },
  };
};
