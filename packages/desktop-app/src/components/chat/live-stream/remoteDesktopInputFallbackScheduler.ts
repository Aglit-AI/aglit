type FallbackInput = (payload: Record<string, unknown>) => Promise<void>;
type BuildPayload = (payload: Record<string, unknown>) => Record<string, unknown>;

type FallbackJob = {
  kind: 'reliable' | 'volatile';
  payload: Record<string, unknown>;
  resolves: Array<(sent: boolean) => void>;
};

export type RemoteDesktopInputFallbackScheduler = {
  update(fallback: FallbackInput | undefined, buildPayload: BuildPayload): void;
  sendReliable(payload: Record<string, unknown>): Promise<boolean>;
  queueVolatile(payload: Record<string, unknown>): boolean;
};

export const createRemoteDesktopInputFallbackScheduler =
  (): RemoteDesktopInputFallbackScheduler => {
    const queue: FallbackJob[] = [];
    let fallback: FallbackInput | undefined;
    let buildPayload: BuildPayload = payload => payload;
    let draining = false;

    const drain = async (): Promise<void> => {
      if (draining) return;
      draining = true;
      try {
        while (queue.length > 0) {
          const job = queue.shift();
          if (!job) continue;
          if (!fallback) {
            job.resolves.forEach(resolve => resolve(false));
            continue;
          }
          try {
            await fallback(buildPayload(job.payload));
            job.resolves.forEach(resolve => resolve(true));
          } catch (error) {
            const type = typeof job.payload.type === 'string' ? job.payload.type : 'unknown';
            if (type !== 'move' && type !== 'mouseDrag' && type !== 'scroll') {
              console.warn('[VisualStreamInteraction] fallback input send failed', { type, error });
            }
            job.resolves.forEach(resolve => resolve(false));
          }
        }
      } finally {
        draining = false;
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
          const lastJob = queue[queue.length - 1];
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
            queue.push({ kind: 'reliable', payload, resolves: [resolve] });
          }
          void drain();
        });
      },
      queueVolatile(payload) {
        if (!fallback) return false;
        const lastJob = queue[queue.length - 1];
        const type = typeof payload.type === 'string' ? payload.type : 'unknown';
        const lastType =
          lastJob && typeof lastJob.payload.type === 'string' ? lastJob.payload.type : 'unknown';
        const isMotion = type === 'move' || type === 'mouseDrag';
        const isLastMotion = lastType === 'move' || lastType === 'mouseDrag';
        if (lastJob?.kind === 'volatile' && isMotion && isLastMotion) {
          lastJob.payload = payload;
        } else if (lastJob?.kind === 'volatile' && type === 'scroll' && lastType === 'scroll') {
          lastJob.payload = {
            ...payload,
            deltaX: Number(lastJob.payload.deltaX ?? 0) + Number(payload.deltaX ?? 0),
            deltaY: Number(lastJob.payload.deltaY ?? 0) + Number(payload.deltaY ?? 0),
          };
        } else {
          queue.push({ kind: 'volatile', payload, resolves: [] });
        }
        void drain();
        return true;
      },
    };
  };
