// Additional system request components - inline for efficiency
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
  MessageSquare,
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

import { ToolRequestProps } from '../../shared';

export { AddTodosRequest } from './AddTodosRequest';
export { ViewTodosRequest } from './ViewTodosRequest';
export { MarkTodoDoneRequest } from './MarkTodoDoneRequest';
export { WaitRequest } from './WaitRequest';

// p1_system_finalize_message
export const FinalizeMessageRequest = memo(({ args }: ToolRequestProps) => {
  const finalMessage = args.finalMessage as string | undefined;
  const summary = args.summary as string | undefined;
  const displayText = finalMessage || summary;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <MessageSquare size={14} />
        <span className="font-medium text-sm">Finalize Message</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {displayText && (
        <div className="text-xs text-slate-400 line-clamp-3">
          {displayText.slice(0, 150)}
          {displayText.length > 150 ? '...' : ''}
        </div>
      )}
    </div>
  );
});
FinalizeMessageRequest.displayName = 'FinalizeMessageRequest';

// p1_system_speak
export const SpeakRequest = memo(({ args }: ToolRequestProps) => {
  const text = args.text as string | undefined;
  const voice = args.voice as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Volume2 size={14} />
        <span className="font-medium text-sm">Speak{voice ? ` (${voice})` : ''}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {text && (
        <div className="text-xs text-slate-400">
          "{text.slice(0, 80)}
          {text.length > 80 ? '...' : ''}"
        </div>
      )}
    </div>
  );
});
SpeakRequest.displayName = 'SpeakRequest';

// p1_system_execute_tool
export const ExecuteToolRequest = memo(({ args }: ToolRequestProps) => {
  const toolName = args.toolName as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Play size={14} />
        <span className="font-medium text-sm">Execute {toolName || 'Tool'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ExecuteToolRequest.displayName = 'ExecuteToolRequest';

// p1_system_execute_tools
export const ExecuteToolsRequest = memo(({ args }: ToolRequestProps) => {
  const tools = args.tools as unknown[] | undefined;
  const count = Array.isArray(tools) ? tools.length : 0;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Layers size={14} />
        <span className="font-medium text-sm">
          Execute {count} Tool{count !== 1 ? 's' : ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ExecuteToolsRequest.displayName = 'ExecuteToolsRequest';

// p1_system_list_tools
export const ListToolsRequest = memo(({ args }: ToolRequestProps) => {
  const provider = args.provider as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Tools{provider ? ` (${provider})` : ''}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListToolsRequest.displayName = 'ListToolsRequest';

// p1_system_list_tool_names
export const ListToolNamesRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Tool Names</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListToolNamesRequest.displayName = 'ListToolNamesRequest';

// p1_system_list_agents
export const ListAgentsRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Bot size={14} className="text-purple-400" />
        <span className="font-medium text-sm">List Agents</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListAgentsRequest.displayName = 'ListAgentsRequest';

// p1_system_get_agent
export const GetAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Bot size={14} className="text-purple-400" />
        <span className="font-medium text-sm">Get Agent {agentId || ''}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
GetAgentRequest.displayName = 'GetAgentRequest';

// p1_system_create_or_update_agent
export const CreateOrUpdateAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  const name = args.name as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-purple-300">
        <Bot size={14} />
        <span className="font-medium text-sm">
          {agentId ? 'Update' : 'Create'} Agent {name || agentId || ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
CreateOrUpdateAgentRequest.displayName = 'CreateOrUpdateAgentRequest';

// p1_system_update_system
export const UpdateSystemRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <RefreshCw size={14} />
        <span className="font-medium text-sm">System Update: {action || 'check'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
UpdateSystemRequest.displayName = 'UpdateSystemRequest';

// Browser profile tools
export const ListBrowserProfilesRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Globe size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Browser Profiles</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListBrowserProfilesRequest.displayName = 'ListBrowserProfilesRequest';

export const GetBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Globe size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Browser Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetBrowserProfileRequest.displayName = 'GetBrowserProfileRequest';

export const CreateOrUpdateBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Globe size={14} />
        <span className="font-medium text-sm">
          {profileId ? 'Update' : 'Create'} Browser Profile {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateBrowserProfileRequest.displayName = 'CreateOrUpdateBrowserProfileRequest';

export const DeleteBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete Browser Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
DeleteBrowserProfileRequest.displayName = 'DeleteBrowserProfileRequest';

export const LaunchBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <Globe size={14} />
        <span className="font-medium text-sm">Launch Browser Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
LaunchBrowserProfileRequest.displayName = 'LaunchBrowserProfileRequest';

export const GetBrowserProfileSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Browser Sessions</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetBrowserProfileSessionsRequest.displayName = 'GetBrowserProfileSessionsRequest';

export const GetBrowserProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Settings size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Browser Resources</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetBrowserProfileResourcesRequest.displayName = 'GetBrowserProfileResourcesRequest';

export const CloseBrowserProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Browser Resources</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
CloseBrowserProfileResourcesRequest.displayName = 'CloseBrowserProfileResourcesRequest';

// Terminal profile tools
export const ListTerminalProfilesRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Terminal size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">List Terminal Profiles</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListTerminalProfilesRequest.displayName = 'ListTerminalProfilesRequest';

export const GetTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Terminal size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">Get Terminal Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetTerminalProfileRequest.displayName = 'GetTerminalProfileRequest';

export const CreateOrUpdateTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <Terminal size={14} />
        <span className="font-medium text-sm">
          {profileId ? 'Update' : 'Create'} Terminal Profile {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateTerminalProfileRequest.displayName = 'CreateOrUpdateTerminalProfileRequest';

export const DeleteTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete Terminal Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
DeleteTerminalProfileRequest.displayName = 'DeleteTerminalProfileRequest';

export const LaunchTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <Terminal size={14} />
        <span className="font-medium text-sm">Launch Terminal Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
LaunchTerminalProfileRequest.displayName = 'LaunchTerminalProfileRequest';

export const GetTerminalProfileSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">Get Terminal Sessions</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetTerminalProfileSessionsRequest.displayName = 'GetTerminalProfileSessionsRequest';

export const GetTerminalProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Settings size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">Get Terminal Resources</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetTerminalProfileResourcesRequest.displayName = 'GetTerminalProfileResourcesRequest';

export const CloseTerminalProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Terminal Resources</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
CloseTerminalProfileResourcesRequest.displayName = 'CloseTerminalProfileResourcesRequest';

// Desktop app profile tools
export const ListDesktopAppProfilesRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Monitor size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Desktop App Profiles</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListDesktopAppProfilesRequest.displayName = 'ListDesktopAppProfilesRequest';

export const GetDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Monitor size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Desktop App Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetDesktopAppProfileRequest.displayName = 'GetDesktopAppProfileRequest';

export const CreateOrUpdateDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Monitor size={14} />
        <span className="font-medium text-sm">
          {profileId ? 'Update' : 'Create'} Desktop App Profile {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateDesktopAppProfileRequest.displayName = 'CreateOrUpdateDesktopAppProfileRequest';

export const DeleteDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete Desktop App Profile</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
DeleteDesktopAppProfileRequest.displayName = 'DeleteDesktopAppProfileRequest';

export const GetDesktopAppProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Settings size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Desktop App Resources</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
GetDesktopAppProfileResourcesRequest.displayName = 'GetDesktopAppProfileResourcesRequest';

export const CloseDesktopAppProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Desktop App Resources</span>
      </div>
      {profileId && <div className="text-xs text-slate-500">Profile: {profileId}</div>}
    </div>
  );
});
CloseDesktopAppProfileResourcesRequest.displayName = 'CloseDesktopAppProfileResourcesRequest';

// Session management
export const ListBrowserSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Browser Sessions</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListBrowserSessionsRequest.displayName = 'ListBrowserSessionsRequest';

export const CloseBrowserSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Browser Session</span>
      </div>
      {sessionId && <div className="text-xs text-slate-500">Session: {sessionId}</div>}
    </div>
  );
});
CloseBrowserSessionRequest.displayName = 'CloseBrowserSessionRequest';

export const ListDesktopSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Desktop Sessions</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListDesktopSessionsRequest.displayName = 'ListDesktopSessionsRequest';

export const CloseDesktopSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Desktop Session</span>
      </div>
      {sessionId && <div className="text-xs text-slate-500">Session: {sessionId}</div>}
    </div>
  );
});
CloseDesktopSessionRequest.displayName = 'CloseDesktopSessionRequest';

export const ListTerminalSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">List Terminal Sessions</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListTerminalSessionsRequest.displayName = 'ListTerminalSessionsRequest';

export const CloseTerminalSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Terminal Session</span>
      </div>
      {sessionId && <div className="text-xs text-slate-500">Session: {sessionId}</div>}
    </div>
  );
});
CloseTerminalSessionRequest.displayName = 'CloseTerminalSessionRequest';

// Publishing
export const CreateApiKeyRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <Key size={14} />
        <span className="font-medium text-sm">Create API Key {name || ''}</span>
      </div>
    </div>
  );
});
CreateApiKeyRequest.displayName = 'CreateApiKeyRequest';

export const PublishPublicChatRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <Upload size={14} />
        <span className="font-medium text-sm">Publish Public Chat</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
PublishPublicChatRequest.displayName = 'PublishPublicChatRequest';

export const UnpublishPublicChatRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Download size={14} />
        <span className="font-medium text-sm">Unpublish Public Chat</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
UnpublishPublicChatRequest.displayName = 'UnpublishPublicChatRequest';

export const PublishLocalAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <Link size={14} />
        <span className="font-medium text-sm">Publish Local Agent</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
PublishLocalAgentRequest.displayName = 'PublishLocalAgentRequest';

export const UnpublishLocalAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Unlink size={14} />
        <span className="font-medium text-sm">Unpublish Local Agent</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
UnpublishLocalAgentRequest.displayName = 'UnpublishLocalAgentRequest';

// Tools and MCP
export const CreateOrUpdateToolRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const toolId = args.toolId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-purple-300">
        <Wrench size={14} />
        <span className="font-medium text-sm">
          {toolId ? 'Update' : 'Create'} Tool {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateToolRequest.displayName = 'CreateOrUpdateToolRequest';

export const TestToolRequest = memo(({ args }: ToolRequestProps) => {
  const toolId = args.toolId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <TestTube size={14} />
        <span className="font-medium text-sm">Test Tool {toolId || ''}</span>
      </div>
    </div>
  );
});
TestToolRequest.displayName = 'TestToolRequest';

export const TestAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <TestTube size={14} />
        <span className="font-medium text-sm">Test Agent {agentId || ''}</span>
      </div>
    </div>
  );
});
TestAgentRequest.displayName = 'TestAgentRequest';

export const ViewSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-blue-400" />
        <span className="font-medium text-sm">View Session</span>
      </div>
      {sessionId && <div className="text-xs text-slate-500">Session: {sessionId}</div>}
    </div>
  );
});
ViewSessionRequest.displayName = 'ViewSessionRequest';

export const IntegrateWithMcpRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const url = args.url as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Server size={14} />
        <span className="font-medium text-sm">Integrate with MCP {name || ''}</span>
      </div>
      {url && <div className="text-xs text-slate-500 break-all">{url}</div>}
    </div>
  );
});
IntegrateWithMcpRequest.displayName = 'IntegrateWithMcpRequest';

export const SearchMcpServersRequest = memo(({ args }: ToolRequestProps) => {
  const query = args.query as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Search size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Search MCP Servers</span>
      </div>
      {query && <div className="text-xs text-slate-500">Query: {query}</div>}
    </div>
  );
});
SearchMcpServersRequest.displayName = 'SearchMcpServersRequest';

// Evaluation
export const GetEvaluationRequest = memo(({ args }: ToolRequestProps) => {
  const targetType = args.targetType as string | undefined;
  const targetId = args.targetId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <ClipboardCheck size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Evaluation</span>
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
  const evaluationIds = args.evaluationIds as string[] | undefined;
  const count = Array.isArray(evaluationIds) ? evaluationIds.length : 0;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <ClipboardCheck size={14} />
        <span className="font-medium text-sm">
          Clear {count} Evaluation{count !== 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
});
ClearEvaluationRequest.displayName = 'ClearEvaluationRequest';

// Agent management continued
export const DeleteAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete Agent</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
DeleteAgentRequest.displayName = 'DeleteAgentRequest';

export const ImportAgentRequest = memo(({ args }: ToolRequestProps) => {
  const url = args.url as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Download size={14} />
        <span className="font-medium text-sm">Import Agent</span>
      </div>
      {url && <div className="text-xs text-slate-500 break-all">{url}</div>}
    </div>
  );
});
ImportAgentRequest.displayName = 'ImportAgentRequest';

export const PreviewAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-purple-400" />
        <span className="font-medium text-sm">Preview Agent</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
PreviewAgentRequest.displayName = 'PreviewAgentRequest';

export const GetAgentVersionsRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-purple-400" />
        <span className="font-medium text-sm">Get Agent Versions</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
GetAgentVersionsRequest.displayName = 'GetAgentVersionsRequest';

export const GetAgentVersionRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  const version = args.version as number | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-purple-400" />
        <span className="font-medium text-sm">Get Agent Version {version || ''}</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
GetAgentVersionRequest.displayName = 'GetAgentVersionRequest';

export const CompareAgentVersionsRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <GitCompare size={14} className="text-purple-400" />
        <span className="font-medium text-sm">Compare Agent Versions</span>
      </div>
      {agentId && <div className="text-xs text-slate-500">Agent: {agentId}</div>}
    </div>
  );
});
CompareAgentVersionsRequest.displayName = 'CompareAgentVersionsRequest';

// Task management
export const CreateOrUpdateTaskRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const taskId = args.taskId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Plus size={14} />
        <span className="font-medium text-sm">
          {taskId ? 'Update' : 'Create'} Task {name || ''}
        </span>
      </div>
    </div>
  );
});
CreateOrUpdateTaskRequest.displayName = 'CreateOrUpdateTaskRequest';

export const ListTasksRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Tasks</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
ListTasksRequest.displayName = 'ListTasksRequest';

export const ViewTaskRequest = memo(({ args }: ToolRequestProps) => {
  const taskId = args.taskId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-blue-400" />
        <span className="font-medium text-sm">View Task</span>
      </div>
      {taskId && <div className="text-xs text-slate-500">Task: {taskId}</div>}
    </div>
  );
});
ViewTaskRequest.displayName = 'ViewTaskRequest';

export const DeleteTaskRequest = memo(({ args }: ToolRequestProps) => {
  const taskId = args.taskId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete Task</span>
      </div>
      {taskId && <div className="text-xs text-slate-500">Task: {taskId}</div>}
    </div>
  );
});
DeleteTaskRequest.displayName = 'DeleteTaskRequest';
