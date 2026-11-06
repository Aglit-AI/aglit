import { DIRECT_WEBRTC_REQUIRED, isProviderMediaFanoutEnabled } from '../shared/remote-media/remote-media-transport-policy';
import { normalizePrimaryDesktopStreamId } from '../shared/remote-media/remote-desktop-stream-identity';

export type PersistentDesktopPublisherRelease = {
  appPath: string;
  fingerprint: string;
};

export type PersistentDesktopPublisherOrchestration = {
  employeeId: string;
  deviceId: string;
  displayId?: number | null;
  streamId: string;
  streamType: 'desktop' | 'app' | 'browser';
  sessionId: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  viewerSessionId?: string;
  forceRestart?: boolean;
  publicApiBaseUrl?: string;
};

export type PersistentDesktopPublisherProcess = {
  readonly pid?: number;
  isAlive(): boolean;
  isPeerConnectionCapacityExhausted?(): boolean;
  isReady?(): boolean;
  updateRelease(release: PersistentDesktopPublisherRelease): void | Promise<void>;
  orchestrate?(request: PersistentDesktopPublisherOrchestration): void | Promise<void>;
  suspend?(): void | Promise<void>;
  waitUntilReady(request?: PersistentDesktopPublisherOrchestration): Promise<void>;
  stop(): Promise<void>;
};

export type PersistentDesktopPublisherProcessFactory = (
  release: PersistentDesktopPublisherRelease
) => PersistentDesktopPublisherProcess | Promise<PersistentDesktopPublisherProcess>;

const DEFAULT_PUBLISHER_READY_TIMEOUT_MS = 45_000;
const FORCED_PUBLISHER_RESTART_COALESCE_MS = 15_000;

class ExactViewerReadinessError extends Error {
  constructor(readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original));
  }
}

const isPeerConnectionCapacityError = (error: unknown): boolean =>
  /cannot create so many peerconnections/i.test(
    error instanceof Error ? error.message : String(error)
  );

const waitWithTimeout = async (promise: Promise<void>, timeoutMs: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`Persistent desktop publisher readiness timed out after ${timeoutMs}ms`)
            ),
          timeoutMs
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Owns the publisher independently from UI/API runtime generations. Replacements
 * overlap until the candidate is ready so an update cannot introduce a capture gap.
 */
export class PersistentDesktopPublisherLifecycle {
  private current: {
    release: PersistentDesktopPublisherRelease;
    process: PersistentDesktopPublisherProcess;
  } | null = null;
  private operationTail = Promise.resolve();
  private closing = false;
  private orchestration: PersistentDesktopPublisherOrchestration | null = null;
  private orchestrationIntent: PersistentDesktopPublisherOrchestration | null = null;
  private orchestrationIntentCompletion: Promise<void> | null = null;
  private verifiedSourceScope: PersistentDesktopPublisherOrchestration | null = null;
  private suspendedRelease: PersistentDesktopPublisherRelease | null = null;
  private lastForcedRestartAt = 0;
  private readonly orchestrationRevisions = new Map<string, number>();
  private readonly orchestrationSupersedeListeners = new Map<string, Map<number, () => void>>();

  constructor(
    private readonly createProcess: PersistentDesktopPublisherProcessFactory,
    private readonly readyTimeoutMs = DEFAULT_PUBLISHER_READY_TIMEOUT_MS
  ) {}

  private async waitUntilReady(
    process: PersistentDesktopPublisherProcess,
    request?: PersistentDesktopPublisherOrchestration
  ): Promise<void> {
    await waitWithTimeout(process.waitUntilReady(request), this.readyTimeoutMs);
  }

  private orchestrationScopeKey(request: PersistentDesktopPublisherOrchestration): string {
    return [
      request.deviceId,
      request.sessionId,
      request.employeeId,
      request.streamId,
    ].join('\u001f');
  }

  private publisherBootstrapRequest(
    request: PersistentDesktopPublisherOrchestration | null
  ): PersistentDesktopPublisherOrchestration | null {
    if (!request) return null;
    const {
      viewerSessionId: _viewerSessionId,
      forceRestart: _forceRestart,
      ...publisherScope
    } = request;
    return publisherScope;
  }

  private async waitUntilReadyForOrchestration(
    process: PersistentDesktopPublisherProcess,
    request: PersistentDesktopPublisherOrchestration,
    scopeKey: string,
    revision: number
  ): Promise<boolean> {
    if (revision !== this.orchestrationRevisions.get(scopeKey)) return false;
    let resolveSuperseded!: () => void;
    const superseded = new Promise<'superseded'>(resolve => {
      resolveSuperseded = () => resolve('superseded');
    });
    const listeners = this.orchestrationSupersedeListeners.get(scopeKey) ?? new Map();
    listeners.set(revision, resolveSuperseded);
    this.orchestrationSupersedeListeners.set(scopeKey, listeners);
    try {
      const result = await waitWithTimeout(
        Promise.race([
          process.waitUntilReady(request).then(() => 'ready' as const),
          superseded,
        ]).then(() => undefined),
        this.readyTimeoutMs
      ).then(() =>
        revision === this.orchestrationRevisions.get(scopeKey) ? 'ready' : 'superseded'
      );
      return result === 'ready';
    } finally {
      listeners.delete(revision);
      if (listeners.size === 0) this.orchestrationSupersedeListeners.delete(scopeKey);
    }
  }

  private async replaceCurrent(
    release: PersistentDesktopPublisherRelease,
    orchestration: PersistentDesktopPublisherOrchestration | null
  ): Promise<PersistentDesktopPublisherProcess> {
    const previous = this.current;
    const candidate = await this.createProcess(release);
    try {
      if (orchestration) await candidate.orchestrate?.(orchestration);
      await this.waitUntilReady(candidate, orchestration ?? undefined);
    } catch (error) {
      await candidate.stop().catch(() => undefined);
      throw error;
    }
    this.current = { release, process: candidate };
    await previous?.process.stop().catch(() => undefined);
    return candidate;
  }

  recoverExitedProcess(process: PersistentDesktopPublisherProcess): Promise<void> {
    if (!isProviderMediaFanoutEnabled()) return Promise.resolve();
    const operation = this.operationTail.then(async () => {
      const current = this.current;
      if (
        this.closing ||
        this.suspendedRelease ||
        !current ||
        current.process !== process ||
        process.isAlive()
      )
        return;
      await this.replaceCurrent(
        current.release,
        this.publisherBootstrapRequest(this.orchestration)
      );
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  reconcile(
    release: PersistentDesktopPublisherRelease
  ): Promise<PersistentDesktopPublisherProcess> {
    if (!isProviderMediaFanoutEnabled()) return Promise.reject(new Error(DIRECT_WEBRTC_REQUIRED));
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      const current = this.current;
      if (current?.process.isAlive() && current.release.fingerprint === release.fingerprint) {
        // The same publisher build can move with the promoted generation without recycling its
        // live media session. A changed fingerprint must use the ready-before-stop replacement
        // below; otherwise the status reports new code while the long-lived renderer continues
        // executing the prior bundle and never receives publisher-side protocol fixes.
        current.release = release;
        await current.process.updateRelease(release);
        if (this.suspendedRelease && this.orchestration) {
          await current.process.orchestrate?.(this.orchestration);
          await this.waitUntilReady(current.process);
        }
        this.suspendedRelease = null;
        return current.process;
      }

      // A release handoff proves that the replacement can publish the source. The most recent
      // viewer is ephemeral and may already have expired or been rejected by the SFU; making that
      // exact input channel part of deploy readiness causes healthy candidates to roll back after
      // 45 seconds. Viewers reconnect independently after the publisher swap.
      const process = await this.replaceCurrent(
        release,
        this.publisherBootstrapRequest(this.orchestration)
      );
      this.suspendedRelease = null;
      return process;
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  orchestrate(request: PersistentDesktopPublisherOrchestration): Promise<void> {
    if (!isProviderMediaFanoutEnabled()) return Promise.reject(new Error(DIRECT_WEBRTC_REQUIRED));
    // The managed supervisor dispatches directly to this lifecycle. Canonicalize here too,
    // so legacy primary-display aliases cannot tear down a shared live source.
    const streamId = normalizePrimaryDesktopStreamId(
      request.streamId,
      request.streamType,
      request.displayId
    );
    if (streamId !== request.streamId) {
      request = { ...request, streamId: streamId!, displayId: request.displayId ?? 1 };
    }
    // Record intent before queueing dispatch so source recovery cannot overtake a new viewer.
    this.orchestrationIntent = request;
    const scopeKey = this.orchestrationScopeKey(request);
    const revision = (this.orchestrationRevisions.get(scopeKey) ?? 0) + 1;
    this.orchestrationRevisions.set(scopeKey, revision);
    for (const [pendingRevision, supersede] of this.orchestrationSupersedeListeners.get(scopeKey) ??
      []) {
      if (pendingRevision < revision) supersede();
    }
    // Serialize only process selection and IPC dispatch. Exact viewer readiness
    // is request-specific and must remain concurrent across chat scopes; putting
    // that wait on operationTail let one stale viewer starve every other chat.
    const dispatch = this.operationTail.then(async () => {
      if (revision !== this.orchestrationRevisions.get(scopeKey)) return null;
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      this.orchestration = request;
      const current = this.current;
      if (!current) {
        throw new Error('Persistent desktop publisher process is unavailable');
      }
      if (
        !current.process.isAlive() ||
        current.process.isPeerConnectionCapacityExhausted?.() === true ||
        !current.process.orchestrate
      ) {
        await this.replaceCurrent(current.release, request);
        return null;
      }
      // A forced recovery is authoritative even when the renderer reports that
      // it is still bootstrapping. A timed-out provider request can leave that
      // state wedged indefinitely, so treating "not ready" as a reason to reuse
      // the renderer makes the recovery endpoint a no-op. The short coalescing
      // window still prevents parallel viewers from creating a restart storm.
      const forcedRestartWindowOpen =
        request.forceRestart === true &&
        Date.now() - this.lastForcedRestartAt >= FORCED_PUBLISHER_RESTART_COALESCE_MS;
      if (forcedRestartWindowOpen) {
        this.lastForcedRestartAt = Date.now();
        await this.replaceCurrent(current.release, request);
        return null;
      }
      await current.process.orchestrate(request);
      return current.process;
    });
    this.operationTail = dispatch.then(
      () => undefined,
      () => undefined
    );
    const completion = dispatch
      .then(async process => {
        if (!process) return;
        try {
          await this.waitUntilReadyForOrchestration(process, request, scopeKey, revision);
        } catch (error) {
          if (request.viewerSessionId) throw new ExactViewerReadinessError(error);
          throw error;
        }
      })
      .catch(async error => {
        if (revision !== this.orchestrationRevisions.get(scopeKey)) return;
        // Exact-viewer readiness is normally isolated to that request. PeerConnection
        // capacity exhaustion is different: Chromium rejects every subsequent viewer in
        // the shared hidden renderer, so only replacing that renderer can recover input.
        if (error instanceof ExactViewerReadinessError) {
          if (!isPeerConnectionCapacityError(error.original)) throw error.original;
          const recovery = this.operationTail.then(async () => {
            if (revision !== this.orchestrationRevisions.get(scopeKey)) return;
            const current = this.current;
            if (!current) throw error.original;
            await this.replaceCurrent(current.release, request);
          });
          this.operationTail = recovery.then(
            () => undefined,
            () => undefined
          );
          await recovery;
          return;
        }
        const recovery = this.operationTail.then(async () => {
          if (revision !== this.orchestrationRevisions.get(scopeKey)) return;
          const current = this.current;
          if (!current) throw error;
          await this.replaceCurrent(current.release, request);
        });
        this.operationTail = recovery.then(
          () => undefined,
          () => undefined
        );
        await recovery;
      }).then(() => {
        if (revision === this.orchestrationRevisions.get(scopeKey) &&
            this.orchestrationIntent === request && this.orchestration === request && this.current?.process.isReady?.() === true) {
          this.verifiedSourceScope = this.publisherBootstrapRequest(request);
        }
      }).finally(() => {
        if (this.orchestrationIntent === request) {
          this.orchestrationIntent = null;
          this.orchestrationIntentCompletion = null;
        }
      });
    this.orchestrationIntentCompletion = completion;
    return completion;
  }

  getVerifiedSourceScope(): PersistentDesktopPublisherOrchestration | null {
    return this.verifiedSourceScope ? { ...this.verifiedSourceScope } : null;
  }

  /** Restore source publication only; never restore an ephemeral viewer or restart request. */
  async restoreSourceScope(request: PersistentDesktopPublisherOrchestration): Promise<void> {
    const intent = this.orchestrationIntent;
    if (intent) {
      // Intent is recorded before dispatch queues. Preserve a genuine pending viewer;
      // never enqueue recovered source publication over it or replay its restart flag.
      const completion = this.orchestrationIntentCompletion;
      if (!completion) throw new Error('publisher_scope_required');
      await completion;
      if ((this.orchestrationIntent && this.orchestrationIntent !== intent) ||
          this.current?.process.isReady?.() !== true) throw new Error('publisher_scope_required');
      return;
    }
    await this.orchestrate(this.publisherBootstrapRequest(request)!);
  }

  getStatus(): { fingerprint: string; pid?: number; alive: boolean; ready?: boolean } | null {
    if (!this.current) {
      return null;
    }
    return {
      fingerprint: this.current.release.fingerprint,
      pid: this.current.process.pid,
      alive: this.current.process.isAlive(),
      ready: this.current.process.isReady?.(),
    };
  }

  /**
   * Temporarily releases ScreenCaptureKit before a managed runtime promotion.
   * The orchestration and release are retained so a failed promotion can restore
   * the exact publisher that was active before the candidate capture gate.
   */
  suspend(): Promise<void> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      const current = this.current;
      if (!current) return;
      this.suspendedRelease = current.release;
      // Destroying the publisher window is the only acknowledgement-backed way to
      // guarantee that ScreenCaptureKit ownership has been released. The renderer
      // suspend message is asynchronous and can race candidate startup (or republish
      // when its booted status is observed), which made explicit handoffs flaky.
      this.current = null;
      await current.process.stop();
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  resume(): Promise<void> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      if (!this.suspendedRelease) return;
      const release = this.suspendedRelease;
      if (this.current?.process.isAlive()) {
        if (this.orchestration) {
          await this.current.process.orchestrate?.(this.orchestration);
          await this.waitUntilReady(this.current.process);
        }
        this.suspendedRelease = null;
        return;
      }
      await this.replaceCurrent(release, this.orchestration);
      this.suspendedRelease = null;
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.operationTail;
    const current = this.current;
    this.current = null;
    this.suspendedRelease = null;
    await current?.process.stop();
  }
}
