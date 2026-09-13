// Additional system request components - inline for efficiency
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  Bot,
  ClipboardCheck,
  Download,
  Eye,
  GitCompare,
  Globe,
  Key,
  Layers,
  Link,
  List,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Terminal,
  TestTube,
  Trash2,
  Unlink,
  Upload,
  Wrench,
  XCircle,
} from 'lucide-react';

import { SecureImage } from '../../../../shared/SecureMedia';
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
export { ViewTodosRequest } from './ViewTodosRequest';
export { MarkTodoDoneRequest } from './MarkTodoDoneRequest';
export { WaitRequest } from './WaitRequest';
export { CustomToolRequest } from './CustomToolRequest';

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

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const inferMediaTypeFromPath = (path: string | null): 'image' | 'video' | null => {
  if (!path) {
    return null;
  }
  const normalized = path.toLowerCase();
  if (/\.(mp4|mov|webm|m4v|avi)($|[?#])/.test(normalized)) {
    return 'video';
  }
  if (/\.(png|jpe?g|webp|gif|bmp|svg|heic|heif|avif)($|[?#])/.test(normalized)) {
    return 'image';
  }
  return null;
};

type UpdateHomeBackgroundPreview = {
  src: string | null;
  mediaType: 'image' | 'video';
  additionalItemCount: number;
};

const resolveUpdateHomeBackgroundPreview = ({
  args,
  agentId,
  sessionId,
}: Pick<
  ToolRequestProps,
  'args' | 'agentId' | 'sessionId'
>): UpdateHomeBackgroundPreview | null => {
  const items = Array.isArray(args.items) ? args.items : [];
  if (items.length === 0) {
    return null;
  }

  const firstItem =
    items.find(item => item && typeof item === 'object') ?? (items[0] as Record<string, unknown>);
  if (!firstItem || typeof firstItem !== 'object') {
    return null;
  }

  const record = firstItem as Record<string, unknown>;
  const filePath = toNonEmptyString(record.filePath);
  const thumbnailFilePath = toNonEmptyString(record.thumbnailFilePath);
  const assetUrl = toNonEmptyString(record.assetUrl);
  const declaredMediaType = toNonEmptyString(record.mediaType)?.toLowerCase();
  const mediaType =
    declaredMediaType === 'video'
      ? 'video'
      : declaredMediaType === 'image'
        ? 'image'
        : (inferMediaTypeFromPath(thumbnailFilePath ?? filePath ?? assetUrl) ?? 'image');

  const hostFileContext =
    typeof agentId === 'string' &&
    agentId.trim().length > 0 &&
    typeof sessionId === 'string' &&
    sessionId.trim().length > 0
      ? { agentId: agentId.trim(), sessionId: sessionId.trim() }
      : undefined;

  const resolvedSrc =
    resolveSessionAssetSrc([thumbnailFilePath, filePath, assetUrl], { hostFileContext }) ??
    thumbnailFilePath ??
    filePath ??
    assetUrl ??
    null;

  return {
    src: resolvedSrc,
    mediaType,
    additionalItemCount: Math.max(0, items.length - 1),
  };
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

// p1_system_execute_tool
export const ExecuteToolRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const toolName = args.toolName as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const parameters = args.parameters as Record<string, unknown> | undefined;
  const testContext = args.testContext as Record<string, unknown> | undefined;
  const paramsJson = formatJsonBlock(parameters, 900);
  const contextJson = formatJsonBlock(testContext, 900);
  return (
    <div className="space-y-2 rounded border border-blue-900/50 bg-blue-950/20 p-2">
      <RequestHeader
        title={t('toolRequest.executeTool', { tool: toolName || t('common.tool') })}
        reason={reason}
      />
      <KeyValueGrid rows={[{ label: t('common.tool'), value: toolName }]} />
      {paramsJson && (
        <div className="space-y-0.5">
          <div className="text-[10px] text-slate-500">{t('toolRequest.labels.parameters')}</div>
          <CodeBlock code={paramsJson} />
        </div>
      )}
      {contextJson && (
        <div className="space-y-0.5">
          <div className="text-[10px] text-slate-500">{t('toolRequest.labels.context')}</div>
          <CodeBlock code={contextJson} />
        </div>
      )}
    </div>
  );
});
ExecuteToolRequest.displayName = 'ExecuteToolRequest';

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

export const ListToolNamesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-2 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      <RequestHeader title={t('toolRequest.listToolNames')} reason={reason} />
    </div>
  );
});
ListToolNamesRequest.displayName = 'ListToolNamesRequest';

// p1_system_list_agents
export const ListAgentsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const includeUserCreated =
    typeof args.includeUserCreated === 'boolean' ? args.includeUserCreated : undefined;
  const action = args.action as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Bot size={14} className="text-purple-400" />}
      title={t('toolRequest.listAgents')}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.includeUser'), value: includeUserCreated },
        ]}
      />
    </BaseRequestPreview>
  );
});
ListAgentsRequest.displayName = 'ListAgentsRequest';

// p1_system_get_agent
export const GetAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const action = args.action as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Bot size={14} className="text-purple-400" />}
      title={`${t('toolRequest.viewAgent')} ${agentId || ''}`.trim()}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.agentId'), value: agentId, mono: true },
        ]}
      />
    </BaseRequestPreview>
  );
});
GetAgentRequest.displayName = 'GetAgentRequest';

// p1_system_create_or_update_agent
export const CreateOrUpdateAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const agentId = args.agentId as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const importUrl = args.importUrl as string | undefined;
  const importOwnerId = args.importOwnerId as string | undefined;
  const importAgentId = args.importAgentId as string | undefined;
  const toolTimeoutSeconds =
    typeof args.toolTimeoutSeconds === 'number' ? args.toolTimeoutSeconds : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const agentConfig = (args.agent && typeof args.agent === 'object' ? args.agent : {}) as Record<
    string,
    unknown
  >;
  const overrides: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (
      key === 'agent' ||
      key === 'agentId' ||
      key === 'cloneFrom' ||
      key === 'action' ||
      key === 'importUrl' ||
      key === 'importOwnerId' ||
      key === 'importAgentId' ||
      key === 'publicAgentId' ||
      key === 'apiKeyName' ||
      key === 'versionId' ||
      key === 'fromVersion' ||
      key === 'toVersion' ||
      key === 'reason' ||
      key.startsWith('x_aglit_ai_')
    ) {
      continue;
    }
    if (value === undefined) {
      continue;
    }
    overrides[key] = value as unknown;
  }
  const mergedConfig = { ...agentConfig, ...overrides };
  const toolIds = mergedConfig.toolIds as string[] | undefined;
  const categories = mergedConfig.categories as string[] | undefined;
  const examplePhrases = Array.isArray(mergedConfig.examplePhrases)
    ? mergedConfig.examplePhrases
        .map(item => (item as { phrase?: string })?.phrase)
        .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.length > 0)
    : [];
  const systemPrompt =
    typeof mergedConfig.systemPrompt === 'string' ? mergedConfig.systemPrompt : undefined;
  const description =
    typeof mergedConfig.description === 'string' ? mergedConfig.description : undefined;
  const mergedName = typeof mergedConfig.name === 'string' ? mergedConfig.name : undefined;
  const shortDescription =
    typeof mergedConfig.shortDescription === 'string' ? mergedConfig.shortDescription : undefined;
  const title =
    action === 'clone'
      ? t('toolRequest.cloneAgent')
      : action === 'import'
        ? t('toolRequest.importAgent')
        : action === 'delete'
          ? t('toolRequest.deleteAgent')
          : action === 'update'
            ? t('toolRequest.updateAgent')
            : t('toolRequest.createAgent');
  return (
    <BaseRequestPreview
      icon={<Bot size={14} className="text-purple-400" />}
      title={title}
      reason={reason}
    >
      {mergedName && <KeyValueRow label={t('toolRequest.labels.name')} value={mergedName} />}
      {shortDescription && (
        <KeyValueRow label={t('toolRequest.labels.summary')} value={shortDescription} />
      )}
      {description && (
        <KeyValueRow
          label={t('toolRequest.labels.description')}
          value={truncateText(description, 200)}
        />
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.agentId'), value: agentId, mono: true },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
          { label: t('toolRequest.labels.importUrl'), value: importUrl, mono: true },
          { label: t('toolRequest.labels.importOwner'), value: importOwnerId, mono: true },
          { label: t('toolRequest.labels.importAgentId'), value: importAgentId, mono: true },
          {
            label: t('toolRequest.labels.timeout'),
            value: toolTimeoutSeconds ? `${toolTimeoutSeconds}s` : undefined,
          },
        ]}
      />
      {categories && categories.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {categories.slice(0, 8).map(category => (
            <span
              key={category}
              className="rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-purple-200"
            >
              {category}
            </span>
          ))}
          {categories.length > 8 && (
            <span className="text-[11px] text-slate-500">
              {t('toolRequest.labels.more', { count: categories.length - 8 })}
            </span>
          )}
        </div>
      )}
      {toolIds && toolIds.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {toolIds.slice(0, 10).map(toolId => (
            <span
              key={toolId}
              className="rounded-full border border-slate-700/60 bg-slate-900/70 px-2 py-0.5 text-slate-200"
            >
              {toolId}
            </span>
          ))}
          {toolIds.length > 10 && (
            <span className="text-[11px] text-slate-500">
              {t('toolRequest.labels.more', { count: toolIds.length - 10 })}
            </span>
          )}
        </div>
      )}
      {systemPrompt && (
        <div className="space-y-1.5">
          <div className="text-sm text-slate-500">{t('toolRequest.labels.systemPrompt')}</div>
          <CodeBlock code={truncateText(systemPrompt, 600)} />
        </div>
      )}
      {examplePhrases.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-sm text-slate-500">{t('toolRequest.labels.examplePhrases')}</div>
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-sm text-slate-300">
            <div className="space-y-1">
              {examplePhrases.slice(0, 6).map((phrase, index) => (
                <div key={`${phrase}-${index}`}>"{truncateText(phrase, 120)}"</div>
              ))}
              {examplePhrases.length > 6 && (
                <div className="text-slate-500">
                  {t('toolRequest.labels.more', { count: examplePhrases.length - 6 })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </BaseRequestPreview>
  );
});
CreateOrUpdateAgentRequest.displayName = 'CreateOrUpdateAgentRequest';

// p1_system_update_system
export const UpdateSystemRequest = memo(({ args, agentId, sessionId }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const isUpdateHomeBackground = action === 'update_home_background';
  const backgroundPreview = isUpdateHomeBackground
    ? resolveUpdateHomeBackgroundPreview({ args, agentId, sessionId })
    : null;

  if (isUpdateHomeBackground) {
    return (
      <div className="space-y-1.5">
        <RequestHeader title="Update Home Background" reason={reason} />
        {backgroundPreview?.src ? (
          <div className="overflow-hidden rounded-lg border border-slate-700/60 bg-slate-950/70">
            {backgroundPreview.mediaType === 'video' ? (
              <video
                src={backgroundPreview.src}
                className="h-auto max-h-[200px] w-full object-contain bg-slate-950"
                muted
                playsInline
                controls
              />
            ) : (
              <SecureImage
                src={backgroundPreview.src}
                alt="New home background preview"
                className="h-auto max-h-[200px] w-full object-contain bg-slate-950"
                loading="lazy"
              />
            )}
          </div>
        ) : null}
      </div>
    );
  }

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

// Browser profile tools
export const ListBrowserProfilesRequest = memo((_props: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = 'list';
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Globe size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.listBrowserProfiles')}</span>
      </div>
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
ListBrowserProfilesRequest.displayName = 'ListBrowserProfilesRequest';

export const GetBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Globe size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.getBrowserProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetBrowserProfileRequest.displayName = 'GetBrowserProfileRequest';

export const CreateOrUpdateBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  const description = args.description as string | undefined;
  const action = args.action as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const securitySettings = formatJsonBlock(args.securitySettings, 900);
  const settings = formatJsonBlock(args.settings, 900);
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-blue-900/50 bg-blue-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-blue-200">
        <Globe size={14} className="text-blue-400" />
        <span className="font-medium text-sm">
          {profileId
            ? t('toolRequest.updateBrowserProfile')
            : t('toolRequest.createBrowserProfile')}
        </span>
        {name && <span className="text-[11px] font-mono text-blue-200/70">{name}</span>}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {description && (
        <div className="text-xs text-slate-300">{truncateText(description, 200)}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.profileId'), value: profileId, mono: true },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
        ]}
      />
      {securitySettings && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.securitySettings')}</div>
          <CodeBlock code={securitySettings} />
        </div>
      )}
      {settings && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.settings')}</div>
          <CodeBlock code={settings} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateBrowserProfileRequest.displayName = 'CreateOrUpdateBrowserProfileRequest';

export const DeleteBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Trash2 size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.deleteBrowserProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
DeleteBrowserProfileRequest.displayName = 'DeleteBrowserProfileRequest';

export const LaunchBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const url = args.url as string | undefined;
  const headless = args.headless as boolean | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Globe size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.launchBrowserProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-emerald-900/60 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      {url && (
        <div className="rounded-md border border-emerald-900/40 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {url}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.headless'), value: headless },
        ]}
      />
    </div>
  );
});
LaunchBrowserProfileRequest.displayName = 'LaunchBrowserProfileRequest';

export const GetBrowserProfileSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.browserSessions')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetBrowserProfileSessionsRequest.displayName = 'GetBrowserProfileSessionsRequest';

export const GetBrowserProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Settings size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.browserResources')}</span>
      </div>
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      {sessionId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetBrowserProfileResourcesRequest.displayName = 'GetBrowserProfileResourcesRequest';

export const CloseBrowserProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <XCircle size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.closeBrowserResources')}</span>
      </div>
      {profileId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      {sessionId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
CloseBrowserProfileResourcesRequest.displayName = 'CloseBrowserProfileResourcesRequest';

// Terminal profile tools
export const ListTerminalProfilesRequest = memo((_props: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = 'list';
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Terminal size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.listTerminalProfiles')}</span>
      </div>
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
ListTerminalProfilesRequest.displayName = 'ListTerminalProfilesRequest';

export const GetTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Terminal size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.getTerminalProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetTerminalProfileRequest.displayName = 'GetTerminalProfileRequest';

export const CreateOrUpdateTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  const description = args.description as string | undefined;
  const action = args.action as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const securitySettings = formatJsonBlock(args.securitySettings, 900);
  const settings = formatJsonBlock(args.settings, 900);
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-emerald-200">
        <Terminal size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">
          {profileId
            ? t('toolRequest.updateTerminalProfile')
            : t('toolRequest.createTerminalProfile')}
        </span>
        {name && <span className="text-[11px] font-mono text-emerald-200/70">{name}</span>}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {description && (
        <div className="text-xs text-slate-300">{truncateText(description, 200)}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.profileId'), value: profileId, mono: true },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
        ]}
      />
      {securitySettings && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.securitySettings')}</div>
          <CodeBlock code={securitySettings} />
        </div>
      )}
      {settings && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.settings')}</div>
          <CodeBlock code={settings} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateTerminalProfileRequest.displayName = 'CreateOrUpdateTerminalProfileRequest';

export const DeleteTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Trash2 size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.deleteTerminalProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
DeleteTerminalProfileRequest.displayName = 'DeleteTerminalProfileRequest';

export const LaunchTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const command = args.command as string | undefined;
  const workingDirectory = args.workingDirectory as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Terminal size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.launchTerminalProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-emerald-900/60 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      {command && (
        <div className="rounded-md border border-emerald-900/40 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {command}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.workingDir'), value: workingDirectory, mono: true },
        ]}
      />
    </div>
  );
});
LaunchTerminalProfileRequest.displayName = 'LaunchTerminalProfileRequest';

export const GetTerminalProfileSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Layers size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.terminalSessions')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetTerminalProfileSessionsRequest.displayName = 'GetTerminalProfileSessionsRequest';

export const GetTerminalProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Settings size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.terminalResources')}</span>
      </div>
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      {sessionId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetTerminalProfileResourcesRequest.displayName = 'GetTerminalProfileResourcesRequest';

export const CloseTerminalProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <XCircle size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.closeTerminalResources')}</span>
      </div>
      {profileId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      {sessionId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
CloseTerminalProfileResourcesRequest.displayName = 'CloseTerminalProfileResourcesRequest';

// Desktop app profile tools
export const ListDesktopAppProfilesRequest = memo((_props: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = 'list';
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Monitor size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.listDesktopAppProfiles')}</span>
      </div>
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
ListDesktopAppProfilesRequest.displayName = 'ListDesktopAppProfilesRequest';

export const GetDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Monitor size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.getDesktopAppProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetDesktopAppProfileRequest.displayName = 'GetDesktopAppProfileRequest';

export const CreateOrUpdateDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  const description = args.description as string | undefined;
  const action = args.action as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const allowedAppIds = Array.isArray(args.allowedAppIds) ? args.allowedAppIds : undefined;
  const settings = formatJsonBlock(args.settings, 900);
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-blue-900/50 bg-blue-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-blue-200">
        <Monitor size={14} className="text-blue-400" />
        <span className="font-medium text-sm">
          {profileId
            ? t('toolRequest.updateDesktopAppProfile')
            : t('toolRequest.createDesktopAppProfile')}
        </span>
        {name && <span className="text-[11px] font-mono text-blue-200/70">{name}</span>}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {description && (
        <div className="text-xs text-slate-300">{truncateText(description, 200)}</div>
      )}
      {allowedAppIds && allowedAppIds.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {allowedAppIds.map(appId => (
            <span
              key={String(appId)}
              className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-blue-200"
            >
              {String(appId)}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.profileId'), value: profileId, mono: true },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
        ]}
      />
      {settings && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.settings')}</div>
          <CodeBlock code={settings} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateDesktopAppProfileRequest.displayName = 'CreateOrUpdateDesktopAppProfileRequest';

export const DeleteDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Trash2 size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.deleteDesktopAppProfile')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {profileId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
DeleteDesktopAppProfileRequest.displayName = 'DeleteDesktopAppProfileRequest';

export const GetDesktopAppProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Settings size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.desktopAppResources')}</span>
      </div>
      {profileId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {profileId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
GetDesktopAppProfileResourcesRequest.displayName = 'GetDesktopAppProfileResourcesRequest';

export const CloseDesktopAppProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const profileId = args.profileId as string | undefined;
  const resourceIds = Array.isArray(args.resourceIds) ? args.resourceIds : undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <XCircle size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.closeDesktopAppResources')}</span>
      </div>
      {profileId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {profileId}
        </div>
      )}
      {resourceIds && resourceIds.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {resourceIds.map(resourceId => (
            <span
              key={String(resourceId)}
              className="rounded-full border border-rose-500/20 bg-rose-500/10 px-2 py-0.5 text-rose-200"
            >
              {String(resourceId)}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
CloseDesktopAppProfileResourcesRequest.displayName = 'CloseDesktopAppProfileResourcesRequest';

// Session management
export const ListBrowserSessionsRequest = memo((_props: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = 'list_sessions';
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.listBrowserSessions')}</span>
      </div>
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
ListBrowserSessionsRequest.displayName = 'ListBrowserSessionsRequest';

export const CloseBrowserSessionRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <XCircle size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.closeBrowserSession')}</span>
      </div>
      {sessionId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
CloseBrowserSessionRequest.displayName = 'CloseBrowserSessionRequest';

export const ListDesktopSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = (args.action as string | undefined) || 'list_sessions';
  const appIds = Array.isArray(args.appIds) ? args.appIds : undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-blue-200">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.listDesktopSessions')}</span>
      </div>
      {appIds && appIds.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {appIds.map(appId => (
            <span
              key={String(appId)}
              className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-blue-200"
            >
              {String(appId)}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
ListDesktopSessionsRequest.displayName = 'ListDesktopSessionsRequest';

export const CloseDesktopSessionRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <XCircle size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.closeDesktopSession')}</span>
      </div>
      {sessionId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
CloseDesktopSessionRequest.displayName = 'CloseDesktopSessionRequest';

export const ListTerminalSessionsRequest = memo((_props: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = 'list_sessions';
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Layers size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">{t('toolRequest.listTerminalSessions')}</span>
      </div>
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
ListTerminalSessionsRequest.displayName = 'ListTerminalSessionsRequest';

export const CloseTerminalSessionRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const sessionId = args.sessionId as string | undefined;
  const action = args.action as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <XCircle size={14} className="text-rose-400" />
        <span className="font-medium text-sm">{t('toolRequest.closeTerminalSession')}</span>
      </div>
      {sessionId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {sessionId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
CloseTerminalSessionRequest.displayName = 'CloseTerminalSessionRequest';

// Publishing
export const CreateApiKeyRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const agentId = args.agentId as string | undefined;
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
          { label: t('toolRequest.labels.agent'), value: agentId, mono: true },
        ]}
      />
    </div>
  );
});
CreateApiKeyRequest.displayName = 'CreateApiKeyRequest';

export const PublishPublicChatRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Upload size={14} />
        <span className="font-medium text-sm">{t('toolRequest.publishPublicChat')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {agentId && (
        <div className="rounded-md border border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {agentId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
PublishPublicChatRequest.displayName = 'PublishPublicChatRequest';

export const UnpublishPublicChatRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Download size={14} />
        <span className="font-medium text-sm">{t('toolRequest.unpublishPublicChat')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {agentId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {agentId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
UnpublishPublicChatRequest.displayName = 'UnpublishPublicChatRequest';

export const PublishLocalAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-2 text-emerald-200">
        <Link size={14} />
        <span className="font-medium text-sm">{t('toolRequest.publishLocalAgent')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {agentId && (
        <div className="rounded-md border border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {agentId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
PublishLocalAgentRequest.displayName = 'PublishLocalAgentRequest';

export const UnpublishLocalAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-2 text-rose-200">
        <Unlink size={14} />
        <span className="font-medium text-sm">{t('toolRequest.unpublishLocalAgent')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {agentId && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {agentId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
  );
});
UnpublishLocalAgentRequest.displayName = 'UnpublishLocalAgentRequest';

// Tools and MCP
export const CreateOrUpdateToolRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const toolId = args.toolId as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const name = args.name as string | undefined;
  const description = args.description as string | undefined;
  const categories = Array.isArray(args.categories) ? args.categories : undefined;
  const inputSchema = formatJsonBlock(args.inputSchema, 900);
  const outputSchema = formatJsonBlock(args.outputSchema, 900);
  const script = extractToolScript(args as Record<string, unknown>);
  const template = args.useTemplate as string | undefined;
  const proposedTool =
    args.proposedTool && typeof args.proposedTool === 'object'
      ? (args.proposedTool as Record<string, unknown>)
      : undefined;
  const proposedSummary = proposedTool
    ? formatJsonBlock(
        {
          toolId: proposedTool.toolId,
          name: proposedTool.name,
          description: proposedTool.description,
          categories: proposedTool.categories,
        },
        600
      )
    : null;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const title =
    action === 'delete'
      ? t('toolRequest.deleteTool')
      : action === 'clone'
        ? t('toolRequest.cloneTool')
        : action === 'update'
          ? t('toolRequest.updateTool')
          : t('toolRequest.createTool');
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2 text-slate-200">
        <Wrench size={14} className="text-amber-300" />
        <span className="font-medium text-sm">{title}</span>
        {(name || toolId) && (
          <span className="text-[11px] font-mono text-slate-400">{name || toolId}</span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {description && <div className="text-xs text-slate-300">{description}</div>}
      {categories && categories.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {categories.map(category => (
            <span
              key={String(category)}
              className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-amber-200"
            >
              {String(category)}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.toolId'), value: toolId, mono: true },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
          { label: t('toolRequest.labels.template'), value: template },
        ]}
      />
      {inputSchema && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.inputSchema')}</div>
          <CodeBlock code={inputSchema} />
        </div>
      )}
      {outputSchema && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.outputSchema')}</div>
          <CodeBlock code={outputSchema} />
        </div>
      )}
      {script && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.script')}</div>
          <CodeBlock code={script} />
        </div>
      )}
      {proposedSummary && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.proposedTool')}</div>
          <CodeBlock code={proposedSummary} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateToolRequest.displayName = 'CreateOrUpdateToolRequest';

// p1_tool (action=test)
export const TestToolRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const toolId = args.toolId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const action = args.action as string | undefined;
  const cloneFrom = args.cloneFrom as string | undefined;
  const name = args.name as string | undefined;
  const description = args.description as string | undefined;
  const categories = args.categories as string[] | undefined;
  const inputSchema = args.inputSchema as Record<string, unknown> | undefined;
  const outputSchema = args.outputSchema as Record<string, unknown> | undefined;
  const script = args.script as string | undefined;
  const useTemplate = args.useTemplate as boolean | undefined;
  const proposedTool = args.proposedTool as Record<string, unknown> | undefined;
  const testAction = args.testAction as string | undefined;
  const commitId = args.commitId as string | undefined;
  const timeout =
    typeof args.timeout === 'number' && Number.isFinite(args.timeout)
      ? `${args.timeout}ms`
      : undefined;
  const toolDefinition =
    args.toolDefinition && typeof args.toolDefinition === 'object'
      ? (args.toolDefinition as Record<string, unknown>)
      : undefined;
  const toolPath =
    toolDefinition && typeof toolDefinition.toolPath === 'string'
      ? (toolDefinition.toolPath as string)
      : undefined;
  const testArgs = args.args as Record<string, unknown> | undefined;
  return (
    <BaseRequestPreview
      icon={<TestTube size={14} className="text-amber-400" />}
      title={t('toolRequest.testToolTitle', { tool: toolId || '' }).trim()}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.toolId'), value: toolId, mono: true },
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.cloneFrom'), value: cloneFrom, mono: true },
          { label: t('toolRequest.labels.name'), value: name },
          { label: t('toolRequest.labels.description'), value: description },
          { label: t('toolRequest.labels.categories'), value: categories },
          { label: t('toolRequest.labels.inputSchema'), value: inputSchema, mono: true },
          { label: t('toolRequest.labels.outputSchema'), value: outputSchema, mono: true },
          { label: t('toolRequest.labels.script'), value: script, mono: true },
          { label: t('toolRequest.labels.template'), value: useTemplate },
          { label: t('toolRequest.labels.proposed'), value: proposedTool, mono: true },
          { label: t('toolRequest.labels.testAction'), value: testAction },
          { label: t('toolRequest.labels.commit'), value: commitId, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.toolPath'), value: toolPath, mono: true },
          { label: t('toolRequest.labels.args'), value: testArgs, mono: true },
        ]}
      />
    </BaseRequestPreview>
  );
});
TestToolRequest.displayName = 'TestToolRequest';

export const TestAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const prompts = Array.isArray(args.prompts)
    ? (args.prompts as string[]).filter(prompt => typeof prompt === 'string' && prompt.length > 0)
    : [];
  const maxPrompts =
    typeof args.maxPrompts === 'number' && Number.isFinite(args.maxPrompts)
      ? args.maxPrompts
      : undefined;
  const waitSeconds =
    typeof args.waitSeconds === 'number' && Number.isFinite(args.waitSeconds)
      ? args.waitSeconds
      : undefined;
  const agentConfig = args.agentConfig as Record<string, unknown> | undefined;
  const updates = args.updates as Record<string, unknown> | undefined;
  const sessionId = args.sessionId as string | undefined;
  const agentConfigJson = formatJsonBlock(agentConfig, 1200);
  const updatesJson = formatJsonBlock(updates, 1200);
  const examplePhrasesRaw =
    (agentConfig?.examplePhrases as Array<{ phrase?: string }> | undefined) ||
    (updates?.examplePhrases as Array<{ phrase?: string }> | undefined) ||
    [];
  const examplePhrases = Array.isArray(examplePhrasesRaw)
    ? examplePhrasesRaw
        .map(item => item?.phrase)
        .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.length > 0)
    : [];
  const promptPreview = prompts.length > 0 ? prompts : examplePhrases;
  return (
    <BaseRequestPreview
      icon={<TestTube size={14} className="text-amber-400" />}
      title={t('toolRequest.testAgentTitle', { agent: agentId || '' }).trim()}
      reason={reason}
    >
      {agentId && <KeyValueRow label={t('toolRequest.labels.agentId')} value={agentId} mono />}
      {typeof maxPrompts === 'number' && (
        <KeyValueRow label={t('toolRequest.labels.maxPrompts')} value={maxPrompts} />
      )}
      {typeof waitSeconds === 'number' && (
        <KeyValueRow label={t('toolRequest.labels.wait')} value={`${waitSeconds}s`} />
      )}
      {sessionId && <KeyValueRow label={t('toolRequest.labels.session')} value={sessionId} mono />}
      {agentConfigJson && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.agentConfig')}</div>
          <CodeBlock code={agentConfigJson} />
        </div>
      )}
      {updatesJson && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.updates')}</div>
          <CodeBlock code={updatesJson} />
        </div>
      )}
      {promptPreview.length > 0 && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-xs text-slate-300">
          <div className="text-slate-500 mb-2">
            {prompts.length > 0
              ? t('toolRequest.labels.prompts')
              : t('toolRequest.labels.examplePrompts')}
          </div>
          <div className="space-y-1">
            {promptPreview.slice(0, 6).map((prompt, index) => (
              <div key={`${prompt}-${index}`}>"{truncateText(prompt, 160)}"</div>
            ))}
            {promptPreview.length > 6 && (
              <div className="text-slate-500">
                {t('toolRequest.labels.more', { count: promptPreview.length - 6 })}
              </div>
            )}
          </div>
        </div>
      )}
      {promptPreview.length === 0 && (
        <div className="text-xs text-slate-500">
          {t('toolRequest.labels.usesAgentExamplePhrases')}
        </div>
      )}
    </BaseRequestPreview>
  );
});
TestAgentRequest.displayName = 'TestAgentRequest';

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

export const IntegrateWithMcpRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const url = args.url as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Server size={14} />
        <span className="font-medium text-sm">
          {t('toolRequest.integrateWithMcp', { name: name || '' })}
        </span>
      </div>
      {url && <div className="text-xs text-slate-500 break-all">{url}</div>}
    </div>
  );
});
IntegrateWithMcpRequest.displayName = 'IntegrateWithMcpRequest';

export const SearchMcpServersRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const query = args.query as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Search size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.searchMcpServers')}</span>
      </div>
      {query && (
        <div className="text-xs text-slate-500">
          {t('toolRequest.labels.query')}: {query}
        </div>
      )}
    </div>
  );
});
SearchMcpServersRequest.displayName = 'SearchMcpServersRequest';

// Evaluation
export const GetEvaluationRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const targetType = args.targetType as string | undefined;
  const targetId = args.targetId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <ClipboardCheck size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.getEvaluation')}</span>
      </div>
      {targetType && targetId && (
        <div className="text-xs text-slate-500">
          {targetType}: {targetId}
        </div>
      )}
    </div>
  );
});
GetEvaluationRequest.displayName = 'GetEvaluationRequest';

export const ClearEvaluationRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const evaluationIds = args.evaluationIds as string[] | undefined;
  const count = Array.isArray(evaluationIds) ? evaluationIds.length : 0;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <ClipboardCheck size={14} />
        <span className="font-medium text-sm">{t('toolRequest.clearEvaluations', { count })}</span>
      </div>
    </div>
  );
});
ClearEvaluationRequest.displayName = 'ClearEvaluationRequest';

// Agent management continued
export const DeleteAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Trash2 size={14} className="text-rose-400" />}
      title={t('toolRequest.deleteAgent')}
      reason={reason}
    >
      <KeyValueGrid
        rows={[{ label: t('toolRequest.labels.agentId'), value: agentId, mono: true }]}
      />
    </BaseRequestPreview>
  );
});
DeleteAgentRequest.displayName = 'DeleteAgentRequest';

export const PreviewAgentRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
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
          { label: t('toolRequest.labels.publicId'), value: agentId, mono: true },
        ]}
      />
    </BaseRequestPreview>
  );
});
PreviewAgentRequest.displayName = 'PreviewAgentRequest';

export const GetAgentVersionsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <BaseRequestPreview
      icon={<List size={14} className="text-purple-400" />}
      title={t('toolRequest.getAgentVersions')}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.agentId'), value: agentId, mono: true },
        ]}
      />
    </BaseRequestPreview>
  );
});
GetAgentVersionsRequest.displayName = 'GetAgentVersionsRequest';

export const GetAgentVersionRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const versionId =
    typeof args.versionId === 'number' && Number.isFinite(args.versionId)
      ? args.versionId
      : undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Eye size={14} className="text-purple-400" />}
      title={t('toolRequest.getAgentVersion', { version: versionId ?? '' }).trim()}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.agentId'), value: agentId, mono: true },
          { label: t('toolRequest.labels.version'), value: versionId },
        ]}
      />
    </BaseRequestPreview>
  );
});
GetAgentVersionRequest.displayName = 'GetAgentVersionRequest';

export const CompareAgentVersionsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const fromVersion =
    typeof args.fromVersion === 'number' && Number.isFinite(args.fromVersion)
      ? args.fromVersion
      : undefined;
  const toVersion =
    typeof args.toVersion === 'number' && Number.isFinite(args.toVersion)
      ? args.toVersion
      : undefined;
  const action = args.action as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <BaseRequestPreview
      icon={<GitCompare size={14} className="text-purple-400" />}
      title={t('toolRequest.compareAgentVersions')}
      reason={reason}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.agentId'), value: agentId, mono: true },
          { label: t('toolRequest.labels.fromVersion'), value: fromVersion },
          { label: t('toolRequest.labels.toVersion'), value: toVersion },
        ]}
      />
    </BaseRequestPreview>
  );
});
CompareAgentVersionsRequest.displayName = 'CompareAgentVersionsRequest';

// Task management
export const CreateOrUpdateTaskRequest = memo(({ args, _meta }: ToolRequestProps) => {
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
  const title =
    action === 'create_ephemeral_browser_link_task' ||
    action === 'create_ephemeral_native_link_task'
      ? 'Create Link Task'
      : action === 'continue'
        ? (typeof _meta?.actionLabel === 'string' && _meta.actionLabel.trim()) ||
          t('toolRequest.updateTask')
        : action === 'clone'
          ? t('toolRequest.cloneTask')
          : taskId
            ? t('toolRequest.updateTask')
            : t('toolRequest.createTask');
  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/25 p-3 text-foreground">
      <div className="flex flex-wrap items-center gap-2 text-foreground">
        {action === 'continue' ? (
          <RefreshCw size={14} className="animate-spin" />
        ) : (
          <Plus size={14} />
        )}
        <span className="font-medium text-sm">{title}</span>
        {name && <span className="font-mono text-[11px] text-muted-foreground">{name}</span>}
      </div>
      {reason && <div className="text-xs italic text-muted-foreground">{reason}</div>}
      {description && <div className="text-xs text-foreground">{description}</div>}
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
        <div className="flex flex-wrap gap-2 text-[11px]">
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
          <div className="text-xs text-slate-500">{t('toolRequest.labels.trigger')}</div>
          <CodeBlock code={triggerJson} />
        </div>
      )}
      {sequenceJson && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolRequest.labels.sequence')}</div>
          <CodeBlock code={sequenceJson} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateTaskRequest.displayName = 'CreateOrUpdateTaskRequest';

export const InspectTaskRunsRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  const taskId = args.taskId as string | undefined;
  const runId = args.runId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const isSingleRun = action === 'get_run';

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/25 p-3 text-foreground">
      <div className="flex items-center gap-2 text-foreground">
        <Eye size={14} />
        <span className="text-sm font-medium">
          {isSingleRun ? 'Inspect Task Run' : 'Inspect Task Runs'}
        </span>
      </div>
      {reason ? <div className="text-xs italic text-muted-foreground">{reason}</div> : null}
      <KeyValueGrid
        rows={[
          { label: 'Task', value: taskId, mono: true },
          { label: 'Run', value: runId, mono: true },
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
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-slate-200">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.listTasks')}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {search && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {search}
        </div>
      )}
      {categories && categories.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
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
  const { t } = useTypedTranslation();
  const action = args.action as string | undefined;
  const taskId = args.taskId as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-2 text-slate-200">
        <Eye size={14} className="text-blue-400" />
        <span className="font-medium text-sm">{t('toolRequest.viewTask')}</span>
      </div>
      {taskId && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {taskId}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolRequest.labels.action'), value: action }]} />
    </div>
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
