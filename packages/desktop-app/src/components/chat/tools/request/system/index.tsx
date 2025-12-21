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
  XCircle,
} from 'lucide-react';

import { BaseRequestPreview, CodeBlock, KeyValueRow } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

export { AddTodosRequest } from './AddTodosRequest';
export { ViewTodosRequest } from './ViewTodosRequest';
export { MarkTodoDoneRequest } from './MarkTodoDoneRequest';
export { WaitRequest } from './WaitRequest';

const truncateText = (value: string, maxLength: number) =>
  value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;

const formatJsonPreview = (value: unknown, maxLength = 1200) => {
  if (!value || typeof value !== 'object') return null;
  try {
    const json = JSON.stringify(value, null, 2);
    return json.length > maxLength ? `${json.slice(0, maxLength)}\n...` : json;
  } catch {
    return null;
  }
};

const formatList = (value: unknown, maxItems = 8) => {
  if (!Array.isArray(value)) return null;
  const items = value.filter(item => typeof item === 'string' && item.trim().length > 0);
  if (items.length === 0) return null;
  const displayItems = items.slice(0, maxItems);
  const suffix = items.length > maxItems ? ` +${items.length - maxItems} more` : '';
  return `${displayItems.join(', ')}${suffix}`;
};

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
  return (
    <div className="space-y-3">
      {mergedName && <KeyValueRow label="Name" value={mergedName} />}
      {shortDescription && <KeyValueRow label="Summary" value={shortDescription} />}
      {description && <KeyValueRow label="Description" value={truncateText(description, 200)} />}
      {formatList(categories) && (
        <KeyValueRow label="Categories" value={formatList(categories)} />
      )}
      {formatList(toolIds) && <KeyValueRow label="Tools" value={formatList(toolIds)} />}
      {systemPrompt && (
        <div className="space-y-1.5">
          <div className="text-sm text-slate-500">System Prompt</div>
          <CodeBlock code={truncateText(systemPrompt, 600)} />
        </div>
      )}
      {examplePhrases.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-sm text-slate-500">Example Phrases</div>
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-sm text-slate-300">
            <div className="space-y-1">
              {examplePhrases.slice(0, 6).map((phrase, index) => (
                <div key={`${phrase}-${index}`}>"{truncateText(phrase, 120)}"</div>
              ))}
              {examplePhrases.length > 6 && (
                <div className="text-slate-500">+{examplePhrases.length - 6} more</div>
              )}
            </div>
          </div>
        </div>
      )}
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
export const ListBrowserProfilesRequest = memo(({ }: ToolRequestProps) => {
  return (
    <BaseRequestPreview
      icon={<Globe size={14} className="text-blue-400" />}
      title="List Browser Profiles"
    />
  );
});
ListBrowserProfilesRequest.displayName = 'ListBrowserProfilesRequest';

export const GetBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Globe size={14} className="text-blue-400" />}
      title="Get Browser Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetBrowserProfileRequest.displayName = 'GetBrowserProfileRequest';

export const CreateOrUpdateBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  const description = args.description as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Globe size={14} className="text-blue-400" />}
      title={profileId ? 'Update Browser Profile' : 'Create Browser Profile'}
    >
      {name && <KeyValueRow label="Name" value={name} />}
      {description && <KeyValueRow label="Description" value={truncateText(description, 150)} />}
    </BaseRequestPreview>
  );
});
CreateOrUpdateBrowserProfileRequest.displayName = 'CreateOrUpdateBrowserProfileRequest';

export const DeleteBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Trash2 size={14} className="text-rose-400" />}
      title="Delete Browser Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
DeleteBrowserProfileRequest.displayName = 'DeleteBrowserProfileRequest';

export const LaunchBrowserProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Globe size={14} className="text-emerald-400" />}
      title="Launch Browser Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
LaunchBrowserProfileRequest.displayName = 'LaunchBrowserProfileRequest';

export const GetBrowserProfileSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Layers size={14} className="text-blue-400" />}
      title="Get Browser Sessions"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetBrowserProfileSessionsRequest.displayName = 'GetBrowserProfileSessionsRequest';

export const GetBrowserProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Settings size={14} className="text-blue-400" />}
      title="Get Browser Resources"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetBrowserProfileResourcesRequest.displayName = 'GetBrowserProfileResourcesRequest';

export const CloseBrowserProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<XCircle size={14} className="text-rose-400" />}
      title="Close Browser Resources"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
CloseBrowserProfileResourcesRequest.displayName = 'CloseBrowserProfileResourcesRequest';

// Terminal profile tools
export const ListTerminalProfilesRequest = memo(({ }: ToolRequestProps) => {
  return (
    <BaseRequestPreview
      icon={<Terminal size={14} className="text-emerald-400" />}
      title="List Terminal Profiles"
    />
  );
});
ListTerminalProfilesRequest.displayName = 'ListTerminalProfilesRequest';

export const GetTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Terminal size={14} className="text-emerald-400" />}
      title="Get Terminal Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetTerminalProfileRequest.displayName = 'GetTerminalProfileRequest';

export const CreateOrUpdateTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  const description = args.description as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Terminal size={14} className="text-emerald-400" />}
      title={profileId ? 'Update Terminal Profile' : 'Create Terminal Profile'}
    >
      {name && <KeyValueRow label="Name" value={name} />}
      {description && <KeyValueRow label="Description" value={truncateText(description, 150)} />}
    </BaseRequestPreview>
  );
});
CreateOrUpdateTerminalProfileRequest.displayName = 'CreateOrUpdateTerminalProfileRequest';

export const DeleteTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Trash2 size={14} className="text-rose-400" />}
      title="Delete Terminal Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
DeleteTerminalProfileRequest.displayName = 'DeleteTerminalProfileRequest';

export const LaunchTerminalProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Terminal size={14} className="text-emerald-400" />}
      title="Launch Terminal Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
LaunchTerminalProfileRequest.displayName = 'LaunchTerminalProfileRequest';

export const GetTerminalProfileSessionsRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Layers size={14} className="text-emerald-400" />}
      title="Get Terminal Sessions"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetTerminalProfileSessionsRequest.displayName = 'GetTerminalProfileSessionsRequest';

export const GetTerminalProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Settings size={14} className="text-emerald-400" />}
      title="Get Terminal Resources"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetTerminalProfileResourcesRequest.displayName = 'GetTerminalProfileResourcesRequest';

export const CloseTerminalProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<XCircle size={14} className="text-rose-400" />}
      title="Close Terminal Resources"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
CloseTerminalProfileResourcesRequest.displayName = 'CloseTerminalProfileResourcesRequest';

// Desktop app profile tools
export const ListDesktopAppProfilesRequest = memo(({ }: ToolRequestProps) => {
  return (
    <BaseRequestPreview
      icon={<Monitor size={14} className="text-blue-400" />}
      title="List Desktop App Profiles"
    />
  );
});
ListDesktopAppProfilesRequest.displayName = 'ListDesktopAppProfilesRequest';

export const GetDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Monitor size={14} className="text-blue-400" />}
      title="Get Desktop App Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetDesktopAppProfileRequest.displayName = 'GetDesktopAppProfileRequest';

export const CreateOrUpdateDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const name = args.name as string | undefined;
  const profileId = args.profileId as string | undefined;
  const description = args.description as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Monitor size={14} className="text-blue-400" />}
      title={profileId ? 'Update Desktop App Profile' : 'Create Desktop App Profile'}
    >
      {name && <KeyValueRow label="Name" value={name} />}
      {description && <KeyValueRow label="Description" value={truncateText(description, 150)} />}
    </BaseRequestPreview>
  );
});
CreateOrUpdateDesktopAppProfileRequest.displayName = 'CreateOrUpdateDesktopAppProfileRequest';

export const DeleteDesktopAppProfileRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Trash2 size={14} className="text-rose-400" />}
      title="Delete Desktop App Profile"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
DeleteDesktopAppProfileRequest.displayName = 'DeleteDesktopAppProfileRequest';

export const GetDesktopAppProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Settings size={14} className="text-blue-400" />}
      title="Get Desktop App Resources"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
GetDesktopAppProfileResourcesRequest.displayName = 'GetDesktopAppProfileResourcesRequest';

export const CloseDesktopAppProfileResourcesRequest = memo(({ args }: ToolRequestProps) => {
  const profileId = args.profileId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<XCircle size={14} className="text-rose-400" />}
      title="Close Desktop App Resources"
    >
      {profileId && <KeyValueRow label="Profile" value={profileId} mono />}
    </BaseRequestPreview>
  );
});
CloseDesktopAppProfileResourcesRequest.displayName = 'CloseDesktopAppProfileResourcesRequest';

// Session management
export const ListBrowserSessionsRequest = memo(({ }: ToolRequestProps) => {
  return (
    <BaseRequestPreview
      icon={<Layers size={14} className="text-blue-400" />}
      title="List Browser Sessions"
    />
  );
});
ListBrowserSessionsRequest.displayName = 'ListBrowserSessionsRequest';

export const CloseBrowserSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<XCircle size={14} className="text-rose-400" />}
      title="Close Browser Session"
    >
      {sessionId && <KeyValueRow label="Session" value={sessionId} mono />}
    </BaseRequestPreview>
  );
});
CloseBrowserSessionRequest.displayName = 'CloseBrowserSessionRequest';

export const ListDesktopSessionsRequest = memo(({ }: ToolRequestProps) => {
  return (
    <BaseRequestPreview
      icon={<Layers size={14} className="text-blue-400" />}
      title="List Desktop Sessions"
    />
  );
});
ListDesktopSessionsRequest.displayName = 'ListDesktopSessionsRequest';

export const CloseDesktopSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<XCircle size={14} className="text-rose-400" />}
      title="Close Desktop Session"
    >
      {sessionId && <KeyValueRow label="Session" value={sessionId} mono />}
    </BaseRequestPreview>
  );
});
CloseDesktopSessionRequest.displayName = 'CloseDesktopSessionRequest';

export const ListTerminalSessionsRequest = memo(({ }: ToolRequestProps) => {
  return (
    <BaseRequestPreview
      icon={<Layers size={14} className="text-emerald-400" />}
      title="List Terminal Sessions"
    />
  );
});
ListTerminalSessionsRequest.displayName = 'ListTerminalSessionsRequest';

export const CloseTerminalSessionRequest = memo(({ args }: ToolRequestProps) => {
  const sessionId = args.sessionId as string | undefined;
  return (
    <BaseRequestPreview
      icon={<XCircle size={14} className="text-rose-400" />}
      title="Close Terminal Session"
    >
      {sessionId && <KeyValueRow label="Session" value={sessionId} mono />}
    </BaseRequestPreview>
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
  const categories = args.categories as string[] | undefined;
  const inputSchemaPreview = formatJsonPreview(args.inputSchema);
  const outputSchemaPreview = formatJsonPreview(args.outputSchema);
  const description =
    typeof args.description === 'string' ? (args.description as string) : undefined;
  return (
    <div className="space-y-3">
      {name && <KeyValueRow label="Name" value={name} />}
      {description && <KeyValueRow label="Description" value={truncateText(description, 200)} />}
      {formatList(categories) && (
        <KeyValueRow label="Categories" value={formatList(categories)} />
      )}
      {inputSchemaPreview && (
        <div className="space-y-1.5">
          <div className="text-sm text-slate-500">Input Schema</div>
          <CodeBlock code={inputSchemaPreview} />
        </div>
      )}
      {outputSchemaPreview && (
        <div className="space-y-1.5">
          <div className="text-sm text-slate-500">Output Schema</div>
          <CodeBlock code={outputSchemaPreview} />
        </div>
      )}
    </div>
  );
});
CreateOrUpdateToolRequest.displayName = 'CreateOrUpdateToolRequest';

export const TestToolRequest = memo(({ args }: ToolRequestProps) => {
  const toolId = args.toolId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<TestTube size={14} className="text-amber-400" />}
      title={`Test Tool ${toolId || ''}`.trim()}
      reason={reason}
    >
      {toolId && <KeyValueRow label="Tool ID" value={toolId} mono />}
    </BaseRequestPreview>
  );
});
TestToolRequest.displayName = 'TestToolRequest';

export const TestAgentRequest = memo(({ args }: ToolRequestProps) => {
  const agentId = args.agentId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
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
      title={`Test Agent ${agentId || ''}`.trim()}
      reason={reason}
    >
      {agentId && <KeyValueRow label="Agent ID" value={agentId} mono />}
      {typeof maxPrompts === 'number' && <KeyValueRow label="Max Prompts" value={maxPrompts} />}
      {typeof waitSeconds === 'number' && <KeyValueRow label="Wait" value={`${waitSeconds}s`} />}
      {promptPreview.length > 0 && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-xs text-slate-300">
          <div className="text-slate-500 mb-2">
            {prompts.length > 0 ? 'Prompts' : 'Example prompts'}
          </div>
          <div className="space-y-1">
            {promptPreview.slice(0, 6).map((prompt, index) => (
              <div key={`${prompt}-${index}`}>"{truncateText(prompt, 160)}"</div>
            ))}
            {promptPreview.length > 6 && (
              <div className="text-slate-500">+{promptPreview.length - 6} more</div>
            )}
          </div>
        </div>
      )}
      {promptPreview.length === 0 && (
        <div className="text-xs text-slate-500">Uses agent example phrases</div>
      )}
    </BaseRequestPreview>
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
