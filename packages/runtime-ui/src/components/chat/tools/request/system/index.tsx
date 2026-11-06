// Additional system request components - inline for efficiency
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  Download,
  Eye,
  GitCompare,
  Key,
  Link,
  List,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';

import {
  ExecuteToolsBatchIcons,
  buildExecuteToolsBatchIconItems,
} from '../../../shared/ExecuteToolsBatchIcons';
import { buildExecuteToolsChildren } from '../../../shared/executeToolsModel';
import { normalizeToolIdentifier } from '../../../toolIdentifiers';
import {
  BaseRequestPreview,
  CodeBlock,
  KeyValueRow,
  RequestHeader,
} from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

export { AddTodosRequest } from './AddTodosRequest';
export { CustomToolRequest } from './CustomToolRequest';
export { MarkTodoDoneRequest } from './MarkTodoDoneRequest';
export { ViewTodosRequest } from './ViewTodosRequest';
export { WaitRequest } from './WaitRequest';

const truncateText = (value: string, maxLength: number) =>
  value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;

const formatInlineValue = (value: unknown, maxLength = 180) => {
  if (value === null || value === undefined || value === '') return null;
  let text = '';
  if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  const normalized = text.replace(/\n/g, '\\n');
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized;
};

const formatJsonBlock = (value: unknown, maxLength = 1400) => {
  if (value === null || value === undefined || value === '') return null;
  try {
    const json = JSON.stringify(value, null, 2);
    if (!json) return null;
    return json.length > maxLength ? `${json.slice(0, maxLength)}...` : json;
  } catch {
    return String(value);
  }
};

const KeyValueGrid = ({
  rows,
}: {
  rows: Array<{ label: string; value?: unknown; mono?: boolean }>;
}) => {
  const items = rows
    .map(row => ({
      ...row,
      displayValue: formatInlineValue(row.value),
    }))
    .filter(row => row.displayValue);

  if (items.length === 0) return null;

  return (
    <div className="grid grid-cols-[90px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px]">
      {items.map(row => (
        <div key={row.label} className="contents">
          <div className="text-slate-500 truncate">{row.label}</div>
          <div className={`text-slate-300 text-right break-words ${row.mono ? 'font-mono' : ''}`}>
            {row.displayValue}
          </div>
        </div>
      ))}
    </div>
  );
};

const extractToolScript = (args: Record<string, unknown>): string | null => {
  if (typeof args.script === 'string' && args.script.trim()) {
    return args.script;
  }

  const proposedTool =
    args.proposedTool && typeof args.proposedTool === 'object'
      ? (args.proposedTool as Record<string, unknown>)
      : null;

  const files =
    proposedTool?.files && typeof proposedTool.files === 'object'
      ? (proposedTool.files as Record<string, unknown>)
      : null;

  if (!files) return null;

  const mainScript = files['main.sh'];
  if (typeof mainScript === 'string' && mainScript.trim()) {
    return mainScript;
  }

  const firstScript = Object.values(files).find(
    value => typeof value === 'string' && value.trim().length > 0
  );
  return typeof firstScript === 'string' ? firstScript : null;
};

// p1_system respond_to_user
export const FinalizeMessageRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const finalMessage = args.finalMessage as string | undefined;
  const summary = args.summary as string | undefined;
  const displayText = finalMessage || summary;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.finalizeMessage')} reason={reason} />
      {displayText && <div className="text-[10px] text-slate-400">{displayText}</div>}
    </div>
  );
});
FinalizeMessageRequest.displayName = 'FinalizeMessageRequest';

// p1_system set_chat_title (user-facing: Initialize Task)
export const InitializeTaskRequest = memo(({ args }: ToolRequestProps) => {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  return (
    <div className="space-y-1.5">
      <RequestHeader title="Initialize Task" />
      {title && (
        <div className="text-[10px] text-slate-400">
          <span className="font-medium text-slate-300">Task Title:</span> “{title}”
        </div>
      )}
    </div>
  );
});
InitializeTaskRequest.displayName = 'InitializeTaskRequest';

// p1_system with action: speak
export const SpeakRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const text = args.text as string | undefined;
  const voice = args.voice as string | undefined;
  const language = args.language as string | undefined;
  const gender = args.gender as string | undefined;
  const accent = args.accent as string | undefined;
  const speed = args.speed as number | undefined;
  const saveToFile = args.save_to_file as boolean | undefined;
  const outputPath = args.output_path as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader
        title={`${t('toolRequest.speak')}${voice ? ` (${voice})` : ''}`}
        reason={reason}
      />
      {text && (
        <div className="text-[10px] text-slate-400">
          "{text.slice(0, 80)}
          {text.length > 80 ? '...' : ''}"
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.voice'), value: voice },
          { label: t('toolRequest.labels.language'), value: language },
          { label: t('toolRequest.labels.gender'), value: gender },
          { label: t('toolRequest.labels.accent'), value: accent },
          { label: t('toolRequest.labels.speed'), value: speed },
          { label: t('toolRequest.labels.saveFile'), value: saveToFile },
          { label: t('toolRequest.labels.output'), value: outputPath, mono: true },
        ]}
      />
    </div>
  );
});
SpeakRequest.displayName = 'SpeakRequest';

const isAlwaysHiddenExecuteToolsCall = (call: Record<string, unknown>): boolean => {
  const toolName =
    typeof call.name === 'string' && call.name.trim().length > 0
      ? call.name.trim()
      : typeof call.toolName === 'string' && call.toolName.trim().length > 0
        ? call.toolName.trim()
        : '';
  const normalizedToolId = normalizeToolIdentifier(toolName);
  const args =
    call.arguments && typeof call.arguments === 'object'
      ? (call.arguments as Record<string, unknown>)
      : call.parameters && typeof call.parameters === 'object'
        ? (call.parameters as Record<string, unknown>)
        : null;
  const action =
    typeof args?.action === 'string'
      ? args.action.trim().toLowerCase()
      : normalizedToolId.startsWith('p1_system_')
        ? normalizedToolId.slice('p1_system_'.length)
        : '';

  if (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) {
    return action === 'view_tool_result' || action === 'view_action_input_schema';
  }
  return false;
};

// p1_system action: execute_tools
export const ExecuteToolsRequest = memo(({ args, _meta }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const rawCalls = Array.isArray(args.calls)
    ? (args.calls as unknown[])
    : Array.isArray(args.tools)
      ? (args.tools as unknown[])
      : [];
  const callRecords = rawCalls
    .map(call => (call && typeof call === 'object' ? (call as Record<string, unknown>) : null))
    .filter((call): call is Record<string, unknown> => Boolean(call))
    .filter(call => !isAlwaysHiddenExecuteToolsCall(call));
  const approvalStatus =
    typeof _meta?.approvalStatus === 'string'
      ? _meta.approvalStatus.trim().toLowerCase()
      : typeof (args as Record<string, unknown>).approvalStatus === 'string'
        ? ((args as Record<string, unknown>).approvalStatus as string).trim().toLowerCase()
        : '';
  const pendingApprovalOnlyCalls = callRecords.filter(
    call => call.requiresApproval === true || call.requires_approval === true
  );
  const displayCalls =
    approvalStatus === 'pending' && pendingApprovalOnlyCalls.length > 0
      ? pendingApprovalOnlyCalls
      : callRecords;
  const count = displayCalls.length;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const groupedToolIconItems = buildExecuteToolsBatchIconItems(
    buildExecuteToolsChildren(
      {
        toolName: 'p1_system',
        toolId: 'p1_system_execute_tools',
        arguments: { calls: displayCalls },
        timestamp: Date.now(),
      } as any,
      0,
      Date.now()
    )
  );
  const toolNames = displayCalls
    .map(tool => {
      if (!tool) {
        return null;
      }
      if (typeof tool.name === 'string' && tool.name.trim().length > 0) {
        return tool.name.trim();
      }
      if (typeof tool.toolName === 'string' && tool.toolName.trim().length > 0) {
        return tool.toolName.trim();
      }
      return null;
    })
    .filter((name): name is string => Boolean(name));
  return (
    <div className="space-y-2 rounded border border-blue-900/50 bg-blue-950/20 p-2">
      <div className="flex items-start justify-between gap-2">
        <RequestHeader title={t('toolRequest.executeTools', { count })} reason={reason} />
        {groupedToolIconItems.length > 0 ? (
          <ExecuteToolsBatchIcons
            items={groupedToolIconItems}
            totalCount={groupedToolIconItems.length}
            avatarClassName="inline-flex h-5 w-5 items-center justify-center rounded-full border border-black bg-white text-black"
            overflowClassName="ml-1 text-[10px] text-blue-200"
          />
        ) : null}
      </div>
      {toolNames.length > 0 && (
        <div className="flex flex-wrap gap-1 text-[9px]">
          {toolNames.slice(0, 8).map(name => (
            <span
              key={name}
              className="rounded-full border border-blue-500/20 bg-blue-500/10 px-1.5 py-0.5 text-blue-200"
            >
              {name}
            </span>
          ))}
          {toolNames.length > 8 && (
            <span className="text-[9px] text-slate-500">
              {t('common.plusMore', { count: toolNames.length - 8 })}
            </span>
          )}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.count'), value: count }]} />
    </div>
  );
});
ExecuteToolsRequest.displayName = 'ExecuteToolsRequest';

// p1_system action: list_tools
export const ListToolsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const provider = args.provider as string | undefined;
  const category = args.category as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-2 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      <RequestHeader
        title={`${t('toolRequest.listTools')}${provider ? ` (${provider})` : ''}`}
        reason={reason}
      />
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.provider'), value: provider },
          { label: t('toolRequest.labels.category'), value: category },
        ]}
      />
    </div>
  );
});
ListToolsRequest.displayName = 'ListToolsRequest';

// p1_system_update_system
export const UpdateSystemRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <RefreshCw size={14} />
        <span className="font-medium text-sm">
          {t('toolRequest.systemUpdate', { action: action || 'check' })}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
UpdateSystemRequest.displayName = 'UpdateSystemRequest';

// Publishing
export const CreateApiKeyRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const employeeId = args.employeeId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-amber-900/60 bg-amber-950/20 p-3">
      <div className="flex items-center gap-2 text-amber-200">
        <Key size={14} />
        <span className="font-medium text-sm">{t('toolRequest.createApiKey')}</span>
        {name && <span className="text-[11px] font-mono text-amber-200/70">{name}</span>}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.name'), value: name },
          { label: t('toolRequest.labels.agent'), value: employeeId, mono: true },
        ]}
      />
    </div>
  );
});
CreateApiKeyRequest.displayName = 'CreateApiKeyRequest';

export const PublishPublicChatRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const employeeId = args.employeeId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Upload size={14} />
        <span className="font-medium text-sm">{t('toolRequest.publishPublicChat')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {employeeId && (
        <div className="rounded-md border border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {employeeId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
PublishPublicChatRequest.displayName = 'PublishPublicChatRequest';

export const UnpublishPublicChatRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const employeeId = args.employeeId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Download size={14} />
        <span className="font-medium text-sm">{t('toolRequest.unpublishPublicChat')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {employeeId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {employeeId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
UnpublishPublicChatRequest.displayName = 'UnpublishPublicChatRequest';

export const ViewSessionRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const sessionId = args.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.viewSession')}</span>
      </div>
      {sessionId && (
        <div className="text-xs text-slate-500">
          {t('toolRequest.labels.session')}: {sessionId}
        </div>
      )}
    </div>
  );
});
ViewSessionRequest.displayName = 'ViewSessionRequest';

export const PreviewAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const employeeId = args.employeeId as string | undefined;
  const url = args.url as string | undefined;
  const ownerId = args.ownerId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Eye size={14} className="text-purple-400" />}
      title={t('toolRequest.previewAgent')}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.shareUrl'), value: url, mono: true },
          { label: t('toolRequest.labels.ownerId'), value: ownerId, mono: true },
          { label: t('toolRequest.labels.publicId'), value: employeeId, mono: true },
        ]}
      />
    </BaseRequestPreview>
  );
});
PreviewAgentRequest.displayName = 'PreviewAgentRequest';

// Task management
export const CreateOrUpdateTaskRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const taskId = args.taskId as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const name = args.name as string | undefined;
  const description = args.description as string | undefined;
  const categories = Array.isArray(args.categories) ? args.categories : undefined;
  const status = args.status as string | undefined;
  const trigger = args.trigger;
  const sequence = args.sequence;
  const nextRunAt = args.nextRunAt as string | undefined;
  const search = args.search as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const objective = typeof args.objective === 'string' ? args.objective.trim() : '';
  const followUp = typeof args.message === 'string' ? args.message.trim() : '';
  const continuationTaskId =
    typeof args.task_id === 'string' ? args.task_id : (args.taskId as string | undefined);
  const continuationSessionId =
    typeof args.session_id === 'string' ? args.session_id : (args.sessionId as string | undefined);
  const triggerJson = formatJsonBlock(trigger, 1000);
  const sequenceJson = formatJsonBlock(sequence, 1000);
  if (action === 'continue') {
    return (
      <div className="space-y-1.5">
        <RequestHeader icon={<Search size={12} />} title="Search Existing Tasks" />
        {(objective || (categories && categories.length > 0)) && (
          <div className="space-y-1 rounded-md border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px]">
            <div className="font-medium text-muted-foreground">Search terms</div>
            {objective ? (
              <div className="line-clamp-3 whitespace-pre-wrap text-foreground">{objective}</div>
            ) : null}
            {categories && categories.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {categories.map(category => (
                  <span
                    key={category as string}
                    className="rounded border border-border/70 bg-background/70 px-1.5 py-0.5 text-[9px] text-muted-foreground"
                  >
                    {String(category)}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        )}
        {followUp && followUp !== objective ? (
          <KeyValueRow label="Follow-up message" value={followUp} />
        ) : null}
        <KeyValueGrid
          rows={[
            { label: 'Exact task filter', value: continuationTaskId, mono: true },
            { label: 'Exact session filter', value: continuationSessionId, mono: true },
          ]}
        />
      </div>
    );
  }
  const title =
    action === 'create_ephemeral_browser_link_task' ||
    action === 'create_ephemeral_native_link_task'
      ? 'Create Link Task'
      : action === 'clone'
        ? t('toolRequest.cloneTask')
        : taskId
          ? t('toolRequest.updateTask')
          : t('toolRequest.createTask');
  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-border/70 bg-muted/25 p-3 break-words text-[10px] leading-[14px] text-foreground">
      <div className="flex flex-wrap items-center gap-2 text-foreground">
        {action === 'continue' ? (
          <RefreshCw size={14} className="animate-spin" />
        ) : (
          <Plus size={14} />
        )}
        <span className="font-medium text-[11px] leading-[14px]">{title}</span>
        {name && (
          <span className="min-w-0 break-words font-mono text-[10px] text-muted-foreground">
            {name}
          </span>
        )}
      </div>
      {reason && <div className="text-[10px] italic text-muted-foreground">{reason}</div>}
      {description && (
        <div className="min-w-0 break-words text-[10px] text-foreground">{description}</div>
      )}
      {action === 'continue' && (objective || (categories && categories.length > 0)) ? (
        <div className="space-y-1.5 rounded border border-border/70 bg-background/60 px-2 py-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">Search terms</div>
          {objective ? (
            <div className="whitespace-pre-wrap text-xs text-foreground">{objective}</div>
          ) : null}
          {categories && categories.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {categories.map(category => (
                <span
                  key={category as string}
                  className="rounded-full border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 text-sky-700 dark:text-sky-300"
                >
                  {String(category)}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {action === 'continue' && followUp && followUp !== objective ? (
        <KeyValueRow label="Follow-up message" value={followUp} />
      ) : null}
      {action !== 'continue' && categories && categories.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[10px] leading-[14px]">
          {categories.map(category => (
            <span
              key={category as string}
              className="rounded-full border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 text-sky-700 dark:text-sky-300"
            >
              {String(category)}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          {
            label: t('toolRequest.labels.taskId'),
            value: action === 'continue' ? undefined : taskId,
            mono: true,
          },
          {
            label: 'Exact task filter',
            value: action === 'continue' ? continuationTaskId : undefined,
            mono: true,
          },
          {
            label: 'Exact session filter',
            value: action === 'continue' ? continuationSessionId : undefined,
            mono: true,
          },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
          { label: t('toolRequest.labels.status'), value: status },
          { label: t('toolRequest.labels.nextRun'), value: nextRunAt, mono: true },
          { label: t('toolRequest.labels.search'), value: search },
        ]}
      />
      {triggerJson && (
        <div className="space-y-1">
          <div className="text-[11px] leading-[14px] text-slate-500">
            {t('toolRequest.labels.trigger')}
          </div>
          <CodeBlock code={triggerJson} />
        </div>
      )}
      {sequenceJson && (
        <div className="space-y-1">
          <div className="text-[11px] leading-[14px] text-slate-500">
            {t('toolRequest.labels.sequence')}
          </div>
          <CodeBlock code={sequenceJson} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateTaskRequest.displayName = 'CreateOrUpdateTaskRequest';

export const InspectTaskRunsRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  const taskId = (args.taskId ?? args.task_id) as string | undefined;
  const runId = (args.runId ?? args.run_id) as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const taskName = args.taskName as string | undefined;
  const taskDescription = args.taskDescription as string | undefined;
  const taskStatus = args.taskStatus as string | undefined;
  const runSummary = args.runSummary as string | undefined;
  const waitingFor = args.waitingFor as string | undefined;
  const isSingleRun = action === 'get_run';

  return (
    <div className="min-w-0 space-y-1.5 text-foreground">
      <RequestHeader
        icon={<Eye size={12} />}
        title={taskName ?? (isSingleRun ? 'Inspect Task Run' : 'Inspect Task Runs')}
      />
      {taskDescription ? (
        <div className="line-clamp-2 text-[10px] text-muted-foreground">{taskDescription}</div>
      ) : reason ? (
        <div className="line-clamp-2 text-[10px] text-muted-foreground">{reason}</div>
      ) : null}
      {runSummary ? (
        <div className="line-clamp-2 rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px] text-muted-foreground">
          {runSummary}
        </div>
      ) : null}
      <KeyValueGrid
        rows={[
          { label: 'Status', value: taskStatus },
          { label: 'Waiting for', value: waitingFor },
          { label: 'Task ID', value: taskId, mono: true },
          { label: 'Run ID', value: runId, mono: true },
        ]}
      />
    </div>
  );
});
InspectTaskRunsRequest.displayName = 'InspectTaskRunsRequest';

export const ListTasksRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const search = args.search as string | undefined;
  const status = args.status as string | undefined;
  const categories = Array.isArray(args.categories) ? args.categories : undefined;
  const nextRunAt = args.nextRunAt as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3 break-words text-[10px] leading-[14px]">
      <div className="flex items-center gap-2 text-slate-200">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-[11px] leading-[14px]">{t('toolRequest.listTasks')}</span>
      </div>
      {reason && <div className="text-[10px] leading-[14px] text-slate-500 italic">{reason}</div>}
      {search && (
        <div className="min-w-0 rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-[10px] leading-[14px] text-slate-300 font-mono break-words">
          {search}
        </div>
      )}
      {categories && categories.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[10px] leading-[14px]">
          {categories.map(category => (
            <span
              key={category as string}
              className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-blue-200"
            >
              {String(category)}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.status'), value: status },
          { label: t('toolRequest.labels.nextRun'), value: nextRunAt, mono: true },
          { label: t('toolRequest.labels.search'), value: search },
        ]}
      />
    </div>
  );
});
ListTasksRequest.displayName = 'ListTasksRequest';

export const ViewTaskRequest = memo(({ args }: ToolRequestProps) => {
  const taskId = (args.task_id as string | undefined) ?? (args.taskId as string | undefined);
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <BaseRequestPreview icon={<Eye size={12} />} title="Get task details" reason={reason}>
      <KeyValueRow label="Task" value={taskId} mono />
    </BaseRequestPreview>
  );
});
ViewTaskRequest.displayName = 'ViewTaskRequest';

export const DeleteTaskRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const taskId = args.taskId as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Trash2 size={14} />
        <span className="font-medium text-sm">{t('toolRequest.deleteTask')}</span>
      </div>
      {taskId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {taskId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
DeleteTaskRequest.displayName = 'DeleteTaskRequest';
