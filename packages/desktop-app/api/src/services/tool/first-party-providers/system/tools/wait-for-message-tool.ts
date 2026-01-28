import type { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { ToolsProviderService } from '../../../tools-provider-service';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { formatFrontmostWindowSummary } from '../../../../core/window/window-recording-service';
import { buildWaitForMessageMacroContext } from '../../../../agent/system-macro-service';
import { updateSessionPrewarmState } from '../../../../chat/chat-history-service';
import { readSuggestedPhrases } from '../../../../agent/agent-suggested-phrases-storage';
import { SystemSettingsService } from '../../../../system-settings-service';
import type { FileStorageManager } from '../../../../core/file-storage-manager';

const WAIT_FOR_MESSAGE_TIMEOUT_MS = 24 * 24 * 60 * 60 * 1000; // 24 days

type RecommendedTool = { id: string; name: string; description: string };
type FrontmostAppInfo = { label: string; title?: string | null };

export class WaitForMessageTool extends BaseTool {
  get id(): string {
    return 'p1_system_wait_for_message';
  }

  get description(): string {
    return 'Wait for the first user message in this session and return it with context.';
  }

  get shortDescription(): string {
    return 'Wait for the first user message in the session.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId =
      (typeof args.session_id === 'string' && args.session_id.trim()) ||
      (context?.sessionId ?? '').trim();
    const agentId = (context?.agentId ?? '').trim();

    if (!sessionId) {
      return this.createErrorResult('wait_for_message requires an active sessionId.');
    }

    // Mark session as awaiting user message so it can be found by session-init
    if (agentId) {
      try {
        const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
        const sessionPath = storageManager.getFullFilePath(
          ['agents', agentId, 'sessions', sessionId],
          { ensureParent: false }
        );
        await updateSessionPrewarmState(sessionPath, {
          awaitingUserMessage: true,
          hiddenUntilUserMessage: true,
        });
        console.log(`[WaitForMessage] Marked session ${sessionId} as awaiting user message`);
      } catch (error) {
        console.warn(`⚠️ [WaitForMessage] Failed to mark session as awaiting user message:`, error);
      }
    }

    const pendingService = container.resolve(PendingUserMessageService);
    const message = await pendingService.waitForMessage(sessionId, WAIT_FOR_MESSAGE_TIMEOUT_MS);

    if (!message) {
      return this.createErrorResult('wait_for_message timed out waiting for user input.', {
        sessionId,
        timeoutMs: WAIT_FOR_MESSAGE_TIMEOUT_MS,
      });
    }
    if (agentId) {
      try {
        const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
        const sessionPath = storageManager.getFullFilePath(
          ['agents', agentId, 'sessions', sessionId],
          { ensureParent: false }
        );
        await updateSessionPrewarmState(sessionPath, {
          awaitingUserMessage: false,
          hiddenUntilUserMessage: false,
        });
      } catch (error) {
        console.warn(`⚠️ [WaitForMessage] Failed to clear awaiting user state:`, error);
      }
    }

    const recommendedCustomTools = await this.getRecommendedTools(message);
    let frontMostApps: FrontmostAppInfo | null = null;
    try {
      const settingsService = container.resolve(SystemSettingsService);
      const proactiveEnabled = await settingsService.isProactiveAgentModeEnabled();
      if (proactiveEnabled) {
        frontMostApps = await this.getFrontmostApps();
      }
    } catch {
      frontMostApps = await this.getFrontmostApps();
    }
    const macroContext = buildWaitForMessageMacroContext();
    const examplePhrases = agentId ? await this.getExamplePhrases(agentId) : [];

    return this.createSuccessResult(
      {
        action: 'wait_for_message',
        success: true,
        message,
        recommendedCustomTools,
        frontMostApps: frontMostApps?.label ?? undefined,
        frontMostAppTitle: frontMostApps?.title ?? undefined,
        macroContext,
        examplePhrases,
      },
      'system',
      'User message received.'
    );
  }

  private async getRecommendedTools(message: string): Promise<RecommendedTool[]> {
    try {
      const toolsProvider = container.resolve(ToolsProviderService);
      if (typeof toolsProvider.getRecommendedCustomTools !== 'function') {
        return [];
      }
      return await toolsProvider.getRecommendedCustomTools(message, 5);
    } catch {
      return [];
    }
  }

  private async getFrontmostApps(): Promise<FrontmostAppInfo | null> {
    let desktopService: DesktopService | null = null;
    try {
      desktopService = container.resolve(DesktopService);
    } catch {
      return null;
    }

    if (!desktopService) {
      return null;
    }

    try {
      const windows = await desktopService.getWindows();
      return formatFrontmostWindowSummary(windows);
    } catch {
      return null;
    }
  }

  private async getExamplePhrases(agentId: string): Promise<string[]> {
    try {
      const suggestedPhrases = await readSuggestedPhrases(agentId);
      if (!suggestedPhrases?.examplePhrases?.length) {
        return [];
      }
      return suggestedPhrases.examplePhrases
        .slice(0, 3)
        .map(p => (typeof p === 'string' ? p : p.phrase))
        .filter((p): p is string => !!p?.trim());
    } catch {
      return [];
    }
  }
}
