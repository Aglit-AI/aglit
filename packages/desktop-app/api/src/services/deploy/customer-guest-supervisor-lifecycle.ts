import { mountCustomerModelCatalog } from '../provider/customer-model-catalog';

/** Native composition supplies this authority after verifying the original guest profile.
 * Environment flags, HTTP input and agent IDs never construct this authority.
 */
export interface CustomerGuestSupervisorService {
  assertOwner(): Promise<void>;
  /** Resolve and verify the registered agent through the sealed installation receipt. */
  resolveCanaryAgent(purpose?: 'runtime-job'): Promise<string>;
  environment: Readonly<Record<string, string>>;
  close(): Promise<void>;
}

export interface CustomerGuestRuntimeWorkerLease {
  readonly generationId: string;
  readonly source: string;
  readonly workerExports: Readonly<Record<string, unknown>>;
  assertCurrent(): void;
  release(): Promise<void>;
}

export interface CustomerGuestSupervisorCapabilities {
  /** Observation only; every model request still requires native/private SDK admission. */
  observeRuntimeJob(sessionId: string): Promise<CustomerGuestRuntimeJobObservation>;
  /** Cheap native state snapshot for cache/idle-worker retirement, never caller input. */
  getSelectedRuntime(): Readonly<{ generationId: string; source: string }> | null;
  /** Actual selected runtime only. No caller-selected root or generation ID. */
  acquireRuntimeWorker(): Promise<CustomerGuestRuntimeWorkerLease>;
}

export type CustomerGuestRuntimeJobObservation =
  | { state: 'active'; jobId: string; generationId: string }
  | { state: 'inactive' | 'revoked' | 'unknown' };

export type CustomerGuestSupervisorFactory = (
/** Abort must cancel startup and release acquired endpoints before rejecting. */
  signal: AbortSignal,
  capabilities: CustomerGuestSupervisorCapabilities
) => Promise<CustomerGuestSupervisorService>;

const environmentKeys = new Set(['AGLIT_LOCAL_MODEL_PROXY_BASE_URL', 'AGLIT_PROXY_DUMMY_TOKEN']);

/** One lifetime per singleton supervisor, independent of candidate generation changes. */
export class CustomerGuestSupervisorLifecycle {
  private readonly abort = new AbortController();
  private pending?: Promise<CustomerGuestSupervisorService>;
  private service?: CustomerGuestSupervisorService;
  private ready = false;
  private closing?: Promise<void>;
  private disposed = false;
  private closeModelCatalog?: () => void;
  private admittedEnvironment: Readonly<Record<string, string>> = Object.freeze({});

  constructor(
    private readonly factory: CustomerGuestSupervisorFactory,
    private readonly capabilities: CustomerGuestSupervisorCapabilities
  ) {}

  async start(): Promise<void> {
    if (this.disposed) throw new Error('Customer guest supervisor is closed');
    if (!this.pending) {
      this.pending = Promise.resolve().then(() => this.factory(this.abort.signal, this.capabilities)).then(async service => {
        // Retain cleanup ownership before validation; this is not readiness.
        this.service = service;
        if (this.disposed) {
          await this.closeAcquiredService();
          throw new Error('Customer guest supervisor closed during startup');
        }
        try {
          await service.assertOwner();
          const environment = { ...service.environment };
          for (const [key, value] of Object.entries(environment)) {
            if (!environmentKeys.has(key) || typeof value !== 'string' || value.length > 4096 || /[\r\n\0]/.test(value)) {
              throw new Error('Customer guest service supplied an invalid environment');
            }
          }
          const url = environment.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;
          if (url) {
            const endpoint = new URL(url);
            if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
              throw new Error('Customer model service must use private guest loopback');
            }
          }
          if (this.disposed) throw new Error('Customer guest supervisor closed during startup');
          this.admittedEnvironment = Object.freeze({
            AGLIT_LOCAL_MODEL_PROXY_BASE_URL: '', AGLIT_PROXY_DUMMY_TOKEN: '', ...environment,
          });
          if (['darwin', 'win32'].includes(process.platform) && environment.AGLIT_LOCAL_MODEL_PROXY_BASE_URL)
            this.closeModelCatalog = mountCustomerModelCatalog({ environment: this.admittedEnvironment,
              signal: this.abort.signal, assertOwner: () => service.assertOwner() });
          this.ready = true;
          return service;
        } catch (error) {
          await this.closeAcquiredService();
          throw error;
        }
      });
    }
    await this.pending;
  }

  async environment(): Promise<Readonly<Record<string, string>>> {
    await this.start();
    const service = this.service;
    if (!this.ready || !service || this.disposed) throw new Error('Customer guest supervisor is closed');
    await service.assertOwner();
    if (this.disposed || this.service !== service || !this.ready) throw new Error('Customer guest supervisor is closed');
    return this.admittedEnvironment;
  }

  async resolveCanaryAgent(purpose?: 'runtime-job'): Promise<string> {
    await this.start();
    const service = this.service;
    if (!this.ready || !service || this.disposed) throw new Error('Customer guest supervisor is closed');
    await service.assertOwner();
    const employeeId = await service.resolveCanaryAgent(purpose);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(employeeId)) {
      throw new Error('Customer deploy canary requires its registered installation agent');
    }
    await service.assertOwner();
    if (this.disposed || this.service !== service || !this.ready) throw new Error('Customer guest supervisor is closed');
    return employeeId;
  }

  private async closeAcquiredService(): Promise<void> {
    const service = this.service;
    this.ready = false;
    if (!service) return;
    await service.close();
    if (this.service === service) this.service = undefined;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.disposed = true;
    this.ready = false;
    this.closeModelCatalog?.(); this.closeModelCatalog = undefined;
    this.abort.abort();
    const attempt = this.closing = (async () => {
      // Join startup before retrying any retained, unconfirmed service closure.
      if (this.pending) await this.pending.catch(() => undefined);
      await this.closeAcquiredService();
    })();
    void attempt.catch(() => { if (this.closing === attempt) this.closing = undefined; });
    return attempt;
  }
}
