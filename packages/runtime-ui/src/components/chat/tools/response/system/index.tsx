// Additional system response components - inline for efficiency
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { TaskChatLink } from '@/components/tasks/TaskChatLink';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  CheckCircle2,
  Download,
  Eye,
  GitCompare,
  Key,
  Layers,
  List,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Volume2,
  Wrench,
  XCircle,
} from 'lucide-react';

import {
  ExecuteToolsBatchIcons,
  buildExecuteToolsBatchIconItems,
} from '../../../shared/ExecuteToolsBatchIcons';
import { buildExecuteToolsChildren } from '../../../shared/executeToolsModel';
import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import {
  BaseResponsePreview,
  CompactPreviewBody,
  ToolPreviewHeader,
} from '../../components/BaseToolPreview';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { AddTodosResponse } from './AddTodosResponse';
export { CameraResponse } from './CameraResponse';
export { CustomToolResponse } from './CustomToolResponse';
export { InitializeTaskResponse } from './InitializeTaskResponse';
export { MarkTodoDoneResponse } from './MarkTodoDoneResponse';
export { TodoListSnapshot, type TodoItem } from './TodoListSnapshot';
export { ViewTodosResponse } from './ViewTodosResponse';
export { WaitResponse } from './WaitResponse';

const truncateText = (value: string, maxLength: number) =>
  value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;

const formatChangeValue = (value: unknown, maxLength = 80) => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') {
    return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
  }
  try {
    const json = JSON.stringify(value);
    return json.length > maxLength ? `${json.slice(0, maxLength)}...` : json;
  } catch {
    return String(value);
  }
};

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

const extractContentText = (content: unknown): string | null => {
  if (!Array.isArray(content)) return null;
  const textChunks = content
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const record = item as { type?: string; text?: string };
      return record.type === 'text' && typeof record.text === 'string' ? record.text : null;
    })
    .filter((value): value is string => Boolean(value));
  if (textChunks.length === 0) return null;
  return textChunks.join('\n');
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
    <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
      {items.map(row => (
        <div key={row.label} className="contents">
          <div className="text-slate-500">{row.label}</div>
          <div className={`text-slate-300 text-right break-words ${row.mono ? 'font-mono' : ''}`}>
            {row.displayValue}
          </div>
        </div>
      ))}
    </div>
  );
};

const toAgentRecord = (agent: unknown) =>
  agent && typeof agent === 'object' ? (agent as Record<string, unknown>) : null;

const AgentSummaryCard = ({ agent }: { agent: unknown }) => {
  const record = toAgentRecord(agent);
  if (!record) return null;
  const id =
    (typeof record.id === 'string' && record.id) ||
    (typeof record.employeeId === 'string' && record.employeeId) ||
    undefined;
  const name = typeof record.name === 'string' ? record.name : 'Unnamed Agent';
  const shortDescription =
    typeof record.shortDescription === 'string' ? record.shortDescription : undefined;
  const description = typeof record.description === 'string' ? record.description : undefined;
  const toolIds = Array.isArray(record.toolIds)
    ? record.toolIds.filter(toolId => typeof toolId === 'string' && toolId.length > 0)
    : [];
  const categories = Array.isArray(record.categories)
    ? record.categories.filter(category => typeof category === 'string' && category.length > 0)
    : [];
  const importSource = toAgentRecord(record.importSource);
  const sourceUrl =
    typeof importSource?.sourceUrl === 'string' ? importSource.sourceUrl : undefined;
  const externalEmployeeId =
    typeof importSource?.externalEmployeeId === 'string' ? importSource.externalEmployeeId : undefined;
  const importedAt =
    typeof importSource?.importedAt === 'string' ? importSource.importedAt : undefined;
  return (
    <div className="rounded border border-purple-500/20 bg-gradient-to-br from-slate-950/60 via-slate-900/60 to-purple-950/30 p-3 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-100">{name}</div>
          {(shortDescription || description) && (
            <div className="text-xs text-slate-400 mt-1">
              {truncateText(shortDescription || description || '', 160)}
            </div>
          )}
        </div>
        {id && (
          <span className="rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-[10px] font-mono text-purple-200">
            {id}
          </span>
        )}
      </div>
      {(categories.length > 0 || toolIds.length > 0) && (
        <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
          {categories.slice(0, 4).map(category => (
            <span
              key={category}
              className="rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-purple-200"
            >
              {category}
            </span>
          ))}
          {toolIds.length > 0 && (
            <span className="rounded-full border border-slate-700/60 bg-slate-900/70 px-2 py-0.5 text-slate-200">
              {toolIds.length} tool{toolIds.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>
      )}
      {(sourceUrl || externalEmployeeId || importedAt) && (
        <div className="mt-3 text-[11px] text-slate-400">
          Imported {externalEmployeeId ? `from ${externalEmployeeId}` : ''}
          {sourceUrl ? ` · ${sourceUrl}` : ''}
          {importedAt ? ` · ${importedAt}` : ''}
        </div>
      )}
    </div>
  );
};

const toTaskRecord = (task: unknown) =>
  task && typeof task === 'object' ? (task as Record<string, unknown>) : null;

const readStringField = (
  record: Record<string, unknown> | null,
  key: string
): string | undefined =>
  record && typeof record[key] === 'string' ? (record[key] as string) : undefined;

const resolveTaskDisplayId = (task: Record<string, unknown> | null): string | undefined =>
  readStringField(task, 'ticketId') ||
  readStringField(task, 'issueKey') ||
  readStringField(task, 'displayId');

const TaskIdAnchorLink = ({
  taskId,
  displayId,
  task,
}: {
  taskId?: string;
  displayId?: string;
  task: Record<string, unknown>;
}) => {
  if (!taskId || !displayId) {
    return null;
  }
  return (
    <TaskChatLink
      task={task}
      className="font-mono text-[10px] text-muted-foreground underline hover:text-foreground"
    >
      {displayId}
    </TaskChatLink>
  );
};

const TaskCard = ({
  task,
  accent = 'slate',
  showId = true,
  clampDescription = true,
}: {
  task: Record<string, unknown>;
  accent?: 'slate' | 'emerald' | 'blue' | 'rose';
  showId?: boolean;
  clampDescription?: boolean;
}) => {
  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const sequenceTool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const sequenceConfig =
    sequenceTool?.config && typeof sequenceTool.config === 'object'
      ? (sequenceTool.config as Record<string, unknown>)
      : null;
  const sequenceMetadata =
    sequenceConfig?.metadata && typeof sequenceConfig.metadata === 'object'
      ? (sequenceConfig.metadata as Record<string, unknown>)
      : null;
  const uiPreview =
    sequenceMetadata?.uiPreview && typeof sequenceMetadata.uiPreview === 'object'
      ? (sequenceMetadata.uiPreview as Record<string, unknown>)
      : null;
  const name =
    readStringField(uiPreview, 'title') ||
    readStringField(task, 'name') ||
    readStringField(task, 'title') ||
    'Task';
  const description =
    readStringField(uiPreview, 'subtitle') ||
    readStringField(task, 'description') ||
    readStringField(task, 'details') ||
    readStringField(task, 'prompt');
  const status = typeof task.status === 'string' ? task.status : undefined;
  const taskId = typeof task.id === 'string' ? task.id : undefined;
  const taskDisplayId = resolveTaskDisplayId(task);

  const accentClasses = {
    slate: 'border-border/70 bg-muted/25',
    emerald: 'border-emerald-500/25 bg-emerald-500/5',
    blue: 'border-sky-500/25 bg-sky-500/5',
    rose: 'border-rose-500/25 bg-rose-500/5',
  }[accent];

  return (
    <div
      className={`flex min-w-0 w-full flex-col gap-1 rounded border px-2 py-1.5 text-foreground ${accentClasses}`}
    >
      <div className="break-words text-[11px] font-medium leading-[14px]">
        <TaskChatLink task={task}>{name}</TaskChatLink>
      </div>
      {description ? (
        <div
          className={`${clampDescription ? 'line-clamp-3 ' : 'whitespace-pre-wrap '}min-w-0 break-words text-[10px] leading-[14px] text-muted-foreground`}
        >
          {description}
        </div>
      ) : null}
      {(showId && taskId && taskDisplayId) || status ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {showId ? (
            <TaskIdAnchorLink taskId={taskId} displayId={taskDisplayId} task={task} />
          ) : null}
          {status ? (
            <span className="break-words text-[10px] leading-[14px] text-muted-foreground">
              {status}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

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
export const FinalizeMessageResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const finalMessage = args.finalMessage as string | undefined;
  const summary = args.summary as string | undefined;
  const displayText = finalMessage || summary;
  const result = extractTypedOutput<{ success?: boolean; sessionId?: string }>(
    _meta?.result,
    _meta
  );
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
        <span className="font-medium">
          {isError ? t('toolResponse.finalizeFailed') : t('toolResponse.sessionFinalized')}
        </span>
      </div>
      {displayText && <div className="text-xs text-slate-300">{displayText}</div>}
      {!displayText && (
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.success'), value: result?.success },
            { label: t('toolResponse.labels.session'), value: result?.sessionId, mono: true },
          ]}
        />
      )}
    </div>
  );
});
FinalizeMessageResponse.displayName = 'FinalizeMessageResponse';

// p1_system with action: speak
export const SpeakResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const text = args.text as string | undefined;
  const typedResult = extractTypedOutput<{
    proof?: { imageAssetUri?: string; caption?: string };
    framePath?: string;
  }>(result, _meta);
  const argsProof =
    args.proof && typeof args.proof === 'object' && !Array.isArray(args.proof)
      ? (args.proof as Record<string, unknown>)
      : null;
  const proofImageAssetUri =
    typedResult?.proof?.imageAssetUri ||
    typedResult?.framePath ||
    (typeof argsProof?.imageAssetUri === 'string' ? argsProof.imageAssetUri : undefined);
  const proofImageUrl = proofImageAssetUri ? resolveSessionAssetSrc([proofImageAssetUri]) : null;
  const proofCaption =
    typedResult?.proof?.caption ||
    (typeof argsProof?.caption === 'string' ? argsProof.caption : undefined);
  return (
    <ScreenshotPreview
      screenshotUrl={proofImageUrl ?? undefined}
      icon={isError ? <XCircle size={12} /> : <Volume2 size={12} />}
      title={isError ? t('toolResponse.speechFailed') : t('toolResponse.spoken')}
      description={
        text || proofCaption ? (
          <div className="space-y-1 text-xs text-slate-300">
            {text ? (
              <div className="italic">
                "{text.slice(0, 100)}
                {text.length > 100 ? '...' : ''}"
              </div>
            ) : null}
            {proofCaption ? <div className="text-[10px] text-slate-400">{proofCaption}</div> : null}
          </div>
        ) : undefined
      }
    />
  );
});
SpeakResponse.displayName = 'SpeakResponse';

// p1_system action: execute_tools
export const ExecuteToolsResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const tools = Array.isArray(args.tools)
    ? (args.tools as unknown[])
    : Array.isArray(args.calls)
      ? (args.calls as unknown[])
      : [];
  const output = extractTypedOutput<{
    mode?: string;
    results?: unknown[];
    successCount?: number;
    failureCount?: number;
    content?: unknown[];
    isError?: boolean;
    _meta?: Record<string, unknown>;
  }>(result, _meta);
  const results = Array.isArray(output?.results) ? output?.results : [];
  const hasError = output?.isError === true || isError;
  const groupedToolChildren = buildExecuteToolsChildren(
    {
      toolName: 'p1_system',
      toolId: 'p1_system_execute_tools',
      arguments: { tools },
      result: output,
      timestamp: Date.now(),
    } as any,
    0,
    Date.now()
  );
  const groupedToolIconItems = buildExecuteToolsBatchIconItems(groupedToolChildren);
  const count = groupedToolChildren.length || tools.length || results.length;
  const childPreviewItems = groupedToolChildren.map((child, index) => {
    const childRecord = child as Record<string, unknown>;
    const childArguments = toRecord(childRecord.arguments);
    const childResult = toRecord(childRecord.result);
    const childResultText =
      extractContentText(childResult?.content) ??
      formatInlineValue(childResult, 220) ??
      formatInlineValue(childRecord.result, 220);
    const childAction = readStringField(childArguments, 'action');
    const childToolName =
      readStringField(childRecord, 'displayName') ||
      readStringField(childRecord, 'toolName') ||
      readStringField(childRecord, 'toolId') ||
      t('toolResponse.tool');
    const childErrored =
      childRecord.isError === true ||
      childRecord.status === 'failed' ||
      childResult?.isError === true;
    return {
      key:
        readStringField(childRecord, 'id') ||
        readStringField(childRecord, 'toolUseId') ||
        `${childToolName}-${index}`,
      action: childAction,
      errored: childErrored,
      resultText: childResultText,
      toolName: childToolName,
    };
  });
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-950/40 p-3">
      <div className="flex items-center justify-between gap-2 text-neutral-950">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {hasError ? (
            <XCircle size={12} className="shrink-0" />
          ) : (
            <Layers size={12} className="shrink-0" />
          )}
          <span className="font-medium">
            {hasError
              ? t('toolResponse.toolsExecutionFailed', { count })
              : t('toolResponse.toolsExecuted', { count })}
          </span>
        </span>
        {groupedToolIconItems.length > 0 ? (
          <ExecuteToolsBatchIcons
            items={groupedToolIconItems}
            totalCount={groupedToolIconItems.length}
            avatarClassName="inline-flex h-5 w-5 items-center justify-center rounded-full border border-black bg-white text-black"
            overflowClassName="ml-1 text-[10px] text-emerald-200"
          />
        ) : null}
      </div>
      {childPreviewItems.length > 0 ? (
        <div className="max-h-[min(28rem,60vh)] overflow-y-auto pr-1">
          <div className="grid gap-2">
            {childPreviewItems.map(child => (
              <div
                key={child.key}
                className="rounded border border-slate-800/70 bg-white/80 p-2 text-black shadow-sm"
              >
                <div className="flex items-center gap-1.5">
                  {child.errored ? (
                    <XCircle size={12} className="shrink-0 text-rose-600" />
                  ) : (
                    <CheckCircle2 size={12} className="shrink-0 text-emerald-700" />
                  )}
                  <span className="min-w-0 truncate text-xs font-semibold text-black">
                    {child.toolName}
                  </span>
                </div>
                {child.action ? (
                  <div className="mt-1 text-[10px] font-medium uppercase tracking-wide text-black/55">
                    {child.action}
                  </div>
                ) : null}
                {child.resultText ? (
                  <div className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-[11px] leading-snug text-black/75">
                    {child.resultText}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
});
ExecuteToolsResponse.displayName = 'ExecuteToolsResponse';

// p1_system action: list_tools
export const ListToolsResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{ tools?: unknown[]; count?: number; total?: number }>(
    result,
    _meta
  );
  const tools = Array.isArray(output?.tools) ? output?.tools : [];
  const toolCount = output?.count ?? output?.total ?? tools.length;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-foreground">
        {isError ? <XCircle size={12} /> : <List size={12} />}
        <span className="text-[11px] font-medium">
          {isError
            ? t('toolResponse.listFailed')
            : t('toolResponse.toolsFound', { count: toolCount })}
        </span>
      </div>
      {tools.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {tools.map((tool, index) => {
            const record = toRecord(tool);
            if (!record) return null;
            const id =
              typeof record.id === 'string'
                ? record.id
                : typeof record.name === 'string'
                  ? record.name
                  : undefined;
            const name =
              typeof record.displayName === 'string'
                ? record.displayName
                : typeof record.name === 'string'
                  ? record.name
                  : 'Tool';
            const description =
              typeof record.description === 'string' ? record.description : undefined;
            const categories = Array.isArray(record.categories)
              ? record.categories.filter((value): value is string => typeof value === 'string')
              : typeof record.category === 'string'
                ? [record.category]
                : [];
            return (
              <div
                key={id || index}
                title={description}
                className="min-w-[150px] max-w-[210px] shrink-0 rounded border border-border/70 bg-muted/25 px-2 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-1.5 text-foreground">
                  <Wrench size={10} className="shrink-0 text-muted-foreground" />
                  <span className="truncate text-[10px] font-medium">{name}</span>
                </div>
                <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[9px] text-muted-foreground">
                  {categories[0] ? <span className="shrink-0">{categories[0]}</span> : null}
                  {categories[0] && id ? <span aria-hidden="true">·</span> : null}
                  {id ? <span className="truncate font-mono">{id}</span> : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
ListToolsResponse.displayName = 'ListToolsResponse';

// p1_system_preview_agent
export const PreviewAgentResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    success?: boolean;
    agents?: unknown[];
    profiles?: { browser?: unknown[]; terminal?: unknown[]; desktopApp?: unknown[] };
  }>(result, _meta);
  const agents = Array.isArray(output?.agents) ? output?.agents : [];
  const profiles = output?.profiles;
  const browserCount = Array.isArray(profiles?.browser) ? profiles?.browser.length : 0;
  const terminalCount = Array.isArray(profiles?.terminal) ? profiles?.terminal.length : 0;
  const desktopAppCount = Array.isArray(profiles?.desktopApp) ? profiles?.desktopApp.length : 0;
  const hasError = output?.success === false || isError;
  return (
    <BaseResponsePreview
      title={hasError ? t('toolResponse.previewFailed') : t('toolResponse.agentPreviewReady')}
      isError={hasError}
      icon={hasError ? <XCircle size={12} /> : <Eye size={12} />}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: output?.success },
          { label: t('toolResponse.labels.agents'), value: agents.length },
          { label: t('toolResponse.labels.browserProfiles'), value: browserCount },
          { label: t('toolResponse.labels.terminalProfiles'), value: terminalCount },
          { label: t('toolResponse.labels.desktopProfiles'), value: desktopAppCount },
        ]}
      />
      {agents.length > 0 && (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {agents.slice(0, 4).map((agent, index) => (
            <AgentSummaryCard key={`preview-agent-${index}`} agent={agent} />
          ))}
          {agents.length > 4 && (
            <div className="text-xs text-slate-500">
              {t('common.more', { count: agents.length - 4 })}
            </div>
          )}
        </div>
      )}
    </BaseResponsePreview>
  );
});
PreviewAgentResponse.displayName = 'PreviewAgentResponse';

// p1_system_update_system
export const UpdateSystemResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const result = extractTypedOutput<{
    success?: boolean;
    action?: string;
    updateAvailable?: boolean;
    currentVersion?: string;
    availableVersion?: string;
    updateDownloaded?: boolean;
    message?: string;
  }>(_meta?.result, _meta);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <RefreshCw size={12} />}
        <span className="font-medium">
          {isError
            ? t('toolResponse.updateFailed')
            : t('toolResponse.actionComplete', { action: action || 'check' })}
        </span>
      </div>
      {result?.message && <div className="text-xs text-slate-400">{result.message}</div>}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success },
          { label: t('toolResponse.labels.action'), value: result?.action ?? action },
          { label: t('toolResponse.labels.available'), value: result?.updateAvailable },
          { label: t('toolResponse.labels.current'), value: result?.currentVersion },
          { label: t('toolResponse.labels.latest'), value: result?.availableVersion },
          { label: t('toolResponse.labels.downloaded'), value: result?.updateDownloaded },
        ]}
      />
    </div>
  );
});
UpdateSystemResponse.displayName = 'UpdateSystemResponse';

// Publishing responses
export const CreateApiKeyResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    employeeId?: string;
    keyId?: string;
    name?: string;
    key?: string;
    createdAt?: string;
  }>(result, _meta);
  const hasError = isError;
  const keyLabel = output?.key ? t('toolResponse.generatedHidden') : undefined;
  return (
    <div className="space-y-1.5 rounded border border-amber-900/60 bg-amber-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Key size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.createFailed') : t('toolResponse.apiKeyCreated')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.agent'), value: output?.employeeId, mono: true },
          { label: t('toolResponse.labels.keyId'), value: output?.keyId, mono: true },
          { label: t('toolResponse.labels.name'), value: output?.name },
          { label: t('toolResponse.labels.created'), value: output?.createdAt, mono: true },
          { label: t('toolResponse.labels.key'), value: keyLabel },
        ]}
      />
    </div>
  );
});
CreateApiKeyResponse.displayName = 'CreateApiKeyResponse';

export const PublishPublicChatResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    success?: boolean;
    employeeId?: string;
    publicChatUrl?: string;
    tunnelUrl?: string;
    status?: string;
  }>(result, _meta);
  const hasError = output?.success === false || isError;
  return (
    <div className="space-y-1.5 rounded border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Upload size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.publishFailed') : t('toolResponse.publicChatPublished')}
        </span>
      </div>
      {output?.publicChatUrl && (
        <div className="rounded-md border border-emerald-900/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {output.publicChatUrl}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.status'), value: output?.status },
          { label: t('toolResponse.labels.agent'), value: output?.employeeId, mono: true },
          { label: t('toolResponse.labels.tunnel'), value: output?.tunnelUrl, mono: true },
        ]}
      />
    </div>
  );
});
PublishPublicChatResponse.displayName = 'PublishPublicChatResponse';

export const UnpublishPublicChatResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{ success?: boolean; employeeId?: string; status?: string }>(
    result,
    _meta
  );
  const hasError = output?.success === false || isError;
  return (
    <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Download size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.unpublishFailed') : t('toolResponse.publicChatUnpublished')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.status'), value: output?.status },
          { label: t('toolResponse.labels.agent'), value: output?.employeeId, mono: true },
        ]}
      />
    </div>
  );
});
UnpublishPublicChatResponse.displayName = 'UnpublishPublicChatResponse';

export const ViewSessionResponse = memo(({ isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  return (
    <BaseResponsePreview
      title={isError ? t('toolResponse.viewFailed') : t('toolResponse.sessionRetrieved')}
      isError={isError}
      icon={isError ? <XCircle size={12} /> : <Eye size={12} />}
    />
  );
});
ViewSessionResponse.displayName = 'ViewSessionResponse';

// Task management responses
export const CreateOrUpdateTaskResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const output = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      action?: string;
      task?: unknown;
      taskId?: string;
      clonedFrom?: string;
      decision?: 'continued' | 'create_new' | 'needs_review';
      rationale?: string;
      selectedTaskId?: string;
      selectedTicketId?: string;
      selectedTaskName?: string;
      candidates?: unknown[];
    }>(result, _meta);
    const requestedAction =
      typeof args.action === 'string'
        ? args.action
        : typeof output?.action === 'string'
          ? output.action
          : undefined;
    const followUp = typeof args.message === 'string' ? args.message.trim() : '';
    const fallbackTaskId = output?.selectedTaskId ?? args.taskId ?? output?.taskId;
    const fallbackTaskName = output?.selectedTaskName ?? args.name ?? args.title;
    const fallbackTask =
      fallbackTaskId || fallbackTaskName
        ? toTaskRecord({
            id: fallbackTaskId,
            ticketId: output?.selectedTicketId,
            name: fallbackTaskName,
            description: args.description,
            status: args.status,
          })
        : null;
    const task = output?.task ? toTaskRecord(output.task) : fallbackTask;
    const operation =
      output?.operation ||
      (requestedAction === 'clone'
        ? 'cloned'
        : requestedAction === 'create' ||
            requestedAction === 'create_ephemeral_browser_link_task' ||
            requestedAction === 'create_ephemeral_native_link_task'
          ? 'created'
          : requestedAction === 'update'
            ? 'updated'
            : undefined);
    const hasError = output?.success === false || isError;
    const isContinue = requestedAction === 'continue';
    const isPending = isContinue && !output && !hasError;
    const headline = isContinue
      ? isPending
        ? 'Checking Existing Tasks'
        : output?.decision === 'continued'
          ? 'Continued Existing Task'
          : output?.decision === 'needs_review'
            ? 'Review Related Tasks'
            : 'No Existing Task Matched'
      : operation === 'cloned'
        ? t('toolResponse.taskCloned')
        : operation === 'updated'
          ? t('toolResponse.taskUpdated')
          : operation === 'created'
            ? t('toolResponse.taskCreated')
            : hasError
              ? t('toolResponse.taskFailed')
              : t('toolResponse.taskUpdated');
    return (
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={
            hasError ? (
              <XCircle size={12} />
            ) : isPending ? (
              <RefreshCw size={12} className="animate-spin" />
            ) : (
              <Plus size={12} />
            )
          }
          title={headline}
          tone={hasError ? 'error' : isPending ? 'info' : 'success'}
        />
        <CompactPreviewBody label={headline}>
          {isContinue && followUp ? (
            <div className="min-w-0 whitespace-pre-wrap rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-foreground">
              {followUp}
            </div>
          ) : null}
          {isContinue && output?.rationale ? (
            <div className="min-w-0 whitespace-pre-wrap rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-muted-foreground">
              {output.rationale}
            </div>
          ) : null}
          {task && (
            <TaskCard task={task} accent={hasError ? 'rose' : 'slate'} clampDescription={false} />
          )}
        </CompactPreviewBody>
      </div>
    );
  }
);
CreateOrUpdateTaskResponse.displayName = 'CreateOrUpdateTaskResponse';

type TaskRunPreview = {
  id?: string;
  taskId?: string;
  status?: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  errorDetails?: string;
};

const TaskRunCard = ({ run }: { run: TaskRunPreview }) => (
  <div className="space-y-1 rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-foreground">
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="text-[11px] font-medium">Latest run</span>
      {run.status ? (
        <span className="ml-auto text-[10px] text-muted-foreground">{run.status}</span>
      ) : null}
    </div>
    {run.summary ? (
      <div className="line-clamp-3 text-[10px] text-muted-foreground">{run.summary}</div>
    ) : null}
    {run.errorDetails ? (
      <div className="line-clamp-3 text-[10px] text-rose-400">{run.errorDetails}</div>
    ) : null}
    <KeyValueGrid
      rows={[
        { label: 'Started', value: run.startedAt },
        { label: 'Finished', value: run.finishedAt },
      ]}
    />
  </div>
);

export const InspectTaskRunsResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const output = extractTypedOutput<{
      success?: boolean;
      action?: string;
      taskId?: string;
      employeeId?: string;
      runs?: TaskRunPreview[];
      run?: TaskRunPreview;
      task?: {
        name: string;
        description?: string;
        status: string;
      };
      activity?: {
        status?: string;
        observed_at?: string;
        last_activity_at?: string | null;
        blocker?: { kind?: string; message?: string };
        messages?: Array<{ role?: string; text?: string; timestamp?: string }>;
        tools?: Array<{
          summary?: string;
          display_name?: string;
          action_label?: string;
          tool_reason?: string;
          is_error?: boolean;
        }>;
      };
      durable_state?: { status?: string; condition_label?: string | null };
    }>(result, _meta);
    const action =
      (typeof args.action === 'string' ? args.action : undefined) ?? output?.action ?? 'list_runs';
    const runs = output?.run ? [output.run] : Array.isArray(output?.runs) ? output.runs : [];
    const hasError = output?.success === false || isError;
    const isSingleRun = action === 'get_run';
    const taskStatus = output?.durable_state?.status ?? output?.run?.status ?? output?.task?.status;
    const recentMessage = output?.activity?.messages
      ?.slice()
      .reverse()
      .find(message => message.role === 'assistant');
    const recentTools = (output?.activity?.tools ?? []).slice(-3);

    return (
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={hasError ? <XCircle size={12} /> : <Eye size={12} />}
          title={
            hasError
              ? 'Task Run Inspection Failed'
              : isSingleRun
                ? (output?.task?.name ?? 'Task progress')
                : `${runs.length} Task Run${runs.length === 1 ? '' : 's'}`
          }
          tone={hasError ? 'error' : 'success'}
        />
        <KeyValueGrid
          rows={[
            { label: 'Status', value: taskStatus },
            { label: 'Waiting for', value: output?.durable_state?.condition_label },
            {
              label: 'Updated',
              value: output?.activity?.last_activity_at ?? output?.activity?.observed_at,
            },
          ]}
        />
        {output?.task?.description ? (
          <div className="line-clamp-3 text-[10px] text-muted-foreground">
            {output.task.description}
          </div>
        ) : null}
        {output?.activity?.blocker?.message ? (
          <div className="rounded border border-amber-300/40 bg-amber-50/40 px-2 py-1.5 text-[10px] text-amber-900">
            {output.activity.blocker.message}
          </div>
        ) : null}
        {recentMessage?.text ? (
          <div className="rounded border border-border/70 bg-muted/25 px-2 py-1.5">
            <div className="text-[10px] font-medium text-foreground">Latest update</div>
            <div className="line-clamp-4 text-[10px] text-muted-foreground">
              {recentMessage.text}
            </div>
          </div>
        ) : null}
        {recentTools.map((tool, index) => {
          const label = tool.action_label ?? tool.display_name ?? 'Task activity';
          const detail = tool.summary ?? tool.tool_reason;
          return (
            <div
              key={`${label}-${index}`}
              className="rounded border border-border/70 bg-muted/25 px-2 py-1.5"
            >
              <div className={`text-[10px] font-medium ${tool.is_error ? 'text-rose-600' : ''}`}>
                {label}
              </div>
              {detail ? (
                <div className="line-clamp-2 text-[10px] text-muted-foreground">{detail}</div>
              ) : null}
            </div>
          );
        })}
        {runs.map((run, index) => (
          <TaskRunCard key={run.id ?? `task-run-${index}`} run={run} />
        ))}
        {!hasError && runs.length === 0 && !output?.activity ? (
          <div className="text-[10px] text-muted-foreground">No runs recorded for this task.</div>
        ) : null}
      </div>
    );
  }
);
InspectTaskRunsResponse.displayName = 'InspectTaskRunsResponse';

export const ListTasksResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ tasks?: unknown[]; success?: boolean }>(result, _meta);
  const hasLoadedTasks = Array.isArray(typedResult?.tasks);
  const tasks = hasLoadedTasks ? typedResult.tasks! : [];
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <ToolPreviewHeader
        icon={
          hasError ? (
            <XCircle size={12} />
          ) : !hasLoadedTasks ? (
            <RefreshCw size={12} className="animate-spin" />
          ) : (
            <List size={12} />
          )
        }
        title={hasError ? t('toolResponse.listFailed') : 'Task List'}
        tone={hasError ? 'error' : !hasLoadedTasks ? 'info' : 'default'}
      />
      {!hasError && !hasLoadedTasks ? (
        <div className="text-[10px] text-muted-foreground">Loading tasks…</div>
      ) : null}
      {tasks.length > 0 && (
        <div className="flex max-h-36 min-w-0 w-full flex-col gap-1.5 overflow-y-auto">
          {tasks.map((task, index) => {
            const record = toTaskRecord(task);
            if (!record) return null;
            return <TaskCard key={(record.id as string | undefined) || index} task={record} />;
          })}
        </div>
      )}
      {!hasError && hasLoadedTasks && tasks.length === 0 ? (
        <div className="text-[10px] italic text-muted-foreground">No tasks found.</div>
      ) : null}
    </div>
  );
});
ListTasksResponse.displayName = 'ListTasksResponse';

export const ViewTaskResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ task?: unknown; success?: boolean }>(result, _meta);
  const task = typedResult?.task ? toTaskRecord(typedResult.task) : null;
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <ToolPreviewHeader
        icon={hasError ? <XCircle size={12} /> : <Eye size={12} />}
        title={hasError ? t('toolResponse.viewFailed') : 'Task details'}
        tone={hasError ? 'error' : 'default'}
      />
      {task && <TaskCard task={task} accent={hasError ? 'rose' : 'blue'} />}
    </div>
  );
});
ViewTaskResponse.displayName = 'ViewTaskResponse';

export const DeleteTaskResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{ success?: boolean; taskId?: string; operation?: string }>(
    result,
    _meta
  );
  const taskId =
    (output?.taskId as string | undefined) ||
    (typeof args.taskId === 'string' ? args.taskId : undefined);
  const operation = output?.operation;
  const hasError = output?.success === false || isError;
  return (
    <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Trash2 size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.deleteFailed') : t('toolResponse.taskDeleted')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.taskId'), value: taskId, mono: true },
        ]}
      />
    </div>
  );
});
DeleteTaskResponse.displayName = 'DeleteTaskResponse';
