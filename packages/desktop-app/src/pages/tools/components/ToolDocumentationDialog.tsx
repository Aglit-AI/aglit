import { CopyableCodeSnippet } from '@/components/CopyableCodeSnippet';
import { Dialog } from '@/components/Dialog';
import api from '@/hooks/api';
import {
  SHELL_TOOL_OUTPUT_PATTERNS,
  BROWSER_TOOL_OUTPUT_PATTERNS,
  DESKTOP_APP_TOOL_OUTPUT_PATTERNS,
  FILE_TOOL_OUTPUT_PATTERNS,
  TERMINAL_TOOL_OUTPUT_PATTERNS,
  APP_TOOL_OUTPUT_PATTERNS,
  SYSTEM_TOOL_OUTPUT_PATTERNS,
  CODE_DEBUGGER_TOOL_OUTPUT_PATTERNS,
} from '@aglit-ai/types/generated/tool-builder-input';
import { getToolSchema } from '@aglit-ai/types/generated/tool-schemas';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { ChevronDown, ChevronRight, Play, Sparkles } from 'lucide-react';

import { ToolListItem } from '../types';

export type ToolDocumentationSection = 'shell-tools' | 'mcp-tools';

type DocTabId =
  | 'overview'
  | 'browser'
  | 'browser-debugger'
  | 'code-debugger'
  | 'terminal'
  | 'app'
  | 'desktop'
  | 'file'
  | 'system'
  | 'other';

const DOC_TABS: Array<{ id: DocTabId; label: string; devOnly?: boolean }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'browser', label: 'Browser API' },
  { id: 'browser-debugger', label: 'Browser Debugger' },
  { id: 'code-debugger', label: 'Code Debugger' },
  { id: 'terminal', label: 'Terminal API' },
  { id: 'app', label: 'App API' },
  { id: 'desktop', label: 'Desktop API' },
  { id: 'file', label: 'File API' },
  { id: 'system', label: 'System API' },
  { id: 'other', label: 'Other', devOnly: true },
];

// Provider categories for categorizing tools
const BROWSER_PROVIDERS = new Set(['browser']);
const BROWSER_DEBUGGER_PROVIDERS = new Set(['browser-debugger']);
const CODE_DEBUGGER_PROVIDERS = new Set(['code-debugger', 'js-debug']);
const TERMINAL_PROVIDERS = new Set(['terminal', 'shell']);
const APP_PROVIDERS = new Set(['app', 'apple', 'google']);
const DESKTOP_PROVIDERS = new Set(['desktop']);
const FILE_PROVIDERS = new Set(['file']);
// System providers - all system-level tools (formerly builder tools are now p1_system_*)
const SYSTEM_PROVIDERS = new Set([
  'system',
  'asset',
  // Legacy provider ID patterns (from providerId field)
  'chatbuilder',
  'agentbuilder',
  'browserbuilder',
  'containerbuilder',
  'appbuilder',
  'agent-builder',
  'browser-builder',
  'container-builder',
  'chat-builder',
]);

interface ToolDocumentationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  sectionId?: string;
}

interface ExtendedToolInfo extends ToolListItem {
  category: 'browser' | 'browser-debugger' | 'code-debugger' | 'terminal' | 'app' | 'desktop' | 'file' | 'mcp' | 'system' | 'other';
}

// Extract first-party provider key from tool ID (e.g., p1_browser_navigate -> browser)
function getFirstPartyProviderKey(tool: ToolListItem): string | null {
  // Check metadata first
  const metadataProvider = (
    (tool.metadata?.firstPartyProvider ??
      tool.metadata?.providerKey ??
      tool.metadata?.originalProvider) as string | undefined
  )
    ?.toString()
    .toLowerCase();
  if (metadataProvider) {
    return metadataProvider;
  }

  // Parse from tool ID: p1_<provider>_<action>
  // All tools now follow this pattern (e.g., p1_system_list_agents, p1_browser_navigate)
  const idSegments = (tool.id || '').toLowerCase().split('_');
  if (idSegments.length >= 3 && idSegments[0] === 'p1') {
    return idSegments[1];
  }

  return null;
}

// Determine tool category from provider info
function getToolCategory(tool: ToolListItem): ExtendedToolInfo['category'] {
  const providerName = (tool.providerName ?? '').toLowerCase();
  const providerId = (tool.providerId ?? '').toLowerCase();
  const providerType = (tool.providerType ?? '').toLowerCase();
  const toolId = (tool.id ?? '').toLowerCase();
  const providerKey = getFirstPartyProviderKey(tool);
  const categories = new Set(
    (tool.categories ?? []).map(c => (c ?? '').toLowerCase()).filter(Boolean)
  );

  // Skip MCP tools (they won't be shown in the docs)
  if (providerType === 'mcp') {
    return 'mcp';
  }

  // Check first-party provider key first (most reliable)
  if (providerKey) {
    if (BROWSER_DEBUGGER_PROVIDERS.has(providerKey)) return 'browser-debugger';
    if (CODE_DEBUGGER_PROVIDERS.has(providerKey)) return 'code-debugger';
    if (BROWSER_PROVIDERS.has(providerKey)) return 'browser';
    if (TERMINAL_PROVIDERS.has(providerKey)) return 'terminal';
    if (DESKTOP_PROVIDERS.has(providerKey)) return 'desktop';
    if (FILE_PROVIDERS.has(providerKey)) return 'file';
    if (APP_PROVIDERS.has(providerKey)) return 'app';
    if (SYSTEM_PROVIDERS.has(providerKey)) return 'system';
  }

  // Check provider name/id for browser first (most specific)
  if (BROWSER_PROVIDERS.has(providerName) || providerId.includes('browser')) {
    // But not browser builder - that's system
    if (providerId.includes('browserbuilder')) return 'system';
    return 'browser';
  }

  // Terminal
  if (
    TERMINAL_PROVIDERS.has(providerName) ||
    providerId.includes('terminal') ||
    providerId.includes('shell')
  ) {
    return 'terminal';
  }

  // Desktop (check before app since desktop is more specific)
  if (DESKTOP_PROVIDERS.has(providerName) || providerId.includes('desktop')) {
    return 'desktop';
  }

  // App (but not appbuilder - that's system)
  if (APP_PROVIDERS.has(providerName) || providerId.includes('apple')) {
    return 'app';
  }
  if (providerId.includes('app') && !providerId.includes('appbuilder')) {
    return 'app';
  }

  // System providers
  if (SYSTEM_PROVIDERS.has(providerName)) {
    return 'system';
  }

  // Check categories
  if (categories.has('browser')) return 'browser';
  if (categories.has('terminal') || categories.has('shell')) return 'terminal';
  if (categories.has('desktop')) return 'desktop';
  if (categories.has('app')) return 'app';

  // Check tool ID patterns
  if (toolId.includes('browser') && !toolId.includes('browserbuilder')) return 'browser';
  if (toolId.includes('terminal') || toolId.includes('shell')) return 'terminal';
  if (toolId.includes('desktop')) return 'desktop';
  if (toolId.includes('app') && !toolId.includes('appbuilder')) return 'app';

  // Default to 'other' for anything that doesn't match - allows dev debugging
  return 'other';
}

// Generate example arguments for a tool
function generateToolArgs(tool: ToolListItem): Record<string, any> {
  const args: Record<string, any> = {};

  // Always include the tool reason param
  args.x_aglit_ai_tool_reason = `Testing ${tool.name || tool.id}`;

  // Generate example arguments from input schema
  if (tool.inputSchema?.properties) {
    const props = tool.inputSchema.properties;
    const required = new Set(tool.inputSchema.required || []);

    for (const [key, schema] of Object.entries(props) as [string, any][]) {
      // Skip internal/meta fields (but we already added x_aglit_ai_tool_reason above)
      if (key.startsWith('_')) continue;
      if (key === 'x_aglit_ai_tool_reason') continue;

      // Use example if provided, otherwise generate based on type
      if (schema.example !== undefined) {
        args[key] = schema.example;
      } else if (schema.default !== undefined) {
        args[key] = schema.default;
      } else if (required.has(key)) {
        // Generate placeholder for required fields
        switch (schema.type) {
          case 'string':
            if (key.toLowerCase().includes('url')) {
              args[key] = 'https://example.com';
            } else if (key.toLowerCase().includes('path')) {
              args[key] = '/path/to/file';
            } else if (key.toLowerCase().includes('selector')) {
              args[key] = 'button.submit';
            } else if (key.toLowerCase().includes('code') || key.toLowerCase().includes('script')) {
              args[key] = 'console.log("Hello, World!")';
            } else if (key.toLowerCase().includes('text') || key.toLowerCase().includes('content')) {
              args[key] = 'Example text content';
            } else {
              args[key] = `<${key}>`;
            }
            break;
          case 'number':
          case 'integer':
            args[key] = schema.minimum ?? 0;
            break;
          case 'boolean':
            args[key] = false;
            break;
          case 'array':
            args[key] = [];
            break;
          case 'object':
            args[key] = {};
            break;
        }
      }
    }
  }

  return args;
}

// Generate example curl for a tool
function generateToolExample(tool: ToolListItem, baseUrl: string): string {
  const args = generateToolArgs(tool);

  const payload = {
    jsonrpc: '2.0',
    id: 'example',
    params: {
      name: tool.id,
      arguments: args,
    },
    context: {
      sessionId: 'my-session',
      agentId: 'root-agent',
    },
  };

  return [
    `curl -X POST ${baseUrl}/agents/root-agent/tools/execute \\`,
    "  -H 'Content-Type: application/json' \\",
    `  -d '${JSON.stringify(payload, null, 2).replace(/'/g, "'\\''")}'`,
  ].join('\n');
}

// Format JSON schema for display
function formatSchema(schema: any): string {
  if (!schema) return 'No schema defined';
  return JSON.stringify(schema, null, 2);
}

// Tool card component with expandable details
function ToolCard({ tool, baseUrl }: { tool: ToolListItem; baseUrl: string }) {
  const [expanded, setExpanded] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeResult, setExecuteResult] = useState<{ success: boolean; data: any } | null>(null);

  // Get schema from generated map if tool doesn't have one
  const generatedSchema = useMemo(() => getToolSchema(tool.id), [tool.id]);
  const effectiveInputSchema = tool.inputSchema || generatedSchema?.inputSchema;
  const effectiveOutputSchema = tool.outputSchema || generatedSchema?.outputSchema;

  // Get display name - prefer generated schema displayName, then tool.name, fallback to id
  const displayName = generatedSchema?.displayName || tool.name || tool.id;

  const exampleCurl = useMemo(() => generateToolExample(tool, baseUrl), [tool, baseUrl]);
  const inputSchemaStr = useMemo(() => formatSchema(effectiveInputSchema), [effectiveInputSchema]);
  const outputSchemaStr = useMemo(() => formatSchema(effectiveOutputSchema), [effectiveOutputSchema]);

  const handleExecute = useCallback(async () => {
    setExecuting(true);
    setExecuteResult(null);
    try {
      const args = generateToolArgs(tool);
      const result = await api.executeAgentTool('root-agent', {
        params: { name: tool.id, arguments: args },
        reason: `Testing ${displayName} from docs`,
      });
      setExecuteResult({ success: true, data: result });
    } catch (error: any) {
      setExecuteResult({
        success: false,
        data: error?.message || error?.toString() || 'Unknown error',
      });
    } finally {
      setExecuting(false);
    }
  }, [tool, displayName]);

  return (
    <div className="rounded-xl border border-slate-700/60 bg-slate-900/40 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-slate-800/40 transition-colors"
      >
        {expanded ? (
          <ChevronDown size={16} className="text-slate-400 flex-shrink-0" />
        ) : (
          <ChevronRight size={16} className="text-slate-400 flex-shrink-0" />
        )}
        <div className="flex-1 min-w-0">
          <div className="text-sm text-sky-100 font-medium truncate">{displayName}</div>
          <div className="font-mono text-xs text-slate-500 truncate">{tool.id}</div>
        </div>
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-4 border-t border-slate-700/40">
          {/* Description */}
          {(tool.description || tool.shortDescription) && (
            <div className="pt-3">
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wide mb-1">
                Description
              </h4>
              <p className="text-sm text-slate-400">{tool.description || tool.shortDescription}</p>
            </div>
          )}

          {/* Input Schema */}
          {effectiveInputSchema && Object.keys(effectiveInputSchema).length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wide mb-2">
                Input Schema
              </h4>
              <div className="rounded-lg bg-slate-950/60 p-3 overflow-x-auto">
                <pre className="text-xs text-slate-300 font-mono whitespace-pre-wrap">
                  {inputSchemaStr}
                </pre>
              </div>
            </div>
          )}

          {/* Output Schema */}
          {effectiveOutputSchema && Object.keys(effectiveOutputSchema).length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wide mb-2">
                Output Schema
              </h4>
              <div className="rounded-lg bg-slate-950/60 p-3 overflow-x-auto">
                <pre className="text-xs text-slate-300 font-mono whitespace-pre-wrap">
                  {outputSchemaStr}
                </pre>
              </div>
            </div>
          )}

          {/* Example */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
                Example
              </h4>
              <button
                type="button"
                onClick={handleExecute}
                disabled={executing}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-sky-600/80 text-white hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {executing ? (
                  <>
                    <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Running...
                  </>
                ) : (
                  <>
                    <Play size={12} />
                    Execute
                  </>
                )}
              </button>
            </div>
            <CopyableCodeSnippet code={exampleCurl} language="bash" />
          </div>

          {/* Execution Result */}
          {executeResult && (
            <div>
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wide mb-2">
                Result {executeResult.success ? '✓' : '✗'}
              </h4>
              <div
                className={`rounded-lg p-3 overflow-x-auto ${
                  executeResult.success ? 'bg-emerald-950/40 border border-emerald-700/40' : 'bg-red-950/40 border border-red-700/40'
                }`}
              >
                <pre className="text-xs text-slate-300 font-mono whitespace-pre-wrap">
                  {typeof executeResult.data === 'string'
                    ? executeResult.data
                    : JSON.stringify(executeResult.data, null, 2)}
                </pre>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Component to render output schema patterns for a category
interface OutputPatternExample {
  readonly name: string;
  readonly schema: Record<string, unknown>;
}

interface OutputPattern {
  readonly description?: string;
  readonly examples?: readonly OutputPatternExample[];
}

function OutputSchemaPatterns({ patterns }: { patterns: OutputPattern }) {
  if (!patterns?.examples || patterns.examples.length === 0) {
    return null;
  }

  return (
    <div className="mt-6 pt-4 border-t border-slate-700/40">
      <h4 className="text-sm font-semibold text-sky-200 mb-3">Common Output Schema Patterns</h4>
      {patterns.description && (
        <p className="text-xs text-slate-400 mb-4">{patterns.description.trim()}</p>
      )}
      <div className="space-y-4">
        {patterns.examples.map((example: any, idx: number) => (
          <div key={idx} className="rounded-lg border border-slate-700/40 bg-slate-900/40 overflow-hidden">
            <div className="px-3 py-2 bg-slate-800/40 border-b border-slate-700/40">
              <span className="text-xs font-medium text-sky-100">{example.name}</span>
            </div>
            <div className="p-3">
              <pre className="text-xs text-slate-300 font-mono whitespace-pre-wrap overflow-x-auto">
                {JSON.stringify(example.schema, null, 2)}
              </pre>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ToolDocumentationDialog({
  isOpen,
  onClose,
  sectionId,
}: ToolDocumentationDialogProps) {
  const [activeTab, setActiveTab] = useState<DocTabId>('overview');
  const [tools, setTools] = useState<ToolListItem[]>([]);
  const [loading, setLoading] = useState(false);

  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined' && typeof (window as any) === 'object') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  const toolApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);

  // Fetch tools when dialog opens
  useEffect(() => {
    if (!isOpen) return;

    const fetchTools = async () => {
      setLoading(true);
      try {
        const data: any = await api.call({ method: 'GET', path: '/user/tools' });
        const builtinTools: ToolListItem[] = data.tools || [];
        setTools(builtinTools);
      } catch (err) {
        console.error('Failed to fetch tools:', err);
      } finally {
        setLoading(false);
      }
    };

    void fetchTools();
  }, [isOpen]);

  // Categorize tools
  const categorizedTools = useMemo(() => {
    const browser: ToolListItem[] = [];
    const browserDebugger: ToolListItem[] = [];
    const codeDebugger: ToolListItem[] = [];
    const terminal: ToolListItem[] = [];
    const app: ToolListItem[] = [];
    const desktop: ToolListItem[] = [];
    const file: ToolListItem[] = [];
    const system: ToolListItem[] = [];
    const other: ToolListItem[] = [];

    for (const tool of tools) {
      const category = getToolCategory(tool);
      switch (category) {
        case 'browser':
          browser.push(tool);
          break;
        case 'browser-debugger':
          browserDebugger.push(tool);
          break;
        case 'code-debugger':
          codeDebugger.push(tool);
          break;
        case 'terminal':
          terminal.push(tool);
          break;
        case 'app':
          app.push(tool);
          break;
        case 'desktop':
          desktop.push(tool);
          break;
        case 'file':
          file.push(tool);
          break;
        case 'system':
          system.push(tool);
          break;
        case 'other':
          other.push(tool);
          break;
        // Skip MCP tools - they're not shown in docs
      }
    }

    return { browser, browserDebugger, codeDebugger, terminal, app, desktop, file, system, other };
  }, [tools]);

  // Update tab counts (filter out dev-only tabs in production)
  const isDevMode = import.meta.env.DEV;
  const tabsWithCounts = useMemo(() => {
    return DOC_TABS.filter(tab => !tab.devOnly || isDevMode).map(tab => {
      let count = 0;
      if (tab.id === 'browser') count = categorizedTools.browser.length;
      else if (tab.id === 'browser-debugger') count = categorizedTools.browserDebugger.length;
      else if (tab.id === 'code-debugger') count = categorizedTools.codeDebugger.length;
      else if (tab.id === 'terminal') count = categorizedTools.terminal.length;
      else if (tab.id === 'app') count = categorizedTools.app.length;
      else if (tab.id === 'desktop') count = categorizedTools.desktop.length;
      else if (tab.id === 'file') count = categorizedTools.file.length;
      else if (tab.id === 'system') count = categorizedTools.system.length;
      else if (tab.id === 'other') count = categorizedTools.other.length;
      return { ...tab, count };
    });
  }, [categorizedTools, isDevMode]);

  useEffect(() => {
    if (!isOpen) {
      setActiveTab('overview');
      return;
    }
    // Map legacy sectionIds to appropriate tab
    if (sectionId) {
      const tabMap: Record<string, DocTabId> = {
        'shell-tools': 'terminal',
        browser: 'browser',
        'browser-debugger': 'browser-debugger',
        'code-debugger': 'code-debugger',
        terminal: 'terminal',
        app: 'app',
        desktop: 'desktop',
        file: 'file',
        system: 'system',
        other: 'other',
      };
      if (tabMap[sectionId]) {
        setActiveTab(tabMap[sectionId]);
      } else if (sectionId === 'overview') {
        setActiveTab('overview');
      }
    }
  }, [isOpen, sectionId]);

  const handleTabChange = useCallback((tabId: DocTabId) => {
    setActiveTab(tabId);
  }, []);

  const listToolsCurl = useMemo(() => `curl -X GET ${toolApiBaseUrl}/user/tools`, [toolApiBaseUrl]);

  const invokeToolCurl = useMemo(
    () =>
      [
        `curl -X POST ${toolApiBaseUrl}/agents/root-agent/tools/execute \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "tool-invocation",',
        '    "params": {',
        '      "name": "TOOL_NAME",',
        '      "arguments": {',
        '        "x_aglit_ai_tool_reason": "Brief explanation of why this tool is being called",',
        '        ...other arguments',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "my-session",',
        '      "agentId": "root-agent"',
        '    }',
        "  }'",
      ].join('\n'),
    [toolApiBaseUrl]
  );

  const renderToolList = (toolList: ToolListItem[], emptyMessage: string) => {
    if (loading) {
      return (
        <div className="flex items-center justify-center py-8">
          <div className="flex items-center gap-3 text-slate-500">
            <div className="w-5 h-5 border-2 border-slate-700 border-t-sky-400 rounded-full animate-spin" />
            <span className="text-sm">Loading tools...</span>
          </div>
        </div>
      );
    }

    if (toolList.length === 0) {
      return (
        <div className="text-center py-8 text-slate-500">
          <p>{emptyMessage}</p>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {toolList.map(tool => (
          <ToolCard key={tool.id} tool={tool} baseUrl={toolApiBaseUrl} />
        ))}
      </div>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="4xl"
      headerContent={
        <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
          <div className="flex items-center gap-3">
            <Sparkles className="h-5 w-5 text-cyan-300" />
            <div>
              <h2 className="text-xl font-semibold text-white">Built-In Tools</h2>
              <p className="text-xs text-slate-400">
                Browse built-in tools and learn how to invoke them programmatically.
              </p>
            </div>
          </div>
          <div>
            <div className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
              {tabsWithCounts.map(tab => {
                const isActive = activeTab === tab.id;
                const tabId = `tool-doc-tab-${tab.id}`;
                const panelId = `tool-doc-panel-${tab.id}`;
                return (
                  <button
                    key={tab.id}
                    id={tabId}
                    role="tab"
                    aria-controls={panelId}
                    aria-selected={isActive}
                    type="button"
                    onClick={() => handleTabChange(tab.id)}
                    className={`flex-shrink-0 rounded-t-lg border-b-2 px-3 py-2 text-sm font-semibold transition flex items-center gap-1.5 ${
                      isActive
                        ? 'border-sky-400 text-sky-100'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                    {tab.count > 0 && (
                      <span
                        className={`text-xs px-1.5 py-0.5 rounded-full ${
                          isActive ? 'bg-sky-500/30 text-sky-200' : 'bg-slate-700/50 text-slate-400'
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      }
    >
      <div className="space-y-6 text-sm leading-relaxed text-blue-50/90 max-h-[65vh] overflow-y-auto">
        {activeTab === 'overview' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">What is a tool?</h3>
              <p>
                Tools are reusable actions that agents can invoke to interact with browsers,
                terminals, desktop apps, and system services. Built-in tools are first-party
                capabilities bundled with the desktop app.
              </p>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Tool categories</h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">Browser.</span> Automate web browsers
                  with navigation, clicking, typing, screenshots, and JavaScript execution.
                </li>
                <li>
                  <span className="font-semibold text-white">Terminal.</span> Open terminal
                  sessions, execute commands, and capture output.
                </li>
                <li>
                  <span className="font-semibold text-white">App.</span> Control macOS applications
                  via accessibility APIs, menus, and UI automation.
                </li>
                <li>
                  <span className="font-semibold text-white">Desktop.</span> Low-level desktop
                  control including cursor movement, clicking, and screen recording.
                </li>
                <li>
                  <span className="font-semibold text-white">MCP.</span> Tools provided by connected
                  MCP servers that extend the agent's capabilities.
                </li>
              </ul>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Custom tools</h3>
              <p>
                You can create custom script-based tools that compose multiple built-in tools. For
                example, a custom tool could navigate to a website, extract data, then save it to a
                file—all by invoking the appropriate built-in tools via the execute API.
              </p>
              <p className="mt-2 text-xs text-slate-400">
                Custom tools live in{' '}
                <code className="font-mono text-sky-200">~/.aglit-ai/tools/&lt;tool-id&gt;/</code>{' '}
                and are version-controlled with git.
              </p>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">List all tools</h3>
              <p className="mb-2">Fetch all available tools via the REST API:</p>
              <CopyableCodeSnippet code={listToolsCurl} language="bash" />
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Invoking tools</h3>
              <p className="mb-2">
                All tools (built-in, custom, and MCP) are invoked through the same JSON-RPC
                endpoint:
              </p>
              <CopyableCodeSnippet code={invokeToolCurl} language="bash" />
              <p className="mt-2 text-xs text-slate-400">
                Replace <code className="text-sky-200">TOOL_NAME</code> with the tool ID and provide
                the appropriate arguments for that tool.
              </p>
            </section>
          </>
        )}

        {activeTab === 'browser' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Browser APIs</h3>
              <p className="mb-4 text-slate-400">
                Automate web browsers with Playwright-powered tools for navigation, interaction, and
                capture. Click on a tool to see its schema and example.
              </p>
              {renderToolList(categorizedTools.browser, 'No browser tools available')}
              <OutputSchemaPatterns patterns={BROWSER_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'browser-debugger' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Browser Debugger APIs</h3>
              <p className="mb-4 text-slate-400">
                JavaScript debugging tools using Chrome DevTools Protocol. Set breakpoints, step
                through code, inspect variables, and evaluate expressions in browser sessions.
              </p>
              {renderToolList(categorizedTools.browserDebugger, 'No browser debugger tools available')}
            </section>
          </>
        )}

        {activeTab === 'code-debugger' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Code Debugger APIs</h3>
              <p className="mb-4 text-slate-400">
                Node.js debugging tools using V8 Inspector Protocol. Attach to running processes, set
                breakpoints, step through code, inspect call stacks, and evaluate expressions.
              </p>
              {renderToolList(categorizedTools.codeDebugger, 'No code debugger tools available')}
              <OutputSchemaPatterns patterns={CODE_DEBUGGER_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'terminal' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Terminal APIs</h3>
              <p className="mb-4 text-slate-400">
                Open terminal sessions, execute commands, and capture output with container
                isolation support. Click on a tool to see its schema and example.
              </p>
              {renderToolList(categorizedTools.terminal, 'No terminal tools available')}
              <OutputSchemaPatterns patterns={TERMINAL_TOOL_OUTPUT_PATTERNS} />
              <OutputSchemaPatterns patterns={SHELL_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'app' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">App APIs</h3>
              <p className="mb-4 text-slate-400">
                Control macOS applications via accessibility APIs, menu automation, and UI
                interaction. Click on a tool to see its schema and example.
              </p>
              {renderToolList(categorizedTools.app, 'No app tools available')}
              <OutputSchemaPatterns patterns={APP_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'desktop' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Desktop APIs</h3>
              <p className="mb-4 text-slate-400">
                Low-level desktop control including cursor movement, clicking, dragging, and screen
                recording. Click on a tool to see its schema and example.
              </p>
              {renderToolList(categorizedTools.desktop, 'No desktop tools available')}
              <OutputSchemaPatterns patterns={DESKTOP_APP_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'file' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">File APIs</h3>
              <p className="mb-4 text-slate-400">
                File operations including reading, writing, updating, and analyzing files. Click on
                a tool to see its schema and example.
              </p>
              {renderToolList(categorizedTools.file, 'No file tools available')}
              <OutputSchemaPatterns patterns={FILE_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'system' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">System APIs</h3>
              <p className="mb-4 text-slate-400">
                System-level tools for chat management, memory storage, file operations, agent
                building, and other internal services. Click on a tool to see its schema and
                example.
              </p>
              {renderToolList(categorizedTools.system, 'No system tools available')}
              <OutputSchemaPatterns patterns={SYSTEM_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'other' && isDevMode && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Other APIs (Dev Only)</h3>
              <p className="mb-4 text-slate-400">
                Uncategorized tools that don't fall under any of the standard categories. This tab
                is only visible in development mode to help identify tools that need proper
                categorization.
              </p>
              {renderToolList(
                categorizedTools.other,
                'No uncategorized tools - all tools are properly categorized!'
              )}
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
