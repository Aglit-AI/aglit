// Additional system response components - inline for efficiency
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

import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { AddTodosResponse } from './AddTodosResponse';
export { ViewTodosResponse } from './ViewTodosResponse';
export { MarkTodoDoneResponse } from './MarkTodoDoneResponse';
export { TodoListSnapshot, type TodoItem } from './TodoListSnapshot';
export { WaitResponse } from './WaitResponse';

// p1_system_finalize_message
export const FinalizeMessageResponse = memo(({ args, isError }: ToolResponseProps) => {
  const finalMessage = args.finalMessage as string | undefined;
  const summary = args.summary as string | undefined;
  const displayText = finalMessage || summary;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Finalize Failed' : 'Session Finalized'}</span>
      </div>
      {displayText && (
        <div className="text-xs text-slate-400 line-clamp-3">
          {displayText.slice(0, 200)}
          {displayText.length > 200 ? '...' : ''}
        </div>
      )}
    </div>
  );
});
FinalizeMessageResponse.displayName = 'FinalizeMessageResponse';

// p1_system_speak
export const SpeakResponse = memo(({ args, isError }: ToolResponseProps) => {
  const text = args.text as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-blue-300'}`}>
        {isError ? <XCircle size={16} /> : <Volume2 size={16} />}
        <span className="font-medium">{isError ? 'Speech Failed' : 'Spoken'}</span>
      </div>
      {text && (
        <div className="text-xs text-slate-400">
          "{text.slice(0, 60)}
          {text.length > 60 ? '...' : ''}"
        </div>
      )}
    </div>
  );
});
SpeakResponse.displayName = 'SpeakResponse';

// p1_system_execute_tool
export const ExecuteToolResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const toolName = args.toolName as string | undefined;
  const result = extractTypedOutput<{ success?: boolean; data?: unknown }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Play size={16} />}
        <span className="font-medium">
          {toolName || 'Tool'} {isError ? 'Failed' : 'Executed'}
        </span>
      </div>
      {result?.success === false && <div className="text-xs text-rose-400">Execution failed</div>}
    </div>
  );
});
ExecuteToolResponse.displayName = 'ExecuteToolResponse';

// p1_system_execute_tools
export const ExecuteToolsResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const tools = args.tools as unknown[] | undefined;
  const count = Array.isArray(tools) ? tools.length : 0;
  const result = extractTypedOutput<{ results?: unknown[] }>(_meta?.result, _meta);
  const successCount = Array.isArray(result?.results)
    ? result.results.filter(
        (r: unknown) =>
          r && typeof r === 'object' && 'success' in r && (r as { success?: boolean }).success
      ).length
    : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {count} Tool{count !== 1 ? 's' : ''} {isError ? 'Failed' : 'Executed'}
        </span>
      </div>
      {!isError && successCount > 0 && (
        <div className="text-xs text-slate-400">
          {successCount}/{count} succeeded
        </div>
      )}
    </div>
  );
});
ExecuteToolsResponse.displayName = 'ExecuteToolsResponse';

// p1_system_list_tools
export const ListToolsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ tools?: unknown[] }>(_meta?.result, _meta);
  const toolCount = Array.isArray(result?.tools) ? result.tools.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <List size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${toolCount} Tool${toolCount !== 1 ? 's' : ''} Found`}
        </span>
      </div>
    </div>
  );
});
ListToolsResponse.displayName = 'ListToolsResponse';

// p1_system_list_tool_names
export const ListToolNamesResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ names?: string[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.names) ? result.names.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <List size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Tool Name${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListToolNamesResponse.displayName = 'ListToolNamesResponse';

// p1_system_list_agents
export const ListAgentsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ agents?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.agents) ? result.agents.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Bot size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Agent${count !== 1 ? 's' : ''} Found`}
        </span>
      </div>
    </div>
  );
});
ListAgentsResponse.displayName = 'ListAgentsResponse';

// p1_system_get_agent
export const GetAgentResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ name?: string }>(_meta?.result, _meta);
  const name = result?.name || (args.agentId as string);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Bot size={16} />}
        <span className="font-medium">
          {isError ? 'Get Agent Failed' : `Agent: ${name || 'Unknown'}`}
        </span>
      </div>
    </div>
  );
});
GetAgentResponse.displayName = 'GetAgentResponse';

// p1_system_create_or_update_agent
export const CreateOrUpdateAgentResponse = memo(({ args, isError }: ToolResponseProps) => {
  const agentId = args.agentId as string | undefined;
  const name = args.name as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Bot size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : agentId ? 'Agent Updated' : 'Agent Created'}:{' '}
          {name || agentId || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateAgentResponse.displayName = 'CreateOrUpdateAgentResponse';

// p1_system_delete_agent
export const DeleteAgentResponse = memo(({ args, isError }: ToolResponseProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{isError ? 'Delete Failed' : 'Agent Deleted'}</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
DeleteAgentResponse.displayName = 'DeleteAgentResponse';

// p1_system_import_agent
export const ImportAgentResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ name?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Download size={16} />}
        <span className="font-medium">
          {isError ? 'Import Failed' : `Agent Imported: ${result?.name || ''}`}
        </span>
      </div>
    </div>
  );
});
ImportAgentResponse.displayName = 'ImportAgentResponse';

// p1_system_preview_agent
export const PreviewAgentResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">{isError ? 'Preview Failed' : 'Agent Preview Ready'}</span>
      </div>
    </div>
  );
});
PreviewAgentResponse.displayName = 'PreviewAgentResponse';

// p1_system_get_agent_versions
export const GetAgentVersionsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ versions?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.versions) ? result.versions.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <List size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : `${count} Version${count !== 1 ? 's' : ''} Found`}
        </span>
      </div>
    </div>
  );
});
GetAgentVersionsResponse.displayName = 'GetAgentVersionsResponse';

// p1_system_get_agent_version
export const GetAgentVersionResponse = memo(({ args, isError }: ToolResponseProps) => {
  const version = args.version as number | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : `Version ${version || 'Unknown'} Retrieved`}
        </span>
      </div>
    </div>
  );
});
GetAgentVersionResponse.displayName = 'GetAgentVersionResponse';

// p1_system_compare_agent_versions
export const CompareAgentVersionsResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <GitCompare size={16} />}
        <span className="font-medium">{isError ? 'Compare Failed' : 'Versions Compared'}</span>
      </div>
    </div>
  );
});
CompareAgentVersionsResponse.displayName = 'CompareAgentVersionsResponse';

// p1_system_update_system
export const UpdateSystemResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string | undefined;
  const result = extractTypedOutput<{ available?: boolean; version?: string }>(
    _meta?.result,
    _meta
  );
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <RefreshCw size={16} />}
        <span className="font-medium">
          {isError ? 'Update Failed' : `${action || 'check'} Complete`}
        </span>
      </div>
      {result?.version && <div className="text-xs text-slate-400">Version: {result.version}</div>}
    </div>
  );
});
UpdateSystemResponse.displayName = 'UpdateSystemResponse';

// Browser profile responses
export const ListBrowserProfilesResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ profiles?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.profiles) ? result.profiles.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Globe size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Profile${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListBrowserProfilesResponse.displayName = 'ListBrowserProfilesResponse';

export const GetBrowserProfileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ name?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Globe size={16} />}
        <span className="font-medium">
          {isError ? 'Get Failed' : `Profile: ${result?.name || 'Unknown'}`}
        </span>
      </div>
    </div>
  );
});
GetBrowserProfileResponse.displayName = 'GetBrowserProfileResponse';

export const CreateOrUpdateBrowserProfileResponse = memo(({ args, isError }: ToolResponseProps) => {
  const profileId = args.profileId as string | undefined;
  const name = args.name as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Globe size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : profileId ? 'Profile Updated' : 'Profile Created'}
        </span>
      </div>
      {name && <div className="text-xs text-slate-400">{name}</div>}
    </div>
  );
});
CreateOrUpdateBrowserProfileResponse.displayName = 'CreateOrUpdateBrowserProfileResponse';

export const DeleteBrowserProfileResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{isError ? 'Delete Failed' : 'Profile Deleted'}</span>
      </div>
    </div>
  );
});
DeleteBrowserProfileResponse.displayName = 'DeleteBrowserProfileResponse';

export const LaunchBrowserProfileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessionId?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Globe size={16} />}
        <span className="font-medium">{isError ? 'Launch Failed' : 'Browser Launched'}</span>
      </div>
      {result?.sessionId && (
        <div className="text-xs text-slate-400">Session: {result.sessionId}</div>
      )}
    </div>
  );
});
LaunchBrowserProfileResponse.displayName = 'LaunchBrowserProfileResponse';

export const GetBrowserProfileSessionsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessions?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.sessions) ? result.sessions.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : `${count} Session${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
GetBrowserProfileSessionsResponse.displayName = 'GetBrowserProfileSessionsResponse';

export const GetBrowserProfileResourcesResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Settings size={16} />}
        <span className="font-medium">{isError ? 'Failed' : 'Resources Retrieved'}</span>
      </div>
    </div>
  );
});
GetBrowserProfileResourcesResponse.displayName = 'GetBrowserProfileResourcesResponse';

export const CloseBrowserProfileResourcesResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Resources Closed'}</span>
      </div>
    </div>
  );
});
CloseBrowserProfileResourcesResponse.displayName = 'CloseBrowserProfileResourcesResponse';

// Terminal profile responses
export const ListTerminalProfilesResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ profiles?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.profiles) ? result.profiles.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Terminal size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Profile${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListTerminalProfilesResponse.displayName = 'ListTerminalProfilesResponse';

export const GetTerminalProfileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ name?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Terminal size={16} />}
        <span className="font-medium">
          {isError ? 'Get Failed' : `Profile: ${result?.name || 'Unknown'}`}
        </span>
      </div>
    </div>
  );
});
GetTerminalProfileResponse.displayName = 'GetTerminalProfileResponse';

export const CreateOrUpdateTerminalProfileResponse = memo(
  ({ args, isError }: ToolResponseProps) => {
    const profileId = args.profileId as string | undefined;
    const name = args.name as string | undefined;
    return (
      <div className="space-y-2">
        <div
          className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
        >
          {isError ? <XCircle size={16} /> : <Terminal size={16} />}
          <span className="font-medium">
            {isError ? 'Failed' : profileId ? 'Profile Updated' : 'Profile Created'}
          </span>
        </div>
        {name && <div className="text-xs text-slate-400">{name}</div>}
      </div>
    );
  }
);
CreateOrUpdateTerminalProfileResponse.displayName = 'CreateOrUpdateTerminalProfileResponse';

export const DeleteTerminalProfileResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{isError ? 'Delete Failed' : 'Profile Deleted'}</span>
      </div>
    </div>
  );
});
DeleteTerminalProfileResponse.displayName = 'DeleteTerminalProfileResponse';

export const LaunchTerminalProfileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessionId?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Terminal size={16} />}
        <span className="font-medium">{isError ? 'Launch Failed' : 'Terminal Launched'}</span>
      </div>
      {result?.sessionId && (
        <div className="text-xs text-slate-400">Session: {result.sessionId}</div>
      )}
    </div>
  );
});
LaunchTerminalProfileResponse.displayName = 'LaunchTerminalProfileResponse';

export const GetTerminalProfileSessionsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessions?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.sessions) ? result.sessions.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : `${count} Session${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
GetTerminalProfileSessionsResponse.displayName = 'GetTerminalProfileSessionsResponse';

export const GetTerminalProfileResourcesResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Settings size={16} />}
        <span className="font-medium">{isError ? 'Failed' : 'Resources Retrieved'}</span>
      </div>
    </div>
  );
});
GetTerminalProfileResourcesResponse.displayName = 'GetTerminalProfileResourcesResponse';

export const CloseTerminalProfileResourcesResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Resources Closed'}</span>
      </div>
    </div>
  );
});
CloseTerminalProfileResourcesResponse.displayName = 'CloseTerminalProfileResourcesResponse';

// Desktop app profile responses
export const ListDesktopAppProfilesResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ profiles?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.profiles) ? result.profiles.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Monitor size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Profile${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListDesktopAppProfilesResponse.displayName = 'ListDesktopAppProfilesResponse';

export const GetDesktopAppProfileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ name?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Monitor size={16} />}
        <span className="font-medium">
          {isError ? 'Get Failed' : `Profile: ${result?.name || 'Unknown'}`}
        </span>
      </div>
    </div>
  );
});
GetDesktopAppProfileResponse.displayName = 'GetDesktopAppProfileResponse';

export const CreateOrUpdateDesktopAppProfileResponse = memo(
  ({ args, isError }: ToolResponseProps) => {
    const profileId = args.profileId as string | undefined;
    const name = args.name as string | undefined;
    return (
      <div className="space-y-2">
        <div
          className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
        >
          {isError ? <XCircle size={16} /> : <Monitor size={16} />}
          <span className="font-medium">
            {isError ? 'Failed' : profileId ? 'Profile Updated' : 'Profile Created'}
          </span>
        </div>
        {name && <div className="text-xs text-slate-400">{name}</div>}
      </div>
    );
  }
);
CreateOrUpdateDesktopAppProfileResponse.displayName = 'CreateOrUpdateDesktopAppProfileResponse';

export const DeleteDesktopAppProfileResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{isError ? 'Delete Failed' : 'Profile Deleted'}</span>
      </div>
    </div>
  );
});
DeleteDesktopAppProfileResponse.displayName = 'DeleteDesktopAppProfileResponse';

export const GetDesktopAppProfileResourcesResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Settings size={16} />}
        <span className="font-medium">{isError ? 'Failed' : 'Resources Retrieved'}</span>
      </div>
    </div>
  );
});
GetDesktopAppProfileResourcesResponse.displayName = 'GetDesktopAppProfileResourcesResponse';

export const CloseDesktopAppProfileResourcesResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Resources Closed'}</span>
      </div>
    </div>
  );
});
CloseDesktopAppProfileResourcesResponse.displayName = 'CloseDesktopAppProfileResourcesResponse';

// Session management responses
export const ListBrowserSessionsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessions?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.sessions) ? result.sessions.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Browser Session${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListBrowserSessionsResponse.displayName = 'ListBrowserSessionsResponse';

export const CloseBrowserSessionResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Browser Session Closed'}</span>
      </div>
    </div>
  );
});
CloseBrowserSessionResponse.displayName = 'CloseBrowserSessionResponse';

export const ListDesktopSessionsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessions?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.sessions) ? result.sessions.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Desktop Session${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListDesktopSessionsResponse.displayName = 'ListDesktopSessionsResponse';

export const CloseDesktopSessionResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Desktop Session Closed'}</span>
      </div>
    </div>
  );
});
CloseDesktopSessionResponse.displayName = 'CloseDesktopSessionResponse';

export const ListTerminalSessionsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ sessions?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.sessions) ? result.sessions.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Terminal Session${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListTerminalSessionsResponse.displayName = 'ListTerminalSessionsResponse';

export const CloseTerminalSessionResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Terminal Session Closed'}</span>
      </div>
    </div>
  );
});
CloseTerminalSessionResponse.displayName = 'CloseTerminalSessionResponse';

// Publishing responses
export const CreateApiKeyResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ key?: string }>(_meta?.result, _meta);
  const hasKey = !!result?.key;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Key size={16} />}
        <span className="font-medium">{isError ? 'Create Failed' : 'API Key Created'}</span>
      </div>
      {hasKey && <div className="text-xs text-slate-400">Key generated (hidden for security)</div>}
    </div>
  );
});
CreateApiKeyResponse.displayName = 'CreateApiKeyResponse';

export const PublishPublicChatResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ url?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Upload size={16} />}
        <span className="font-medium">{isError ? 'Publish Failed' : 'Public Chat Published'}</span>
      </div>
      {result?.url && <div className="text-xs text-slate-400 break-all">{result.url}</div>}
    </div>
  );
});
PublishPublicChatResponse.displayName = 'PublishPublicChatResponse';

export const UnpublishPublicChatResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Download size={16} />}
        <span className="font-medium">
          {isError ? 'Unpublish Failed' : 'Public Chat Unpublished'}
        </span>
      </div>
    </div>
  );
});
UnpublishPublicChatResponse.displayName = 'UnpublishPublicChatResponse';

export const PublishLocalAgentResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ url?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Link size={16} />}
        <span className="font-medium">{isError ? 'Publish Failed' : 'Agent Published'}</span>
      </div>
      {result?.url && <div className="text-xs text-slate-400 break-all">{result.url}</div>}
    </div>
  );
});
PublishLocalAgentResponse.displayName = 'PublishLocalAgentResponse';

export const UnpublishLocalAgentResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Unlink size={16} />}
        <span className="font-medium">{isError ? 'Unpublish Failed' : 'Agent Unpublished'}</span>
      </div>
    </div>
  );
});
UnpublishLocalAgentResponse.displayName = 'UnpublishLocalAgentResponse';

// Tools and MCP responses
export const CreateOrUpdateToolResponse = memo(({ args, isError }: ToolResponseProps) => {
  const toolId = args.toolId as string | undefined;
  const name = args.name as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Wrench size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : toolId ? 'Tool Updated' : 'Tool Created'}: {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateToolResponse.displayName = 'CreateOrUpdateToolResponse';

export const TestToolResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const toolId = args.toolId as string | undefined;
  const result = extractTypedOutput<{ success?: boolean }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div
        className={`flex items-center gap-2 ${isError || result?.success === false ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={16} /> : <TestTube size={16} />}
        <span className="font-medium">
          {isError ? 'Test Failed' : result?.success === false ? 'Test Failed' : 'Test Passed'}
        </span>
      </div>
      {toolId && <div className="text-xs text-slate-400">Tool: {toolId}</div>}
    </div>
  );
});
TestToolResponse.displayName = 'TestToolResponse';

export const TestAgentResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const agentId = args.agentId as string | undefined;
  const result = extractTypedOutput<{ sessionId?: string }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <TestTube size={16} />}
        <span className="font-medium">{isError ? 'Test Failed' : 'Agent Test Complete'}</span>
      </div>
      {agentId && <div className="text-xs text-slate-400">Agent: {agentId}</div>}
      {result?.sessionId && (
        <div className="text-xs text-slate-500">Session: {result.sessionId}</div>
      )}
    </div>
  );
});
TestAgentResponse.displayName = 'TestAgentResponse';

export const ViewSessionResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">{isError ? 'View Failed' : 'Session Retrieved'}</span>
      </div>
    </div>
  );
});
ViewSessionResponse.displayName = 'ViewSessionResponse';

export const IntegrateWithMcpResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const name = args.name as string | undefined;
  const result = extractTypedOutput<{ tools?: unknown[] }>(_meta?.result, _meta);
  const toolCount = Array.isArray(result?.tools) ? result.tools.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Server size={16} />}
        <span className="font-medium">
          {isError ? 'Integration Failed' : `MCP Integrated: ${name || ''}`}
        </span>
      </div>
      {toolCount > 0 && (
        <div className="text-xs text-slate-400">
          {toolCount} tool{toolCount !== 1 ? 's' : ''} available
        </div>
      )}
    </div>
  );
});
IntegrateWithMcpResponse.displayName = 'IntegrateWithMcpResponse';

export const SearchMcpServersResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ servers?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.servers) ? result.servers.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Search size={16} />}
        <span className="font-medium">
          {isError ? 'Search Failed' : `${count} MCP Server${count !== 1 ? 's' : ''} Found`}
        </span>
      </div>
    </div>
  );
});
SearchMcpServersResponse.displayName = 'SearchMcpServersResponse';

// Evaluation responses
export const GetEvaluationResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ evaluations?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.evaluations) ? result.evaluations.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <ClipboardCheck size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : `${count} Evaluation${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
GetEvaluationResponse.displayName = 'GetEvaluationResponse';

export const ClearEvaluationResponse = memo(({ args, isError }: ToolResponseProps) => {
  const evaluationIds = args.evaluationIds as string[] | undefined;
  const count = Array.isArray(evaluationIds) ? evaluationIds.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <ClipboardCheck size={16} />}
        <span className="font-medium">
          {isError ? 'Clear Failed' : `${count} Evaluation${count !== 1 ? 's' : ''} Cleared`}
        </span>
      </div>
    </div>
  );
});
ClearEvaluationResponse.displayName = 'ClearEvaluationResponse';

// Task management responses
export const CreateOrUpdateTaskResponse = memo(({ args, isError }: ToolResponseProps) => {
  const taskId = args.taskId as string | undefined;
  const name = args.name as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Plus size={16} />}
        <span className="font-medium">
          {isError ? 'Failed' : taskId ? 'Task Updated' : 'Task Created'}: {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateTaskResponse.displayName = 'CreateOrUpdateTaskResponse';

export const ListTasksResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ tasks?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.tasks) ? result.tasks.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <List size={16} />}
        <span className="font-medium">
          {isError ? 'List Failed' : `${count} Task${count !== 1 ? 's' : ''}`}
        </span>
      </div>
    </div>
  );
});
ListTasksResponse.displayName = 'ListTasksResponse';

export const ViewTaskResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ name?: string }>(_meta?.result, _meta);
  const name = result?.name || (args.taskId as string);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">
          {isError ? 'View Failed' : `Task: ${name || 'Unknown'}`}
        </span>
      </div>
    </div>
  );
});
ViewTaskResponse.displayName = 'ViewTaskResponse';

export const DeleteTaskResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{isError ? 'Delete Failed' : 'Task Deleted'}</span>
      </div>
    </div>
  );
});
DeleteTaskResponse.displayName = 'DeleteTaskResponse';
