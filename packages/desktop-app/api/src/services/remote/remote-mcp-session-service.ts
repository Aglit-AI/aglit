import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import { SessionManager } from '../core/session-manager';
import { FileStorageManager } from '../core/file-storage-manager';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import {
  getProviderInvocationEntry,
  registerProviderInvocation,
  unregisterProviderInvocation,
} from '../session/session-orchestrator-service';
import { SessionsService } from '../sessions-service';

interface SessionBootstrapOptions {
  agentId: string;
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
    @inject(SessionManager) private readonly sessionManager: SessionManager,
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    @inject(SessionsService) private readonly sessionsService: SessionsService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamController: LiveStreamControllerService
  ) {}

  private getSessionPath(agentId: string, sessionId: string): string {
    return this.storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId], {
      ensureDirectory: true,
    });
  }

  private async ensureConversationLog(sessionPath: string): Promise<void> {
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    if (!fs.existsSync(conversationLogPath)) {
      await fs.promises.writeFile(conversationLogPath, '', 'utf-8');
    }
  }

  private async ensureIntroMessages(options: {
    agentId: string;
    agentName?: string;
    sessionId: string;
    sessionPath: string;
  }): Promise<void> {
    const { agentId, agentName, sessionId, sessionPath } = options;
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');

    try {
      const stats = await fs.promises.stat(conversationLogPath);
      if (stats.size > 0) {
        return;
      }
    } catch (error) {
      console.warn('⚠️ [RemoteMcpSessionService] Failed to inspect conversation log:', error);
      return;
    }

    const timestamp = new Date().toISOString();
    const introUserEntry = {
      role: 'user',
      content: 'Connected via Remote MCP client.',
      timestamp,
      metadata: {
        provider: RemoteMcpSessionService.PROVIDER_ID,
        mode: 'remote-mcp',
        agentId,
        sessionId,
      },
    };

    const introAssistantEntry = {
      role: 'assistant',
      content: `Ready to help as ${agentName ?? agentId}.`,
      timestamp,
      metadata: {
        provider: RemoteMcpSessionService.PROVIDER_ID,
        mode: 'remote-mcp',
        agentId,
        sessionId,
      },
    };

    try {
      const payload =
        JSON.stringify(introUserEntry) + '\n' + JSON.stringify(introAssistantEntry) + '\n';
      await fs.promises.appendFile(conversationLogPath, payload, 'utf-8');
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

    if (config.provider !== RemoteMcpSessionService.PROVIDER_ID) {
      config.provider = RemoteMcpSessionService.PROVIDER_ID;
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
      await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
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
    await this.sessionsService.ensureSessionExists(options.agentId, options.sessionId);
    const sessionPath = await this.sessionManager.initializeSession({
      agentId: options.agentId,
      sessionId: options.sessionId,
      agentName: options.agentName,
      agentDescription: options.agentDescription,
      tools: options.toolIds,
    });

    await this.ensureConversationLog(sessionPath);
    await this.ensureSessionConfig(sessionPath, { agentVersion: options.agentVersion });
    await this.ensureIntroMessages({
      agentId: options.agentId,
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
      agentId: options.agentId,
      agentName: options.agentName,
      sessionId: options.sessionId,
      startTime: existing?.startTime ?? now,
      lastActivity: now,
      provider: RemoteMcpSessionService.PROVIDER_ID,
      title: existing?.title ?? this.buildSessionTitle(options.agentName),
      status: 'active',
    });
  }

  markSessionActivity(agentId: string, sessionId: string): void {
    const existing = getProviderInvocationEntry(sessionId);
    const now = Date.now();

    if (!existing) {
      registerProviderInvocation(sessionId, {
        agentId,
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
        agentId: existing.agentId ?? agentId,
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

  async finalizeSession(agentId: string, sessionId: string): Promise<void> {
    try {
      await this.liveStreamController.finalizeSessionBeforeCancel({
        sessionId,
        agentId,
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
