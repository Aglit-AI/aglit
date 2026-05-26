import { createToolPresentation, type CallToolResult } from '@aglit-ai/types';
import { container, inject } from 'tsyringe';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { ToolsProviderService } from '../../../tools-provider-service';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { formatFrontmostWindowSummary } from '../../../../core/window/window-recording-service';
import { getFrontmostAppsContext } from '../../../../agent/frontmost-window-context-service';
import { buildWaitForMessageMacroContext } from '../../../../agent/system-macro-service';
import { updateSessionPrewarmState } from '../../../../chat/chat-history-service';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { readSuggestedPhrases } from '../../../../agent/agent-suggested-phrases-storage';
import { SystemSettingsService } from '../../../../system-settings-service';
import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { ScreenVisionService } from '../../../../vision/screen-vision-service';
import { TaskSlackRelayService } from '../../../../task/task-slack-relay-service';
import {
  PausedToolService,
  type PendingApprovalEntry,
  type ManualActionChoice,
} from '../../../../agent/paused-tool-service';
import {
  emitEventToSession,
  pauseSessionById,
  setSessionPendingApproval,
} from '../../../../chat/chat-orchestrator-service';
import { PathManager } from '../../../../../utils/path-manager';
import { SessionTodoService } from '../../../../chat/session-todo-service';
import { SessionManager } from '../../../../core/session-manager';
import { extractUserInputTodoContents } from '../user-input-todo-utils';

const WAIT_FOR_MESSAGE_TIMEOUT_MS = 24 * 24 * 60 * 60 * 1000; // 24 days
const KEEPALIVE_INTERVAL_MS = 15000;

type RecommendedTool = {
  id: string;
  name: string;
  description: string;
  actions?: string[];
  readOnlyActions?: string[];
};
type FrontmostAppInfo = { label: string; title?: string | null };

const normalizeWaitText = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const shouldRejectAutonomousWaitActions = (
  summary: string,
  details: string,
  actions: unknown[]
): boolean => {
  const actionText = actions
    .map(action => {
      if (!action || typeof action !== 'object') {
        return '';
      }
      const candidate = action as Record<string, unknown>;
      return [
        candidate.label,
        candidate.title,
        candidate.value,
        candidate.id,
        candidate.description,
      ]
        .map(normalizeWaitText)
        .filter(Boolean)
        .join(' ');
    })
    .filter(Boolean)
    .join('\n');
  const text = [summary, details, actionText].map(normalizeWaitText).filter(Boolean).join('\n');

  return (
    /\bwait\s+\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes)\b/.test(text) ||
    /\b(waiting for|wait for)\b.*\b(deploy|deployment|redeploy|redeployment|verify|verification|install|build|finish|complete|ready|url)\b/.test(
      text
    ) ||
    /\b(deploy|verify|retry|refresh)\s+(?:deployment|vercel|url|status)\b/.test(text)
  );
};

const formatRecommendedCustomToolsSnippet = (tools: RecommendedTool[]): string => {
  if (!Array.isArray(tools) || tools.length === 0) {
    return '';
  }

  const lines = [
    '[RECOMMENDED_CUSTOM_TOOLS]',
    'Prioritize these custom tools before generic browser steps:',
    'If a recommended custom tool is unavailable, continue with p1_browser for the same website/app flow.',
  ];
  for (const tool of tools.slice(0, 5)) {
    const id = typeof tool.id === 'string' ? tool.id.trim() : '';
    if (!id) {
      continue;
    }
    const name =
      typeof tool.name === 'string' && tool.name.trim().length > 0 ? tool.name.trim() : id;
    const actions =
      Array.isArray(tool.actions) && tool.actions.length > 0
        ? tool.actions.filter(action => typeof action === 'string' && action.trim().length > 0)
        : [];
    const readOnlyActions =
      Array.isArray(tool.readOnlyActions) && tool.readOnlyActions.length > 0
        ? tool.readOnlyActions.filter(
            action => typeof action === 'string' && action.trim().length > 0
          )
        : [];
    const actionText = actions.length > 0 ? actions.join(', ') : 'unknown';
    const readOnlySuffix =
      readOnlyActions.length > 0 ? `; read-only: ${readOnlyActions.join(', ')}` : '';
    lines.push(`- ${id} (${name}) -> actions: ${actionText}${readOnlySuffix}`);
  }

  return lines.length > 2 ? lines.join('\n') : '';
};

export class WaitForMessageTool extends BaseTool {
  get id(): string {
    return 'wait_for_message';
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

  constructor(
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('SessionTodoService') private todoService: SessionTodoService,
    @inject('ChatHistoryService') private chatHistoryService: ChatHistoryService
  ) {
    super();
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

    const allowPendingTodos =
      args.interrupt_on_user_message === true || args.allow_pending_todos === true;

    // Allow waiting when the remaining work is explicitly blocked on user input
    // (for example, an active recording flow waiting for "stop recording").
    if (agentId && !allowPendingTodos) {
      try {
        const todoSummary = await this.todoService.getSummary(agentId, sessionId);
        if (!todoSummary.allResolved && todoSummary.unresolvedItems.length > 0) {
          const userInputTodos = extractUserInputTodoContents(todoSummary);
          if (userInputTodos.length > 0) {
            return this.executeWaitFlow(args, context, sessionId, agentId);
          }
          const unresolvedList = todoSummary.unresolvedItems
            .map(i => i.content)
            .slice(0, 3)
            .join(', ');
          const remaining = todoSummary.unresolvedItems.length - 3;
          return this.createErrorResult(
            'Cannot use wait_for_message while todos are pending unless a remaining todo explicitly depends on user input. ' +
              'Complete or cancel the remaining work first, or make the waiting/user-input step explicit in the todo list.\n\n' +
              `Unresolved todos (${todoSummary.unresolvedItems.length}): ${unresolvedList}` +
              (remaining > 0 ? ` and ${remaining} more` : '')
          );
        }
      } catch (error) {
        // If we can't check todos, log warning but continue
        console.warn('⚠️ [WaitForMessage] Failed to check todos:', error);
      }
    }

    return this.executeWaitFlow(args, context, sessionId, agentId);
  }

  private async postSlackRelayPrompt(
    sessionId: string,
    message: string,
    options?: { includeActions?: ManualActionChoice[] }
  ): Promise<void> {
    if (!sessionId || !message.trim()) {
      return;
    }

    const actionLines =
      options?.includeActions && options.includeActions.length > 0
        ? [
            '',
            'Options:',
            ...options.includeActions.map((action, index) => `${index + 1}. ${action.label}`),
          ]
        : [];
    const markdown = [message.trim(), ...actionLines].join('\\n');

    try {
      const slackRelayService = container.resolve(TaskSlackRelayService);
      const result = await slackRelayService.postSessionMessage(sessionId, markdown);
      if (!result.sent && result.reason && result.reason !== 'no_target') {
        console.warn(
          `[WaitForMessage] Failed to post Slack relay prompt for session ${sessionId}: ${result.reason}${result.error ? ` (${result.error})` : ''}`
        );
      }
    } catch (error) {
      console.warn(`[WaitForMessage] Slack relay prompt failed for session ${sessionId}:`, error);
    }
  }

  private executeWaitFlow(
    args: Record<string, unknown>,
    context: ToolExecutionContext | undefined,
    sessionId: string,
    agentId: string
  ): Promise<CallToolResult> {
    // Check if this is a paused request with actions
    const actions = Array.isArray(args.actions) ? args.actions : null;
    const hasPausedUI = actions && actions.length > 0;

    if (hasPausedUI) {
      // Use paused UI flow with action choices
      return this.executeWithPausedUI(args, context, sessionId, agentId, actions);
    }

    // Standard wait for message flow
    return this.executeSimpleWait(args, context, sessionId, agentId);
  }

  private async getPendingUserMessageFromConversation(
    sessionId: string,
    agentId: string
  ): Promise<string | null> {
    if (!agentId) {
      return null;
    }
    try {
      const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId);
      if (!conversation?.messages || conversation.messages.length === 0) {
        return null;
      }
      let lastUserTs: number | null = null;
      let lastUserMessage: string | null = null;
      let lastAssistantTs: number | null = null;
      for (const message of conversation.messages) {
        if ((message as { hidden?: boolean }).hidden === true) {
          continue;
        }
        const ts = new Date(message.timestamp).getTime();
        if (!Number.isFinite(ts)) {
          continue;
        }
        if (message.role === 'user') {
          lastUserTs = lastUserTs === null ? ts : Math.max(lastUserTs, ts);
          if (lastUserMessage === null || ts >= (lastUserTs ?? ts)) {
            lastUserMessage = typeof message.content === 'string' ? message.content.trim() : null;
          }
          continue;
        }
        if (message.role === 'assistant') {
          const messageType =
            (message as { messageType?: string }).messageType ??
            (message.metadata as { messageType?: string } | undefined)?.messageType;
          if (messageType === 'thought') {
            continue;
          }
          lastAssistantTs = lastAssistantTs === null ? ts : Math.max(lastAssistantTs, ts);
        }
      }
      const toolExecutions = Array.isArray(conversation.toolExecutions)
        ? conversation.toolExecutions
        : [];
      for (const execution of toolExecutions) {
        if ((execution as { hiddenFromConversation?: boolean }).hiddenFromConversation === true) {
          continue;
        }
        const toolName = typeof execution.toolName === 'string' ? execution.toolName : '';
        const args =
          execution.arguments && typeof execution.arguments === 'object'
            ? (execution.arguments as Record<string, unknown>)
            : {};
        let isAssistantResponse = false;
        if (toolName === 'p1_avatar') {
          const action = typeof args.action === 'string' ? args.action : '';
          isAssistantResponse = action === 'speak';
        } else if (toolName === 'p1_system') {
          const action = typeof args.action === 'string' ? args.action : '';
          isAssistantResponse = action === 'respond_to_user' || action === 'request_clarification';
        }
        if (!isAssistantResponse) {
          continue;
        }
        const ts =
          execution.timestamp instanceof Date
            ? execution.timestamp.getTime()
            : new Date(execution.timestamp as unknown as string | number).getTime();
        if (!Number.isFinite(ts)) {
          continue;
        }
        lastAssistantTs = lastAssistantTs === null ? ts : Math.max(lastAssistantTs, ts);
      }
      if (!lastUserMessage) {
        return null;
      }
      const isPending =
        lastUserTs !== null && (lastAssistantTs === null || lastUserTs > lastAssistantTs);
      return isPending ? lastUserMessage : null;
    } catch (error) {
      console.warn('⚠️ [WaitForMessage] Failed to check pending user messages:', error);
      return null;
    }
  }

  private async isSessionAwaitingUserMessage(sessionId: string, agentId: string): Promise<boolean> {
    try {
      const sessionPath = this.resolveSessionPath(sessionId, agentId);
      if (!sessionPath) {
        return false;
      }
      const configPath = path.join(sessionPath, 'session-config.json');
      const rawConfig = await fs.promises.readFile(configPath, 'utf-8');
      const parsed = JSON.parse(rawConfig) as {
        awaitingUserMessage?: boolean;
        hiddenUntilUserMessage?: boolean;
      };
      return parsed.awaitingUserMessage === true || parsed.hiddenUntilUserMessage === true;
    } catch {
      return false;
    }
  }

  private async executeSimpleWait(
    args: Record<string, unknown>,
    context: ToolExecutionContext | undefined,
    sessionId: string,
    agentId: string
  ): Promise<CallToolResult> {
    const pendingService = container.resolve(PendingUserMessageService);
    const queuedMessage = pendingService.consumePending(sessionId);
    const allowConversationFallback =
      !queuedMessage && (await this.isSessionAwaitingUserMessage(sessionId, agentId));
    const existingMessage =
      queuedMessage ||
      (allowConversationFallback
        ? await this.getPendingUserMessageFromConversation(sessionId, agentId)
        : null);
    if (existingMessage) {
      const waitResolvedAt = Date.now();
      pendingService.markDelivered(sessionId, waitResolvedAt, existingMessage.length);
      const queuedAt = pendingService.takeLastQueuedAt(sessionId);
      const deliveredMeta = pendingService.takeLastDeliveredMeta(sessionId);
      const displayMessage = deliveredMeta?.displayMessage?.trim() ?? '';
      const nextUserMessage = displayMessage || existingMessage;
      try {
        const sessionPath = this.resolveSessionPath(sessionId, agentId);
        if (sessionPath) {
          await updateSessionPrewarmState(sessionPath, {
            awaitingUserMessage: false,
            hiddenUntilUserMessage: false,
            prewarmGreeting: null,
            prewarmExamplePhrases: null,
          });
        }
      } catch (error) {
        console.warn(`⚠️ [WaitForMessage] Failed to clear awaiting user state:`, error);
      }

      emitEventToSession(sessionId, {
        type: 'follow_up_received',
        queuedAt: queuedAt ?? undefined,
        timestamp: new Date().toISOString(),
      });

      const recommendedCustomTools = await this.getRecommendedTools(nextUserMessage);
      let frontMostApps: FrontmostAppInfo | null = null;
      try {
        const settingsService = container.resolve(SystemSettingsService);
        const proactiveEnabled = await settingsService.isProactiveAgentModeEnabled();
        if (proactiveEnabled) {
          frontMostApps = await this.getFrontmostApps(sessionId);
        }
      } catch {
        frontMostApps = await this.getFrontmostApps(sessionId);
      }
      const macroContext = buildWaitForMessageMacroContext();
      const examplePhrases = agentId ? await this.getExamplePhrases(agentId) : [];

      const recommendedToolsText = formatRecommendedCustomToolsSnippet(recommendedCustomTools);
      const responseMessage = [
        'User message received.',
        '',
        '[USER MESSAGE]',
        nextUserMessage,
        recommendedToolsText ? '' : null,
        recommendedToolsText || null,
      ]
        .filter((line): line is string => typeof line === 'string' && line.length > 0)
        .join('\n');

      const result = this.createSuccessResult(
        {
          action: 'wait_for_message',
          success: true,
          message: nextUserMessage,
          nextUserMessage,
          recommendedCustomTools,
          frontMostApps: frontMostApps?.label ?? undefined,
          frontMostAppTitle: frontMostApps?.title ?? undefined,
          macroContext,
          examplePhrases,
        },
        'system',
        responseMessage
      );
      if (result._meta) {
        result._meta.x_aglit_user_msg = nextUserMessage;
      }
      return result;
    }
    const greetingText =
      (typeof args.greetingText === 'string' && args.greetingText.trim()) ||
      (typeof (args as { introPhrase?: unknown }).introPhrase === 'string' &&
        (args as { introPhrase?: string }).introPhrase?.trim()) ||
      '';
    const greetingValue = greetingText.length > 0 ? greetingText : null;
    const prewarmExamplePhrasesInput = Array.isArray(
      (args as { examplePhrases?: unknown }).examplePhrases
    )
      ? ((args as { examplePhrases?: unknown }).examplePhrases as unknown[])
      : [];
    const prewarmExamplePhrases = prewarmExamplePhrasesInput
      .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
      .filter((phrase): phrase is string => phrase.length > 0)
      .slice(0, 8);

    // Mark session as awaiting user message so it can be found by session-init
    try {
      const sessionPath = this.resolveSessionPath(sessionId, agentId);
      if (sessionPath) {
        await updateSessionPrewarmState(sessionPath, {
          awaitingUserMessage: true,
          hiddenUntilUserMessage: true,
          prewarmGreeting: greetingValue,
          prewarmExamplePhrases: prewarmExamplePhrases.length > 0 ? prewarmExamplePhrases : null,
        });
        console.log(`[WaitForMessage] Marked session ${sessionId} as awaiting user message`);
      }
    } catch (error) {
      console.warn(`⚠️ [WaitForMessage] Failed to mark session as awaiting user message:`, error);
    }

    if (greetingValue) {
      await this.postSlackRelayPrompt(sessionId, greetingValue);
    }

    pauseSessionById(sessionId, { reason: 'awaiting_user_message' });

    const keepAliveTimer = setInterval(() => {
      emitEventToSession(sessionId, {
        type: 'session_keepalive',
        timestamp: new Date().toISOString(),
      });
    }, KEEPALIVE_INTERVAL_MS);

    let message: string | null = null;
    try {
      message = await pendingService.waitForMessage(sessionId, WAIT_FOR_MESSAGE_TIMEOUT_MS);
    } finally {
      clearInterval(keepAliveTimer);
    }

    if (!message) {
      return this.createErrorResult('wait_for_message timed out waiting for user input.', {
        sessionId,
        timeoutMs: WAIT_FOR_MESSAGE_TIMEOUT_MS,
      });
    }

    const waitResolvedAt = Date.now();
    const queuedAt = pendingService.takeLastQueuedAt(sessionId);
    pendingService.markDelivered(sessionId, waitResolvedAt, message.length);
    const deliveredMeta = pendingService.takeLastDeliveredMeta(sessionId);
    const displayMessage = deliveredMeta?.displayMessage?.trim() ?? '';
    const nextUserMessage = displayMessage || message;
    try {
      const sessionPath = this.resolveSessionPath(sessionId, agentId);
      if (sessionPath) {
        await updateSessionPrewarmState(sessionPath, {
          awaitingUserMessage: false,
          hiddenUntilUserMessage: false,
          prewarmGreeting: null,
          prewarmExamplePhrases: null,
        });
      }
    } catch (error) {
      console.warn(`⚠️ [WaitForMessage] Failed to clear awaiting user state:`, error);
    }

    const recommendedCustomTools = await this.getRecommendedTools(nextUserMessage);
    let frontMostApps: FrontmostAppInfo | null = null;
    try {
      const settingsService = container.resolve(SystemSettingsService);
      const proactiveEnabled = await settingsService.isProactiveAgentModeEnabled();
      if (proactiveEnabled) {
        frontMostApps = await this.getFrontmostApps(sessionId);
      }
    } catch {
      frontMostApps = await this.getFrontmostApps(sessionId);
    }
    const macroContext = buildWaitForMessageMacroContext();
    const examplePhrases = agentId ? await this.getExamplePhrases(agentId) : [];

    emitEventToSession(sessionId, {
      type: 'follow_up_received',
      queuedAt: queuedAt ?? undefined,
      timestamp: new Date().toISOString(),
    });

    const recommendedToolsText = formatRecommendedCustomToolsSnippet(recommendedCustomTools);
    const responseMessage = [
      'User message received.',
      '',
      '[USER MESSAGE]',
      nextUserMessage,
      recommendedToolsText ? '' : null,
      recommendedToolsText || null,
    ]
      .filter((line): line is string => typeof line === 'string' && line.length > 0)
      .join('\n');

    const result = this.createSuccessResult(
      {
        action: 'wait_for_message',
        success: true,
        message: nextUserMessage,
        nextUserMessage,
        recommendedCustomTools,
        frontMostApps: frontMostApps?.label ?? undefined,
        frontMostAppTitle: frontMostApps?.title ?? undefined,
        macroContext,
        examplePhrases,
      },
      'system',
      responseMessage
    );
    if (result._meta) {
      result._meta.x_aglit_user_msg = message;
    }
    return result;
  }

  private async executeWithPausedUI(
    args: Record<string, unknown>,
    context: ToolExecutionContext | undefined,
    sessionId: string,
    agentId: string,
    actions: any[]
  ): Promise<CallToolResult> {
    const summary =
      typeof args.summary === 'string' && args.summary.trim().length > 0
        ? args.summary.trim()
        : 'Waiting for your input';
    const details =
      typeof args.details === 'string' && args.details.trim().length > 0 ? args.details.trim() : '';
    const detectCutoff = args.detect_cutoff === true;

    // Normalize action choices
    const manualActions = this.normalizeManualActions(actions);

    if (shouldRejectAutonomousWaitActions(summary, details, actions)) {
      return this.createErrorResult(
        'wait_for_message action choices are for real user decisions, not autonomous polling, waiting, retries, deployment checks, login/OAuth setup, or tool-result verification. Use p1_system wait, p1_system view_tool_result, or the relevant browser/terminal/tool status check and continue without user input.'
      );
    }

    // Detect cutoff if requested
    const cutoffSignal = detectCutoff
      ? await this.detectRecentSpeechCutoff()
      : { suspected: false, entries: [] };

    // Create pending approval entry
    const nowIso = new Date().toISOString();
    const manualEntry: PendingApprovalEntry = {
      id:
        typeof context?.id === 'string' && context.id.trim().length > 0
          ? context.id.trim()
          : randomUUID(),
      agentId: agentId || 'root-agent',
      toolName: 'p1_system',
      presentation: createToolPresentation({
        toolName: 'p1_system',
        resolvedToolId: 'p1_system',
        displayName: 'Wait for message',
        actionLabel: 'Wait for message',
      }),
      arguments: {
        ...args,
        action: 'wait_for_message',
        summary,
        ...(details ? { details } : {}),
        x_aglit_ai_tool_reason: summary,
      },
      sessionId,
      sessionPath: path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId || 'root-agent',
        'sessions',
        sessionId
      ),
      requestedAt: nowIso,
      status: 'pending',
      message: details || summary,
      pausedType: 'manual',
      manualActions,
      windowId: context?.windowId,
      windowName: context?.toolId,
    };

    // Register with approval service
    setSessionPendingApproval(sessionId, true);
    const toolApprovalService = container.resolve(PausedToolService);
    toolApprovalService.registerUserInputRequest(manualEntry);

    const promptMessage = details
      ? `## Need your input\\n${summary}\\n\\n${details}`
      : `## Need your input\\n${summary}`;
    await this.postSlackRelayPrompt(sessionId, promptMessage, { includeActions: manualActions });

    // Wait for approval resolution
    const approvalResult = await toolApprovalService.waitForApprovalResolution(manualEntry.id, {
      pollIntervalMs: 500,
    });

    // Handle resolution
    if (approvalResult.status === 'aborted') {
      return this.createErrorResult('User input request aborted');
    }

    if (approvalResult.status === 'rejected') {
      return this.createErrorResult(
        approvalResult.entry?.message || 'User input request was rejected'
      );
    }

    // Get chosen action
    const chosenId =
      approvalResult.entry?.chosenActionId || approvalResult.entry?.manualActions?.[0]?.id || null;
    const chosenLabel =
      approvalResult.entry?.manualActions?.find(a => a.id === chosenId)?.label ||
      approvalResult.entry?.manualActions?.[0]?.label ||
      null;

    // Get contextual info (like simple wait)
    const recommendedCustomTools = await this.getRecommendedTools(chosenLabel || '');
    let frontMostApps: FrontmostAppInfo | null = null;
    try {
      const settingsService = container.resolve(SystemSettingsService);
      const proactiveEnabled = await settingsService.isProactiveAgentModeEnabled();
      if (proactiveEnabled) {
        frontMostApps = await this.getFrontmostApps(sessionId);
      }
    } catch {
      frontMostApps = await this.getFrontmostApps(sessionId);
    }
    const macroContext = buildWaitForMessageMacroContext();
    const examplePhrases = agentId ? await this.getExamplePhrases(agentId) : [];

    const recommendedToolsText = formatRecommendedCustomToolsSnippet(recommendedCustomTools);
    const responseMessage = [
      chosenLabel ? `User selected: ${chosenLabel}` : 'User input received.',
      recommendedToolsText ? '' : null,
      recommendedToolsText || null,
    ]
      .filter((line): line is string => typeof line === 'string' && line.length > 0)
      .join('\n');

    const result = this.createSuccessResult(
      {
        action: 'wait_for_message',
        success: true,
        message: chosenLabel || 'User input received',
        selectedActionId: chosenId,
        selectedActionLabel: chosenLabel,
        cutoffSuspected: cutoffSignal.suspected,
        cutoffSnippets: cutoffSignal.entries,
        recommendedCustomTools,
        frontMostApps: frontMostApps?.label ?? undefined,
        frontMostAppTitle: frontMostApps?.title ?? undefined,
        macroContext,
        examplePhrases,
      },
      'system',
      responseMessage
    );
    if (result._meta && chosenLabel) {
      result._meta.x_aglit_user_msg = chosenLabel;
    }
    return result;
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

  private async getFrontmostApps(sessionId: string): Promise<FrontmostAppInfo | null> {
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
      try {
        const screenVisionService = container.resolve(ScreenVisionService);
        const summary = await getFrontmostAppsContext({
          desktopService,
          screenVisionService,
          maxApps: 10,
          sessionId,
          allowCapture: true,
          captureOnce: true,
        });
        if (summary) {
          return summary;
        }
      } catch {
        // Vision context is optional; fall back to window summaries.
      }
      const windows = await desktopService.getWindows();
      return formatFrontmostWindowSummary(windows, { maxApps: 10 });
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

  private resolveSessionPath(sessionId: string, agentId: string): string | null {
    const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
    if (agentId) {
      return storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId], {
        ensureParent: false,
      });
    }

    const agentsRoot = path.join(PathManager.getUserDataPath(), 'agents');
    try {
      const agentDirs = fs.readdirSync(agentsRoot, { withFileTypes: true });
      for (const entry of agentDirs) {
        if (!entry.isDirectory()) {
          continue;
        }
        const candidate = path.join(agentsRoot, entry.name, 'sessions', sessionId);
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [WaitForMessage] Failed to resolve session path for ${sessionId}:`, error);
    }
    return null;
  }

  private normalizeManualActions(actionsInput: any): ManualActionChoice[] {
    const DEFAULT_ACTIONS: ManualActionChoice[] = [
      { id: 'done', label: 'Done' },
      { id: 'find_alternative', label: 'Find alternative' },
    ];

    if (!Array.isArray(actionsInput)) {
      return DEFAULT_ACTIONS;
    }

    const normalized: ManualActionChoice[] = [];
    for (const raw of actionsInput.slice(0, 2)) {
      if (!raw || typeof raw !== 'object') continue;
      const labelRaw =
        typeof (raw as any).label === 'string' ? (raw as any).label.trim() : undefined;
      if (!labelRaw) continue;
      const wordLimit = labelRaw.split(/\s+/).slice(0, 3).join(' ');
      const id =
        typeof (raw as any).id === 'string' && (raw as any).id.trim()
          ? (raw as any).id.trim()
          : randomUUID();
      normalized.push({
        id,
        label: wordLimit,
        payload:
          (raw as any).payload && typeof (raw as any).payload === 'object'
            ? ((raw as any).payload as Record<string, any>)
            : undefined,
      });
    }

    return normalized.length > 0 ? normalized : DEFAULT_ACTIONS;
  }

  private async detectRecentSpeechCutoff(): Promise<{ suspected: boolean; entries: string[] }> {
    const endMs = Date.now();
    const startMs = endMs - 20_000;
    const entries = this.readVoiceLogEntries(startMs, endMs);
    const cutoffEntries = entries.filter(e =>
      /Empty transcription|no_speech_prob|audio energy too low|skipping transcription/i.test(e.text)
    );
    return {
      suspected: cutoffEntries.length > 0,
      entries: cutoffEntries.slice(-5).map(e => `${e.timestamp} ${e.text}`),
    };
  }

  private readVoiceLogEntries(
    startMs: number,
    endMs: number
  ): Array<{ timestamp: string; text: string }> {
    const logPath = this.getVoiceLogPath();
    if (!logPath) return [];
    let data: string;
    try {
      data = fs.readFileSync(logPath, 'utf-8');
    } catch (err) {
      console.warn('⚠️ [WaitForMessage] Failed to read voice-ws log:', err);
      return [];
    }
    const lines = data.split('\n');
    const entries: Array<{ timestamp: string; text: string }> = [];
    for (const line of lines) {
      const tsMatch = line.match(/^\[([^\]]+)\]/);
      if (!tsMatch) continue;
      const ts = Date.parse(tsMatch[1]);
      if (Number.isNaN(ts)) continue;
      if (ts < startMs || ts > endMs) continue;
      entries.push({ timestamp: new Date(ts).toISOString(), text: this.extractVoiceText(line) });
    }
    return entries;
  }

  private getVoiceLogPath(): string | null {
    const logPath = path.join(PathManager.getUserDataPath(), 'logs', 'voice-ws.log');
    if (fs.existsSync(logPath)) {
      return logPath;
    }
    return null;
  }

  private extractVoiceText(line: string): string {
    const textMatch = line.match(/\"text\":\"(.*?)\"/);
    if (textMatch && textMatch[1]) {
      return textMatch[1];
    }
    const resultMatch = line.match(/Direct buffer result: (.+)$/);
    if (resultMatch && resultMatch[1]) {
      return resultMatch[1];
    }
    return line.replace(/^\[[^\]]+\]\s*/, '').trim();
  }
}
