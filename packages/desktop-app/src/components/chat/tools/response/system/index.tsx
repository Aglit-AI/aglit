// Additional system response components - inline for efficiency
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  Bot,
  CheckCircle2,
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
  Play,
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
  CodeBlock,
  KeyValueRow,
  ToolPreviewHeader,
} from '../../components/BaseToolPreview';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { AddTodosResponse } from './AddTodosResponse';
export { InitializeTaskResponse } from './InitializeTaskResponse';
export { ViewTodosResponse } from './ViewTodosResponse';
export { MarkTodoDoneResponse } from './MarkTodoDoneResponse';
export { TodoListSnapshot, type TodoItem } from './TodoListSnapshot';
export { WaitResponse } from './WaitResponse';
export { CustomToolResponse } from './CustomToolResponse';
export { CameraResponse } from './CameraResponse';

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
    (typeof record.agentId === 'string' && record.agentId) ||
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
  const externalAgentId =
    typeof importSource?.externalAgentId === 'string' ? importSource.externalAgentId : undefined;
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
      {(sourceUrl || externalAgentId || importedAt) && (
        <div className="mt-3 text-[11px] text-slate-400">
          Imported {externalAgentId ? `from ${externalAgentId}` : ''}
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

const TaskIdAnchorLink = ({ taskId, displayId }: { taskId?: string; displayId?: string }) => {
  if (!taskId || !displayId) {
    return null;
  }
  return (
    <a
      href={`/tasks/${encodeURIComponent(taskId)}`}
      className="font-mono text-[10px] text-muted-foreground underline hover:text-foreground"
      title={`Open task ${displayId}`}
    >
      {displayId}
    </a>
  );
};

const TaskCard = ({
  task,
  accent = 'slate',
  showId = true,
}: {
  task: Record<string, unknown>;
  accent?: 'slate' | 'emerald' | 'blue' | 'rose';
  showId?: boolean;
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
    <div className={`space-y-1 rounded border px-2 py-1.5 text-foreground ${accentClasses}`}>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-[11px] font-medium">{name}</span>
        {showId ? <TaskIdAnchorLink taskId={taskId} displayId={taskDisplayId} /> : null}
        {status ? (
          <span className="ml-auto text-[10px] text-muted-foreground">{status}</span>
        ) : null}
      </div>
      {description ? (
        <div className="line-clamp-3 text-[10px] text-muted-foreground">{description}</div>
      ) : null}
    </div>
  );
};

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const BrowserProfileCard = ({
  profile,
  accent = 'slate',
}: {
  profile: Record<string, unknown>;
  accent?: 'slate' | 'emerald' | 'blue' | 'rose';
}) => {
  const { t } = useTypedTranslation();
  const name = typeof profile.name === 'string' ? profile.name : undefined;
  const description = typeof profile.description === 'string' ? profile.description : undefined;
  const id = typeof profile.id === 'string' ? profile.id : undefined;
  const isActive = typeof profile.isActive === 'boolean' ? profile.isActive : undefined;
  const isDefault = typeof profile.isDefault === 'boolean' ? profile.isDefault : undefined;
  const version = typeof profile.version === 'number' ? profile.version : undefined;
  const createdAt = typeof profile.createdAt === 'string' ? profile.createdAt : undefined;
  const updatedAt = typeof profile.updatedAt === 'string' ? profile.updatedAt : undefined;
  const lastUsed = typeof profile.lastUsed === 'string' ? profile.lastUsed : undefined;
  const settings = toRecord(profile.settings);
  const metadata = settings ? toRecord(settings.metadata) : null;
  const securitySettings = settings ? settings.securitySettings : undefined;
  const usageStats = toRecord(profile.usageStats);
  const categories = Array.isArray(metadata?.categories) ? (metadata?.categories as string[]) : [];
  const securityJson = formatJsonBlock(securitySettings, 900);

  const accentClasses = {
    slate: 'border-slate-800/70 bg-slate-900/60',
    emerald: 'border-emerald-900/60 bg-emerald-950/20',
    blue: 'border-slate-700/60 bg-slate-950/40',
    rose: 'border-rose-900/60 bg-rose-950/20',
  }[accent];

  return (
    <div className={`space-y-3 rounded border p-3 ${accentClasses}`}>
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Globe size={12} className="text-blue-300" />
        <span className="text-xs font-medium">{name || 'Browser Profile'}</span>
        {id && <span className="text-[11px] font-mono text-slate-400">{id}</span>}
        {isActive !== undefined && (
          <span className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-[11px] text-slate-300">
            {isActive ? 'Active' : 'Inactive'}
          </span>
        )}
      </div>
      {description && <div className="text-xs text-slate-300">{description}</div>}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {categories.map(category => (
            <span
              key={category}
              className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-slate-300"
            >
              {category}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.default'), value: isDefault },
          { label: t('toolResponse.labels.version'), value: version },
          { label: t('toolResponse.labels.lastUsed'), value: lastUsed, mono: true },
          { label: t('toolResponse.labels.created'), value: createdAt, mono: true },
          { label: t('toolResponse.labels.updated'), value: updatedAt, mono: true },
        ]}
      />
      {usageStats && (
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.totalSessions'), value: usageStats.totalSessions },
            { label: t('toolResponse.labels.completed'), value: usageStats.completedSessions },
            { label: t('toolResponse.labels.active'), value: usageStats.activeSessions },
          ]}
        />
      )}
      {securityJson && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.labels.security')}</div>
          <CodeBlock code={securityJson} />
        </div>
      )}
    </div>
  );
};

const BrowserSessionCard = ({ session }: { session: Record<string, unknown> }) => {
  const { t } = useTypedTranslation();
  const sessionId = typeof session.sessionId === 'string' ? session.sessionId : undefined;
  const profileId =
    typeof session.browserProfileId === 'string' ? session.browserProfileId : undefined;
  const agentId = typeof session.agentId === 'string' ? session.agentId : undefined;
  const windowId = typeof session.windowId === 'string' ? session.windowId : undefined;
  const createdAt = typeof session.createdAt === 'string' ? session.createdAt : undefined;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-900/60 p-3 space-y-1">
      <div className="flex items-center gap-1.5 text-slate-200">
        <Layers size={12} className="text-blue-300" />
        <span className="text-xs font-medium">{t('toolResponse.sections.browserSession')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.profile'), value: profileId, mono: true },
          { label: t('toolResponse.labels.agent'), value: agentId, mono: true },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.created'), value: createdAt, mono: true },
        ]}
      />
    </div>
  );
};

const BrowserResourceCard = ({ resource }: { resource: Record<string, unknown> }) => {
  const { t } = useTypedTranslation();
  const resourceId = typeof resource.resourceId === 'string' ? resource.resourceId : undefined;
  const sessionId = typeof resource.sessionId === 'string' ? resource.sessionId : undefined;
  const url = typeof resource.url === 'string' ? resource.url : undefined;
  const windowId = typeof resource.windowId === 'string' ? resource.windowId : undefined;
  const registeredAt =
    typeof resource.registeredAt === 'number' ? resource.registeredAt : undefined;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-900/60 p-3 space-y-1">
      <div className="flex items-center gap-1.5 text-slate-200">
        <Settings size={12} className="text-blue-300" />
        <span className="text-xs font-medium">{t('toolResponse.sections.browserResource')}</span>
      </div>
      {url && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {url}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.resourceId'), value: resourceId, mono: true },
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.registered'), value: registeredAt },
        ]}
      />
    </div>
  );
};

const TerminalProfileCard = ({
  profile,
  accent = 'slate',
}: {
  profile: Record<string, unknown>;
  accent?: 'slate' | 'emerald' | 'blue' | 'rose';
}) => {
  const { t } = useTypedTranslation();
  const name = typeof profile.name === 'string' ? profile.name : undefined;
  const description = typeof profile.description === 'string' ? profile.description : undefined;
  const id = typeof profile.id === 'string' ? profile.id : undefined;
  const isActive = typeof profile.isActive === 'boolean' ? profile.isActive : undefined;
  const createdAt = typeof profile.createdAt === 'string' ? profile.createdAt : undefined;
  const lastUsed = typeof profile.lastUsed === 'string' ? profile.lastUsed : undefined;
  const settings = toRecord(profile.settings);
  const metadata = settings ? toRecord(settings.metadata) : null;
  const securitySettings = settings ? settings.securitySettings : undefined;
  const categories = Array.isArray(metadata?.categories) ? (metadata?.categories as string[]) : [];
  const securityJson = formatJsonBlock(securitySettings, 900);

  const accentClasses = {
    slate: 'border-slate-800/70 bg-slate-900/60',
    emerald: 'border-emerald-900/60 bg-emerald-950/20',
    blue: 'border-slate-700/60 bg-slate-950/40',
    rose: 'border-rose-900/60 bg-rose-950/20',
  }[accent];

  return (
    <div className={`space-y-3 rounded border p-3 ${accentClasses}`}>
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Terminal size={12} className="text-emerald-300" />
        <span className="text-xs font-medium">{name || 'Terminal Profile'}</span>
        {id && <span className="text-[11px] font-mono text-slate-400">{id}</span>}
        {isActive !== undefined && (
          <span className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-[11px] text-slate-300">
            {isActive ? 'Active' : 'Inactive'}
          </span>
        )}
      </div>
      {description && <div className="text-xs text-slate-300">{description}</div>}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {categories.map(category => (
            <span
              key={category}
              className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-slate-300"
            >
              {category}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.lastUsed'), value: lastUsed, mono: true },
          { label: t('toolResponse.labels.created'), value: createdAt, mono: true },
        ]}
      />
      {securityJson && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.labels.security')}</div>
          <CodeBlock code={securityJson} />
        </div>
      )}
    </div>
  );
};

const TerminalSessionCard = ({ session }: { session: Record<string, unknown> }) => {
  const { t } = useTypedTranslation();
  const sessionId =
    typeof session.sessionId === 'string'
      ? session.sessionId
      : typeof session.id === 'string'
        ? session.id
        : undefined;
  const profileId = typeof session.profileId === 'string' ? session.profileId : undefined;
  const agentId = typeof session.agentId === 'string' ? session.agentId : undefined;
  const windowId = typeof session.windowId === 'string' ? session.windowId : undefined;
  const workingDirectory =
    typeof session.workingDirectory === 'string' ? session.workingDirectory : undefined;
  const shell = typeof session.shell === 'string' ? session.shell : undefined;
  const executionMode =
    typeof session.executionMode === 'string' ? session.executionMode : undefined;
  const isActive = typeof session.isActive === 'boolean' ? session.isActive : undefined;
  const createdAt = typeof session.createdAt === 'string' ? session.createdAt : undefined;
  const lastActivity = typeof session.lastActivity === 'string' ? session.lastActivity : undefined;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-900/60 p-3 space-y-1">
      <div className="flex items-center gap-1.5 text-slate-200">
        <Layers size={12} className="text-emerald-300" />
        <span className="text-xs font-medium">{t('toolResponse.sections.terminalSession')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.profile'), value: profileId, mono: true },
          { label: t('toolResponse.labels.agent'), value: agentId, mono: true },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.workingDir'), value: workingDirectory, mono: true },
          { label: t('toolResponse.labels.shell'), value: shell },
          { label: t('toolResponse.labels.mode'), value: executionMode },
          { label: t('toolResponse.labels.active'), value: isActive },
          { label: t('toolResponse.labels.created'), value: createdAt, mono: true },
          { label: t('toolResponse.labels.lastActivity'), value: lastActivity, mono: true },
        ]}
      />
    </div>
  );
};

const TerminalResourceCard = ({ resource }: { resource: Record<string, unknown> }) => {
  const { t } = useTypedTranslation();
  const resourceId = typeof resource.resourceId === 'string' ? resource.resourceId : undefined;
  const sessionId = typeof resource.sessionId === 'string' ? resource.sessionId : undefined;
  const windowId = typeof resource.windowId === 'string' ? resource.windowId : undefined;
  const pid = typeof resource.pid === 'number' ? resource.pid : undefined;
  const registeredAt =
    typeof resource.registeredAt === 'number' ? resource.registeredAt : undefined;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-900/60 p-3 space-y-1">
      <div className="flex items-center gap-1.5 text-slate-200">
        <Settings size={12} className="text-emerald-300" />
        <span className="text-xs font-medium">{t('toolResponse.sections.terminalResource')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.resourceId'), value: resourceId, mono: true },
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.pid'), value: pid },
          { label: t('toolResponse.labels.registered'), value: registeredAt },
        ]}
      />
    </div>
  );
};

const DesktopAppProfileCard = ({
  profile,
  accent = 'slate',
}: {
  profile: Record<string, unknown>;
  accent?: 'slate' | 'emerald' | 'blue' | 'rose';
}) => {
  const { t } = useTypedTranslation();
  const name = typeof profile.name === 'string' ? profile.name : undefined;
  const description = typeof profile.description === 'string' ? profile.description : undefined;
  const id = typeof profile.id === 'string' ? profile.id : undefined;
  const isActive = typeof profile.isActive === 'boolean' ? profile.isActive : undefined;
  const isDefault = typeof profile.isDefault === 'boolean' ? profile.isDefault : undefined;
  const version = typeof profile.version === 'number' ? profile.version : undefined;
  const createdAt = typeof profile.createdAt === 'string' ? profile.createdAt : undefined;
  const updatedAt = typeof profile.updatedAt === 'string' ? profile.updatedAt : undefined;
  const lastUsed = typeof profile.lastUsed === 'string' ? profile.lastUsed : undefined;
  const settings = toRecord(profile.settings);
  const metadata = settings ? toRecord(settings.metadata) : null;
  const securitySettings = settings ? toRecord(settings.securitySettings) : null;
  const categories = Array.isArray(metadata?.categories) ? (metadata?.categories as string[]) : [];
  const allowedAppIds = Array.isArray(securitySettings?.allowedAppIds)
    ? (securitySettings?.allowedAppIds as string[])
    : [];
  const blockedAppIds = Array.isArray(securitySettings?.blockedAppIds)
    ? (securitySettings?.blockedAppIds as string[])
    : [];
  const allowAllApps =
    typeof securitySettings?.allowAllApps === 'boolean' ? securitySettings.allowAllApps : undefined;

  const accentClasses = {
    slate: 'border-slate-800/70 bg-slate-900/60',
    emerald: 'border-emerald-900/60 bg-emerald-950/20',
    blue: 'border-slate-700/60 bg-slate-950/40',
    rose: 'border-rose-900/60 bg-rose-950/20',
  }[accent];

  return (
    <div className={`space-y-3 rounded border p-3 ${accentClasses}`}>
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Monitor size={12} className="text-blue-300" />
        <span className="text-xs font-medium">{name || 'Desktop App Profile'}</span>
        {id && <span className="text-[11px] font-mono text-slate-400">{id}</span>}
        {isActive !== undefined && (
          <span className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-[11px] text-slate-300">
            {isActive ? 'Active' : 'Inactive'}
          </span>
        )}
      </div>
      {description && <div className="text-xs text-slate-300">{description}</div>}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {categories.map(category => (
            <span
              key={category}
              className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-slate-300"
            >
              {category}
            </span>
          ))}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.default'), value: isDefault },
          { label: t('toolResponse.labels.version'), value: version },
          { label: t('toolResponse.labels.lastUsed'), value: lastUsed, mono: true },
          { label: t('toolResponse.labels.created'), value: createdAt, mono: true },
          { label: t('toolResponse.labels.updated'), value: updatedAt, mono: true },
          { label: t('toolResponse.labels.allowAll'), value: allowAllApps },
        ]}
      />
      {allowedAppIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {allowedAppIds.map(appId => (
            <span
              key={appId}
              className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-emerald-200"
            >
              {appId}
            </span>
          ))}
        </div>
      )}
      {blockedAppIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {blockedAppIds.map(appId => (
            <span
              key={appId}
              className="rounded-full border border-rose-500/20 bg-rose-500/10 px-2 py-0.5 text-rose-200"
            >
              {appId}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

const DesktopSessionCard = ({ session }: { session: Record<string, unknown> }) => {
  const { t } = useTypedTranslation();
  const sessionId =
    typeof session.sessionId === 'string'
      ? session.sessionId
      : typeof session.id === 'string'
        ? session.id
        : undefined;
  const profileId = typeof session.profileId === 'string' ? session.profileId : undefined;
  const agentId = typeof session.agentId === 'string' ? session.agentId : undefined;
  const appId = typeof session.appId === 'string' ? session.appId : undefined;
  const appName = typeof session.appName === 'string' ? session.appName : undefined;
  const windowId = typeof session.windowId === 'string' ? session.windowId : undefined;
  const isActive = typeof session.isActive === 'boolean' ? session.isActive : undefined;
  const createdAt = typeof session.createdAt === 'string' ? session.createdAt : undefined;
  const lastActivity = typeof session.lastActivity === 'string' ? session.lastActivity : undefined;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-900/60 p-3 space-y-1">
      <div className="flex items-center gap-1.5 text-slate-200">
        <Layers size={12} className="text-blue-300" />
        <span className="text-xs font-medium">{t('toolResponse.sections.desktopSession')}</span>
      </div>
      {appName && <div className="text-xs text-slate-300">{appName}</div>}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.profile'), value: profileId, mono: true },
          { label: t('toolResponse.labels.agent'), value: agentId, mono: true },
          { label: t('toolResponse.labels.appId'), value: appId, mono: true },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.active'), value: isActive },
          { label: t('toolResponse.labels.created'), value: createdAt, mono: true },
          { label: t('toolResponse.labels.lastActivity'), value: lastActivity, mono: true },
        ]}
      />
    </div>
  );
};

const DesktopAppResourceCard = ({ resource }: { resource: Record<string, unknown> }) => {
  const { t } = useTypedTranslation();
  const resourceId = typeof resource.resourceId === 'string' ? resource.resourceId : undefined;
  const sessionId = typeof resource.sessionId === 'string' ? resource.sessionId : undefined;
  const appId = typeof resource.appId === 'string' ? resource.appId : undefined;
  const appName = typeof resource.appName === 'string' ? resource.appName : undefined;
  const windowId = typeof resource.windowId === 'string' ? resource.windowId : undefined;
  const windowName = typeof resource.windowName === 'string' ? resource.windowName : undefined;
  const registeredAt =
    typeof resource.registeredAt === 'number' ? resource.registeredAt : undefined;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-900/60 p-3 space-y-1">
      <div className="flex items-center gap-1.5 text-slate-200">
        <Settings size={12} className="text-blue-300" />
        <span className="text-xs font-medium">{t('toolResponse.sections.desktopResource')}</span>
      </div>
      {windowName && <div className="text-xs text-slate-300">{windowName}</div>}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.resourceId'), value: resourceId, mono: true },
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.appId'), value: appId, mono: true },
          { label: t('toolResponse.labels.app'), value: appName },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.registered'), value: registeredAt },
        ]}
      />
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

// p1_system_execute_tool
export const ExecuteToolResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const toolName = args.toolName as string | undefined;
  const output = extractTypedOutput<{
    result?: unknown;
    toolName?: string;
    executionTime?: number;
  }>(result, _meta);
  const resultJson = formatJsonBlock(output?.result, 900);
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-950/40 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <Play size={12} />}
        <span className="font-medium">
          {isError
            ? t('toolResponse.toolExecutionFailed', {
                tool: output?.toolName || toolName || t('toolResponse.tool'),
              })
            : t('toolResponse.toolExecuted', {
                tool: output?.toolName || toolName || t('toolResponse.tool'),
              })}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.tool'), value: output?.toolName || toolName },
          { label: t('toolResponse.labels.time'), value: output?.executionTime },
        ]}
      />
      {resultJson && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.labels.result')}</div>
          <CodeBlock code={resultJson} />
        </div>
      )}
    </div>
  );
});
ExecuteToolResponse.displayName = 'ExecuteToolResponse';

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

export const ListToolNamesResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{ tools?: string[]; count?: number }>(result, _meta);
  const tools = Array.isArray(output?.tools) ? output?.tools : [];
  const count = output?.count ?? tools.length;
  return (
    <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <List size={12} />}
        <span className="font-medium">
          {isError ? t('toolResponse.listFailed') : t('toolResponse.toolNamesCount', { count })}
        </span>
      </div>
      {tools.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {tools.slice(0, 12).map(tool => (
            <span
              key={tool}
              className="rounded-full border border-slate-600/40 bg-slate-800/40 px-2 py-0.5 text-slate-300"
            >
              {tool}
            </span>
          ))}
          {tools.length > 12 && (
            <span className="text-[11px] text-slate-500">
              {t('toolResponse.moreCount', { count: tools.length - 12 })}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
ListToolNamesResponse.displayName = 'ListToolNamesResponse';

// p1_system_list_agents
export const ListAgentsResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    agents?: unknown[];
    total?: number;
    success?: boolean;
    operation?: string;
  }>(result, _meta);
  const agents = Array.isArray(output?.agents) ? output?.agents : [];
  const count = agents.length;
  const total = typeof output?.total === 'number' ? output.total : undefined;
  const hasError = output?.success === false || isError;
  return (
    <BaseResponsePreview
      title={hasError ? t('toolResponse.listFailed') : t('toolResponse.agentsFound', { count })}
      isError={hasError}
      icon={hasError ? <XCircle size={12} /> : <Bot size={12} />}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.total'), value: total },
          { label: t('toolResponse.labels.returned'), value: count },
        ]}
      />
      {agents.length > 0 ? (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {agents.slice(0, 6).map((agent, index) => (
            <AgentSummaryCard key={`agent-${index}`} agent={agent} />
          ))}
          {agents.length > 6 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreCount', { count: agents.length - 6 })}
            </div>
          )}
        </div>
      ) : (
        <div className="text-xs text-slate-500">{t('toolResponse.noAgentsReturned')}</div>
      )}
    </BaseResponsePreview>
  );
});
ListAgentsResponse.displayName = 'ListAgentsResponse';

// p1_system_get_agent
export const GetAgentResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    agent?: unknown;
    agentId?: string;
    found?: boolean;
    success?: boolean;
    operation?: string;
  }>(result, _meta);
  const agentRecord = toAgentRecord(output?.agent);
  const name = agentRecord?.name as string | undefined;
  const description = agentRecord?.description as string | undefined;
  const shortDescription = agentRecord?.shortDescription as string | undefined;
  const systemPrompt = agentRecord?.systemPrompt as string | undefined;
  const toolIds = Array.isArray(agentRecord?.toolIds)
    ? (agentRecord?.toolIds as string[]).filter(toolId => typeof toolId === 'string')
    : [];
  const categories = Array.isArray(agentRecord?.categories)
    ? (agentRecord?.categories as string[]).filter(category => typeof category === 'string')
    : [];
  const examplePhrases = Array.isArray(agentRecord?.examplePhrases)
    ? (agentRecord?.examplePhrases as Array<{ phrase?: string }>)
        .map(item => item?.phrase)
        .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.length > 0)
    : [];
  const importSource = toAgentRecord(agentRecord?.importSource);
  const agentId = output?.agentId || (args.agentId as string | undefined);
  const hasError = output?.success === false || isError;
  return (
    <BaseResponsePreview
      title={
        hasError
          ? t('toolResponse.getAgentFailed')
          : t('toolResponse.agentInfo', { name: name || agentId || t('toolResponse.unknown') })
      }
      isError={hasError}
      icon={hasError ? <XCircle size={12} /> : <Bot size={12} />}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.found'), value: output?.found },
          { label: t('toolResponse.labels.agentId'), value: agentId, mono: true },
          {
            label: t('toolResponse.labels.importUrl'),
            value: importSource?.sourceUrl as string | undefined,
            mono: true,
          },
          {
            label: t('toolResponse.labels.importedAt'),
            value: importSource?.importedAt as string | undefined,
          },
        ]}
      />
      {shortDescription && <KeyValueRow label="Summary" value={shortDescription} />}
      {description && <KeyValueRow label="Description" value={truncateText(description, 200)} />}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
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
              {t('common.more', { count: categories.length - 8 })}
            </span>
          )}
        </div>
      )}
      {toolIds.length > 0 && (
        <KeyValueRow
          label={t('toolResponse.labels.tool')}
          value={t('toolResponse.toolsConfigured', { count: toolIds.length })}
        />
      )}
      {systemPrompt && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.sections.systemPrompt')}</div>
          <CodeBlock code={truncateText(systemPrompt, 800)} />
        </div>
      )}
      {examplePhrases.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.sections.examplePhrases')}</div>
          <CodeBlock
            code={examplePhrases
              .slice(0, 6)
              .map(phrase => `- ${phrase}`)
              .join('\n')}
          />
          {examplePhrases.length > 6 && (
            <div className="text-xs text-slate-500">
              {t('common.more', { count: examplePhrases.length - 6 })}
            </div>
          )}
        </div>
      )}
    </BaseResponsePreview>
  );
});
GetAgentResponse.displayName = 'GetAgentResponse';

// p1_system_create_or_update_agent
export const CreateOrUpdateAgentResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const agentId = args.agentId as string | undefined;
    const name = args.name as string | undefined;
    const output = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      agentId?: string;
      changes?: Array<{ field?: string; action?: string; from?: unknown; to?: unknown }>;
      clonedFrom?: string;
      cleanedUpRemoteAccess?: boolean;
      config?: Record<string, unknown>;
    }>(result, _meta);
    const effectiveAgentId = output?.agentId || agentId;
    const operation = output?.operation;
    const title = isError
      ? t('toolResponse.agentUpdateFailed')
      : operation === 'deleted'
        ? t('toolResponse.agentDeleted')
        : operation === 'cloned'
          ? t('toolResponse.agentCloned')
          : operation === 'imported'
            ? t('toolResponse.agentImported')
            : operation === 'updated'
              ? t('toolResponse.agentUpdated')
              : t('toolResponse.agentCreated');
    const changes = Array.isArray(output?.changes) ? output?.changes : [];
    const configRecord = toAgentRecord(output?.config);
    const nameFromResult = configRecord?.name as string | undefined;
    const systemPrompt = configRecord?.systemPrompt as string | undefined;
    const categories = Array.isArray(configRecord?.categories)
      ? (configRecord?.categories as string[]).filter(category => typeof category === 'string')
      : [];
    const toolIds = Array.isArray(configRecord?.toolIds)
      ? (configRecord?.toolIds as string[]).filter(toolId => typeof toolId === 'string')
      : [];
    return (
      <BaseResponsePreview
        title={title}
        isError={isError}
        icon={isError ? <XCircle size={12} /> : <Bot size={12} />}
      >
        {(nameFromResult || name) && (
          <KeyValueRow label="Name" value={(nameFromResult || name) as string} />
        )}
        {effectiveAgentId && <KeyValueRow label="Agent ID" value={effectiveAgentId} mono />}
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: operation },
            { label: t('toolResponse.labels.success'), value: output?.success },
            { label: t('toolResponse.labels.clonedFrom'), value: output?.clonedFrom, mono: true },
            {
              label: t('toolResponse.labels.remoteCleanup'),
              value: output?.cleanedUpRemoteAccess,
            },
          ]}
        />
        {configRecord && <AgentSummaryCard agent={configRecord} />}
        {categories.length > 0 && (
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {categories.slice(0, 6).map(category => (
              <span
                key={category}
                className="rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-purple-200"
              >
                {category}
              </span>
            ))}
            {categories.length > 6 && (
              <span className="text-[11px] text-slate-500">
                {t('common.more', { count: categories.length - 6 })}
              </span>
            )}
          </div>
        )}
        {toolIds.length > 0 && (
          <div className="flex flex-wrap gap-1.5 text-[11px]">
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
                {t('common.more', { count: toolIds.length - 10 })}
              </span>
            )}
          </div>
        )}
        {systemPrompt && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.sections.systemPrompt')}</div>
            <CodeBlock code={truncateText(systemPrompt, 700)} />
          </div>
        )}
        {changes.length > 0 && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.sections.changes')}</div>
            <CodeBlock
              code={changes
                .slice(0, 8)
                .map(change => {
                  const field = change.field || 'field';
                  if (change.action === 'removed') {
                    return `${field}: removed (was ${formatChangeValue(change.from)})`;
                  }
                  if (change.action === 'updated') {
                    return `${field}: ${formatChangeValue(change.from)} -> ${formatChangeValue(change.to)}`;
                  }
                  return `${field}: ${formatChangeValue(change.to ?? change.from)}`;
                })
                .join('\n')}
            />
            {changes.length > 8 && (
              <div className="text-xs text-slate-500">
                {t('common.more', { count: changes.length - 8 })}
              </div>
            )}
          </div>
        )}
      </BaseResponsePreview>
    );
  }
);
CreateOrUpdateAgentResponse.displayName = 'CreateOrUpdateAgentResponse';

// Used for p1_system_create_or_update_agent with delete=true (operation: 'deleted')
export const DeleteAgentResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  return (
    <BaseResponsePreview
      title={isError ? t('toolResponse.deleteFailed') : t('toolResponse.agentDeleted')}
      isError={isError}
      icon={isError ? <XCircle size={12} /> : <Trash2 size={12} />}
    >
      <KeyValueGrid
        rows={[{ label: t('toolResponse.labels.agentId'), value: agentId, mono: true }]}
      />
    </BaseResponsePreview>
  );
});
DeleteAgentResponse.displayName = 'DeleteAgentResponse';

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

// p1_system_get_agent_versions
export const GetAgentVersionsResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    versions?: unknown[];
    currentVersion?: number;
    success?: boolean;
    operation?: string;
  }>(result, _meta);
  const versions = Array.isArray(output?.versions) ? output.versions : [];
  const count = versions.length;
  const hasError = output?.success === false || isError;
  return (
    <BaseResponsePreview
      title={
        hasError
          ? t('toolResponse.versionsLookupFailed')
          : t('toolResponse.versionsCount', { count })
      }
      isError={hasError}
      icon={hasError ? <XCircle size={12} /> : <List size={12} />}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.current'), value: output?.currentVersion },
          { label: t('toolResponse.labels.count'), value: count },
        ]}
      />
      {versions.length > 0 && (
        <div className="space-y-1">
          {versions.slice(0, 8).map((version, index) => {
            const record = toAgentRecord(version);
            const versionId = record?.version as number | undefined;
            const createdAt = record?.createdAt as string | undefined;
            const description = record?.description as string | undefined;
            return (
              <div
                key={`agent-version-${versionId ?? index}`}
                className="rounded border border-slate-800/70 bg-slate-900/60 p-3"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="text-xs font-semibold text-slate-200">
                    {t('toolResponse.version', { id: versionId ?? t('toolResponse.unknown') })}
                  </div>
                  {createdAt && (
                    <div className="text-[11px] text-slate-500 font-mono">{createdAt}</div>
                  )}
                </div>
                {description && <div className="text-xs text-slate-400 mt-1">{description}</div>}
              </div>
            );
          })}
          {versions.length > 8 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreCount', { count: versions.length - 8 })}
            </div>
          )}
        </div>
      )}
    </BaseResponsePreview>
  );
});
GetAgentVersionsResponse.displayName = 'GetAgentVersionsResponse';

// p1_system_get_agent_version
export const GetAgentVersionResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const output = extractTypedOutput<{
      version?: number;
      agent?: unknown;
      success?: boolean;
      operation?: string;
    }>(result, _meta);
    const versionId =
      typeof output?.version === 'number' ? output.version : (args.versionId as number | undefined);
    const agentRecord = toAgentRecord(output?.agent);
    const systemPrompt = agentRecord?.systemPrompt as string | undefined;
    const hasError = output?.success === false || isError;
    return (
      <BaseResponsePreview
        title={
          hasError
            ? t('toolResponse.versionLookupFailed')
            : t('toolResponse.versionRetrieved', { id: versionId ?? t('toolResponse.unknown') })
        }
        isError={hasError}
        icon={hasError ? <XCircle size={12} /> : <Eye size={12} />}
      >
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: output?.operation },
            { label: t('toolResponse.labels.version'), value: versionId },
            {
              label: t('toolResponse.labels.agentId'),
              value: args.agentId as string | undefined,
              mono: true,
            },
          ]}
        />
        {agentRecord && <AgentSummaryCard agent={agentRecord} />}
        {systemPrompt && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.sections.systemPrompt')}</div>
            <CodeBlock code={truncateText(systemPrompt, 800)} />
          </div>
        )}
      </BaseResponsePreview>
    );
  }
);
GetAgentVersionResponse.displayName = 'GetAgentVersionResponse';

// p1_system_compare_agent_versions
export const CompareAgentVersionsResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const output = extractTypedOutput<{
      delta?: { added?: unknown; removed?: unknown; changed?: unknown };
      success?: boolean;
      operation?: string;
    }>(result, _meta);
    const delta = output?.delta;
    const addedJson = formatJsonBlock(delta?.added, 1200);
    const removedJson = formatJsonBlock(delta?.removed, 1200);
    const changedJson = formatJsonBlock(delta?.changed, 1200);
    const countKeys = (value?: unknown) =>
      value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>).length : 0;
    const hasError = output?.success === false || isError;
    return (
      <BaseResponsePreview
        title={hasError ? t('toolResponse.compareFailed') : t('toolResponse.versionsCompared')}
        isError={hasError}
        icon={hasError ? <XCircle size={12} /> : <GitCompare size={12} />}
      >
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: output?.operation },
            { label: t('toolResponse.labels.from'), value: args.fromVersion as number | undefined },
            { label: t('toolResponse.labels.to'), value: args.toVersion as number | undefined },
            { label: t('toolResponse.labels.added'), value: countKeys(delta?.added) },
            { label: t('toolResponse.labels.removed'), value: countKeys(delta?.removed) },
            { label: t('toolResponse.labels.changed'), value: countKeys(delta?.changed) },
          ]}
        />
        {addedJson && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.labels.added')}</div>
            <CodeBlock code={addedJson} />
          </div>
        )}
        {removedJson && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.labels.removed')}</div>
            <CodeBlock code={removedJson} />
          </div>
        )}
        {changedJson && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.labels.changed')}</div>
            <CodeBlock code={changedJson} />
          </div>
        )}
      </BaseResponsePreview>
    );
  }
);
CompareAgentVersionsResponse.displayName = 'CompareAgentVersionsResponse';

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

// Browser profile responses
export const ListBrowserProfilesResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ profiles?: unknown[]; success?: boolean }>(
    result,
    _meta
  );
  const profiles = Array.isArray(typedResult?.profiles) ? typedResult?.profiles : [];
  const count = profiles.length;
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Globe size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.listFailed') : t('toolResponse.profilesCount', { count })}
        </span>
      </div>
      {profiles.length > 0 && (
        <div className="space-y-1">
          {profiles.slice(0, 3).map((profile, index) => {
            const record = toRecord(profile);
            if (!record) return null;
            return (
              <BrowserProfileCard
                key={(record.id as string | undefined) || index}
                profile={record}
              />
            );
          })}
          {count > 3 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreProfilesCount', { count: count - 3 })}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
ListBrowserProfilesResponse.displayName = 'ListBrowserProfilesResponse';

export const GetBrowserProfileResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ profile?: unknown; success?: boolean }>(result, _meta);
  const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Globe size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.getFailed') : t('toolResponse.profileRetrieved')}
        </span>
      </div>
      {profile && <BrowserProfileCard profile={profile} accent={hasError ? 'rose' : 'blue'} />}
    </div>
  );
});
GetBrowserProfileResponse.displayName = 'GetBrowserProfileResponse';

export const CreateOrUpdateBrowserProfileResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      profile?: unknown;
    }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const profileId = (profile?.id as string | undefined) || (args.profileId as string | undefined);
    const name = (profile?.name as string | undefined) || (args.name as string | undefined);
    const operation = typedResult?.operation;
    const hasError = typedResult?.success === false || isError;
    const title =
      operation === 'created' ? t('toolResponse.profileCreated') : t('toolResponse.profileUpdated');
    return (
      <div className="space-y-1.5">
        <div className={`flex items-center gap-1.5 ${hasError ? 'text-rose-600' : 'text-black'}`}>
          {hasError ? <XCircle size={12} /> : <Globe size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : title}
            {name ? `: ${name}` : ''}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: operation },
            { label: t('toolResponse.labels.profileId'), value: profileId, mono: true },
          ]}
        />
        {profile && <BrowserProfileCard profile={profile} accent={hasError ? 'rose' : 'emerald'} />}
      </div>
    );
  }
);
CreateOrUpdateBrowserProfileResponse.displayName = 'CreateOrUpdateBrowserProfileResponse';

export const DeleteBrowserProfileResponse = memo(
  ({ isError, result, _meta, args }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      profile?: unknown;
    }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const profileId = (profile?.id as string | undefined) || (args.profileId as string | undefined);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Trash2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.deleteFailed') : t('toolResponse.profileDeleted')}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: typedResult?.operation },
            { label: t('toolResponse.labels.profileId'), value: profileId, mono: true },
          ]}
        />
      </div>
    );
  }
);
DeleteBrowserProfileResponse.displayName = 'DeleteBrowserProfileResponse';

export const LaunchBrowserProfileResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      session?: unknown;
      sessions?: unknown[];
      securitySettings?: unknown;
      navigation?: unknown;
    }>(result, _meta);
    const hasError = typedResult?.success === false || isError;
    const session =
      toRecord(typedResult?.session) ||
      (Array.isArray(typedResult?.sessions) ? toRecord(typedResult?.sessions[0]) : null);
    const navigationJson = formatJsonBlock(typedResult?.navigation, 900);
    const securityJson = formatJsonBlock(typedResult?.securitySettings, 900);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Globe size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.launchFailed') : t('toolResponse.browserLaunched')}
          </span>
        </div>
        {session && <BrowserSessionCard session={session} />}
        {navigationJson && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.labels.navigation')}</div>
            <CodeBlock code={navigationJson} />
          </div>
        )}
        {securityJson && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.labels.security')}</div>
            <CodeBlock code={securityJson} />
          </div>
        )}
      </div>
    );
  }
);
LaunchBrowserProfileResponse.displayName = 'LaunchBrowserProfileResponse';

export const GetBrowserProfileSessionsResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ sessions?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const sessions = Array.isArray(typedResult?.sessions) ? typedResult?.sessions : [];
    const count = sessions.length;
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Layers size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : t('toolResponse.sessionsCount', { count })}
          </span>
        </div>
        {sessions.length > 0 && (
          <div className="space-y-1">
            {sessions.slice(0, 3).map((session, index) => {
              const record = toRecord(session);
              if (!record) return null;
              return (
                <BrowserSessionCard
                  key={(record.sessionId as string | undefined) || index}
                  session={record}
                />
              );
            })}
            {count > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreSessionsCount', { count: count - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
GetBrowserProfileSessionsResponse.displayName = 'GetBrowserProfileSessionsResponse';

export const GetBrowserProfileResourcesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ resources?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const resources = Array.isArray(typedResult?.resources) ? typedResult?.resources : [];
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Settings size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : t('toolResponse.resourcesRetrieved')}
          </span>
        </div>
        {resources.length > 0 && (
          <div className="space-y-1">
            {resources.slice(0, 3).map((resource, index) => {
              const record = toRecord(resource);
              if (!record) return null;
              return (
                <BrowserResourceCard
                  key={(record.resourceId as string | undefined) || index}
                  resource={record}
                />
              );
            })}
            {resources.length > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreResourcesCount', { count: resources.length - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
GetBrowserProfileResourcesResponse.displayName = 'GetBrowserProfileResourcesResponse';

export const CloseBrowserProfileResourcesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ closedCount?: number; success?: boolean }>(
      result,
      _meta
    );
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.closeFailed') : t('toolResponse.resourcesClosed')}
          </span>
        </div>
        <KeyValueGrid
          rows={[{ label: t('toolResponse.labels.closed'), value: typedResult?.closedCount }]}
        />
      </div>
    );
  }
);
CloseBrowserProfileResourcesResponse.displayName = 'CloseBrowserProfileResourcesResponse';

// Terminal profile responses
export const ListTerminalProfilesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ profiles?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const profiles = Array.isArray(typedResult?.profiles) ? typedResult?.profiles : [];
    const count = profiles.length;
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Terminal size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.listFailed') : t('toolResponse.profilesCount', { count })}
          </span>
        </div>
        {profiles.length > 0 && (
          <div className="space-y-1">
            {profiles.slice(0, 3).map((profile, index) => {
              const record = toRecord(profile);
              if (!record) return null;
              return (
                <TerminalProfileCard
                  key={(record.id as string | undefined) || index}
                  profile={record}
                />
              );
            })}
            {count > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreProfilesCount', { count: count - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
ListTerminalProfilesResponse.displayName = 'ListTerminalProfilesResponse';

export const GetTerminalProfileResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ profile?: unknown; success?: boolean }>(result, _meta);
  const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Terminal size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.getFailed') : t('toolResponse.profileRetrieved')}
        </span>
      </div>
      {profile && <TerminalProfileCard profile={profile} accent={hasError ? 'rose' : 'blue'} />}
    </div>
  );
});
GetTerminalProfileResponse.displayName = 'GetTerminalProfileResponse';

export const CreateOrUpdateTerminalProfileResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      profile?: unknown;
    }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const profileId = (profile?.id as string | undefined) || (args.profileId as string | undefined);
    const name = (profile?.name as string | undefined) || (args.name as string | undefined);
    const operation = typedResult?.operation;
    const hasError = typedResult?.success === false || isError;
    const title =
      operation === 'created' ? t('toolResponse.profileCreated') : t('toolResponse.profileUpdated');
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Terminal size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : title}
            {name ? `: ${name}` : ''}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: operation },
            { label: t('toolResponse.labels.profileId'), value: profileId, mono: true },
          ]}
        />
        {profile && (
          <TerminalProfileCard profile={profile} accent={hasError ? 'rose' : 'emerald'} />
        )}
      </div>
    );
  }
);
CreateOrUpdateTerminalProfileResponse.displayName = 'CreateOrUpdateTerminalProfileResponse';

export const DeleteTerminalProfileResponse = memo(
  ({ isError, result, _meta, args }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      profile?: unknown;
    }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const profileId = (profile?.id as string | undefined) || (args.profileId as string | undefined);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Trash2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.deleteFailed') : t('toolResponse.profileDeleted')}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: typedResult?.operation },
            { label: t('toolResponse.labels.profileId'), value: profileId, mono: true },
          ]}
        />
      </div>
    );
  }
);
DeleteTerminalProfileResponse.displayName = 'DeleteTerminalProfileResponse';

export const LaunchTerminalProfileResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      session?: unknown;
      sessions?: unknown[];
      securitySettings?: unknown;
    }>(result, _meta);
    const hasError = typedResult?.success === false || isError;
    const session =
      toRecord(typedResult?.session) ||
      (Array.isArray(typedResult?.sessions) ? toRecord(typedResult?.sessions[0]) : null);
    const securityJson = formatJsonBlock(typedResult?.securitySettings, 900);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Terminal size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.launchFailed') : t('toolResponse.terminalLaunched')}
          </span>
        </div>
        {session && <TerminalSessionCard session={session} />}
        {securityJson && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.labels.security')}</div>
            <CodeBlock code={securityJson} />
          </div>
        )}
      </div>
    );
  }
);
LaunchTerminalProfileResponse.displayName = 'LaunchTerminalProfileResponse';

export const GetTerminalProfileSessionsResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ sessions?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const sessions = Array.isArray(typedResult?.sessions) ? typedResult?.sessions : [];
    const count = sessions.length;
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Layers size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : t('toolResponse.sessionsCount', { count })}
          </span>
        </div>
        {sessions.length > 0 && (
          <div className="space-y-1">
            {sessions.slice(0, 3).map((session, index) => {
              const record = toRecord(session);
              if (!record) return null;
              return (
                <TerminalSessionCard
                  key={(record.sessionId as string | undefined) || index}
                  session={record}
                />
              );
            })}
            {count > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreSessionsCount', { count: count - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
GetTerminalProfileSessionsResponse.displayName = 'GetTerminalProfileSessionsResponse';

export const GetTerminalProfileResourcesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ resources?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const resources = Array.isArray(typedResult?.resources) ? typedResult?.resources : [];
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Settings size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : t('toolResponse.resourcesRetrieved')}
          </span>
        </div>
        {resources.length > 0 && (
          <div className="space-y-1">
            {resources.slice(0, 3).map((resource, index) => {
              const record = toRecord(resource);
              if (!record) return null;
              return (
                <TerminalResourceCard
                  key={(record.resourceId as string | undefined) || index}
                  resource={record}
                />
              );
            })}
            {resources.length > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreResourcesCount', { count: resources.length - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
GetTerminalProfileResourcesResponse.displayName = 'GetTerminalProfileResourcesResponse';

export const CloseTerminalProfileResourcesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ closedCount?: number; success?: boolean }>(
      result,
      _meta
    );
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.closeFailed') : t('toolResponse.resourcesClosed')}
          </span>
        </div>
        <KeyValueGrid
          rows={[{ label: t('toolResponse.labels.closed'), value: typedResult?.closedCount }]}
        />
      </div>
    );
  }
);
CloseTerminalProfileResourcesResponse.displayName = 'CloseTerminalProfileResourcesResponse';

// Desktop app profile responses
export const ListDesktopAppProfilesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ profiles?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const profiles = Array.isArray(typedResult?.profiles) ? typedResult.profiles : [];
    const count = profiles.length;
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Monitor size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.listFailed') : t('toolResponse.profilesCount', { count })}
          </span>
        </div>
        {profiles.length > 0 && (
          <div className="space-y-1">
            {profiles.slice(0, 3).map((profile, index) => {
              const record = toRecord(profile);
              if (!record) return null;
              return (
                <DesktopAppProfileCard
                  key={(record.id as string | undefined) || index}
                  profile={record}
                />
              );
            })}
            {count > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreProfilesCount', { count: count - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
ListDesktopAppProfilesResponse.displayName = 'ListDesktopAppProfilesResponse';

export const GetDesktopAppProfileResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ profile?: unknown; success?: boolean }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Monitor size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.getFailed') : t('toolResponse.profileRetrieved')}
          </span>
        </div>
        {profile && <DesktopAppProfileCard profile={profile} accent={hasError ? 'rose' : 'blue'} />}
      </div>
    );
  }
);
GetDesktopAppProfileResponse.displayName = 'GetDesktopAppProfileResponse';

export const CreateOrUpdateDesktopAppProfileResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      profile?: unknown;
    }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const profileId = (profile?.id as string | undefined) || (args.profileId as string | undefined);
    const name = (profile?.name as string | undefined) || (args.name as string | undefined);
    const operation = typedResult?.operation;
    const hasError = typedResult?.success === false || isError;
    const title =
      operation === 'created' ? t('toolResponse.profileCreated') : t('toolResponse.profileUpdated');
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Monitor size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : title}
            {name ? `: ${name}` : ''}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: operation },
            { label: t('toolResponse.labels.profileId'), value: profileId, mono: true },
          ]}
        />
        {profile && (
          <DesktopAppProfileCard profile={profile} accent={hasError ? 'rose' : 'emerald'} />
        )}
      </div>
    );
  }
);
CreateOrUpdateDesktopAppProfileResponse.displayName = 'CreateOrUpdateDesktopAppProfileResponse';

export const DeleteDesktopAppProfileResponse = memo(
  ({ isError, result, _meta, args }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      profile?: unknown;
    }>(result, _meta);
    const profile = typedResult?.profile ? toRecord(typedResult.profile) : null;
    const profileId = (profile?.id as string | undefined) || (args.profileId as string | undefined);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Trash2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.deleteFailed') : t('toolResponse.profileDeleted')}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.operation'), value: typedResult?.operation },
            { label: t('toolResponse.labels.profileId'), value: profileId, mono: true },
          ]}
        />
      </div>
    );
  }
);
DeleteDesktopAppProfileResponse.displayName = 'DeleteDesktopAppProfileResponse';

export const GetDesktopAppProfileResourcesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ resources?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const resources = Array.isArray(typedResult?.resources) ? typedResult?.resources : [];
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Settings size={12} />}
          <span className="font-medium">
            {hasError ? t('common.status.failed') : t('toolResponse.resourcesRetrieved')}
          </span>
        </div>
        {resources.length > 0 && (
          <div className="space-y-1">
            {resources.slice(0, 3).map((resource, index) => {
              const record = toRecord(resource);
              if (!record) return null;
              return (
                <DesktopAppResourceCard
                  key={(record.resourceId as string | undefined) || index}
                  resource={record}
                />
              );
            })}
            {resources.length > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreResourcesCount', { count: resources.length - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
GetDesktopAppProfileResourcesResponse.displayName = 'GetDesktopAppProfileResourcesResponse';

export const CloseDesktopAppProfileResourcesResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      closedCount?: number;
      closedResources?: string[];
      success?: boolean;
      message?: string;
    }>(result, _meta);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.closeFailed') : t('toolResponse.resourcesClosed')}
          </span>
        </div>
        {typedResult?.message && (
          <div className="text-xs text-slate-400">{typedResult.message}</div>
        )}
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.closed'), value: typedResult?.closedCount },
            { label: t('toolResponse.labels.resources'), value: typedResult?.closedResources },
          ]}
        />
      </div>
    );
  }
);
CloseDesktopAppProfileResourcesResponse.displayName = 'CloseDesktopAppProfileResourcesResponse';

// Session management responses
export const ListBrowserSessionsResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ sessions?: unknown[]; success?: boolean }>(
    result,
    _meta
  );
  const sessions = Array.isArray(typedResult?.sessions) ? typedResult?.sessions : [];
  const count = sessions.length;
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Layers size={12} />}
        <span className="font-medium">
          {hasError
            ? t('toolResponse.listFailed')
            : t('toolResponse.browserSessionsCount', { count })}
        </span>
      </div>
      {sessions.length > 0 && (
        <div className="space-y-1">
          {sessions.slice(0, 3).map((session, index) => {
            const record = toRecord(session);
            if (!record) return null;
            return (
              <BrowserSessionCard
                key={(record.sessionId as string | undefined) || index}
                session={record}
              />
            );
          })}
          {count > 3 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreSessionsCount', { count: count - 3 })}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
ListBrowserSessionsResponse.displayName = 'ListBrowserSessionsResponse';

export const CloseBrowserSessionResponse = memo(
  ({ isError, result, _meta, args }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      session?: unknown;
      sessionId?: string;
    }>(result, _meta);
    const session = toRecord(typedResult?.session);
    const sessionId =
      typedResult?.sessionId ||
      (session?.sessionId as string | undefined) ||
      (args.sessionId as string | undefined);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.closeFailed') : t('toolResponse.browserSessionClosed')}
          </span>
        </div>
        <KeyValueGrid
          rows={[{ label: t('toolResponse.labels.session'), value: sessionId, mono: true }]}
        />
        {session && <BrowserSessionCard session={session} />}
      </div>
    );
  }
);
CloseBrowserSessionResponse.displayName = 'CloseBrowserSessionResponse';

export const ListDesktopSessionsResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<{ sessions?: unknown[]; success?: boolean }>(
    result,
    _meta
  );
  const sessions = Array.isArray(typedResult?.sessions) ? typedResult.sessions : [];
  const count = sessions.length;
  const hasError = typedResult?.success === false || isError;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Layers size={12} />}
        <span className="font-medium">
          {hasError
            ? t('toolResponse.listFailed')
            : t('toolResponse.desktopSessionsCount', { count })}
        </span>
      </div>
      {sessions.length > 0 && (
        <div className="space-y-1">
          {sessions.slice(0, 3).map((session, index) => {
            const record = toRecord(session);
            if (!record) return null;
            return (
              <DesktopSessionCard
                key={(record.sessionId as string | undefined) || index}
                session={record}
              />
            );
          })}
          {count > 3 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreSessionsCount', { count: count - 3 })}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
ListDesktopSessionsResponse.displayName = 'ListDesktopSessionsResponse';

export const CloseDesktopSessionResponse = memo(
  ({ isError, result, _meta, args }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      sessionId?: string;
      message?: string;
    }>(result, _meta);
    const sessionId = typedResult?.sessionId || (args.sessionId as string | undefined);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.closeFailed') : t('toolResponse.desktopSessionClosed')}
          </span>
        </div>
        {typedResult?.message && (
          <div className="text-xs text-slate-400">{typedResult.message}</div>
        )}
        <KeyValueGrid
          rows={[{ label: t('toolResponse.labels.session'), value: sessionId, mono: true }]}
        />
      </div>
    );
  }
);
CloseDesktopSessionResponse.displayName = 'CloseDesktopSessionResponse';

export const ListTerminalSessionsResponse = memo(
  ({ isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{ sessions?: unknown[]; success?: boolean }>(
      result,
      _meta
    );
    const sessions = Array.isArray(typedResult?.sessions) ? typedResult?.sessions : [];
    const count = sessions.length;
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Layers size={12} />}
          <span className="font-medium">
            {hasError
              ? t('toolResponse.listFailed')
              : t('toolResponse.terminalSessionsCount', { count })}
          </span>
        </div>
        {sessions.length > 0 && (
          <div className="space-y-1">
            {sessions.slice(0, 3).map((session, index) => {
              const record = toRecord(session);
              if (!record) return null;
              return (
                <TerminalSessionCard
                  key={(record.sessionId as string | undefined) || index}
                  session={record}
                />
              );
            })}
            {count > 3 && (
              <div className="text-xs text-slate-500">
                {t('toolResponse.moreSessionsCount', { count: count - 3 })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
ListTerminalSessionsResponse.displayName = 'ListTerminalSessionsResponse';

export const CloseTerminalSessionResponse = memo(
  ({ isError, result, _meta, args }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<{
      success?: boolean;
      session?: unknown;
      sessionId?: string;
    }>(result, _meta);
    const session = toRecord(typedResult?.session);
    const sessionId =
      typedResult?.sessionId ||
      (session?.sessionId as string | undefined) ||
      (args.sessionId as string | undefined);
    const hasError = typedResult?.success === false || isError;
    return (
      <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          <span className="font-medium">
            {hasError ? t('toolResponse.closeFailed') : t('toolResponse.terminalSessionClosed')}
          </span>
        </div>
        <KeyValueGrid
          rows={[{ label: t('toolResponse.labels.session'), value: sessionId, mono: true }]}
        />
        {session && <TerminalSessionCard session={session} />}
      </div>
    );
  }
);
CloseTerminalSessionResponse.displayName = 'CloseTerminalSessionResponse';

// Publishing responses
export const CreateApiKeyResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    agentId?: string;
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
          { label: t('toolResponse.labels.agent'), value: output?.agentId, mono: true },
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
    agentId?: string;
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
          { label: t('toolResponse.labels.agent'), value: output?.agentId, mono: true },
          { label: t('toolResponse.labels.tunnel'), value: output?.tunnelUrl, mono: true },
        ]}
      />
    </div>
  );
});
PublishPublicChatResponse.displayName = 'PublishPublicChatResponse';

export const UnpublishPublicChatResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{ success?: boolean; agentId?: string; status?: string }>(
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
          { label: t('toolResponse.labels.agent'), value: output?.agentId, mono: true },
        ]}
      />
    </div>
  );
});
UnpublishPublicChatResponse.displayName = 'UnpublishPublicChatResponse';

export const PublishLocalAgentResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    agentId?: string;
    publicAgentId?: string;
    shareUrl?: string;
    pageUrl?: string;
    status?: string;
  }>(result, _meta);
  const hasError = output?.success === false || isError;
  return (
    <div className="space-y-1.5 rounded border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Link size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.publishFailed') : t('toolResponse.agentPublished')}
        </span>
      </div>
      {output?.shareUrl && (
        <div className="rounded-md border border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {output.shareUrl}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.status'), value: output?.status },
          { label: t('toolResponse.labels.agent'), value: output?.agentId, mono: true },
          { label: t('toolResponse.labels.publicId'), value: output?.publicAgentId, mono: true },
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.storePage'), value: output?.pageUrl, mono: true },
        ]}
      />
    </div>
  );
});
PublishLocalAgentResponse.displayName = 'PublishLocalAgentResponse';

export const UnpublishLocalAgentResponse = memo(({ isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const output = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    agentId?: string;
    publicAgentId?: string;
    status?: string;
  }>(result, _meta);
  const hasError = output?.success === false || isError;
  return (
    <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <Unlink size={12} />}
        <span className="font-medium">
          {hasError ? t('toolResponse.unpublishFailed') : t('toolResponse.agentUnpublished')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.status'), value: output?.status },
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.agent'), value: output?.agentId, mono: true },
          { label: t('toolResponse.labels.publicId'), value: output?.publicAgentId, mono: true },
        ]}
      />
    </div>
  );
});
UnpublishLocalAgentResponse.displayName = 'UnpublishLocalAgentResponse';

// Tools and MCP responses
export const CreateOrUpdateToolResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const output = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      toolId?: string;
      toolPath?: string;
      entryPoint?: string;
      commitId?: string;
      scriptIncluded?: boolean;
      templateUsed?: string;
      clonedFrom?: string;
      exitCode?: number;
      stdout?: string;
      stderr?: string;
      executionTime?: number;
    }>(result, _meta);
    const operation = output?.operation;
    const hasError = output?.success === false || isError;
    const title = hasError
      ? t('toolResponse.toolUpdateFailed')
      : operation === 'cloned'
        ? t('toolResponse.toolCloned')
        : operation === 'updated'
          ? t('toolResponse.toolUpdated')
          : t('toolResponse.toolCreated');
    const script = extractToolScript(args as Record<string, unknown>);
    const stdout = typeof output?.stdout === 'string' ? output.stdout : undefined;
    const stderr = typeof output?.stderr === 'string' ? output.stderr : undefined;
    const executionTime =
      typeof output?.executionTime === 'number' && Number.isFinite(output.executionTime)
        ? `${output.executionTime}ms`
        : undefined;
    return (
      <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-3">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <Wrench size={12} />}
          <span className="font-medium">{title}</span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.success'), value: output?.success },
            { label: t('toolResponse.labels.operation'), value: operation },
            { label: t('toolResponse.labels.toolId'), value: output?.toolId, mono: true },
            { label: t('toolResponse.labels.path'), value: output?.toolPath, mono: true },
            { label: t('toolResponse.labels.entry'), value: output?.entryPoint, mono: true },
            { label: t('toolResponse.labels.commit'), value: output?.commitId, mono: true },
            { label: t('toolResponse.labels.script'), value: output?.scriptIncluded },
            { label: t('toolResponse.labels.template'), value: output?.templateUsed },
            { label: t('toolResponse.labels.clonedFrom'), value: output?.clonedFrom, mono: true },
            { label: t('toolResponse.labels.exitCode'), value: output?.exitCode },
            { label: t('toolResponse.labels.duration'), value: executionTime },
          ]}
        />
        {script && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.script')}</div>
            <CodeBlock code={script} />
          </div>
        )}
        {stdout && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.stdout')}</div>
            <CodeBlock code={stdout} />
          </div>
        )}
        {stderr && (
          <div className="space-y-1">
            <div className="text-xs text-slate-500">{t('toolResponse.stderr')}</div>
            <CodeBlock code={stderr} />
          </div>
        )}
      </div>
    );
  }
);
CreateOrUpdateToolResponse.displayName = 'CreateOrUpdateToolResponse';

// p1_tool (action=test)
export const TestToolResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const toolId = args.toolId as string | undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    toolId?: string;
    toolPath?: string;
    entryPoint?: string;
    commitId?: string;
    scriptIncluded?: boolean;
    templateUsed?: boolean;
    clonedFrom?: string;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    executionTime?: number;
  }>(result, _meta);
  const didFail = isError || output?.success === false;
  const effectiveToolId = output?.toolId || toolId;
  const executionTime =
    typeof output?.executionTime === 'number' && Number.isFinite(output.executionTime)
      ? `${output.executionTime}ms`
      : undefined;
  const stdout = typeof output?.stdout === 'string' ? output.stdout : undefined;
  const stderr = typeof output?.stderr === 'string' ? output.stderr : undefined;
  return (
    <div className="space-y-1.5 rounded border border-amber-900/40 bg-amber-950/20 p-3">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {didFail ? <XCircle size={12} /> : <TestTube size={12} />}
        <span className="font-medium">
          {didFail ? t('toolResponse.toolTestFailed') : t('toolResponse.toolTestPassed')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: output?.success },
          { label: t('toolResponse.labels.toolId'), value: effectiveToolId, mono: true },
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.toolPath'), value: output?.toolPath, mono: true },
          { label: t('toolResponse.labels.entry'), value: output?.entryPoint, mono: true },
          { label: t('toolResponse.labels.commit'), value: output?.commitId, mono: true },
          { label: t('toolResponse.labels.script'), value: output?.scriptIncluded },
          { label: t('toolResponse.labels.template'), value: output?.templateUsed },
          { label: t('toolResponse.labels.clonedFrom'), value: output?.clonedFrom, mono: true },
          { label: t('toolResponse.labels.exitCode'), value: output?.exitCode },
          { label: t('toolResponse.labels.duration'), value: executionTime },
        ]}
      />
      {stdout && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.stdout')}</div>
          <CodeBlock code={stdout} />
        </div>
      )}
      {stderr && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.stderr')}</div>
          <CodeBlock code={stderr} />
        </div>
      )}
    </div>
  );
});
TestToolResponse.displayName = 'TestToolResponse';

export const TestAgentResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const agentId = args.agentId as string | undefined;
  const output = extractTypedOutput<{
    sessionId?: string;
    promptsTested?: string[];
    provider?: string;
    success?: boolean;
    operation?: string;
  }>(result, _meta);
  const promptsTested = Array.isArray(output?.promptsTested)
    ? output?.promptsTested.filter(prompt => typeof prompt === 'string' && prompt.length > 0)
    : [];
  const hasError = output?.success === false || isError;
  return (
    <BaseResponsePreview
      title={hasError ? t('toolResponse.agentTestFailed') : t('toolResponse.agentTestComplete')}
      isError={hasError}
      icon={hasError ? <XCircle size={12} /> : <TestTube size={12} />}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.operation'), value: output?.operation },
          { label: t('toolResponse.labels.agentId'), value: agentId, mono: true },
          { label: t('toolResponse.labels.session'), value: output?.sessionId, mono: true },
          { label: t('toolResponse.labels.provider'), value: output?.provider },
          { label: t('toolResponse.labels.success'), value: output?.success },
        ]}
      />
      {promptsTested.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs text-slate-500">{t('toolResponse.promptsTested')}</div>
          <CodeBlock
            code={promptsTested
              .slice(0, 6)
              .map(prompt => `- ${prompt}`)
              .join('\n')}
          />
          {promptsTested.length > 6 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreCount', { count: promptsTested.length - 6 })}
            </div>
          )}
        </div>
      )}
    </BaseResponsePreview>
  );
});
TestAgentResponse.displayName = 'TestAgentResponse';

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

export const IntegrateWithMcpResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const name = args.name as string | undefined;
  const result = extractTypedOutput<{ tools?: unknown[] }>(_meta?.result, _meta);
  const toolCount = Array.isArray(result?.tools) ? result.tools.length : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <Server size={12} />}
        <span className="font-medium">
          {isError
            ? t('toolResponse.integrationFailed')
            : t('toolResponse.mcpIntegrated', { name: name || '' })}
        </span>
      </div>
      {toolCount > 0 && (
        <div className="text-xs text-slate-400">
          {t('toolResponse.toolsAvailable', { count: toolCount })}
        </div>
      )}
    </div>
  );
});
IntegrateWithMcpResponse.displayName = 'IntegrateWithMcpResponse';

export const SearchMcpServersResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ servers?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.servers) ? result.servers.length : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <Search size={12} />}
        <span className="font-medium">
          {isError ? t('toolResponse.searchFailed') : t('toolResponse.mcpServersFound', { count })}
        </span>
      </div>
    </div>
  );
});
SearchMcpServersResponse.displayName = 'SearchMcpServersResponse';

// Evaluation responses
export const GetEvaluationResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ evaluations?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.evaluations) ? result.evaluations.length : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <ClipboardCheck size={12} />}
        <span className="font-medium">
          {isError ? t('common.status.failed') : t('toolResponse.evaluationsCount', { count })}
        </span>
      </div>
    </div>
  );
});
GetEvaluationResponse.displayName = 'GetEvaluationResponse';

export const ClearEvaluationResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const evaluationIds = args.evaluationIds as string[] | undefined;
  const count = Array.isArray(evaluationIds) ? evaluationIds.length : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {isError ? <XCircle size={12} /> : <ClipboardCheck size={12} />}
        <span className="font-medium">
          {isError
            ? t('toolResponse.clearFailed')
            : t('toolResponse.evaluationsCleared', { count })}
        </span>
      </div>
    </div>
  );
});
ClearEvaluationResponse.displayName = 'ClearEvaluationResponse';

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
        {isContinue && followUp ? (
          <div className="whitespace-pre-wrap rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px] leading-relaxed text-foreground">
            {followUp}
          </div>
        ) : null}
        {isContinue && output?.rationale ? (
          <div className="rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px] leading-relaxed text-muted-foreground">
            {output.rationale}
          </div>
        ) : null}
        {task && <TaskCard task={task} accent={hasError ? 'rose' : 'slate'} />}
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
      agentId?: string;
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
  const count = tasks.length;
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
        <div className="space-y-1">
          {tasks.slice(0, 3).map((task, index) => {
            const record = toTaskRecord(task);
            if (!record) return null;
            return <TaskCard key={(record.id as string | undefined) || index} task={record} />;
          })}
          {count > 3 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.moreTasksCount', { count: count - 3 })}
            </div>
          )}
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
