import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

import { ALWAYS_ENABLED_TOOL_IDS, ROOT_AGENT_ID, type Provider } from '@aglit-ai/types';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { AgentLearningService } from '../agent/agent-learning-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { WarmSessionManager } from '../core/warm-session-manager';
import type { SystemSettingsService } from '../system-settings-service';
import type { PendingUserMessageService } from './pending-user-message-service';
import { writeSessionConfigFile } from './session-config-utils';
import { ensureSessionTimeline } from './session-timeline-log';
import { perfLog } from '../../utils/perf-log';

export function clearPrewarmSessionCache(_sessionId?: string): void {}

export interface InitSessionDeps {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  warmSessionManager: WarmSessionManager;
  systemSettingsService: SystemSettingsService;
  pendingUserMessageService: PendingUserMessageService;
  agentLearningService: AgentLearningService;
}

export interface InitSessionParams {
  agentId: string;
  provider?: string;
  model?: string;
  context?: string | null;
  aglitReferenceId?: string | null;
  userInitiated?: boolean;
  autoApproveTools?: boolean;
}

export interface InitSessionResult {
  status: number;
  body: Record<string, any>;
}

const normalizeProvider = (provider: string | undefined): Provider | undefined => {
  if (!provider) return undefined;
  const normalized = provider.toLowerCase();
  if (normalized === 'aglit') return 'aglit';
  if (normalized === 'anthropic' || normalized === 'claude') return 'claude';
  if (normalized === 'openai' || normalized === 'codex') return 'codex';
  if (normalized === 'google' || normalized === 'gemini') return 'gemini';
  if (normalized === 'qwen' || normalized === 'tongyi' || normalized === 'alibaba') return 'qwen';
  if (
    normalized === 'copilot' ||
    normalized === 'github' ||
    normalized === 'githubcopilot' ||
    normalized === 'github-copilot'
  ) {
    return 'copilot';
  }
  if (normalized === 'ollama') return 'ollama';
  if (normalized === 'mock') return 'mock';
  if (normalized === 'custom') return 'custom';
  return undefined;
};

const getDefaultRootAgent = (): any => {
  try {
    const { DefaultAgentService } = require('../agent/default-agent-service') as {
      DefaultAgentService: { getAgentById: (agentId: string) => any };
    };
    return DefaultAgentService.getAgentById(ROOT_AGENT_ID);
  } catch {
    return null;
  }
};

export async function initializeAgentSession(
  params: InitSessionParams,
  deps: InitSessionDeps
): Promise<InitSessionResult> {
  const initStart = performance.now();
  const { agentId, provider, model, context, aglitReferenceId, userInitiated, autoApproveTools } =
    params;
  const { agentManagementService, systemSettingsService, storageManager, warmSessionManager } =
    deps;

  try {
    let sessionContext: string | null = null;
    if (context !== undefined && context !== null) {
      if (typeof context !== 'string') {
        return { status: 400, body: { error: 'context must be a string' } };
      }
      const trimmed = context.trim();
      sessionContext = trimmed.length > 0 ? trimmed : null;
    }

    let normalizedAglitReferenceId: string | null = null;
    if (aglitReferenceId !== undefined && aglitReferenceId !== null) {
      if (typeof aglitReferenceId !== 'string') {
        return { status: 400, body: { error: 'aglitReferenceId must be a string' } };
      }
      const trimmedReferenceId = aglitReferenceId.trim();
      normalizedAglitReferenceId = trimmedReferenceId.length > 0 ? trimmedReferenceId : null;
    }

    const agentFetchStart = performance.now();
    const [agentConfig, systemSettings] = await Promise.all([
      agentManagementService.getAgent(agentId).catch((err: any) => {
        console.warn(`[SessionInit] Failed to resolve agent for ${agentId}:`, err);
        return agentId === ROOT_AGENT_ID ? getDefaultRootAgent() : null;
      }),
      systemSettingsService.getSettings().catch(() => null),
    ]);
    perfLog(
      `[PERF] Session init agent+settings fetch: ${(performance.now() - agentFetchStart).toFixed(1)}ms`
    );

    const resolvedAgentConfig =
      agentConfig ?? (agentId === ROOT_AGENT_ID ? getDefaultRootAgent() : null);
    let agentVersion: number | null = resolvedAgentConfig?.version ?? null;

    const providerFromRequest = normalizeProvider(provider);
    const providerFromAgent = normalizeProvider(
      resolvedAgentConfig?.providerSettings?.chatProvider
    );
    const providerFromSystem = normalizeProvider(systemSettings?.providerSettings?.chatProvider);

    let normalizedProvider: Provider | undefined;
    let providerSource: 'session' | 'agent' | 'system';
    if (provider) {
      normalizedProvider = providerFromRequest;
      providerSource = 'session';
    } else if (resolvedAgentConfig?.providerSettings?.chatProvider) {
      normalizedProvider = providerFromAgent;
      providerSource = 'agent';
    } else {
      normalizedProvider = providerFromSystem;
      providerSource = 'system';
    }

    if (!normalizedProvider) {
      return {
        status: 400,
        body: {
          error:
            'No provider configured. Please configure a provider in agent settings or system settings.',
        },
      };
    }

    let normalizedModel: string | null = null;
    if (model && model.trim()) {
      normalizedModel = model.trim();
    } else if (resolvedAgentConfig?.providerSettings?.chatModel) {
      normalizedModel = resolvedAgentConfig.providerSettings.chatModel;
    } else {
      normalizedModel = systemSettings?.providerSettings?.chatModel ?? null;
    }

    let warmRecord: any = null;
    if (!normalizedAglitReferenceId) {
      try {
        warmRecord = await warmSessionManager.reserveWarmSession(
          agentId,
          normalizedProvider,
          normalizedModel,
          providerSource,
          agentVersion,
          sessionContext
        );
      } catch {
        // Warm session reservation failed, will fall back to cold start.
      }
    }

    if (warmRecord) {
      if (warmRecord.agentVersion !== undefined) {
        agentVersion = warmRecord.agentVersion ?? null;
      }
      perfLog(`[PERF] Session init total (warm): ${(performance.now() - initStart).toFixed(1)}ms`);
      return {
        status: 200,
        body: {
          success: true,
          sessionId: warmRecord.sessionId,
          provider: warmRecord.lastProvider ?? normalizedProvider,
          model: warmRecord.lastModel ?? normalizedModel,
          agentVersion,
        },
      };
    }

    const sessionId = crypto.randomUUID();
    const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId]);
    await fs.mkdir(sessionPath, { recursive: true });

    ensureSessionTimeline(sessionPath);

    const toolIdsSnapshot = Array.isArray(resolvedAgentConfig?.toolIds)
      ? Array.from(
          new Set([
            ...resolvedAgentConfig.toolIds.filter(
              (id: unknown) => typeof id === 'string' && id.trim().length > 0
            ),
            ...ALWAYS_ENABLED_TOOL_IDS,
          ])
        )
      : [...ALWAYS_ENABLED_TOOL_IDS];

    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    const now = new Date().toISOString();
    const sessionConfig = {
      providerSettings: {
        chatProvider: normalizedProvider,
        chatModel: normalizedModel,
        visionProvider: normalizedProvider,
        visionModel: normalizedModel,
      },
      providerSource,
      visionProviderSource: providerSource,
      createdAt: now,
      updatedAt: now,
      context: sessionContext,
      ...(normalizedAglitReferenceId ? { aglitReferenceId: normalizedAglitReferenceId } : {}),
      userInitiated: userInitiated === true,
      ...(typeof autoApproveTools === 'boolean' ? { autoApproveTools } : {}),
      toolIds: toolIdsSnapshot,
    };

    await writeSessionConfigFile(sessionConfigPath, sessionConfig);

    perfLog(`[PERF] Session init total (cold): ${(performance.now() - initStart).toFixed(1)}ms`);
    return {
      status: 200,
      body: {
        success: true,
        sessionId,
        provider: normalizedProvider,
        model: normalizedModel,
      },
    };
  } catch (error) {
    console.error('❌ [SessionInit] Failed to initialize session:', error);
    perfLog(`[PERF] Session init total (error): ${(performance.now() - initStart).toFixed(1)}ms`);
    return {
      status: 500,
      body: {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize session',
      },
    };
  }
}
