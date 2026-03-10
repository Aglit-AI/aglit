import { singleton } from 'tsyringe';

export type SafariBridgeCommandType =
  | 'ping'
  | 'listTabs'
  | 'getPageInfo'
  | 'openTab'
  | 'navigateTab'
  | 'switchTab'
  | 'closeTab'
  | 'executeScript'
  | 'captureVisibleTab';

export interface SafariBridgeCommandEnvelope {
  id: string;
  type: SafariBridgeCommandType;
  payload: Record<string, unknown>;
  createdAt: string;
  claimedAt?: string;
  attempts: number;
}

export interface SafariBridgeCommandResultEnvelope {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  completedAt: string;
}

interface PendingSafariBridgeCommand extends SafariBridgeCommandEnvelope {
  resolve: (value: SafariBridgeCommandResultEnvelope) => void;
  timeoutId: NodeJS.Timeout;
}

interface SafariExtensionBridgeState {
  pending: Map<string, PendingSafariBridgeCommand>;
  queue: string[];
  results: Map<string, SafariBridgeCommandResultEnvelope>;
  lastDrainAt: string | null;
  lastCompleteAt: string | null;
}

const GLOBAL_STATE_KEY = '__aglit_safari_extension_bridge_state__';
const CLAIM_STALE_MS = 15_000;

const bridgeGlobal = globalThis as typeof globalThis & {
  [GLOBAL_STATE_KEY]?: SafariExtensionBridgeState;
};

function getBridgeState(): SafariExtensionBridgeState {
  if (!bridgeGlobal[GLOBAL_STATE_KEY]) {
    bridgeGlobal[GLOBAL_STATE_KEY] = {
      pending: new Map<string, PendingSafariBridgeCommand>(),
      queue: [],
      results: new Map<string, SafariBridgeCommandResultEnvelope>(),
      lastDrainAt: null,
      lastCompleteAt: null,
    };
  }
  return bridgeGlobal[GLOBAL_STATE_KEY] as SafariExtensionBridgeState;
}

function isoNow(): string {
  return new Date().toISOString();
}

function randomId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
}

@singleton()
export class SafariExtensionBridgeService {
  private readonly state = getBridgeState();

  private reclaimStaleClaims(): void {
    const now = Date.now();
    for (const commandId of this.state.queue) {
      const pending = this.state.pending.get(commandId);
      if (!pending?.claimedAt) {
        continue;
      }
      const claimedAtMs = Date.parse(pending.claimedAt);
      if (!Number.isFinite(claimedAtMs)) {
        pending.claimedAt = undefined;
        continue;
      }
      if (now - claimedAtMs > CLAIM_STALE_MS) {
        pending.claimedAt = undefined;
      }
    }
  }

  async enqueueCommand(
    type: SafariBridgeCommandType,
    payload: Record<string, unknown> = {},
    timeoutMs = 20_000
  ): Promise<SafariBridgeCommandResultEnvelope> {
    this.reclaimStaleClaims();
    const id = randomId('safari_bridge');
    const createdAt = isoNow();

    return await new Promise<SafariBridgeCommandResultEnvelope>(resolve => {
      const timeoutId = setTimeout(() => {
        const pending = this.state.pending.get(id);
        if (!pending) {
          return;
        }
        this.state.pending.delete(id);
        this.state.queue = this.state.queue.filter(entry => entry !== id);
        const result: SafariBridgeCommandResultEnvelope = {
          id,
          ok: false,
          error: `Timed out waiting for Safari extension command: ${type}`,
          completedAt: isoNow(),
        };
        this.state.results.set(id, result);
        resolve(result);
      }, timeoutMs);

      const pending: PendingSafariBridgeCommand = {
        id,
        type,
        payload,
        createdAt,
        attempts: 0,
        resolve,
        timeoutId,
      };

      this.state.pending.set(id, pending);
      this.state.queue.push(id);
    });
  }

  drainCommands(limit = 4): SafariBridgeCommandEnvelope[] {
    this.reclaimStaleClaims();
    const commands: SafariBridgeCommandEnvelope[] = [];
    for (const commandId of this.state.queue) {
      if (commands.length >= limit) {
        break;
      }
      const pending = this.state.pending.get(commandId);
      if (!pending || pending.claimedAt) {
        continue;
      }
      pending.claimedAt = isoNow();
      pending.attempts += 1;
      commands.push({
        id: pending.id,
        type: pending.type,
        payload: pending.payload,
        createdAt: pending.createdAt,
        claimedAt: pending.claimedAt,
        attempts: pending.attempts,
      });
    }
    this.state.lastDrainAt = isoNow();
    return commands;
  }

  completeCommand(payload: {
    id: string;
    ok: boolean;
    result?: unknown;
    error?: string;
  }): SafariBridgeCommandResultEnvelope {
    const pending = this.state.pending.get(payload.id);
    const result: SafariBridgeCommandResultEnvelope = {
      id: payload.id,
      ok: payload.ok === true,
      result: payload.result,
      error: payload.ok === true ? undefined : payload.error || 'Safari extension command failed',
      completedAt: isoNow(),
    };

    this.state.lastCompleteAt = result.completedAt;
    this.state.results.set(payload.id, result);

    if (pending) {
      clearTimeout(pending.timeoutId);
      this.state.pending.delete(payload.id);
      this.state.queue = this.state.queue.filter(entry => entry !== payload.id);
      pending.resolve(result);
    }

    return result;
  }

  getStatus(): {
    pendingCount: number;
    queuedIds: string[];
    claimedCount: number;
    lastDrainAt: string | null;
    lastCompleteAt: string | null;
  } {
    this.reclaimStaleClaims();
    let claimedCount = 0;
    for (const commandId of this.state.queue) {
      const pending = this.state.pending.get(commandId);
      if (pending?.claimedAt) {
        claimedCount += 1;
      }
    }
    return {
      pendingCount: this.state.pending.size,
      queuedIds: [...this.state.queue],
      claimedCount,
      lastDrainAt: this.state.lastDrainAt,
      lastCompleteAt: this.state.lastCompleteAt,
    };
  }
}
