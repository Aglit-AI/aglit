import * as fs from 'fs';
import * as path from 'path';
import { Response } from 'express';
import { container } from 'tsyringe';
import type { Task } from '@aglit-ai/types';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../config/app-scheme';
import { TaskService } from '../services/task/task-service';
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
  agentId: string,
  sessionId: string,
  pathSegments: string[],
  search = ''
): string => {
  const encodedAgent = encodeURIComponent(agentId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = pathSegments
    .filter(segment => segment.length > 0)
    .map(encodeSessionAssetPathSegment)
    .join('/');

  if (!encodedRest) {
    return '';
  }

  return `/session-assets/${encodedAgent}/${encodedSession}/${encodedRest}${search}`;
};

const WORKSPACE_SESSION_FIRST_SEGMENTS = new Set([
  'desktop',
  'app',
  'apps',
  'browsers',
  'live-streams',
]);

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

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
): boolean => isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId);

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
      '/tmp/aglit-workspace-task-fast-path.log',
      `${new Date().toISOString()} ${event}${payload ? ` ${JSON.stringify(payload)}` : ''}\n`
    );
  } catch {}
};

export const tryHandleDirectWorkspaceTaskToolExecution = async (
  requestBody: Record<string, unknown>,
  scopedReferenceId: string | undefined,
  res: Response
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
  const defaultWorkspaceId =
    parseOptionalNonEmptyString(args._defaultWorkspaceId) ??
    parseOptionalNonEmptyString(args.defaultWorkspaceId) ??
    scopedReferenceId;

  const resolveTask = async (): Promise<Task | null> => {
    const taskId = parseOptionalNonEmptyString(args.taskId);
    if (!taskId) {
      return null;
    }
    const task = await taskService.getTask(taskId);
    if (!task || !isWorkspaceTaskAccessible(task, scopedReferenceId, defaultWorkspaceId)) {
      return null;
    }
    return task;
  };

  switch (action) {
    case 'list': {
      const statusFilter = parseOptionalNonEmptyString(args.status);
      const search = parseOptionalNonEmptyString(args.search)?.toLowerCase() ?? '';
      const tasks = (
        await taskService.listTasks({
          ...(scopedReferenceId ? { workspaceId: scopedReferenceId } : {}),
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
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
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'list',
              tasks: materializeTasksForOutput(tasks),
            },
            'Listed tasks'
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

      const runResult = await scheduler.runTaskNow(task.id, {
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
    const legacySessionPathMatch = normalizedSessionAssetInput.match(
      /^\/session-assets\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/
    );
    if (legacySessionPathMatch) {
      const agentId = decodeUriComponentSafe(legacySessionPathMatch[1] ?? '');
      const sessionId = decodeUriComponentSafe(legacySessionPathMatch[2] ?? '');
      const normalized = buildSessionAssetPathForRemote(
        agentId,
        sessionId,
        legacySessionPathMatch[3]?.split('/') ?? []
      );
      return normalized || undefined;
    }

    try {
      const parsed = new URL(normalizedSessionAssetInput, 'http://aglit.local');
      const match = parsed.pathname.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
      if (match) {
        const agentId = decodeUriComponentSafe(match[1]);
        const sessionId = decodeUriComponentSafe(match[2]);
        const restOfPath = match[3];

        const workspaceSessionFirst = (() => {
          const normalizedSessionCandidate = sessionId.toLowerCase();
          const hasRelativePath = restOfPath.trim().length > 0;
          const looksLikeWorkspaceSession = WORKSPACE_SESSION_FIRST_SEGMENTS.has(
            normalizedSessionCandidate
          );
          return hasRelativePath && looksLikeWorkspaceSession;
        })();
        if (workspaceSessionFirst) {
          return `/session-assets/${match[1]}/${match[2]}/${match[3]}${parsed.search}`;
        }

        if (restOfPath === 'host-file') {
          const hostFilePath = parsed.searchParams.get('path')?.trim();
          if (!hostFilePath) {
            return undefined;
          }
          return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
            sessionId
          )}/host-file?path=${encodeURIComponent(hostFilePath)}`;
        }

        const search = parsed.search || '';
        const normalized = buildSessionAssetPathForRemote(
          agentId,
          sessionId,
          restOfPath.split('/'),
          search
        );
        return normalized || undefined;
      }
    } catch {
      // Fall through to legacy path parsing.
    }
  }

  const normalizedAbsolute = trimmed.replace(/\\/g, '/');
  const absoluteMatch = normalizedAbsolute.match(/\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
  if (absoluteMatch) {
    const agentId = decodeUriComponentSafe(absoluteMatch[1]);
    const sessionId = decodeUriComponentSafe(absoluteMatch[2]);
    const normalized = buildSessionAssetPathForRemote(
      agentId,
      sessionId,
      absoluteMatch[3].split('/')
    );
    return normalized || undefined;
  }

  if (path.isAbsolute(trimmed) && fallbackAgentId && fallbackSessionId) {
    return `/session-assets/${encodeURIComponent(fallbackAgentId)}/${encodeURIComponent(
      fallbackSessionId
    )}/host-file?path=${encodeURIComponent(trimmed)}`;
  }

  if (fallbackAgentId && fallbackSessionId && !trimmed.startsWith('/')) {
    const fallbackRest = trimmed.replace(/^\.?\/*/, '').replace(/\\/g, '/');
    const normalized = buildSessionAssetPathForRemote(
      fallbackAgentId,
      fallbackSessionId,
      fallbackRest.split('/')
    );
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
  const legacyDirectMatch = normalizedPathWithoutQuery.match(
    /^\/session-assets\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/i
  );
  if (legacyDirectMatch) {
    const frameAgentId = decodeUriComponentSafe(legacyDirectMatch[1] ?? '');
    const frameSessionId = decodeUriComponentSafe(legacyDirectMatch[2] ?? '');
    const relativeFramePath = legacyDirectMatch[3] ?? '';
    if (frameAgentId && frameSessionId && relativeFramePath) {
      return {
        frameAgentId,
        frameSessionId,
        relativeFramePath,
        isWorkspaceSessionFirstShape: false,
      };
    }
  }

  const directMatch = normalizedPathWithoutQuery.match(
    /^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/i
  );
  if (directMatch) {
    const frameAgentId = decodeUriComponentSafe(directMatch[1] ?? '');
    const frameSessionId = decodeUriComponentSafe(directMatch[2] ?? '');
    const relativeFramePath = directMatch[3] ?? '';
    if (frameAgentId && frameSessionId && relativeFramePath) {
      const looksLikeWorkspaceSession = WORKSPACE_SESSION_FIRST_SEGMENTS.has(
        frameSessionId.trim().toLowerCase()
      );
      if (!looksLikeWorkspaceSession) {
        return {
          frameAgentId,
          frameSessionId,
          relativeFramePath,
          isWorkspaceSessionFirstShape: false,
        };
      }
    }
  }

  if (!fallbackAgentId) {
    return null;
  }

  const workspaceMatch = normalizedPathWithoutQuery.match(/^\/session-assets\/([^/]+)\/(.+)$/i);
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
