import { inject, singleton } from 'tsyringe';
import { app } from 'electron';
import type { AgentToolEvaluation } from '@aglit-ai/types';
import { getAgentStoreBaseUrl } from '../../config/remote-config';
import { getFetch } from '../../utils/fetch';
import { FileStorageManager } from '../core/file-storage-manager';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const STORAGE_DB = 'evaluations';
const STORAGE_KEY = 'all-evaluations';
const STATE_DB = 'evaluations';
const STATE_KEY = 'publish-state';

type PublishState = Record<
  string,
  {
    lastUploadedDate?: string;
    lastAgentVersion?: string;
  }
>;

interface DailyAggregatePayload {
  date: string;
  agentId: string;
  agentVersion: string;
  desktopBuild?: string;
  source: 'desktop';
  anonymized: true;
  sessions: number;
  conversations: number;
  messages: number;
  toolRuns: number;
  successCount: number;
  failureCount: number;
}

@singleton()
export class EvaluationPublishService {
  private timer: NodeJS.Timeout | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  start(): void {
    if (this.timer) return;
    void this.publish().catch(error => {
      console.warn('⚠️ [EvaluationPublish] Initial publish failed:', error);
    });
    this.timer = setInterval(() => {
      void this.publish().catch(error => {
        console.warn('⚠️ [EvaluationPublish] Scheduled publish failed:', error);
      });
    }, ONE_DAY_MS);
    console.log('⏱️ [EvaluationPublish] Started daily publisher');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private getDesktopBuild(): string | undefined {
    try {
      return app?.getVersion?.() || undefined;
    } catch {
      return undefined;
    }
  }

  private async loadState(): Promise<PublishState> {
    try {
      return (
        (await this.storageManager.get<PublishState>(STATE_DB, STATE_KEY)) || ({} as PublishState)
      );
    } catch {
      return {};
    }
  }

  private async saveState(state: PublishState): Promise<void> {
    await this.storageManager.put(STATE_DB, STATE_KEY, state);
  }

  private buildAggregate(
    agentId: string,
    evaluations: AgentToolEvaluation[],
    desktopBuild?: string
  ): DailyAggregatePayload {
    const today = new Date();
    const date = today.toISOString().slice(0, 10);
    const agentVersion =
      evaluations.find(ev => ev.metadata?.agentVersion)?.metadata?.agentVersion ||
      evaluations.find(ev => ev.metadata?.version)?.metadata?.version ||
      'unknown';
    const total = evaluations.length;
    return {
      date,
      agentId,
      agentVersion,
      desktopBuild,
      source: 'desktop',
      anonymized: true,
      sessions: total,
      conversations: total,
      messages: 0,
      toolRuns: 0,
      successCount: total,
      failureCount: 0,
    };
  }

  private async publish(): Promise<void> {
    const state = await this.loadState();
    const all = await this.storageManager.get<Record<string, AgentToolEvaluation[]>>(
      STORAGE_DB,
      STORAGE_KEY
    );
    if (!all) {
      return;
    }

    const desktopBuild = this.getDesktopBuild();
    const fetch = await getFetch();
    const storeBase = getAgentStoreBaseUrl().replace(/\/+$/, '');

    let updated = false;

    for (const [agentId, evaluations] of Object.entries(all)) {
      if (!Array.isArray(evaluations) || evaluations.length === 0) continue;
      const aggregate = this.buildAggregate(agentId, evaluations, desktopBuild);
      const stateEntry = state[agentId] || {};
      if (stateEntry.lastUploadedDate === aggregate.date && stateEntry.lastAgentVersion === aggregate.agentVersion) {
        continue;
      }

      const url = `${storeBase}/agents/${encodeURIComponent(agentId)}/evaluations/daily`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ evaluations: [aggregate] }),
        });
        if (!res.ok) {
          const text = await res.text();
          console.warn('⚠️ [EvaluationPublish] Failed to publish evaluations', {
            agentId,
            status: res.status,
            body: text?.slice?.(0, 200),
          });
          continue;
        }
        state[agentId] = {
          lastUploadedDate: aggregate.date,
          lastAgentVersion: aggregate.agentVersion,
        };
        updated = true;
        console.log('📊 [EvaluationPublish] Published daily aggregate', {
          agentId,
          date: aggregate.date,
          agentVersion: aggregate.agentVersion,
        });
      } catch (error) {
        console.warn('⚠️ [EvaluationPublish] Publish request failed', {
          agentId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (updated) {
      await this.saveState(state);
    }
  }
}
