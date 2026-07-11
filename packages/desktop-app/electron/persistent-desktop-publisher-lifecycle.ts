export type PersistentDesktopPublisherRelease = {
  appPath: string;
  fingerprint: string;
};

export type PersistentDesktopPublisherOrchestration = {
  agentId: string;
  deviceId: string;
  displayId?: number | null;
  streamId: string;
  streamType: 'desktop' | 'app' | 'browser';
  sessionId: string;
  workspaceId: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
};

export type PersistentDesktopPublisherProcess = {
  readonly pid?: number;
  isAlive(): boolean;
  updateRelease(release: PersistentDesktopPublisherRelease): void | Promise<void>;
  orchestrate?(request: PersistentDesktopPublisherOrchestration): void | Promise<void>;
  waitUntilReady(): Promise<void>;
  stop(): Promise<void>;
};

export type PersistentDesktopPublisherProcessFactory = (
  release: PersistentDesktopPublisherRelease
) => PersistentDesktopPublisherProcess | Promise<PersistentDesktopPublisherProcess>;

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

  constructor(private readonly createProcess: PersistentDesktopPublisherProcessFactory) {}

  reconcile(
    release: PersistentDesktopPublisherRelease
  ): Promise<PersistentDesktopPublisherProcess> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      const current = this.current;
      if (
        current?.process.isAlive() &&
        current.release.fingerprint === release.fingerprint
      ) {
        current.release = release;
        await current.process.updateRelease(release);
        return current.process;
      }

      const candidate = await this.createProcess(release);
      try {
        if (this.orchestration) {
          await candidate.orchestrate?.(this.orchestration);
        }
        await candidate.waitUntilReady();
      } catch (error) {
        await candidate.stop().catch(() => undefined);
        throw error;
      }

      this.current = { release, process: candidate };
      if (current) {
        await current.process.stop();
      }
      return candidate;
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  orchestrate(request: PersistentDesktopPublisherOrchestration): Promise<void> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      this.orchestration = request;
      if (!this.current?.process.isAlive() || !this.current.process.orchestrate) {
        throw new Error('Persistent desktop publisher process is unavailable');
      }
      await this.current.process.orchestrate(request);
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  getStatus(): { fingerprint: string; pid?: number; alive: boolean } | null {
    if (!this.current) {
      return null;
    }
    return {
      fingerprint: this.current.release.fingerprint,
      pid: this.current.process.pid,
      alive: this.current.process.isAlive(),
    };
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.operationTail;
    const current = this.current;
    this.current = null;
    await current?.process.stop();
  }
}
