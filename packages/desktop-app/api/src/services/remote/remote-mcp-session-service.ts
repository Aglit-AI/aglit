import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { FileStorageManager } from '../core/file-storage-manager';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import {
  getProviderInvocationEntry,
  registerProviderInvocation,
  unregisterProviderInvocation,
} from '../chat/chat-orchestrator-service';
import { ChatHistoryService } from '../chat/chat-history-service';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  hasSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

interface SessionBootstrapOptions {
  employeeId: string;
  sessionId: string;
  agentName?: string;
  agentDescription?: string;
  toolIds?: string[];
  agentVersion?: number | null;
}

@singleton()
export class RemoteMcpSessionService {
  private static readonly PROVIDER_ID = 'remote-mcp';

  constructor(
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    @inject(ChatHistoryService) private readonly sessionsService: ChatHistoryService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamController: LiveStreamControllerService
  ) {}

  private async ensureSessionTimeline(sessionPath: string): Promise<void> {
    ensureSessionTimeline(sessionPath);
  }

  private async ensureIntroMessages(options: {
    employeeId: string;
    agentName?: string;
    sessionId: string;
    sessionPath: string;
  }): Promise<void> {
    const { employeeId, sessionId, sessionPath } = options;

    if (hasSessionTimelineEntries(sessionPath)) {
      return;
    }

    const timestamp = new Date().toISOString();
    const introAssistantEntry = {
      role: 'assistant',
      content: 'Connected via Remote MCP client.',
      timestamp,
      metadata: {
        provider: RemoteMcpSessionService.PROVIDER_ID,
        mode: 'remote-mcp',
        employeeId,
        sessionId,
      },
    };

    try {
      appendSessionTimelineEntry(sessionPath, introAssistantEntry);
    } catch (error) {
      console.warn('⚠️ [RemoteMcpSessionService] Failed to write intro messages:', error);
    }
  }

  private async ensureSessionConfig(
    sessionPath: string,
    options: { agentVersion?: number | null } = {}
  ): Promise<void> {
    const configPath = path.join(sessionPath, 'session-config.json');
    let config: Record<string, any> = {};
    try {
      if (fs.existsSync(configPath)) {
        const raw = await fs.promises.readFile(configPath, 'utf-8');
        config = JSON.parse(raw);
      }
    } catch (error) {
      console.warn('⚠️ [RemoteMcpSessionService] Failed to read session-config.json:', error);
    }

    const now = new Date().toISOString();
    let changed = false;

    if (!config.providerSettings || typeof config.providerSettings !== 'object') {
      config.providerSettings = {};
      changed = true;
    }
    if (config.providerSettings.chatProvider !== RemoteMcpSessionService.PROVIDER_ID) {
      config.providerSettings.chatProvider = RemoteMcpSessionService.PROVIDER_ID;
      changed = true;
    }

    if (typeof options.agentVersion === 'number' && config.agentVersion !== options.agentVersion) {
      config.agentVersion = options.agentVersion;
      changed = true;
    }

    if (!config.createdAt) {
      config.createdAt = now;
      changed = true;
    }

    if (!changed) {
      return;
    }

    config.updatedAt = now;

    try {
      await writeSessionConfigFile(configPath, config);
    } catch (error) {
      console.warn('⚠️ [RemoteMcpSessionService] Failed to write session-config.json:', error);
    }
  }

  private buildSessionTitle(agentName?: string | null): string {
    if (agentName && agentName.trim().length > 0) {
      return `${agentName.trim()} (Remote MCP)`;
    }
    return 'Remote MCP Session';
  }

  async ensureSessionInitialized(options: SessionBootstrapOptions): Promise<string> {
    await this.sessionsService.ensureSessionExists(options.employeeId, options.sessionId);
    const sessionPath = getAgentSessionPath(this.storageManager, options.employeeId, options.sessionId, { ensureDirectory: true });

    await this.ensureSessionTimeline(sessionPath);
    await this.ensureSessionConfig(sessionPath, { agentVersion: options.agentVersion });
    await this.ensureIntroMessages({
      employeeId: options.employeeId,
      agentName: options.agentName,
      sessionId: options.sessionId,
      sessionPath,
    });
    return sessionPath;
  }

  async ensureActiveSession(options: SessionBootstrapOptions): Promise<void> {
    await this.ensureSessionInitialized(options);

    const existing = getProviderInvocationEntry(options.sessionId);
    const now = Date.now();

    registerProviderInvocation(options.sessionId, {
      employeeId: options.employeeId,
      agentName: options.agentName,
      sessionId: options.sessionId,
      startTime: existing?.startTime ?? now,
      lastActivity: now,
      provider: RemoteMcpSessionService.PROVIDER_ID,
      title: existing?.title ?? this.buildSessionTitle(options.agentName),
      status: 'active',
    });
  }

  markSessionActivity(employeeId: string, sessionId: string): void {
    const existing = getProviderInvocationEntry(sessionId);
    const now = Date.now();

    if (!existing) {
      registerProviderInvocation(sessionId, {
        employeeId,
        sessionId,
        startTime: now,
        lastActivity: now,
        provider: RemoteMcpSessionService.PROVIDER_ID,
        title: this.buildSessionTitle(),
      });
      return;
    }

    registerProviderInvocation(
      sessionId,
      {
        employeeId: existing.employeeId ?? employeeId,
        sessionId,
        startTime: existing.startTime ?? now,
        lastActivity: now,
        agentName: existing.agentName,
        title: existing.title ?? this.buildSessionTitle(existing.agentName),
        provider: existing.provider ?? RemoteMcpSessionService.PROVIDER_ID,
        status: existing.status,
      },
      { persist: false }
    );
  }

  async finalizeSession(employeeId: string, sessionId: string): Promise<void> {
    try {
      await this.liveStreamController.finalizeSessionBeforeCancel({
        sessionId,
        employeeId,
        storageManager: this.storageManager,
      });
    } catch (error) {
      console.warn(
        `⚠️ [RemoteMcpSessionService] Failed to finalize live streams for ${sessionId}:`,
        error
      );
    } finally {
      unregisterProviderInvocation(sessionId);
    }
  }
}
