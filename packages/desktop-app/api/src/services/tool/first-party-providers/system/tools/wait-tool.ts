import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import {
  readRecentSessionTimelineEntries,
  subscribeToSessionTimelineChanges,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import type { CallToolResult } from '@aglit-ai/types';

import { container } from 'tsyringe';
import * as path from 'path';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { isInternalQueuedMessageSource } from '../../../../chat/hidden-user-message-projection';
import { PathManager } from '../../../../../utils/path-manager';
import { LocalTaskTrigger } from '../../../../triggers/local-task-trigger';
import { EmployeeRunTrigger } from '../../../../triggers/employee-run-trigger';
import { waitForTrigger } from '../../../../triggers/wait-for-trigger';

const MAX_WAIT_SECONDS = 5 * 60; // 5 minutes max per invocation
const DEFAULT_WAIT_SECONDS = 30;
const DEFAULT_POLL_INTERVAL_MS = 250;
const MIN_POLL_INTERVAL_MS = 25;
const MAX_POLL_INTERVAL_MS = 5000;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const sleepUntilAborted = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
// Timeline writes in this process wake the wait immediately. This bounded re-read only
// covers a result committed by another runtime generation sharing the session files.
const CROSS_PROCESS_TIMELINE_RECHECK_MS = 15_000;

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
    '[SYSTEM HINT] Use Codex native assistant commentary to acknowledge the user\'s follow-up briefly, then continue the work. Deliver the completed response as a native final answer. During Voice, use the original Codex realtime harness for speech.',
    '',
    '[INSTRUCTIONS] User follow-up received while waiting. Acknowledge it with native assistant commentary, then follow the latest direction. Do not invoke a separate messaging or speech tool.',
    '',
    '[USER MESSAGE] ' + message,
  ].join('\n');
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
    const durable = output.mode === 'durable' && !failed;
    const statusLabel = durable
      ? `Waiting on ${String(output.waitingOn ?? 'a condition')}`
      : failed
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
    const statusDetail = durable
      ? 'The task wakes automatically when this is true or its deadline passes.'
      : failed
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

  /** Ends the turn: the task pauses on the condition and the runtime wakes it later. */
  private async executeDurableWait(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = (context?.sessionId ?? '').trim();
    const employeeId = (context?.employeeId ?? '').trim();
    if (!sessionId || !employeeId)
      return this.createErrorResult('A durable wait needs the current task session.', { windowId: 'system' });
    if (args.tool_execution_id !== undefined || args.task_id !== undefined || args.seconds !== undefined)
      return this.createErrorResult('Pass until on its own (with optional deadline_hours), not with seconds, tool_execution_id or task_id.',
        { windowId: 'system' });
    const durableWait = await import('../../../../task/durable-wait');
    const parsed = durableWait.parseDurableWaitUntil(args.until);
    if ('error' in parsed) return this.createErrorResult(parsed.error, { windowId: 'system' });
    const { TaskExecutionService } = await import('../../../../task/task-execution-service');
    const scheduler = container.resolve(TaskExecutionService);
    const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
    const prepared = durableWait.prepareDurableWait({
      employeeId, sessionId, sessionPath, until: parsed.until, label: parsed.label,
      deadlineHours: args.deadline_hours,
    });
    if ('refused' in prepared)
      return this.createErrorResult(prepared.refused, { windowId: 'system', mode: 'durable', refused: true });
    const { condition } = prepared;
    // A task chat's run may be paused by an earlier wait or finished by its last turn while the
    // user keeps chatting; reattach it rather than refusing (EFTO-406).
    const attached = await scheduler.attachDurableWaitRun(sessionId);
    if (!attached) {
      const { NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE } = await import('../../../../task/durable-wait-run-selection');
      return this.createErrorResult(NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE, { windowId: 'system', mode: 'durable' });
    }
    try {
      await scheduler.pauseTaskUntil({
        task: attached.task, runId: attached.runId, sessionId, callerSessionId: sessionId,
        reason: `Waiting on ${condition.label}`,
        condition: condition as unknown as Record<string, unknown>,
      });
    } catch (error) {
      return this.createErrorResult(
        `The wake-up could not be scheduled: ${error instanceof Error ? error.message : String(error)} ` +
          'Call p1_system wait with until again; for a wait under 5 minutes use seconds (up to 300) instead.',
        { windowId: 'system', mode: 'durable', taskId: attached.task.id, runId: attached.runId });
    }
    durableWait.recordDurableWaitStarted(sessionPath, condition);
    const deadline = new Date(condition.deadline_at).toISOString();
    return this.createSuccessResult({
      action: 'wait', success: true, waited: 0, mode: 'durable', windowId: 'system',
      waitingOn: condition.label, deadlineAt: deadline,
      message: `Waiting on ${condition.label}. End your turn now. The task wakes automatically when it is true, or at ${deadline}.`,
    });
  }

  private async executeWait(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (args.until !== undefined) return this.executeDurableWait(args, context);
    const requestedSeconds = Number(args.seconds ?? args.timeout_seconds ?? args.timeoutSeconds);
    const hasExplicitSeconds = Number.isFinite(requestedSeconds);
    let seconds = requestedSeconds;

    if (hasExplicitSeconds && requestedSeconds > MAX_WAIT_SECONDS) {
      return this.createErrorResult(
        `System wait can only pause for up to ${MAX_WAIT_SECONDS} seconds per call. For longer waits pass until (and deadline_hours) instead; the task wakes automatically.`,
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
    const employeeId = (context?.employeeId ?? '').trim();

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
      if (!sessionId || !employeeId) {
        return this.createErrorResult('Task wait requires an active agent session.', {
          windowId: 'system',
          taskId,
        });
      }
      const targetEmployeeId = typeof args.employee_id === 'string' ? args.employee_id.trim() : '';
      const runId = typeof args.run_id === 'string' ? args.run_id.trim() : '';
      if (targetEmployeeId && !runId) {
        return this.createErrorResult('run_id is required with employee_id.', {
          windowId: 'system',
          taskId,
          targetEmployeeId,
        });
      }
      if (runId && !targetEmployeeId) {
        return this.createErrorResult('employee_id is required with run_id.', {
          windowId: 'system',
          taskId,
          runId,
        });
      }
      try {
        const trigger = targetEmployeeId
          ? new EmployeeRunTrigger(targetEmployeeId, taskId, runId, context!)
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
            ...(targetEmployeeId ? { employeeId: targetEmployeeId, runId } : {}),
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
      if (!sessionId || !employeeId) {
        return this.createErrorResult(
          'wait with tool_execution_id requires an active sessionId and employeeId in tool context.',
          { windowId: 'system', toolExecutionId }
        );
      }

      const userDataPath = PathManager.getUserDataPath();
      const sessionPaths = [
        path.join(userDataPath, 'sessions', sessionId),
        employeeStoragePath(userDataPath, employeeId, 'sessions', sessionId),
      ];
      const pendingService = interruptOnUserMessage
        ? container.resolve(PendingUserMessageService)
        : null;
      const deadline = Date.now() + seconds * 1000;

      let lastKnownIsExecuting: boolean | null = null;
      let lastKnownIsError: boolean | null = null;
      let lastKnownToolName: string | null = null;
      // Subscribe before the first read so a result written in between is never missed.
      const watchedPaths = new Set(sessionPaths.map(value => path.resolve(value)));
      let timelineChanged = false;
      let wake: AbortController | null = null;
      const releaseTimeline = subscribeToSessionTimelineChanges(changedPath => {
        if (!watchedPaths.has(path.resolve(changedPath))) return;
        timelineChanged = true;
        wake?.abort();
      });
      const abortWake = () => wake?.abort();
      context?.abortSignal?.addEventListener('abort', abortWake);
      try {
      while (Date.now() < deadline) {
        timelineChanged = false;
        if (context?.abortSignal?.aborted) return this.createErrorResult('Wait interrupted (session cancelled).', { windowId: 'system', toolExecutionId });
        for (const sessionPath of [...sessionPaths].reverse()) {
          const entry = readRecentSessionTimelineEntries(sessionPath, {
            limit: 1, newestFirst: true,
            predicate: value => value.role === 'tool' && value.tool_use_id === toolExecutionId,
          })[0];
          if (!entry) continue;
          lastKnownIsExecuting = entry.content === 'PENDING_APPROVAL' || entry.content === 'PENDING_EXECUTION' ||
            entry.metadata?.isExecuting === true || entry.metadata?.approvalStatus === 'pending';
          lastKnownIsError = entry.is_error === true;
          lastKnownToolName = entry.tool_name ?? null;
          if (!lastKnownIsExecuting) {
            const waitedSeconds = (Date.now() - startTime) / 1000;
            return { isError: false, content: [{ type: 'text', text: 'Tool execution finished. Inspect its result with p1_system action="view_tool_result".' }],
              _meta: { windowId: 'system', toolName: this.name, result: {
                action: 'wait', mode: 'tool_execution', toolExecutionId, toolName: lastKnownToolName,
                isExecuting: false, isError: lastKnownIsError, waitedSeconds,
              } } };
          }
          break;
        }

        const remainingMs = deadline - Date.now();
        const stepMs = Math.max(
          1,
          Math.min(Math.max(pollIntervalMs, CROSS_PROCESS_TIMELINE_RECHECK_MS), remainingMs)
        );
        wake = new AbortController();
        if (timelineChanged || context?.abortSignal?.aborted) continue;

        if (pendingService) {
          let messageSource: string | undefined;
          // Aborting the wake signal returns without consuming a queued message.
          const nextMessage = await pendingService.waitForMessage(sessionId, stepMs, {
            signal: wake.signal,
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
          await sleepUntilAborted(stepMs, wake.signal);
        }
      }
      } finally {
        releaseTimeline();
        context?.abortSignal?.removeEventListener('abort', abortWake);
      }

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
              lastKnownIsExecuting
                ? 'The execution still appears active. This is not a failure. Keep waiting on the same tool_execution_id and then call p1_system action="view_tool_result" again.'
                : null,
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
