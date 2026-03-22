/**
 * Unified Task Tool - Consolidated automation task management
 * Combines: create_or_update_task, delete_task, list_tasks, view_task
 *
 * Actions:
 * - create: Create a new automation task
 * - create_ephemeral_browser_link_task: Create a one-click browser link task with optional preview
 * - create_ephemeral_native_link_task: Create a one-click native-browser URL task with optional preview
 * - update: Update an existing automation task
 * - delete: Delete an automation task
 * - clone: Clone an automation task
 * - list: List all automation tasks
 * - get: Get a single automation task
 */

import {
  CallToolResult,
  CreateTaskRequest,
  Task,
  TaskRunDetail,
  TaskStatus,
  UpdateTaskRequest,
} from '@aglit-ai/types';

import { TaskService } from '../../../../task/task-service';
import { TaskSchedulerService } from '../../../../task/task-scheduler-service';
import { TaskWebhookService } from '../../../../task/task-webhook-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { container } from 'tsyringe';

type TaskAction =
  | 'create'
  | 'create_ephemeral_browser_link_task'
  | 'create_ephemeral_native_link_task'
  | 'create_ephemeral_play_music_task'
  | 'create_ephemeral_play_video_task'
  | 'update'
  | 'delete'
  | 'clone'
  | 'list'
  | 'get'
  | 'run'
  | 'cancel'
  | 'list_runs'
  | 'get_run'
  | 'record_run'
  | 'get_config'
  | 'enable'
  | 'disable'
  | 'list_api_keys'
  | 'create_api_key'
  | 'rename_api_key'
  | 'delete_api_key';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, any>>(
  base: T,
  updates: Record<string, any>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      (result as any)[key] = deepMergeWithNull((result as any)[key], value);
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const getScopedReferenceId = (args: Record<string, any>): string | undefined =>
  parseOptionalNonEmptyString(args.aglitReferenceId);

const getTaskManagedReferenceId = (task: Task): string | undefined => {
  const taskRecord =
    task && typeof task === 'object' && !Array.isArray(task)
      ? (task as Record<string, unknown>)
      : null;
  const managedSource =
    taskRecord?.managedSource &&
    typeof taskRecord.managedSource === 'object' &&
    !Array.isArray(taskRecord.managedSource)
      ? (taskRecord.managedSource as Record<string, unknown>)
      : null;
  return parseOptionalNonEmptyString(managedSource?.referenceId);
};

const isTaskAccessibleForReference = (task: Task, scopedReferenceId: string | undefined): boolean =>
  !scopedReferenceId || getTaskManagedReferenceId(task) === scopedReferenceId;

const truncateLabel = (value: string, maxLength: number): string =>
  value.length > maxLength ? `${value.slice(0, Math.max(1, maxLength - 1)).trim()}…` : value;

const applyTaskPreviewImage = (
  sequence: unknown,
  options: { imageUrl: string; titleFallback?: string; subtitleFallback?: string }
): unknown => {
  if (!sequence || typeof sequence !== 'object') return sequence;
  const root = sequence as Record<string, any>;
  const toolNode = root.tool;
  if (!toolNode || typeof toolNode !== 'object') return sequence;
  const config = (toolNode as Record<string, any>).config;
  if (!config || typeof config !== 'object') return sequence;

  const metadata =
    config.metadata && typeof config.metadata === 'object'
      ? { ...(config.metadata as Record<string, any>) }
      : {};
  const existingPreview =
    metadata.uiPreview && typeof metadata.uiPreview === 'object'
      ? { ...(metadata.uiPreview as Record<string, any>) }
      : {};

  metadata.uiPreview = {
    kind:
      typeof existingPreview.kind === 'string' && existingPreview.kind.trim().length > 0
        ? existingPreview.kind
        : 'article',
    ...existingPreview,
    imageUrl: options.imageUrl,
    title:
      typeof existingPreview.title === 'string' && existingPreview.title.trim().length > 0
        ? existingPreview.title
        : options.titleFallback,
    subtitle:
      typeof existingPreview.subtitle === 'string' && existingPreview.subtitle.trim().length > 0
        ? existingPreview.subtitle
        : options.subtitleFallback,
  };

  return {
    ...root,
    tool: {
      ...(toolNode as Record<string, any>),
      config: {
        ...config,
        metadata,
      },
    },
  };
};

const clearTaskPreviewImage = (sequence: unknown): unknown => {
  if (!sequence || typeof sequence !== 'object') return sequence;
  const root = sequence as Record<string, any>;
  const toolNode = root.tool;
  if (!toolNode || typeof toolNode !== 'object') return sequence;
  const config = (toolNode as Record<string, any>).config;
  if (!config || typeof config !== 'object') return sequence;
  const metadata = config.metadata;
  if (!metadata || typeof metadata !== 'object') return sequence;
  const uiPreview = (metadata as Record<string, any>).uiPreview;
  if (!uiPreview || typeof uiPreview !== 'object') return sequence;
  if (!Object.prototype.hasOwnProperty.call(uiPreview, 'imageUrl')) return sequence;

  const nextPreview = { ...(uiPreview as Record<string, any>) };
  delete nextPreview.imageUrl;

  return {
    ...root,
    tool: {
      ...(toolNode as Record<string, any>),
      config: {
        ...config,
        metadata: {
          ...(metadata as Record<string, any>),
          uiPreview: nextPreview,
        },
      },
    },
  };
};

export class TaskTool extends BaseTool {
  constructor(
    private readonly taskService: TaskService,
    private readonly taskWebhookService: TaskWebhookService
  ) {
    super();
  }

  get id(): string {
    return 'p1_task';
  }

  get displayName(): string {
    return 'Task';
  }

  get description(): string {
    return 'Unified automation task management. Actions: create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, create_ephemeral_play_music_task, create_ephemeral_play_video_task, update, delete, clone, list, get, run, and webhook config.';
  }

  get shortDescription(): string {
    return 'Manage automation tasks and webhook config';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { action } = args;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, update, delete, clone, list, get, run'
      );
    }

    try {
      const typedAction = action as TaskAction;

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'create':
          return await this.createTask(args);
        case 'create_ephemeral_browser_link_task':
          return await this.createEphemeralBrowserLinkTask(args);
        case 'create_ephemeral_native_link_task':
          return await this.createEphemeralNativeLinkTask(args);
        case 'create_ephemeral_play_music_task':
          return await this.createEphemeralPlayMusicTask(args);
        case 'create_ephemeral_play_video_task':
          return await this.createEphemeralPlayVideoTask(args);
        case 'update':
          return await this.updateTask(args);
        case 'delete':
          return await this.deleteTask(args);
        case 'clone':
          return await this.cloneTask(args);
        case 'list':
          return await this.listTasks(args);
        case 'get':
          return await this.getTask(args);
        case 'run':
          return await this.runTask(args);
        case 'cancel':
          return await this.cancelTask(args);
        case 'list_runs':
          return await this.listTaskRuns(args);
        case 'get_run':
          return await this.getTaskRun(args);
        case 'record_run':
          return await this.recordTaskRun(args);
        case 'get_config':
          return await this.getWebhookConfig();
        case 'enable':
          return await this.enableWebhook();
        case 'disable':
          return await this.disableWebhook();
        case 'list_api_keys':
          return await this.listWebhookApiKeys();
        case 'create_api_key':
          return await this.createWebhookApiKey(args);
        case 'rename_api_key':
          return await this.renameWebhookApiKey(args);
        case 'delete_api_key':
          return await this.deleteWebhookApiKey(args);
        default:
          // TypeScript will error here if any TaskAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute task ${action}: ${message}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createTask(args: Record<string, any>): Promise<CallToolResult> {
    const { name, description, categories, status, trigger, sequence } = args;

    if (!name) {
      return this.createErrorResult('name is required for creating a new task.');
    }

    const imageUrl = parseOptionalNonEmptyString(args.imageUrl);
    const sequenceWithPreview =
      imageUrl && sequence
        ? applyTaskPreviewImage(sequence, {
            imageUrl,
            titleFallback: String(name),
            subtitleFallback: description ? String(description) : undefined,
          })
        : sequence;

    const payload: CreateTaskRequest = {
      name: String(name),
      description: description ? String(description) : undefined,
      categories: Array.isArray(categories) ? categories.map(String) : undefined,
      source: parseOptionalNonEmptyString(args.source),
      ...(typeof args.isSystemTask === 'boolean' ? { isSystemTask: args.isSystemTask } : {}),
      systemTaskKey: parseOptionalNonEmptyString(args.systemTaskKey),
      status: status as TaskStatus | undefined,
      trigger,
      sequence: sequenceWithPreview,
    };

    const task = await this.taskService.createTask(payload);
    return this.createSuccessResult(
      { success: true, action: 'create', task },
      `Task created (${task.status}): ${task.name} [${task.id}]`
    );
  }

  private async createEphemeralBrowserLinkTask(args: Record<string, any>): Promise<CallToolResult> {
    return this.createEphemeralLinkTask(args, { openMode: 'browser-tool' });
  }

  private async createEphemeralNativeLinkTask(args: Record<string, any>): Promise<CallToolResult> {
    return this.createEphemeralLinkTask(args, { openMode: 'native-browser' });
  }

  private async createEphemeralPlayMusicTask(args: Record<string, any>): Promise<CallToolResult> {
    return this.createEphemeralPlaybackTask(args, { mediaType: 'music' });
  }

  private async createEphemeralPlayVideoTask(args: Record<string, any>): Promise<CallToolResult> {
    return this.createEphemeralPlaybackTask(args, { mediaType: 'video' });
  }

  private resolveEphemeralExpiry(args: Record<string, any>): string {
    const explicit = typeof args.expiresAt === 'string' ? args.expiresAt.trim() : '';
    if (explicit) {
      const parsed = Date.parse(explicit);
      if (Number.isFinite(parsed)) {
        return new Date(parsed).toISOString();
      }
      throw new Error('expiresAt must be a valid ISO date/time string.');
    }

    const rawMinutes =
      typeof args.expiresInMinutes === 'number'
        ? args.expiresInMinutes
        : typeof args.expiresInMinutes === 'string'
          ? Number(args.expiresInMinutes)
          : NaN;
    const safeMinutes =
      Number.isFinite(rawMinutes) && rawMinutes > 0
        ? Math.min(Math.floor(rawMinutes), 60 * 24 * 30)
        : 60 * 24;
    return new Date(Date.now() + safeMinutes * 60_000).toISOString();
  }

  private async createEphemeralLinkTask(
    args: Record<string, any>,
    options: { openMode: 'browser-tool' | 'native-browser' }
  ): Promise<CallToolResult> {
    const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
    const actionName =
      options.openMode === 'native-browser'
        ? 'create_ephemeral_native_link_task'
        : 'create_ephemeral_browser_link_task';

    if (!rawUrl) {
      return this.createErrorResult(`url is required for ${actionName}.`);
    }

    let normalizedUrl: string;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return this.createErrorResult('url must use http:// or https:// for link tasks.');
      }
      normalizedUrl = parsed.toString();
    } catch {
      return this.createErrorResult('url must be a valid absolute URL.');
    }

    const titleRaw = typeof args.title === 'string' ? args.title.trim() : '';
    const sourceRaw = typeof args.source === 'string' ? args.source.trim() : '';
    const descriptionRaw = typeof args.description === 'string' ? args.description.trim() : '';
    const imageUrlRaw = typeof args.imageUrl === 'string' ? args.imageUrl.trim() : '';
    const openNow = args.openNow === true;
    const topicRaw = typeof args.topic === 'string' ? args.topic.trim().toLowerCase() : '';
    const expiresAt = this.resolveEphemeralExpiry(args);
    const weatherLocation =
      parseOptionalNonEmptyString(args.weatherLocation) ??
      parseOptionalNonEmptyString(args.location) ??
      parseOptionalNonEmptyString(args.weatherQuery) ??
      parseOptionalNonEmptyString(args.query);
    const weatherCondition =
      parseOptionalNonEmptyString(args.weatherCondition) ??
      parseOptionalNonEmptyString(args.condition);
    const weatherTemperature =
      parseOptionalNonEmptyString(args.weatherTemperature) ??
      parseOptionalNonEmptyString(args.temperature);
    const weatherHigh = parseOptionalNonEmptyString(args.weatherHigh);
    const weatherLow = parseOptionalNonEmptyString(args.weatherLow);
    const weatherDate =
      parseOptionalNonEmptyString(args.weatherDate) ??
      parseOptionalNonEmptyString(args.dateLabel) ??
      'Today';
    const weatherSummary = parseOptionalNonEmptyString(args.weatherSummary);

    const hostname = (() => {
      try {
        return new URL(normalizedUrl).hostname.replace(/^www\./i, '');
      } catch {
        return 'link';
      }
    })();

    const isWeatherTask =
      topicRaw === 'weather' ||
      /weather/i.test(hostname) ||
      /weather/i.test(sourceRaw) ||
      /weather/i.test(normalizedUrl);
    const weatherPrimary = weatherSummary
      ? weatherSummary
      : [weatherTemperature, weatherCondition].filter(Boolean).join(', ');
    const weatherRange = [
      weatherHigh ? `H ${weatherHigh}` : '',
      weatherLow ? `L ${weatherLow}` : '',
    ]
      .filter(Boolean)
      .join(' / ');
    const weatherDetail = [weatherPrimary, weatherRange].filter(Boolean).join(' • ');
    const weatherLocationLabel = weatherLocation || 'Local';
    const weatherTitleFallback = weatherDetail
      ? `${weatherLocationLabel} ${weatherDate}: ${weatherDetail}`
      : `${weatherLocationLabel} ${weatherDate} Weather`;
    const weatherSubtitleFallback = weatherDetail
      ? `${weatherDate} • ${weatherDetail}`
      : `${weatherDate} weather details`;

    const name =
      titleRaw || (isWeatherTask ? truncateLabel(weatherTitleFallback, 96) : `Open ${hostname}`);
    const description =
      descriptionRaw || (isWeatherTask ? weatherSubtitleFallback : `Open ${normalizedUrl}`);
    const categories = [
      'ephemeral',
      options.openMode === 'native-browser' ? 'native-link' : 'browser-link',
      ...(topicRaw ? [topicRaw] : []),
      ...(sourceRaw ? [sourceRaw] : []),
    ];

    const task = await this.taskService.createTask({
      name,
      description,
      categories,
      status: 'draft',
      trigger: [
        {
          type: 'scenario',
          scenarioId: 'ephemeral-browser-link',
          initialInput: {
            url: normalizedUrl,
          },
        },
      ],
      sequence: {
        tool: {
          id: `open-link-${Date.now()}`,
          type: 'call-tool',
          label: 'Open browser link',
          description:
            options.openMode === 'native-browser'
              ? 'Open an ephemeral link in the native browser.'
              : 'Open an ephemeral browser link.',
          config: {
            toolId:
              options.openMode === 'native-browser' ? 'native_browser_open_url' : 'p1_browser',
            arguments:
              options.openMode === 'native-browser'
                ? {
                    url: normalizedUrl,
                  }
                : {
                    action: 'navigate',
                    url: normalizedUrl,
                    openInBackground: false,
                    background: false,
                    active: true,
                  },
            metadata: {
              taskExecution: {
                openWindowedChat: false,
                autoApproveTools: true,
              },
              taskLifecycle: {
                ephemeral: true,
                expiresAt,
              },
              uiPreview: {
                kind: 'article',
                title: titleRaw || undefined,
                subtitle:
                  descriptionRaw ||
                  (isWeatherTask ? weatherSubtitleFallback : sourceRaw) ||
                  undefined,
                imageUrl: imageUrlRaw || undefined,
                url: normalizedUrl,
                source: sourceRaw || undefined,
                topic: topicRaw || undefined,
              },
            },
          },
        },
      },
    });

    let runId: string | undefined;
    if (openNow) {
      const scheduler = container.resolve(TaskSchedulerService);
      const runResult = await scheduler.runTaskNow(task.id, {
        triggerSource: 'manual',
      });
      runId = runResult.runId;
    }

    return this.createSuccessResult(
      {
        success: true,
        action: actionName,
        taskId: task.id,
        task,
        expiresAt,
        ...(runId ? { runId } : {}),
      },
      `Ephemeral link task created: ${task.name} [${task.id}]`
    );
  }

  private async createEphemeralPlaybackTask(
    args: Record<string, any>,
    options: { mediaType: 'music' | 'video' }
  ): Promise<CallToolResult> {
    const actionName =
      options.mediaType === 'music'
        ? 'create_ephemeral_play_music_task'
        : 'create_ephemeral_play_video_task';
    const rawUrl =
      parseOptionalNonEmptyString(args.url) ??
      (options.mediaType === 'music'
        ? parseOptionalNonEmptyString(args.spotifyTrackUrl)
        : undefined);
    const rawPath = parseOptionalNonEmptyString(args.path);

    if (!rawUrl && !rawPath) {
      return this.createErrorResult(`${actionName} requires either path or url.`);
    }

    let normalizedUrl: string | undefined;
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return this.createErrorResult(`${actionName} url must use http:// or https://.`);
        }
        normalizedUrl = parsed.toString();
      } catch {
        return this.createErrorResult(`${actionName} url must be a valid absolute URL.`);
      }
    }

    const titleRaw = parseOptionalNonEmptyString(args.title);
    const descriptionRaw = parseOptionalNonEmptyString(args.description);
    const imageUrlRaw = parseOptionalNonEmptyString(args.imageUrl);
    const sourceRaw = parseOptionalNonEmptyString(args.source);
    const topicRaw =
      parseOptionalNonEmptyString(args.topic)?.toLowerCase() ??
      (options.mediaType === 'music' ? 'music' : 'video');
    const openNow = args.openNow === true;
    const expiresAt = this.resolveEphemeralExpiry(args);
    const playbackPath = rawPath ?? '';

    const hostname = normalizedUrl
      ? (() => {
          try {
            return new URL(normalizedUrl).hostname.replace(/^www\./i, '');
          } catch {
            return options.mediaType;
          }
        })()
      : undefined;
    const fileName =
      playbackPath.split(/[\\/]/).filter(Boolean).pop() ?? `${options.mediaType}-file`;

    const name =
      titleRaw ||
      (normalizedUrl
        ? options.mediaType === 'music'
          ? `Play ${hostname || 'music'}`
          : `Watch ${hostname || 'video'}`
        : options.mediaType === 'music'
          ? `Play ${fileName}`
          : `Watch ${fileName}`);
    const description =
      descriptionRaw ||
      (normalizedUrl
        ? `Open ${normalizedUrl}`
        : options.mediaType === 'music'
          ? `Play local audio: ${playbackPath}`
          : `Play local video: ${playbackPath}`);

    const categories = [
      'ephemeral',
      'playback',
      options.mediaType,
      ...(normalizedUrl ? ['native-link'] : ['in-app-player']),
      ...(topicRaw ? [topicRaw] : []),
      ...(sourceRaw ? [sourceRaw] : []),
    ];

    const toolId = normalizedUrl ? 'native_browser_open_url' : 'p1_system';
    const toolArguments = normalizedUrl
      ? {
          url: normalizedUrl,
        }
      : {
          action: options.mediaType === 'music' ? 'play_audio' : 'play_video',
          path: playbackPath,
          copy_to_session: true,
          ...(options.mediaType === 'video' &&
          typeof args.subtitlePath === 'string' &&
          args.subtitlePath.trim().length > 0
            ? { subtitle_path: args.subtitlePath.trim() }
            : {}),
          ...(options.mediaType === 'video' &&
          Array.isArray(args.subtitlePaths) &&
          args.subtitlePaths.some(
            (value: unknown) => typeof value === 'string' && value.trim().length > 0
          )
            ? {
                subtitle_paths: args.subtitlePaths.filter(
                  (value: unknown): value is string =>
                    typeof value === 'string' && value.trim().length > 0
                ),
              }
            : {}),
        };

    const task = await this.taskService.createTask({
      name: truncateLabel(name, 96),
      description,
      categories,
      status: 'draft',
      trigger: [
        {
          type: 'scenario',
          scenarioId: `ephemeral-${options.mediaType}-playback`,
          initialInput: normalizedUrl ? { url: normalizedUrl } : { path: playbackPath },
        },
      ],
      sequence: {
        tool: {
          id: `play-${options.mediaType}-${Date.now()}`,
          type: 'call-tool',
          label: options.mediaType === 'music' ? 'Play music' : 'Play video',
          description: normalizedUrl
            ? `Open ${options.mediaType} playback in the native browser.`
            : `Play ${options.mediaType} in the built-in media player.`,
          config: {
            toolId,
            arguments: toolArguments,
            metadata: {
              taskExecution: {
                openWindowedChat: false,
                autoApproveTools: true,
              },
              taskLifecycle: {
                ephemeral: true,
                expiresAt,
              },
              uiPreview: {
                kind: options.mediaType === 'music' ? 'music' : 'video',
                title: titleRaw || undefined,
                subtitle: descriptionRaw || sourceRaw || undefined,
                imageUrl: imageUrlRaw || undefined,
                ...(normalizedUrl ? { url: normalizedUrl } : {}),
                ...(playbackPath ? { path: playbackPath } : {}),
                source: sourceRaw || undefined,
                topic: topicRaw || undefined,
                mediaType: options.mediaType,
              },
            },
          },
        },
      },
    });

    let runId: string | undefined;
    if (openNow) {
      const scheduler = container.resolve(TaskSchedulerService);
      const runResult = await scheduler.runTaskNow(task.id, {
        triggerSource: 'manual',
      });
      runId = runResult.runId;
    }

    return this.createSuccessResult(
      {
        success: true,
        action: actionName,
        taskId: task.id,
        task,
        expiresAt,
        ...(runId ? { runId } : {}),
      },
      `Ephemeral playback task created: ${task.name} [${task.id}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId, ...updates } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for update action');
    }

    const existingTask = await this.taskService.getTask(taskId);
    if (!existingTask) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (!isTaskAccessibleForReference(existingTask, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    // Filter out action from updates
    const { action: _, ...cleanUpdates } = updates;

    const updateRequest: UpdateTaskRequest = {};
    if (cleanUpdates.name !== undefined) updateRequest.name = String(cleanUpdates.name);
    if (cleanUpdates.description !== undefined)
      updateRequest.description = String(cleanUpdates.description);
    if (Array.isArray(cleanUpdates.categories))
      updateRequest.categories = cleanUpdates.categories.map(String);
    if (cleanUpdates.source !== undefined)
      updateRequest.source = parseOptionalNonEmptyString(cleanUpdates.source);
    if (typeof cleanUpdates.isSystemTask === 'boolean')
      updateRequest.isSystemTask = cleanUpdates.isSystemTask;
    if (cleanUpdates.systemTaskKey !== undefined)
      updateRequest.systemTaskKey = parseOptionalNonEmptyString(cleanUpdates.systemTaskKey);
    if (cleanUpdates.status !== undefined) updateRequest.status = cleanUpdates.status as TaskStatus;
    if (cleanUpdates.trigger !== undefined) updateRequest.trigger = cleanUpdates.trigger;
    if (cleanUpdates.sequence !== undefined) updateRequest.sequence = cleanUpdates.sequence;
    if (Object.prototype.hasOwnProperty.call(cleanUpdates, 'imageUrl')) {
      const imageUrl = parseOptionalNonEmptyString(cleanUpdates.imageUrl);
      const sourceSequence =
        cleanUpdates.sequence !== undefined ? cleanUpdates.sequence : existingTask.sequence;
      if (sourceSequence) {
        updateRequest.sequence = imageUrl
          ? (applyTaskPreviewImage(sourceSequence, {
              imageUrl,
              titleFallback:
                cleanUpdates.name !== undefined ? String(cleanUpdates.name) : existingTask.name,
              subtitleFallback:
                cleanUpdates.description !== undefined
                  ? String(cleanUpdates.description)
                  : existingTask.description,
            }) as UpdateTaskRequest['sequence'])
          : (clearTaskPreviewImage(sourceSequence) as UpdateTaskRequest['sequence']);
      }
    }
    if (cleanUpdates.nextRunAt !== undefined) {
      updateRequest.nextRunAt =
        cleanUpdates.nextRunAt === null ? null : String(cleanUpdates.nextRunAt);
    }

    if (Object.keys(updateRequest).length === 0) {
      return this.createErrorResult('Provide at least one field to update.');
    }

    const task = await this.taskService.updateTask(taskId, updateRequest);
    return this.createSuccessResult(
      { success: true, action: 'update', task },
      `Task updated (${task.status}): ${task.name} [${task.id}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // DELETE
  // ─────────────────────────────────────────────────────────────

  private async deleteTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for delete action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (!isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    await this.taskService.deleteTask(taskId);
    return this.createSuccessResult(
      { success: true, action: 'delete', taskId },
      `Task deleted: ${task.name || taskId}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneTask(args: Record<string, any>): Promise<CallToolResult> {
    const { cloneFrom, ...overrides } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourceTask = await this.taskService.getTask(cloneFrom);
    if (!sourceTask) {
      return this.createErrorResult(`Source task not found: ${cloneFrom}`);
    }
    if (!isTaskAccessibleForReference(sourceTask, scopedReferenceId)) {
      return this.createErrorResult(`Source task not found: ${cloneFrom}`);
    }

    // Filter out action from overrides
    const { action: _, ...cleanOverrides } = overrides;

    const mergedConfig = deepMergeWithNull(
      {
        name: sourceTask.name,
        description: sourceTask.description,
        categories: sourceTask.categories,
        status: sourceTask.status,
        trigger: sourceTask.trigger,
        sequence: sourceTask.sequence,
      },
      {
        ...cleanOverrides,
        name: cleanOverrides.name ?? `${sourceTask.name} (Copy)`,
      }
    );

    const payload: CreateTaskRequest = {
      name: String(mergedConfig.name),
      description: mergedConfig.description ? String(mergedConfig.description) : undefined,
      categories: Array.isArray(mergedConfig.categories)
        ? mergedConfig.categories.map(String)
        : undefined,
      status: (cleanOverrides.status ?? sourceTask.status) as TaskStatus | undefined,
      trigger: mergedConfig.trigger,
      sequence: mergedConfig.sequence,
    };

    const task = await this.taskService.createTask(payload);
    return this.createSuccessResult(
      { success: true, action: 'clone', task, clonedFrom: cloneFrom },
      `Task cloned (${task.status}): ${task.name} [${task.id}]\nCloned from: ${sourceTask.name} [${cloneFrom}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST
  // ─────────────────────────────────────────────────────────────

  private async listTasks(args: Record<string, any>): Promise<CallToolResult> {
    const scopedReferenceId = getScopedReferenceId(args);
    const statusFilter = args.status as TaskStatus | undefined;
    const search = typeof args.search === 'string' ? args.search.toLowerCase().trim() : '';

    const tasks = await this.taskService.listTasks();
    const filtered = tasks.filter(task => {
      if (!isTaskAccessibleForReference(task, scopedReferenceId)) {
        return false;
      }
      const matchesStatus = statusFilter ? task.status === statusFilter : true;
      if (!matchesStatus) return false;
      if (!search) return true;
      return (
        (task.name || '').toLowerCase().includes(search) ||
        (task.description || '').toLowerCase().includes(search)
      );
    });

    return this.createSuccessResult(
      { success: true, action: 'list', tasks: filtered },
      this.formatListSummary(filtered)
    );
  }

  // ─────────────────────────────────────────────────────────────
  // GET
  // ─────────────────────────────────────────────────────────────

  private async getTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for get action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (!isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    return this.createSuccessResult(
      { success: true, action: 'get', task },
      this.formatTaskSummary(task)
    );
  }

  // ─────────────────────────────────────────────────────────────
  // RUN
  // ─────────────────────────────────────────────────────────────

  private async runTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for run action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task || !isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const scheduler = container.resolve(TaskSchedulerService);
    const triggerSource = args.triggerSource === 'scenario' ? 'scenario' : 'manual';

    const topLevelAgentId =
      typeof args.agentId === 'string' && args.agentId.trim().length > 0
        ? args.agentId.trim()
        : undefined;
    const topLevelSessionId =
      typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : undefined;
    const topLevelProvider =
      typeof args.provider === 'string' && args.provider.trim().length > 0
        ? args.provider.trim()
        : undefined;

    const baseToolArguments =
      args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? (args.arguments as Record<string, unknown>)
        : undefined;
    const runtimeParameters =
      args.parameters && typeof args.parameters === 'object' && !Array.isArray(args.parameters)
        ? (args.parameters as Record<string, unknown>)
        : undefined;
    const toolArguments = {
      ...(baseToolArguments ?? {}),
      ...(topLevelProvider ? { provider: topLevelProvider } : {}),
    };
    const executionContext =
      args.executionContext &&
      typeof args.executionContext === 'object' &&
      !Array.isArray(args.executionContext)
        ? (args.executionContext as Record<string, unknown>)
        : undefined;

    const runtime = {
      ...(runtimeParameters ? { parameters: runtimeParameters } : {}),
      ...(toolArguments ? { toolArguments } : {}),
      toolExecutionContext: {
        ...(typeof executionContext?.agentId === 'string'
          ? { agentId: executionContext.agentId }
          : {}),
        ...(typeof executionContext?.sessionId === 'string'
          ? { sessionId: executionContext.sessionId }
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
        ...(topLevelAgentId ? { agentId: topLevelAgentId } : {}),
        ...(topLevelSessionId ? { sessionId: topLevelSessionId } : {}),
      },
    };

    const hasToolArguments = Object.keys(toolArguments).length > 0;
    const hasRuntimeContext = Object.keys(runtime.toolExecutionContext).length > 0;

    const runResult = await scheduler.runTaskNow(taskId, {
      triggerSource,
      ...(args.eventPayload !== undefined || args.eventType !== undefined
        ? {
            triggerEvent: {
              eventType: typeof args.eventType === 'string' ? args.eventType : undefined,
              payload: args.eventPayload,
            },
          }
        : {}),
      ...(hasToolArguments || hasRuntimeContext
        ? {
            runtime: {
              ...(hasToolArguments ? { toolArguments } : {}),
              ...(hasRuntimeContext ? { toolExecutionContext: runtime.toolExecutionContext } : {}),
            },
          }
        : {}),
    });

    const run = await this.taskService.getTaskRunDetail(taskId, runResult.runId);
    const runRecord =
      run?.run && typeof run.run === 'object' && !Array.isArray(run.run)
        ? (run.run as Record<string, unknown>)
        : null;
    const actionSnapshot =
      runRecord?.actionSnapshot &&
      typeof runRecord.actionSnapshot === 'object' &&
      !Array.isArray(runRecord.actionSnapshot)
        ? (runRecord.actionSnapshot as Record<string, unknown>)
        : null;
    const workflowContext =
      actionSnapshot?.workflowContext &&
      typeof actionSnapshot.workflowContext === 'object' &&
      !Array.isArray(actionSnapshot.workflowContext)
        ? (actionSnapshot.workflowContext as Record<string, unknown>)
        : null;
    const resolvedSessionId = parseOptionalNonEmptyString(
      workflowContext?.sessionId ?? runRecord?.sessionId
    );

    return this.createSuccessResult({
      success: true,
      action: 'run',
      taskId,
      runId: runResult.runId,
      run: run?.run,
      ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    });
  }

  // ─────────────────────────────────────────────────────────────
  // CANCEL
  // ─────────────────────────────────────────────────────────────

  private async cancelTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for cancel action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task || !isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const scheduler = container.resolve(TaskSchedulerService);
    const cancelled = scheduler.requestCancel(taskId);

    return this.createSuccessResult({
      success: true,
      action: 'cancel',
      taskId,
      cancelled,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RUNS
  // ─────────────────────────────────────────────────────────────

  private async listTaskRuns(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for list_runs action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task || !isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const runs = await this.taskService.getTaskRunList(taskId);
    return this.createSuccessResult({
      success: true,
      action: 'list_runs',
      taskId,
      runs: runs.runs ?? runs,
    });
  }

  private async getTaskRun(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId, runId } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for get_run action');
    }
    if (!runId) {
      return this.createErrorResult('runId is required for get_run action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task || !isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const run = await this.taskService.getTaskRunDetail(taskId, runId);
    if (!run) {
      return this.createErrorResult(`Task run not found: ${taskId}/${runId}`);
    }

    return this.createSuccessResult({
      success: true,
      action: 'get_run',
      taskId,
      run,
    });
  }

  private async recordTaskRun(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId, run } = args;
    const scopedReferenceId = getScopedReferenceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for record_run action');
    }
    if (!run || typeof run !== 'object') {
      return this.createErrorResult('run payload is required for record_run action');
    }

    const payload = run as Partial<TaskRunDetail> & { status: TaskRunDetail['status'] };
    if (!payload.status) {
      return this.createErrorResult('run.status is required for record_run action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task || !isTaskAccessibleForReference(task, scopedReferenceId)) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const recorded = await this.taskService.recordTaskRun(taskId, payload);
    return this.createSuccessResult({
      success: true,
      action: 'record_run',
      taskId,
      run: recorded,
    });
  }

  private async getWebhookConfig(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.getConfig();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async enableWebhook(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.enable();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async disableWebhook(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.disable();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async listWebhookApiKeys(): Promise<CallToolResult> {
    const keys = await this.taskWebhookService.listApiKeys();
    return this.createSuccessResult({ success: true, keys });
  }

  private async createWebhookApiKey(args: Record<string, any>): Promise<CallToolResult> {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name) {
      return this.createErrorResult('name is required to create an API key');
    }
    const key = await this.taskWebhookService.createApiKey(name);
    return this.createSuccessResult({ success: true, key });
  }

  private async renameWebhookApiKey(args: Record<string, any>): Promise<CallToolResult> {
    const keyId = typeof args.keyId === 'string' ? args.keyId.trim() : '';
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!keyId) {
      return this.createErrorResult('keyId is required to rename an API key');
    }
    if (!name) {
      return this.createErrorResult('name is required to rename an API key');
    }
    const key = await this.taskWebhookService.renameApiKey(keyId, name);
    return this.createSuccessResult({ success: true, key });
  }

  private async deleteWebhookApiKey(args: Record<string, any>): Promise<CallToolResult> {
    const keyId = typeof args.keyId === 'string' ? args.keyId.trim() : '';
    if (!keyId) {
      return this.createErrorResult('keyId is required to delete an API key');
    }
    const deleted = await this.taskWebhookService.deleteApiKey(keyId);
    return this.createSuccessResult({ success: true, deleted });
  }

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  private formatListSummary(tasks: Task[]): string {
    if (tasks.length === 0) {
      return 'No tasks matched the requested filters.';
    }

    const describeSchedule = (triggers?: Record<string, any>[]) => {
      const timeTrigger = Array.isArray(triggers)
        ? triggers.find(trigger => trigger?.type === 'time')
        : null;
      if (timeTrigger?.timeOfDay) {
        return `${timeTrigger.frequency || 'once'} @ ${timeTrigger.timeOfDay}`;
      }
      if (timeTrigger?.frequency) {
        return timeTrigger.frequency;
      }
      if (Array.isArray(triggers) && triggers.length > 0) {
        return triggers[0]?.type || 'custom trigger';
      }
      return 'custom trigger';
    };

    const lines = tasks.map(task => {
      const schedule = describeSchedule(task.trigger as Record<string, any>[]);
      return `- ${task.name || 'Untitled task'} (${task.status}) - ${schedule} [${task.id}]`;
    });

    return ['Tasks found:', ...lines].join('\n');
  }

  private formatTaskSummary(task: Task): string {
    const timeTrigger = Array.isArray(task.trigger)
      ? (task.trigger.find(trigger => trigger?.type === 'time') as Record<string, any> | undefined)
      : undefined;
    const schedule = timeTrigger?.timeOfDay
      ? `${timeTrigger.frequency || 'once'} @ ${timeTrigger.timeOfDay} ${timeTrigger.timezone || 'UTC'}`
      : timeTrigger?.frequency || 'custom trigger';

    return [
      `Task: ${task.name || task.id} (${task.status})`,
      task.description ? `Description: ${task.description}` : undefined,
      `Schedule: ${schedule}`,
      `Next run: ${task.nextRunAt || 'unscheduled'}`,
      `Categories: ${(task.categories || []).join(', ') || 'none'}`,
    ]
      .filter(Boolean)
      .join('\n');
  }
}
