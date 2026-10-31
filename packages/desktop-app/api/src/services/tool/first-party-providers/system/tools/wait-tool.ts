import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import type { CallToolResult } from '@aglit-ai/types';

import { container } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import { fenceToolUseWrite, inspectApprovalRecordStatus } from '@aglit-ai/runtime-api/node/approvals/native-mcp-approval-projection';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { isInternalQueuedMessageSource } from '../../../../chat/hidden-user-message-projection';
import { isPendingNativeApprovalRecord } from '../../../deferred-tool-result-contract';
import { PathManager } from '../../../../../utils/path-manager';
import { LocalTaskTrigger } from '../../../../triggers/local-task-trigger';
import { EmployeeRunTrigger } from '../../../../triggers/employee-run-trigger';
import { waitForTrigger } from '../../../../triggers/wait-for-trigger';

const MAX_WAIT_SECONDS = 5 * 60; // 5 minutes max per invocation
const DEFAULT_WAIT_SECONDS = 30;
const DEFAULT_POLL_INTERVAL_MS = 250;
const MIN_POLL_INTERVAL_MS = 25;
const MAX_POLL_INTERVAL_MS = 5000;
const ORPHANED_EXECUTION_MIN_AGE_MS = 90_000;
const DEFAULT_WAIT_TOOL_PREVIEW_CHARS = 600;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function clampNumber(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function formatUserInterruptNotice(message: string, internalMessage: boolean): string {
  if (internalMessage) {
    return (
      '[INTERNAL UPDATES] This is an agent coordination or runtime recovery result, not a new user instruction. Preserve authenticated sender attribution and current task ownership.\n\n' +
      message
    );
  }
  return [
    '[SYSTEM HINT] Use p1_system with action="speak" to acknowledge the user\'s follow-up before any other tool or extended reasoning. Keep the acknowledgment to one short sentence. After the speak action completes, continue the work so subsequent reasoning starts in a new thought card.',
    '',
    '[INSTRUCTIONS] User follow-up received while waiting. Acknowledge it with the speak action, then follow the latest direction.',
    '',
    '[USER MESSAGE] ' + message,
  ].join('\n');
}

function summarizeToolResponse(response: unknown, maxChars: number = 2000): string {
  if (!response) return '';
  if (typeof response === 'string') return response.slice(0, maxChars);

  if (typeof response === 'object') {
    const content = (response as any).content;
    if (Array.isArray(content)) {
      const text = content
        .map((item: any) => (item && typeof item === 'object' ? item.text : ''))
        .filter((t: any) => typeof t === 'string' && t.trim().length > 0)
        .join('\n');
      if (text.trim()) {
        return text.slice(0, maxChars);
      }
    }
  }

  try {
    return JSON.stringify(response, null, 2).slice(0, maxChars);
  } catch {
    return String(response).slice(0, maxChars);
  }
}

function shouldIncludeWaitToolPreview(): boolean {
  return process.env.AGLIT_WAIT_TOOL_INCLUDE_RESPONSE_PREVIEW === '1';
}

const normalizeIdentifier = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
};

const buildCustomWebFallbackHint = (params: {
  toolName: string | null;
  tabId: string | null;
  windowId: string | null;
}): string | null => {
  if (!params.toolName || !/^custom_web_/i.test(params.toolName)) {
    return null;
  }
  if (params.tabId) {
    return `Fallback hint: use p1_codex_browser on tabId="${params.tabId}" to finish the flow from the current page (upload/submit/download) instead of re-running the same custom_web tool blindly.`;
  }
  if (params.windowId) {
    return `Fallback hint: use p1_codex_browser on windowId="${params.windowId}" to finish the flow from the current page (upload/submit/download) instead of re-running the same custom_web tool blindly.`;
  }
  return 'Fallback hint: use p1_codex_browser to inspect the existing provider tab and finish the flow manually (upload/submit/download) instead of re-running the same custom_web tool blindly.';
};

const resolveToolRecordAgeMs = (
  parsed: Record<string, unknown>,
  toolUseFilePath: string | null
): number | null => {
  const timestamp = typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : NaN;
  if (Number.isFinite(timestamp)) {
    return Math.max(0, Date.now() - timestamp);
  }
  if (!toolUseFilePath) {
    return null;
  }
  try {
    const stat = fs.statSync(toolUseFilePath);
    return Math.max(0, Date.now() - stat.mtimeMs);
  } catch {
    return null;
  }
};

const markToolExecutionOrphaned = async (
  parsed: Record<string, unknown>,
  toolUseFilePath: string,
  message: string,
  isStillActive: () => boolean | null
): Promise<boolean> => fenceToolUseWrite(toolUseFilePath, async () => {
  const current = JSON.parse(await fs.promises.readFile(toolUseFilePath, 'utf-8'));
  if (!current || typeof current !== 'object' || Array.isArray(current) ||
      JSON.stringify(current) !== JSON.stringify(parsed) ||
      current.metadata?.isExecuting !== true ||
      inspectApprovalRecordStatus(current) !== 'running' ||
      isPendingNativeApprovalRecord(current) ||
      [current.metadata?.status, current.response?.status].some(status =>
        ['pending', 'pending_approval', 'approved', 'rejected', 'expired', 'cancelled',
         'completed', 'failed', 'error'].includes(String(status).toLowerCase())) ||
      current.metadata?.approvalStatus != null || isStillActive() !== false) return false;
  const metadata =
    current.metadata && typeof current.metadata === 'object'
      ? ({ ...(current.metadata as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  metadata.isExecuting = false;
  metadata.status = 'failed';
  metadata.orphanedExecution = true;
  metadata.completedAt = new Date().toISOString();
  const nextRecord = {
    ...current,
    isError: true,
    response: {
      isError: true,
      content: [{ type: 'text', text: message }],
    },
    metadata,
  };
  await replaceJsonFileDurably(toolUseFilePath, JSON.stringify(nextRecord, null, 2));
  return true;
});

async function findToolUseFilePath(params: {
  sessionPaths: string[];
  toolExecutionId: string;
}): Promise<string | null> {
  const suffix = `_${params.toolExecutionId}.json`;
  for (const sessionPath of [...new Set(params.sessionPaths)]) {
    const toolUseDir = path.join(sessionPath, 'tool-use');
    try {
      const entries = await fs.promises.readdir(toolUseDir);
      // Prefer the latest match if multiple exist.
      const matches = entries.filter(name => name.endsWith(suffix)).sort();
      if (matches.length > 0) {
        return path.join(toolUseDir, matches[matches.length - 1]!);
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

export class WaitTool extends BaseTool {
  get id(): string {
    return 'p1_system_wait';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const response = await this.executeWait(args, context);
    const meta = response._meta ?? {};
    const output = (meta.result && typeof meta.result === 'object' ? meta.result : {}) as Record<
      string,
      unknown
    >;
    const receivedMessage =
      output.interruptedByUserMessage === true || output.interruptedByAgentMessage === true;
    const stillExecuting = output.isExecuting === true;
    const failed = response.isError === true || output.isError === true;
    const elapsed =
      typeof output.actualSeconds === 'number'
        ? output.actualSeconds
        : typeof output.waitedSeconds === 'number'
          ? output.waitedSeconds
          : null;
    // Presentation text is intentionally separate from provider instructions and mailbox contents.
    const statusLabel = failed
      ? 'Wait interrupted'
      : receivedMessage
        ? 'New message received'
        : output.mode === 'task' && output.timedOut === true
          ? 'Task wait timed out'
          : output.mode === 'task' && output.triggered === true
            ? 'Task finished'
            : stillExecuting
              ? 'Waiting for the current action'
              : output.mode === 'mailbox'
                ? 'No new messages'
                : 'Wait finished';
    const statusDetail = failed
      ? 'The wait could not complete.'
      : receivedMessage
        ? 'The wait ended early so the assistant can respond.'
        : stillExecuting
          ? 'The action is still running. Its result will appear when ready.'
          : output.mode === 'tool_execution'
            ? 'The action has finished and its result is ready.'
            : output.mode === 'task'
              ? output.timedOut === true
                ? 'The task is still running. The assistant can continue.'
                : 'The task reached a final state. The assistant can continue.'
              : elapsed !== null
                ? `Paused for ${elapsed.toFixed(1)} seconds. The assistant can continue.`
                : 'The assistant can continue.';
    return {
      ...response,
      // Compact chat history stores text; keep the same safe summary as its first paragraph.
      content: (Array.isArray(response.content) ? response.content : []).map((item, index) =>
        index === 0 && item && typeof item === 'object' && item.type === 'text'
          ? { ...item, text: `${statusLabel}\n${statusDetail}\n\n${item.text}` }
          : item
      ),
      _meta: { ...meta, result: { ...output, statusLabel, statusDetail } },
    };
  }

  private async executeWait(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const requestedSeconds = Number(args.seconds ?? args.timeout_seconds ?? args.timeoutSeconds);
    const hasExplicitSeconds = Number.isFinite(requestedSeconds);
    let seconds = requestedSeconds;

    if (hasExplicitSeconds && requestedSeconds > MAX_WAIT_SECONDS) {
      return this.createErrorResult(
        `System wait can only pause for up to ${MAX_WAIT_SECONDS} seconds per call. Requested ${requestedSeconds} seconds. Run the wait tool again if you need more time.`,
        {
          windowId: 'system',
          requestedSeconds,
          maxWaitSeconds: MAX_WAIT_SECONDS,
        }
      );
    }

    if (isNaN(seconds) || seconds < 1) {
      seconds = DEFAULT_WAIT_SECONDS;
    }

    // A user follow-up always outranks passive waiting. Do not require the caller to opt in:
    // older prompts and providers may omit interrupt_on_user_message, but the runtime must still
    // return control immediately instead of idling through a newly queued turn.
    const interruptOnUserMessage = Boolean((context?.sessionId ?? '').trim());
    const toolExecutionId =
      typeof args.tool_execution_id === 'string' ? args.tool_execution_id.trim() : '';
    const pollIntervalCandidate = Number(args.poll_interval_ms);
    const pollIntervalMs = clampNumber(
      Number.isFinite(pollIntervalCandidate) ? pollIntervalCandidate : DEFAULT_POLL_INTERVAL_MS,
      MIN_POLL_INTERVAL_MS,
      MAX_POLL_INTERVAL_MS
    );

    const reason =
      typeof args.x_aglit_ai_tool_reason === 'string'
        ? args.x_aglit_ai_tool_reason.trim()
        : undefined;

    const startTime = Date.now();

    const sessionId = (context?.sessionId ?? '').trim();
    const agentId = (context?.agentId ?? '').trim();

    // Mode 1: Wait for a child task (local or authenticated employee run).
    const taskId = typeof args.task_id === 'string' ? args.task_id.trim() : '';
    if (taskId) {
      const timeoutSeconds = Number(args.timeout_seconds);
      if (
        !Number.isFinite(timeoutSeconds) ||
        timeoutSeconds < 1 ||
        timeoutSeconds > MAX_WAIT_SECONDS
      ) {
        return this.createErrorResult(
          `task_id requires timeout_seconds from 1 to ${MAX_WAIT_SECONDS}.`,
          { windowId: 'system', taskId }
        );
      }
      if (toolExecutionId) {
        return this.createErrorResult('Pass task_id or tool_execution_id, not both.', {
          windowId: 'system',
          taskId,
          toolExecutionId,
        });
      }
      if (!sessionId || !agentId) {
        return this.createErrorResult('Task wait requires an active agent session.', {
          windowId: 'system',
          taskId,
        });
      }
      const employeeId = typeof args.employee_id === 'string' ? args.employee_id.trim() : '';
      const runId = typeof args.run_id === 'string' ? args.run_id.trim() : '';
      if (employeeId && !runId) {
        return this.createErrorResult('run_id is required with employee_id.', {
          windowId: 'system',
          taskId,
          employeeId,
        });
      }
      if (runId && !employeeId) {
        return this.createErrorResult('employee_id is required with run_id.', {
          windowId: 'system',
          taskId,
          runId,
        });
      }
      try {
        const trigger = employeeId
          ? new EmployeeRunTrigger(employeeId, taskId, runId, context!)
          : await LocalTaskTrigger.create(sessionId, taskId);
        const result = await waitForTrigger(trigger, {
          sessionId,
          timeoutSeconds,
          signal: context?.abortSignal,
        });
        if (result.kind === 'aborted') {
          return this.createErrorResult('Wait interrupted (session cancelled).', {
            windowId: 'system',
            taskId,
          });
        }
        if (result.kind === 'message') {
          const internalMessage = isInternalQueuedMessageSource(result.source);
          const notice = formatUserInterruptNotice(result.message, internalMessage);
          return {
            content: [{ type: 'text', text: notice }],
            isError: false,
            _meta: {
              windowId: 'system',
              toolName: this.name,
              ...(internalMessage
                ? { x_aglit_agent_messages: [result.message] }
                : { x_aglit_user_msg: result.message }),
              x_aglit_ai_hint: notice,
              result: {
                action: 'wait',
                mode: 'task',
                taskId,
                interruptedByUserMessage: !internalMessage,
                interruptedByAgentMessage: internalMessage,
              },
            },
          };
        }
        const timedOut = result.kind === 'timeout';
        return this.createSuccessResult(
          {
            mode: 'task',
            taskId,
            ...(employeeId ? { employeeId, runId } : {}),
            triggered: !timedOut,
            ...(timedOut ? { timedOut: true } : {}),
            status: result.state.status,
            actualSeconds: result.elapsedSeconds,
          },
          'system',
          timedOut
            ? `Task ${taskId} did not finish within ${timeoutSeconds}s; last status: ${result.state.status}.`
            : `Task ${taskId} finished with status ${result.state.status}.`
        );
      } catch (error) {
        return this.createErrorResult(error instanceof Error ? error.message : String(error), {
          windowId: 'system',
          taskId,
        });
      }
    }

    // Mode 2: Wait for a specific tool execution to finish (success or error).
    if (toolExecutionId) {
      if (!sessionId || !agentId) {
        return this.createErrorResult(
          'wait with tool_execution_id requires an active sessionId and agentId in tool context.',
          { windowId: 'system', toolExecutionId }
        );
      }

      const userDataPath = PathManager.getUserDataPath();
      const sessionPaths = [
        path.join(userDataPath, 'sessions', sessionId),
        path.join(userDataPath, 'agents', agentId, 'sessions', sessionId),
      ];
      const pendingService = interruptOnUserMessage
        ? container.resolve(PendingUserMessageService)
        : null;
      const deadline = Date.now() + seconds * 1000;

      let toolUseFilePath: string | null = null;
      let lastKnownIsExecuting: boolean | null = null;
      let lastKnownIsError: boolean | null = null;
      let lastKnownToolName: string | null = null;
      let lastKnownTabId: string | null = null;
      let lastKnownWindowId: string | null = null;

      while (Date.now() < deadline) {
        if (!toolUseFilePath) {
          try {
            toolUseFilePath = await findToolUseFilePath({ sessionPaths, toolExecutionId });
          } catch (error: any) {
            return this.createErrorResult(
              `Failed to locate tool-use file for tool_execution_id ${toolExecutionId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
              { windowId: 'system', toolExecutionId }
            );
          }
        }

        if (toolUseFilePath) {
          try {
            const raw = await fs.promises.readFile(toolUseFilePath, 'utf-8');
            const parsed = JSON.parse(raw) as any;
            const metadata =
              parsed?.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {};
            const isExecuting = metadata?.isExecuting === true;
            const isError = parsed?.isError === true || parsed?.response?.isError === true;
            const requestArgs =
              parsed?.request?.arguments && typeof parsed.request.arguments === 'object'
                ? (parsed.request.arguments as Record<string, unknown>)
                : {};
            const resolvedToolName =
              typeof parsed?.request?.toolName === 'string'
                ? parsed.request.toolName
                : typeof metadata?.resolvedToolId === 'string'
                  ? metadata.resolvedToolId
                  : null;

            lastKnownIsExecuting = isExecuting;
            lastKnownIsError = isError;
            lastKnownToolName = resolvedToolName;
            lastKnownTabId = normalizeIdentifier(requestArgs.tabId) || lastKnownTabId;
            lastKnownWindowId = normalizeIdentifier(requestArgs.windowId) || lastKnownWindowId;

            if (isPendingNativeApprovalRecord(parsed as Record<string, unknown>)) {
              lastKnownIsExecuting = true;
              lastKnownIsError = false;
            } else if (isExecuting) {
              const agentService =
                (container.isRegistered('AgentManagementService')
                  ? (container.resolve('AgentManagementService') as {
                      isToolExecutionActiveForSession?: (
                        sessionId: string,
                        toolExecutionId: string
                      ) => boolean;
                    })
                  : null) ?? null;
              const isStillActive =
                typeof agentService?.isToolExecutionActiveForSession === 'function'
                  ? agentService.isToolExecutionActiveForSession(sessionId, toolExecutionId)
                  : null;
              const ageMs = resolveToolRecordAgeMs(
                parsed as Record<string, unknown>,
                toolUseFilePath
              );
              if (
                isStillActive === false &&
                ageMs !== null &&
                ageMs >= ORPHANED_EXECUTION_MIN_AGE_MS
              ) {
                // Avoid racing a just-finished tool execution that has not yet
                // updated the first read of the tool-use file.
                await sleep(Math.min(DEFAULT_POLL_INTERVAL_MS, 100));
                try {
                  const refreshedRaw = await fs.promises.readFile(toolUseFilePath, 'utf-8');
                  const refreshedParsed = JSON.parse(refreshedRaw) as any;
                  const refreshedMetadata =
                    refreshedParsed?.metadata && typeof refreshedParsed.metadata === 'object'
                      ? refreshedParsed.metadata
                      : {};
                  if (refreshedMetadata?.isExecuting === false) {
                    continue;
                  }
                } catch {
                  // Fall through to orphan handling if the refresh read fails.
                }
                const fallbackHint =
                  buildCustomWebFallbackHint({
                    toolName: resolvedToolName,
                    tabId: lastKnownTabId,
                    windowId: lastKnownWindowId,
                  }) ?? '';
                const orphanedMessage = [
                  `Tool execution appears orphaned after ${(ageMs / 1000).toFixed(1)}s (isExecuting=true but no active execution is registered).`,
                  `tool_execution_id: ${toolExecutionId}`,
                  resolvedToolName ? `tool: ${resolvedToolName}` : null,
                  fallbackHint || null,
                  'Treat this execution as failed and continue with recovery.',
                ]
                  .filter(Boolean)
                  .join('\n');
                if (toolUseFilePath) {
                  const marked = await markToolExecutionOrphaned(
                    parsed as Record<string, unknown>,
                    toolUseFilePath,
                    orphanedMessage,
                    () => typeof agentService?.isToolExecutionActiveForSession === 'function'
                      ? agentService.isToolExecutionActiveForSession(sessionId, toolExecutionId)
                      : null
                  ).catch(() => false);
                  if (!marked) continue;
                }
                return this.createErrorResult(orphanedMessage, {
                  windowId: 'system',
                  toolExecutionId,
                  toolUseFilePath,
                  isExecuting: false,
                  orphanedExecution: true,
                });
              }
            }

            if (
              metadata?.isExecuting === false &&
              !isPendingNativeApprovalRecord(parsed as Record<string, unknown>)
            ) {
              const actualWaitMs = Date.now() - startTime;
              const actualWaitSeconds = (actualWaitMs / 1000).toFixed(2);

              const responsePreview = shouldIncludeWaitToolPreview()
                ? summarizeToolResponse(parsed?.response, DEFAULT_WAIT_TOOL_PREVIEW_CHARS)
                : '';
              const messageLines = [
                `Tool execution finished after ${actualWaitSeconds}s.`,
                `tool_execution_id: ${toolExecutionId}`,
                resolvedToolName ? `tool: ${resolvedToolName}` : null,
                `status: ${isError ? 'error' : 'completed'}`,
                toolUseFilePath ? `toolUseFile: ${toolUseFilePath}` : null,
                responsePreview ? 'responsePreview: enabled' : null,
                responsePreview ? responsePreview : null,
              ].filter(Boolean) as string[];

              return {
                content: [{ type: 'text', text: messageLines.join('\n') }],
                isError: false,
                _meta: {
                  windowId: 'system',
                  toolName: this.name,
                  result: {
                    action: 'wait',
                    mode: 'tool_execution',
                    toolExecutionId,
                    toolName: resolvedToolName,
                    toolUseFilePath,
                    isExecuting: false,
                    isError,
                    waitedSeconds: parseFloat(actualWaitSeconds),
                  },
                },
              };
            }
          } catch (error: any) {
            // If the file is mid-write or temporarily invalid JSON, just retry.
            if (
              typeof error?.message === 'string' &&
              error.message.includes('Unexpected end of JSON')
            ) {
              // fall through to polling delay
            } else if (error?.code === 'ENOENT') {
              toolUseFilePath = null;
            } else {
              return this.createErrorResult(
                `Failed to read tool-use status for ${toolExecutionId}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
                { windowId: 'system', toolExecutionId, toolUseFilePath }
              );
            }
          }
        }

        const remainingMs = deadline - Date.now();
        const stepMs = Math.max(1, Math.min(pollIntervalMs, remainingMs));

        if (pendingService) {
          let messageSource: string | undefined;
          const nextMessage = await pendingService.waitForMessage(sessionId, stepMs, {
            signal: context?.abortSignal,
            onEntry: entry => {
              messageSource = entry.source;
            },
          });
          if (context?.abortSignal?.aborted) {
            return this.createErrorResult('Wait interrupted (session cancelled).', {
              windowId: 'system',
              toolExecutionId,
            });
          }
          if (typeof nextMessage === 'string') {
            if (nextMessage.length === 0) {
              return this.createErrorResult('Wait interrupted (session cancelled).', {
                windowId: 'system',
                toolExecutionId,
              });
            }
            const internalMessage = isInternalQueuedMessageSource(messageSource);
            return {
              content: [
                {
                  type: 'text',
                  text: formatUserInterruptNotice(nextMessage, internalMessage),
                },
              ],
              isError: false,
              _meta: {
                windowId: 'system',
                toolName: this.name,
                ...(internalMessage
                  ? { x_aglit_agent_messages: [nextMessage] }
                  : { x_aglit_user_msg: nextMessage }),
                x_aglit_ai_hint: formatUserInterruptNotice(nextMessage, internalMessage),
                result: {
                  action: 'wait',
                  mode: 'tool_execution',
                  toolExecutionId,
                  interruptedByUserMessage: !internalMessage,
                  interruptedByAgentMessage: internalMessage,
                  statusLabel: 'Wait interrupted',
                  statusDetail: 'A new message arrived.',
                },
              },
            };
          }
        } else {
          await sleep(stepMs);
        }
      }

      const fallbackHint = buildCustomWebFallbackHint({
        toolName: lastKnownToolName,
        tabId: lastKnownTabId,
        windowId: lastKnownWindowId,
      });
      const timeoutMessageLines = (
        lastKnownIsExecuting === null
          ? [
              `Tool status is still syncing after ${seconds}s.`,
              `tool_execution_id: ${toolExecutionId}`,
              'This is not a failure. Inspect the persisted result once with p1_system action="view_tool_result".',
            ]
          : [
              `Timed out after ${seconds}s waiting for tool execution to finish.`,
              `tool_execution_id: ${toolExecutionId}`,
              lastKnownToolName ? `tool: ${lastKnownToolName}` : null,
              `isExecuting: ${String(lastKnownIsExecuting)}`,
              lastKnownIsError === null ? null : `lastKnownIsError: ${String(lastKnownIsError)}`,
              toolUseFilePath ? `toolUseFile: ${toolUseFilePath}` : null,
              lastKnownIsExecuting
                ? 'The execution still appears active. This is not a failure. Keep waiting on the same tool_execution_id and then call p1_system action="view_tool_result" again.'
                : null,
              !lastKnownIsExecuting && lastKnownIsError ? fallbackHint || null : null,
              lastKnownIsExecuting
                ? 'Call p1_system wait again on the same execution to continue.'
                : 'The execution no longer appears active. Do not call wait again; inspect the persisted result once with p1_system action="view_tool_result" or recover deliberately.',
            ]
      ).filter(Boolean) as string[];

      if (lastKnownIsExecuting) {
        return {
          content: [{ type: 'text', text: timeoutMessageLines.join('\n') }],
          isError: false,
          _meta: {
            windowId: 'system',
            toolName: this.name,
            result: {
              action: 'wait',
              mode: 'tool_execution',
              toolExecutionId,
              toolName: lastKnownToolName,
              toolUseFilePath,
              isExecuting: true,
              timedOut: true,
              seconds,
            },
          },
        };
      }

      return {
        content: [{ type: 'text', text: timeoutMessageLines.join('\n') }],
        isError: false,
        _meta: {
          windowId: 'system',
          toolName: this.name,
          result: {
            action: 'wait',
            mode: 'tool_execution',
            toolExecutionId,
            toolName: lastKnownToolName,
            toolUseFilePath,
            isExecuting: true,
            executionStatusUnknown: true,
            timedOut: true,
            seconds,
          },
        },
      };
    }

    // Mode 3: Resolve early on user follow-up message (otherwise acts like a sleep).
    if (interruptOnUserMessage && sessionId) {
      const pendingService = container.resolve(PendingUserMessageService);
      let messageSource: string | undefined;
      const nextMessage = await pendingService.waitForMessage(sessionId, seconds * 1000, {
        signal: context?.abortSignal,
        onEntry: entry => {
          messageSource = entry.source;
        },
      });
      if (typeof nextMessage === 'string' && nextMessage.length > 0) {
        const actualWaitMs = Date.now() - startTime;
        const actualWaitSeconds = (actualWaitMs / 1000).toFixed(2);
        const internalMessage = isInternalQueuedMessageSource(messageSource);
        return {
          content: [
            {
              type: 'text',
              text: formatUserInterruptNotice(nextMessage, internalMessage),
            },
          ],
          isError: false,
          _meta: {
            windowId: 'system',
            toolName: this.name,
            ...(internalMessage
              ? { x_aglit_agent_messages: [nextMessage] }
              : { x_aglit_user_msg: nextMessage }),
            x_aglit_ai_hint: formatUserInterruptNotice(nextMessage, internalMessage),
            result: {
              action: 'wait',
              mode: internalMessage ? 'coordination_message' : 'user_message',
              requestedSeconds: hasExplicitSeconds ? requestedSeconds : seconds,
              effectiveSeconds: seconds,
              actualSeconds: parseFloat(actualWaitSeconds),
              interruptedByUserMessage: !internalMessage,
              interruptedByAgentMessage: internalMessage,
              statusLabel: 'Wait interrupted',
              statusDetail: 'A new message arrived.',
              reason: reason || null,
            },
          },
        };
      }
      if (context?.abortSignal?.aborted || nextMessage === '') {
        return this.createErrorResult('Wait interrupted (session cancelled).', {
          windowId: 'system',
        });
      }
      // If no message arrives within the timeout, treat as a normal wait completion (do not wait again).
      const actualWaitMs = Date.now() - startTime;
      const actualWaitSeconds = (actualWaitMs / 1000).toFixed(2);
      const message = reason
        ? `Waited ${actualWaitSeconds} seconds. Reason: ${reason}`
        : `Waited ${actualWaitSeconds} seconds.`;
      return this.createSuccessResult(
        {
          mode: 'mailbox',
          requestedSeconds: hasExplicitSeconds ? requestedSeconds : seconds,
          effectiveSeconds: seconds,
          actualSeconds: parseFloat(actualWaitSeconds),
          reason: reason || null,
        },
        'system',
        message
      );
    }

    // Perform the wait
    await sleep(seconds * 1000);

    const actualWaitMs = Date.now() - startTime;
    const actualWaitSeconds = (actualWaitMs / 1000).toFixed(2);

    const message = reason
      ? `Waited ${actualWaitSeconds} seconds. Reason: ${reason}`
      : `Waited ${actualWaitSeconds} seconds.`;

    return this.createSuccessResult(
      {
        requestedSeconds: hasExplicitSeconds ? requestedSeconds : seconds,
        effectiveSeconds: seconds,
        actualSeconds: parseFloat(actualWaitSeconds),
        reason: reason || null,
      },
      'system',
      message
    );
  }
}
