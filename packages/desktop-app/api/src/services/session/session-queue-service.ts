import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import type { SessionQueuedMessage } from '@aglit-ai/types';

import { SessionManager } from '../core/session-manager';

interface QueueFile {
  items: SessionQueuedMessage[];
}

const QUEUE_FILENAME = 'queued-messages.json';

@injectable()
export class SessionQueueService {
  private sessionManager: SessionManager;

  constructor(@inject('SessionManager') sessionManager: SessionManager) {
    this.sessionManager = sessionManager;
  }

  private getQueuePath(agentId: string, sessionId: string): string {
    const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);
    return path.join(sessionPath, QUEUE_FILENAME);
  }

  private async loadQueue(queuePath: string): Promise<QueueFile> {
    try {
      await fs.promises.mkdir(path.dirname(queuePath), { recursive: true });
    } catch (error) {
      console.warn('⚠️ [SessionQueue] Failed to ensure queue directory:', error);
    }

    try {
      const data = await fs.promises.readFile(queuePath, 'utf-8');
      const parsed = JSON.parse(data) as QueueFile;
      if (!parsed || !Array.isArray(parsed.items)) {
        return { items: [] };
      }
      return {
        items: parsed.items.map(item => ({
          ...item,
          status: item.status === 'processing' ? 'processing' : 'pending',
          createdAt: item.createdAt,
          updatedAt: item.updatedAt ?? item.createdAt,
        })),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('⚠️ [SessionQueue] Failed to load queue file:', error);
      }
      return { items: [] };
    }
  }

  private async saveQueue(queuePath: string, queue: QueueFile): Promise<void> {
    const payload: QueueFile = {
      items: queue.items.map(item => ({
        ...item,
        status: item.status === 'processing' ? 'processing' : 'pending',
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
    };

    const serialized = JSON.stringify(payload, null, 2);
    await fs.promises.writeFile(queuePath, serialized, 'utf-8');
  }

  async list(agentId: string, sessionId: string): Promise<SessionQueuedMessage[]> {
    const queuePath = this.getQueuePath(agentId, sessionId);
    const queue = await this.loadQueue(queuePath);
    return queue.items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async enqueue(
    agentId: string,
    sessionId: string,
    content: string,
    metadata?: Record<string, unknown>
  ): Promise<{ item: SessionQueuedMessage; items: SessionQueuedMessage[] }> {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('Queued message must be non-empty');
    }

    const queuePath = this.getQueuePath(agentId, sessionId);
    const queue = await this.loadQueue(queuePath);
    const now = new Date().toISOString();
    const item: SessionQueuedMessage = {
      id: crypto.randomUUID(),
      content: trimmed,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      ...(metadata ? { metadata } : {}),
    };

    queue.items.push(item);
    await this.saveQueue(queuePath, queue);

    return {
      item,
      items: queue.items,
    };
  }

  async claimNextPending(
    agentId: string,
    sessionId: string
  ): Promise<SessionQueuedMessage | null> {
    const queuePath = this.getQueuePath(agentId, sessionId);
    const queue = await this.loadQueue(queuePath);
    const index = queue.items.findIndex(item => item.status === 'pending');
    if (index === -1) {
      return null;
    }

    const now = new Date().toISOString();
    queue.items[index] = {
      ...queue.items[index],
      status: 'processing',
      updatedAt: now,
    };

    await this.saveQueue(queuePath, queue);
    return queue.items[index];
  }

  async markPending(agentId: string, sessionId: string, itemId: string): Promise<void> {
    const queuePath = this.getQueuePath(agentId, sessionId);
    const queue = await this.loadQueue(queuePath);
    const index = queue.items.findIndex(item => item.id === itemId);
    if (index === -1) {
      return;
    }
    const now = new Date().toISOString();
    queue.items[index] = {
      ...queue.items[index],
      status: 'pending',
      updatedAt: now,
    };
    await this.saveQueue(queuePath, queue);
  }

  async markCompleted(agentId: string, sessionId: string, itemId: string): Promise<void> {
    const queuePath = this.getQueuePath(agentId, sessionId);
    const queue = await this.loadQueue(queuePath);
    const nextItems = queue.items.filter(item => item.id !== itemId);
    if (nextItems.length === queue.items.length) {
      return;
    }
    await this.saveQueue(queuePath, { items: nextItems });
  }
}
