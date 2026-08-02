import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Response } from 'express';
import { container } from 'tsyringe';
import type { CreateTaskRequest, Task, TaskStatus } from '@aglit-ai/types';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../config/app-scheme';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import {
  resolveTaskImageAttachments,
  type TaskImageAttachment,
} from '../services/task/task-image-context';
import { TaskService } from '../services/task/task-service';
import {
  InvalidTaskListCursorError,
  paginateTaskList,
} from '../services/task/task-list-pagination';
import { compactTasksForList } from '../services/task/task-list-output';
import {
  getConfiguredTaskAgentId,
  TaskSchedulerService,
} from '../services/task/task-scheduler-service';
import { isTaskAccessibleForWorkspaceScope } from '../services/tool/first-party-providers/system/tools/workspace-scope';

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const decodeUriComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const encodeSessionAssetPathSegment = (value: string): string =>
  encodeURIComponent(decodeUriComponentSafe(value));

const buildSessionAssetPathForRemote = (
  sessionId: string,
  pathSegments: string[],
  search = ''
): string => {
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = pathSegments
    .filter(segment => segment.length > 0)
    .map(encodeSessionAssetPathSegment)
    .join('/');

  if (!encodedRest) {
    return '';
  }

  return `/session-assets/sessions/${encodedSession}/${encodedRest}${search}`;
};

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseStringList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(item => item.length > 0);
  return items.length > 0 ? items : undefined;
};

const parseTaskStatus = (value: unknown): TaskStatus | undefined => {
  const status = parseOptionalNonEmptyString(value);
  return status === 'draft' || status === 'active' || status === 'paused' || status === 'completed'
    ? status
    : undefined;
};

const parseTaskPriority = (value: unknown): CreateTaskRequest['priority'] | undefined => {
  const priority = parseOptionalNonEmptyString(value);
  return priority === 'p0' || priority === 'p1' || priority === 'p2' ? priority : undefined;
};

const buildDefaultTrigger = (): CreateTaskRequest['trigger'] => {
  const now = new Date();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return [
    {
      type: 'time',
      frequency: 'once',
      startDate: now.toISOString().slice(0, 10),
      timeOfDay: '09:00',
      timezone,
    },
  ];
};

const buildDefaultChatTaskSequence = (params: {
  name: string;
  description?: string;
  workspaceId?: string;
  agentId?: string;
}): NonNullable<CreateTaskRequest['sequence']> => {
  const message = params.description ? `${params.name}\n\n${params.description}` : params.name;
  const agentId =
    params.agentId ||
    (params.workspaceId === '5c380cb04542b8c3a1d56ae108cd7c7d' ? 'aglit-agle-agent' : 'root-agent');
  const isAgleTask = agentId === 'aglit-agle-agent';
  return {
    tool: {
      id: `task-chat-${Date.now()}`,
      type: 'call-tool',
      label: 'Continue task',
      description: 'Send the task objective to the owning agent.',
      config: {
        toolId: 'p1_chat',
        agentId,
        arguments: {
          action: 'send_message',
          message,
          create_session_id: '{{workflow.sessionId}}',
          ...(isAgleTask ? { provider: 'aglit', chat_model: 'gpt-5.5' } : {}),
        },
        metadata: {
          taskExecution: {
            openWindowedChat: false,
            autoApproveTools: true,
          },
        },
      },
    },
  };
};

const applyTaskImagePreview = (
  sequence: NonNullable<CreateTaskRequest['sequence']>,
  imageAttachments: TaskImageAttachment[],
  params: { name: string; description?: string }
): NonNullable<CreateTaskRequest['sequence']> => {
  const primaryImage = imageAttachments[0];
  if (!primaryImage) {
    return sequence;
  }

  const config = sequence.tool.config;
  if (!config) {
    return sequence;
  }
  const metadata = asRecord(config.metadata) ?? {};
  const existingPreview = asRecord(metadata.uiPreview) ?? {};
  const existingArguments = asRecord(config.arguments) ?? {};
  const nonImageAttachments = Array.isArray(existingArguments.attachments)
    ? existingArguments.attachments.filter(attachment => {
        const record = asRecord(attachment);
        return !record || (record.kind !== 'image' && !String(record.mimeType ?? '').startsWith('image/'));
      })
    : [];

  return {
    ...sequence,
    tool: {
      ...sequence.tool,
      config: {
        ...config,
        arguments: {
          ...existingArguments,
          attachments: [
            ...nonImageAttachments,
            ...imageAttachments.map(attachment => ({
              path: attachment.imageAssetUri,
              label: attachment.name,
            })),
          ],
        },
        metadata: {
          ...metadata,
          taskImageAttachments: imageAttachments,
          uiPreview: {
            kind: 'article',
            ...existingPreview,
            imageUrl: primaryImage.imageAssetUri,
            title: parseOptionalNonEmptyString(existingPreview.title) ?? params.name,
            subtitle:
              parseOptionalNonEmptyString(existingPreview.subtitle) ?? params.description,
          },
        },
      },
    },
  };
};

const looksLikeTaskTicketId = (value: string): boolean =>
  /^[A-Za-z][A-Za-z0-9]{1,15}-\d+$/.test(value);

const INVALID_AGENT_ID_PREFIXES = ['vm-device:'];

const isInvalidAgentId = (agentId: string): boolean => {
  const trimmed = agentId.trim();
  return INVALID_AGENT_ID_PREFIXES.some(prefix => trimmed.startsWith(prefix));
};

export const sanitizeExecutionAgentId = (agentId: unknown): string | null => {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  return trimmed.length > 0 && !isInvalidAgentId(trimmed) ? trimmed : null;
};

const withRemoteTaskRunFocusSuppressed = (body: unknown): Record<string, unknown> => {
  const payload = asRecord(body);
  if (!payload) {
    return {};
  }

  const params = asRecord(payload.params);
  if (!params || params.name !== 'p1_task') {
    return payload;
  }

  const args = asRecord(params.arguments);
  if (!args || args.action !== 'run') {
    return payload;
  }

  const executionContext = asRecord(args.executionContext);
  const nextExecutionContext = {
    ...(executionContext ?? {}),
    suppressDesktopFocus: true,
  };

  return {
    ...payload,
    params: {
      ...params,
      arguments: {
        ...args,
        executionContext: nextExecutionContext,
      },
    },
  };
};

export const isTaskToolExecutionRequest = (body: unknown): boolean => {
  const payload = asRecord(body);
  if (!payload) {
    return false;
  }

  const params = asRecord(payload.params);
  if (typeof params?.name === 'string' && params.name.trim() === 'p1_task') {
    return true;
  }

  return typeof payload.toolName === 'string' && payload.toolName.trim() === 'p1_task';
};

const createDirectToolSuccessResult = (
  data: Record<string, unknown>,
  message: string
): Record<string, unknown> => ({
  content: [{ type: 'text', text: message }],
  isError: false,
  _meta: {
    windowId: 'system',
    result: data,
  },
});

const createDirectToolErrorResult = (
  error: string,
  meta?: Record<string, unknown>
): Record<string, unknown> => ({
  content: [{ type: 'text', text: error }],
  isError: true,
  _meta: {
    windowId: 'system',
    error,
    ...(meta ?? {}),
  },
});

const isWorkspaceTaskAccessible = (
  task: Task,
  scopedWorkspaceId: string | undefined,
  defaultWorkspaceId: string | undefined
): boolean =>
  isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
    strict: Boolean(scopedWorkspaceId),
  });

const readTaskPreviewString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const isInvalidTaskPreviewMediaUrl = (value: string): boolean =>
  /\/live-streams\/state\.json(?:[?#]|$)/i.test(value) || /\/events\/stream(?:[?#]|$)/i.test(value);

const readTaskPreviewMediaString = (value: unknown): string | undefined => {
  const trimmed = readTaskPreviewString(value);
  if (!trimmed || isInvalidTaskPreviewMediaUrl(trimmed)) {
    return undefined;
  }
  if (/^data:image\//i.test(trimmed) && trimmed.length > 32_000) {
    return undefined;
  }
  return trimmed;
};

const extractTaskPreview = (task: Task): Record<string, string> | undefined => {
  const taskRecord = asRecord(task);
  const sequence = asRecord(taskRecord?.sequence);
  const tool = asRecord(sequence?.tool);
  const config = asRecord(tool?.config);
  const metadata = asRecord(config?.metadata);
  const preview = asRecord(metadata?.uiPreview);
  if (!preview) {
    return undefined;
  }

  const normalized = {
    ...(readTaskPreviewString(preview.kind) ? { kind: readTaskPreviewString(preview.kind)! } : {}),
    ...(readTaskPreviewString(preview.title)
      ? { title: readTaskPreviewString(preview.title)! }
      : {}),
    ...(readTaskPreviewString(preview.subtitle)
      ? { subtitle: readTaskPreviewString(preview.subtitle)! }
      : {}),
    ...(readTaskPreviewString(preview.source)
      ? { source: readTaskPreviewString(preview.source)! }
      : {}),
    ...(readTaskPreviewMediaString(preview.imageUrl)
      ? { imageUrl: readTaskPreviewMediaString(preview.imageUrl)! }
      : {}),
    ...(readTaskPreviewMediaString(preview.iconUrl)
      ? { iconUrl: readTaskPreviewMediaString(preview.iconUrl)! }
      : {}),
    ...(readTaskPreviewString(preview.mediaType)
      ? { mediaType: readTaskPreviewString(preview.mediaType)! }
      : {}),
  };

  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const materializeTaskForOutput = (task: Task): Task => {
  const preview = extractTaskPreview(task);
  return preview ? ({ ...task, preview } as Task) : task;
};

const materializeTasksForOutput = (tasks: Task[]): Task[] => tasks.map(materializeTaskForOutput);

const buildDirectJsonRpcResponse = (
  requestBody: unknown,
  result: Record<string, unknown>
): Record<string, unknown> => ({
  jsonrpc: '2.0',
  id: asRecord(requestBody)?.id ?? null,
  result,
});

const writeWorkspaceTaskFastPathTrace = (event: string, payload?: Record<string, unknown>) => {
  try {
    fs.appendFileSync(
      path.join(os.tmpdir(), 'aglit-workspace-task-fast-path.log'),
      `${new Date().toISOString()} ${event}${payload ? ` ${JSON.stringify(payload)}` : ''}\n`
    );
  } catch {}
};

export const tryHandleDirectWorkspaceTaskToolExecution = async (
  requestBody: Record<string, unknown>,
  scopedReferenceId: string | undefined,
  res: Response,
  origin?: { agentId?: string; sessionId?: string }
): Promise<boolean> => {
  const paramsRecord = asRecord(requestBody.params);
  if (!paramsRecord || paramsRecord.name !== 'p1_task') {
    return false;
  }

  writeWorkspaceTaskFastPathTrace('inspect_request', { scopedReferenceId });

  const args = asRecord(paramsRecord.arguments);
  const action = parseOptionalNonEmptyString(args?.action);
  if (!args || !action) {
    res
      .status(200)
      .json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolErrorResult('Task action is required for p1_task execution')
        )
      );
    return true;
  }

  const taskService = container.resolve(TaskService);
  const scheduler = container.resolve(TaskSchedulerService);
  writeWorkspaceTaskFastPathTrace('services_resolved', { action });
  const defaultWorkspaceId =
    parseOptionalNonEmptyString(args._defaultWorkspaceId) ??
    parseOptionalNonEmptyString(args.defaultWorkspaceId) ??
    scopedReferenceId;

  const resolveTask = async (): Promise<Task | null> => {
    const taskId = parseOptionalNonEmptyString(args.taskId);
    if (!taskId) {
      return null;
    }
    writeWorkspaceTaskFastPathTrace('resolve_task_start', { taskId, scopedReferenceId });
    const task =
      (await taskService.getTaskForExecution(taskId, scopedReferenceId)) ??
      (looksLikeTaskTicketId(taskId)
        ? await taskService.resolveTaskByTicketId(taskId, scopedReferenceId)
        : null);
    writeWorkspaceTaskFastPathTrace('resolve_task_end', { taskId, found: Boolean(task) });
    if (!task || !isWorkspaceTaskAccessible(task, scopedReferenceId, defaultWorkspaceId)) {
      return null;
    }
    return task;
  };

  switch (action) {
    case 'create': {
      const name = parseOptionalNonEmptyString(args.name);
      if (!name) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult('name is required for creating a new task.')
            )
          );
        return true;
      }

      const description =
        parseOptionalNonEmptyString(args.description) ??
        parseOptionalNonEmptyString(args.objective);
      const agentId =
        parseOptionalNonEmptyString(args.agentId) ??
        parseOptionalNonEmptyString(args._agentId) ??
        parseOptionalNonEmptyString(origin?.agentId);
      let imageAttachments: TaskImageAttachment[];
      try {
        imageAttachments = resolveTaskImageAttachments({
          images: args.images,
          storageManager: container.resolve(FileStorageManager),
          contextAgentId: agentId,
          contextSessionId: parseOptionalNonEmptyString(origin?.sessionId),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Task image validation failed.';
        res
          .status(200)
          .json(buildDirectJsonRpcResponse(requestBody, createDirectToolErrorResult(message)));
        return true;
      }
      const baseSequence = buildDefaultChatTaskSequence({
        name,
        description,
        workspaceId: defaultWorkspaceId,
        agentId,
      });
      const sequence = applyTaskImagePreview(baseSequence, imageAttachments, {
        name,
        description,
      });
      const payload: CreateTaskRequest = {
        name,
        description,
        categories: parseStringList(args.categories),
        status: parseTaskStatus(args.status) ?? 'draft',
        ...(defaultWorkspaceId ? { workspaceId: defaultWorkspaceId } : {}),
        ...(parseOptionalNonEmptyString(origin?.sessionId)
          ? { chatSessionId: parseOptionalNonEmptyString(origin?.sessionId) }
          : {}),
        requestedByEmail: parseOptionalNonEmptyString(args.requestedByEmail)?.toLowerCase(),
        allowedNotificationRecipientEmails: (
          parseStringList(args.allowedNotificationRecipientEmails) ?? []
        ).map(value => value.toLowerCase()),
        source: parseOptionalNonEmptyString(args.source) ?? 'workspace-task-fast-path',
        parentTaskId: parseOptionalNonEmptyString(args.parentTaskId),
        blockedByTaskIds: parseStringList(args.blockedByTaskIds),
        priority: parseTaskPriority(args.priority),
        trigger: buildDefaultTrigger(),
        sequence,
        ...(imageAttachments.length > 0 ? { imageAttachments } : {}),
      };
      const task = materializeTaskForOutput(await taskService.createTask(payload));
      const taskAgentId =
        agentId ||
        (defaultWorkspaceId === '5c380cb04542b8c3a1d56ae108cd7c7d'
          ? 'aglit-agle-agent'
          : 'root-agent');
      const agentManagementService = container.resolve(AgentManagementService);
      if (agentManagementService?.sendTaskCreatedPushNotification) {
        void agentManagementService
          .sendTaskCreatedPushNotification(
            taskAgentId,
            taskAgentId === 'aglit-agle-agent' ? 'Agle' : 'Aglit AI',
            task.id,
            task.name,
            {
              ticketId: task.ticketId,
              workspaceId: task.workspaceId,
              sessionId: task.chatSessionId,
              imageUrl: task.imageAttachments?.[0]?.imageAssetUri,
              toolReason: parseOptionalNonEmptyString(args.x_aglit_ai_tool_reason),
              allowedNotificationRecipientEmails: task.requestedByEmail
                ? [task.requestedByEmail]
                : task.allowedNotificationRecipientEmails,
            }
          )
          .catch(error => {
            console.warn(
              '[WorkspaceTaskFastPath] Failed to send task created notification:',
              error
            );
          });
      }
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'create',
              task,
            },
            `Task created (${task.status}): ${task.name} [${task.id}]`
          )
        )
      );
      return true;
    }
    case 'list': {
      const statusFilter = parseOptionalNonEmptyString(args.status);
      const search = parseOptionalNonEmptyString(args.search)?.toLowerCase() ?? '';
      const filtered = (
        await taskService.listTasks({
          ...(scopedReferenceId ? { workspaceId: scopedReferenceId } : {}),
          ...(defaultWorkspaceId && !scopedReferenceId ? { defaultWorkspaceId } : {}),
          includeLatestRuns: false,
          includeFastRunState: false,
        })
      ).filter(task => {
        if (!isWorkspaceTaskAccessible(task, scopedReferenceId, defaultWorkspaceId)) {
          return false;
        }
        if (statusFilter && task.status !== statusFilter) {
          return false;
        }
        if (!search) {
          return true;
        }
        return (
          (typeof task.name === 'string' ? task.name : '').toLowerCase().includes(search) ||
          (typeof task.description === 'string' ? task.description : '')
            .toLowerCase()
            .includes(search)
        );
      });
      let pagination;
      try {
        pagination = paginateTaskList(filtered, args);
      } catch (error) {
        if (error instanceof InvalidTaskListCursorError) {
          res
            .status(200)
            .json(
              buildDirectJsonRpcResponse(requestBody, createDirectToolErrorResult(error.message))
            );
          return true;
        }
        throw error;
      }
      const { page, total, hasMore, nextCursor } = pagination;
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'list',
              tasks: compactTasksForList(materializeTasksForOutput(page)),
              total,
              hasMore,
              ...(nextCursor ? { nextCursor } : {}),
            },
            `Listed ${page.length} of ${total} matching tasks`
          )
        )
      );
      return true;
    }
    case 'run': {
      const task = await resolveTask();
      if (!task) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task not found: ${String(args.taskId ?? '')}`)
            )
          );
        return true;
      }

      const triggerSource = args.triggerSource === 'scenario' ? 'scenario' : 'manual';
      const topLevelSessionId = parseOptionalNonEmptyString(args.sessionId);
      const topLevelProvider = parseOptionalNonEmptyString(args.provider);
      const requestedAutoApproveTools =
        typeof args.autoApproveTools === 'boolean' ? args.autoApproveTools : false;
      const requestedByEmail =
        parseOptionalNonEmptyString(args.requestedByEmail)?.toLowerCase() ??
        parseOptionalNonEmptyString(
          (task as unknown as Record<string, unknown>).requestedByEmail
        )?.toLowerCase();

      const runtimeParameters =
        args.parameters && typeof args.parameters === 'object' && !Array.isArray(args.parameters)
          ? (args.parameters as Record<string, unknown>)
          : undefined;
      const baseToolArguments =
        args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
          ? (args.arguments as Record<string, unknown>)
          : undefined;
      const executionContext =
        args.executionContext &&
        typeof args.executionContext === 'object' &&
        !Array.isArray(args.executionContext)
          ? (args.executionContext as Record<string, unknown>)
          : undefined;
      const forwardedPublicApiAccessToken =
        typeof executionContext?.publicApiAccessToken === 'string' &&
        executionContext.publicApiAccessToken.trim().length > 0
          ? executionContext.publicApiAccessToken.trim()
          : undefined;
      const toolArguments = {
        ...(baseToolArguments ?? {}),
        ...(topLevelProvider ? { provider: topLevelProvider } : {}),
      };
      const runtime = {
        ...(runtimeParameters ? { parameters: runtimeParameters } : {}),
        ...(Object.keys(toolArguments).length > 0 ? { toolArguments } : {}),
        taskExecution: {
          autoApproveTools: requestedAutoApproveTools,
        },
        toolExecutionContext: {
          ...(requestedByEmail
            ? {
                requestedByEmail,
                remoteAuth: { authMode: 'email' as const, userEmail: requestedByEmail },
              }
            : {}),
          ...(typeof executionContext?.sessionId === 'string'
            ? { sessionId: executionContext.sessionId }
            : {}),
          ...(forwardedPublicApiAccessToken
            ? { publicApiAccessToken: forwardedPublicApiAccessToken }
            : {}),
          ...(typeof executionContext?.userHidden === 'boolean'
            ? { userHidden: executionContext.userHidden }
            : {}),
          ...(typeof executionContext?.hiddenFromConversation === 'boolean'
            ? { hiddenFromConversation: executionContext.hiddenFromConversation }
            : {}),
          ...(typeof executionContext?.suppressDesktopFocus === 'boolean'
            ? { suppressDesktopFocus: executionContext.suppressDesktopFocus }
            : {}),
          ...(topLevelSessionId ? { sessionId: topLevelSessionId } : {}),
        },
      };

      let runResult: Awaited<ReturnType<TaskSchedulerService['runTaskNow']>>;
      try {
        runResult = await scheduler.runTaskNow(task.id, {
          triggerSource,
          ...(args.eventPayload !== undefined || args.eventType !== undefined
            ? {
                triggerEvent: {
                  eventType: typeof args.eventType === 'string' ? args.eventType : undefined,
                  payload: args.eventPayload,
                },
              }
            : {}),
          runtime,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.endsWith('cannot start: max_concurrency')) {
          throw error;
        }

        const queuedAt = new Date().toISOString();
        const queuedTrigger = Array.isArray(task.trigger)
          ? task.trigger.map(trigger =>
              trigger?.type === 'time' && trigger.frequency === 'once'
                ? { ...trigger, runOnNextAvailability: true }
                : trigger
            )
          : task.trigger;
        await taskService.updateTask(task.id, {
          status: 'active',
          nextRunAt: queuedAt,
          ...(queuedTrigger ? { trigger: queuedTrigger } : {}),
        });
        res.status(200).json(
          buildDirectJsonRpcResponse(
            requestBody,
            createDirectToolSuccessResult(
              {
                success: true,
                action: 'run',
                status: 'queued',
                completionPending: true,
                taskId: task.id,
                queuedAt,
                reason: 'max_concurrency',
              },
              'Queued task for the next available provider slot'
            )
          )
        );
        return true;
      }
      const taskAgentId = runResult.agentId ?? getConfiguredTaskAgentId(task);

      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'run',
              taskId: task.id,
              runId: runResult.runId,
              ...(runResult.sessionId ? { sessionId: runResult.sessionId } : {}),
              ...(taskAgentId ? { agentId: taskAgentId } : {}),
            },
            'Started task'
          )
        )
      );
      return true;
    }
    case 'list_runs': {
      const task = await resolveTask();
      if (!task) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task not found: ${String(args.taskId ?? '')}`)
            )
          );
        return true;
      }
      const runs = await taskService.getTaskRunList(task.id);
      const taskAgentId = getConfiguredTaskAgentId(task);
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'list_runs',
              taskId: task.id,
              ...(taskAgentId ? { agentId: taskAgentId } : {}),
              runs: runs.runs ?? [],
            },
            'Listed task runs'
          )
        )
      );
      return true;
    }
    case 'get_run': {
      const task = await resolveTask();
      const runId = parseOptionalNonEmptyString(args.runId);
      if (!task) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task not found: ${String(args.taskId ?? '')}`)
            )
          );
        return true;
      }
      if (!runId) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult('runId is required for get_run action')
            )
          );
        return true;
      }
      const run = await taskService.getTaskRunDetail(task.id, runId);
      if (!run) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task run not found: ${task.id}/${runId}`)
            )
          );
        return true;
      }
      const taskAgentId = getConfiguredTaskAgentId(task);
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'get_run',
              taskId: task.id,
              ...(taskAgentId ? { agentId: taskAgentId } : {}),
              run,
            },
            'Loaded task run'
          )
        )
      );
      return true;
    }
    default:
      return false;
  }
};

type FramePathLookup = {
  frameAgentId: string;
  frameSessionId: string;
  relativeFramePath: string;
  isWorkspaceSessionFirstShape: boolean;
};

export const normalizePreviewFramePathForRemote = (
  rawFramePath: string | undefined,
  fallbackAgentId?: string,
  fallbackSessionId?: string
): string | undefined => {
  if (!rawFramePath || typeof rawFramePath !== 'string') {
    return undefined;
  }

  const trimmed = rawFramePath.trim();
  if (!trimmed) {
    return undefined;
  }

  const normalizedSessionAssetInput = isAnySessionAssetUri(trimmed)
    ? (() => {
        const withoutScheme = stripAnySessionAssetScheme(trimmed);
        return withoutScheme ? `/session-assets/${withoutScheme}` : trimmed;
      })()
    : trimmed;

  if (normalizedSessionAssetInput.startsWith('/session-assets/')) {
    try {
      const parsed = new URL(normalizedSessionAssetInput, 'http://aglit.local');
      const match = parsed.pathname.match(/^\/session-assets\/sessions\/([^/]+)\/(.+)$/);
      if (match) {
        const sessionId = decodeUriComponentSafe(match[1]);
        const restOfPath = match[2];
        if (restOfPath === 'host-file') {
          const hostFilePath = parsed.searchParams.get('path')?.trim();
          if (!hostFilePath) {
            return undefined;
          }
          return `/session-assets/sessions/${encodeURIComponent(
            sessionId
          )}/host-file?path=${encodeURIComponent(hostFilePath)}`;
        }

        const search = parsed.search || '';
        const normalized = buildSessionAssetPathForRemote(sessionId, restOfPath.split('/'), search);
        return normalized || undefined;
      }
    } catch {
      return undefined;
    }
  }

  if (path.isAbsolute(trimmed) && fallbackAgentId && fallbackSessionId) {
    return `/session-assets/sessions/${encodeURIComponent(
      fallbackSessionId
    )}/host-file?path=${encodeURIComponent(trimmed)}`;
  }

  if (fallbackAgentId && fallbackSessionId && !trimmed.startsWith('/')) {
    const fallbackRest = trimmed.replace(/^\.?\/*/, '').replace(/\\/g, '/');
    const normalized = buildSessionAssetPathForRemote(fallbackSessionId, fallbackRest.split('/'));
    return normalized || undefined;
  }

  return undefined;
};

export const parseSessionAssetFramePath = (
  latestFramePath: string,
  fallbackAgentId?: string | null
): FramePathLookup | null => {
  if (!latestFramePath || latestFramePath.trim().length === 0) {
    return null;
  }

  const normalizedPath = latestFramePath.trim();
  const normalizedPathWithoutQuery = (normalizedPath.split('?')[0] ?? '').trim();
  if (!fallbackAgentId) {
    return null;
  }

  const workspaceMatch = normalizedPathWithoutQuery.match(
    /^\/session-assets\/sessions\/([^/]+)\/(.+)$/i
  );
  if (!workspaceMatch) {
    return null;
  }

  const frameSessionId = decodeUriComponentSafe(workspaceMatch[1]);
  const relativeFramePath = workspaceMatch[2] ?? '';
  if (!frameSessionId || !relativeFramePath) {
    return null;
  }

  return {
    frameAgentId: fallbackAgentId,
    frameSessionId,
    relativeFramePath,
    isWorkspaceSessionFirstShape: true,
  };
};

export const __testOnly__ = {
  isTaskToolExecutionRequest,
  normalizePreviewFramePathForRemote,
  parseSessionAssetFramePath,
  sanitizeExecutionAgentId,
  tryHandleDirectWorkspaceTaskToolExecution,
  withRemoteTaskRunFocusSuppressed,
};
