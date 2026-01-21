import type { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { ToolsProviderService } from '../../../tools-provider-service';
import { DesktopService } from '../../../../core/desktop-automation-service';

const WAIT_FOR_MESSAGE_TIMEOUT_MS = 24 * 24 * 60 * 60 * 1000; // 24 days

type RecommendedTool = { id: string; name: string; description: string };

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

    if (!sessionId) {
      return this.createErrorResult('wait_for_message requires an active sessionId.');
    }

    const pendingService = container.resolve(PendingUserMessageService);
    const message = await pendingService.waitForMessage(sessionId, WAIT_FOR_MESSAGE_TIMEOUT_MS);

    if (!message) {
      return this.createErrorResult('wait_for_message timed out waiting for user input.', {
        sessionId,
        timeoutMs: WAIT_FOR_MESSAGE_TIMEOUT_MS,
      });
    }

    const recommendedCustomTools = await this.getRecommendedTools(message);
    const frontMostApps = await this.getFrontmostApps();

    return this.createSuccessResult(
      {
        action: 'wait_for_message',
        success: true,
        message,
        recommendedCustomTools,
        frontMostApps: frontMostApps?.label ?? null,
        frontMostAppTitle: frontMostApps?.title ?? null,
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

  private async getFrontmostApps(): Promise<{ label: string; title?: string } | null> {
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
      if (!windows || windows.length === 0) {
        return null;
      }

      const ordered = [...windows].sort((a, b) => {
        const aOrder = a.zOrderIndex ?? 999;
        const bOrder = b.zOrderIndex ?? 999;
        return aOrder - bOrder;
      });

      const entries: Array<{ name: string; title?: string }> = [];
      const seen = new Set<string>();

      for (const win of ordered) {
        const appName = win.ownerName || win.appId;
        if (!appName) continue;
        const key = appName.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({ name: appName, title: win.title || undefined });
        if (entries.length >= 3) break;
      }

      if (entries.length === 0) {
        return null;
      }

      const labelLines = entries.map((entry, index) => `${index + 1}. ${entry.name}`);
      return {
        label: labelLines.join('\n'),
        title: entries[0]?.title,
      };
    } catch {
      return null;
    }
  }
}
