import { Dialog } from '@/components/Dialog';
import { DocsExamples } from '@/components/docs/DocsExamples';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  APP_TOOL_OUTPUT_PATTERNS,
  BROWSER_TOOL_OUTPUT_PATTERNS,
  DESKTOP_APP_TOOL_OUTPUT_PATTERNS,
  FILE_TOOL_OUTPUT_PATTERNS,
  SHELL_TOOL_OUTPUT_PATTERNS,
  SYSTEM_TOOL_OUTPUT_PATTERNS,
  TERMINAL_TOOL_OUTPUT_PATTERNS,
} from '@aglit-ai/types/generated/tool-builder-input';
import { getToolSchema } from '@aglit-ai/types/generated/tool-schemas';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';

import { ToolListItem } from '../types';

export type ToolDocumentationSection = 'shell-tools' | 'mcp-tools';

type DocTabId =
  | 'overview'
  | 'browser'
  | 'terminal'
  | 'app'
  | 'desktop'
  | 'file'
  | 'system'
  | 'other';

const DOC_TABS: Array<{ id: DocTabId; devOnly?: boolean }> = [
  { id: 'overview' },
  { id: 'browser' },
  { id: 'terminal' },
  { id: 'app' },
  { id: 'desktop' },
  { id: 'file' },
  { id: 'system' },
  { id: 'other', devOnly: true },
];

// Provider categories for categorizing tools
const BROWSER_PROVIDERS = new Set(['browser']);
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
  category: 'browser' | 'terminal' | 'app' | 'desktop' | 'file' | 'mcp' | 'system' | 'other';
}

const isDebuggerTool = (tool: ToolListItem) => {
  const toolId = (tool.id ?? '').toLowerCase();
  const toolName = (tool.name ?? tool.displayName ?? '').toLowerCase();
  return toolId.includes('debugger') || toolName.includes('debugger');
};

// Extract first-party provider key from tool ID (e.g., p1_browser -> browser)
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
  // All tools now follow this pattern (e.g., p1_agent, p1_browser, p1_desktop)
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

// Format JSON schema for display
function formatSchema(schema: any, noSchemaDefinedText: string): string {
  if (!schema) return noSchemaDefinedText;
  return JSON.stringify(schema, null, 2);
}

// Tool card component with expandable details
function ToolCard({ tool, baseUrl }: { tool: ToolListItem; baseUrl: string }) {
  const { t } = useTypedTranslation();
  const [expanded, setExpanded] = useState(false);

  // Get schema from generated map if tool doesn't have one
  const generatedSchema = useMemo(() => getToolSchema(tool.id), [tool.id]);
  const effectiveInputSchema = tool.inputSchema || generatedSchema?.inputSchema;
  const effectiveOutputSchema = tool.outputSchema || generatedSchema?.outputSchema;

  // Get display name - prefer generated schema displayName, then tool.name, fallback to id
  const displayName = generatedSchema?.displayName || tool.name || tool.id;
  const noSchemaDefinedText = t('toolManagement.docs.toolCard.noSchemaDefined');

  const inputSchemaStr = useMemo(
    () => formatSchema(effectiveInputSchema, noSchemaDefinedText),
    [effectiveInputSchema, noSchemaDefinedText]
  );
  const outputSchemaStr = useMemo(
    () => formatSchema(effectiveOutputSchema, noSchemaDefinedText),
    [effectiveOutputSchema, noSchemaDefinedText]
  );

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
                {t('toolManagement.docs.toolCard.description')}
              </h4>
              <p className="text-sm text-slate-400">{tool.description || tool.shortDescription}</p>
            </div>
          )}

          {/* Input Schema */}
          {effectiveInputSchema && Object.keys(effectiveInputSchema).length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wide mb-2">
                {t('toolManagement.docs.toolCard.inputSchema')}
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
                {t('toolManagement.docs.toolCard.outputSchema')}
              </h4>
              <div className="rounded-lg bg-slate-950/60 p-3 overflow-x-auto">
                <pre className="text-xs text-slate-300 font-mono whitespace-pre-wrap">
                  {outputSchemaStr}
                </pre>
              </div>
            </div>
          )}

          <DocsExamples
            baseUrl={baseUrl}
            operationIds={['executeTool']}
            exampleIds={['executeTool:toolInvocationTemplate']}
            exampleGroup="tools"
            contextOverrides={{ toolName: tool.id }}
          />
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
  const { t } = useTypedTranslation();
  if (!patterns?.examples || patterns.examples.length === 0) {
    return null;
  }

  return (
    <div className="mt-6 pt-4 border-t border-slate-700/40">
      <h4 className="text-sm font-semibold text-sky-200 mb-3">
        {t('toolManagement.docs.commonOutputSchemaPatterns')}
      </h4>
      {patterns.description && (
        <p className="text-xs text-slate-400 mb-4">{patterns.description.trim()}</p>
      )}
      <div className="space-y-4">
        {patterns.examples.map((example: any, idx: number) => (
          <div
            key={idx}
            className="rounded-lg border border-slate-700/40 bg-slate-900/40 overflow-hidden"
          >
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
  const { t } = useTypedTranslation();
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
        const response = await executeTool({
          toolName: 'p1_tool',
          args: { action: 'list' },
          x_aglit_ai_tool_reason: 'UI: Load tool catalog for docs',
        });
        const rawTools = response.data?.tools ?? [];
        const builtinTools: ToolListItem[] = (rawTools as any[]).map(tool => ({
          ...tool,
          type: tool.type === 'code' ? ('code' as const) : undefined,
        }));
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
    const terminal: ToolListItem[] = [];
    const app: ToolListItem[] = [];
    const desktop: ToolListItem[] = [];
    const file: ToolListItem[] = [];
    const system: ToolListItem[] = [];
    const other: ToolListItem[] = [];

    for (const tool of tools.filter(entry => !isDebuggerTool(entry))) {
      const category = getToolCategory(tool);
      switch (category) {
        case 'browser':
          browser.push(tool);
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

    return { browser, terminal, app, desktop, file, system, other };
  }, [tools]);

  const getTabLabel = useCallback(
    (tabId: DocTabId): string => {
      switch (tabId) {
        case 'overview':
          return t('toolManagement.docs.tabs.overview');
        case 'browser':
          return t('toolManagement.docs.tabs.browser');
        case 'terminal':
          return t('toolManagement.docs.tabs.terminal');
        case 'app':
          return t('toolManagement.docs.tabs.app');
        case 'desktop':
          return t('toolManagement.docs.tabs.desktop');
        case 'file':
          return t('toolManagement.docs.tabs.file');
        case 'system':
          return t('toolManagement.docs.tabs.system');
        case 'other':
          return t('toolManagement.docs.tabs.other');
        default:
          return tabId;
      }
    },
    [t]
  );

  // Update tab counts (filter out dev-only tabs in production)
  const isDevMode = import.meta.env.DEV;
  const tabsWithCounts = useMemo(() => {
    return DOC_TABS.filter(tab => !tab.devOnly || isDevMode)
      .map(tab => {
        let count = 0;
        if (tab.id === 'browser') count = categorizedTools.browser.length;
        else if (tab.id === 'terminal') count = categorizedTools.terminal.length;
        else if (tab.id === 'app') count = categorizedTools.app.length;
        else if (tab.id === 'desktop') count = categorizedTools.desktop.length;
        else if (tab.id === 'file') count = categorizedTools.file.length;
        else if (tab.id === 'system') count = categorizedTools.system.length;
        else if (tab.id === 'other') count = categorizedTools.other.length;
        return { ...tab, count, label: getTabLabel(tab.id) };
      })
      .filter(tab => tab.id !== 'other' || tab.count > 0);
  }, [categorizedTools, getTabLabel, isDevMode]);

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

  const toolOperationIds = useMemo(
    () => ({
      list: ['listTools'],
      invoke: ['executeTool'],
    }),
    []
  );

  const renderToolList = (toolList: ToolListItem[], emptyMessage: string) => {
    if (loading) {
      return (
        <div className="flex items-center justify-center py-8">
          <div className="flex items-center gap-3 text-slate-500">
            <div className="w-5 h-5 border-2 border-slate-700 border-t-sky-400 rounded-full animate-spin" />
            <span className="text-sm">{t('toolManagement.docs.loadingTools')}</span>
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
              <h2 className="text-xl font-semibold text-white">
                {t('toolManagement.docs.header.title')}
              </h2>
              <p className="text-xs text-slate-400">
                {t('toolManagement.docs.header.description')}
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
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.overview.whatIsToolTitle')}
              </h3>
              <p>{t('toolManagement.docs.overview.whatIsToolDescription')}</p>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.overview.toolCategoriesTitle')}
              </h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.docs.overview.categories.browserLabel')}
                  </span>{' '}
                  {t('toolManagement.docs.overview.categories.browserDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.docs.overview.categories.terminalLabel')}
                  </span>{' '}
                  {t('toolManagement.docs.overview.categories.terminalDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.docs.overview.categories.appLabel')}
                  </span>{' '}
                  {t('toolManagement.docs.overview.categories.appDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.docs.overview.categories.desktopLabel')}
                  </span>{' '}
                  {t('toolManagement.docs.overview.categories.desktopDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.docs.overview.categories.mcpLabel')}
                  </span>{' '}
                  {t('toolManagement.docs.overview.categories.mcpDescription')}
                </li>
              </ul>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.overview.customToolsTitle')}
              </h3>
              <p>{t('toolManagement.docs.overview.customToolsDescription')}</p>
              <p className="mt-2 text-xs text-slate-400">
                {t('toolManagement.docs.overview.customToolsPathPrefix')}{' '}
                <code className="font-mono text-sky-200">~/.aglit-ai/tools/&lt;tool-id&gt;/</code>{' '}
                {t('toolManagement.docs.overview.customToolsPathSuffix')}
              </p>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.overview.listAllToolsTitle')}
              </h3>
              <p className="mb-2">{t('toolManagement.docs.overview.listAllToolsDescription')}</p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.list}
                exampleGroup="tools"
              />
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.overview.invokingToolsTitle')}
              </h3>
              <p className="mb-2">{t('toolManagement.docs.overview.invokingToolsDescription')}</p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.invoke}
                exampleIds={['executeTool:shellTool']}
                exampleGroup="tools"
              />
              <p className="mt-2 text-xs text-slate-400">
                {t('toolManagement.docs.overview.invokingToolsHintPrefix')}{' '}
                <code className="text-sky-200">TOOL_NAME</code>{' '}
                {t('toolManagement.docs.overview.invokingToolsHintSuffix')}
              </p>
            </section>
          </>
        )}

        {activeTab === 'browser' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.browser.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.browser.description')}
              </p>
              {renderToolList(categorizedTools.browser, t('toolManagement.docs.empty.browser'))}
              <OutputSchemaPatterns patterns={BROWSER_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'terminal' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.terminal.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.terminal.description')}
              </p>
              {renderToolList(categorizedTools.terminal, t('toolManagement.docs.empty.terminal'))}
              <OutputSchemaPatterns patterns={TERMINAL_TOOL_OUTPUT_PATTERNS} />
              <OutputSchemaPatterns patterns={SHELL_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'app' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.app.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.app.description')}
              </p>
              {renderToolList(categorizedTools.app, t('toolManagement.docs.empty.app'))}
              <OutputSchemaPatterns patterns={APP_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'desktop' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.desktop.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.desktop.description')}
              </p>
              {renderToolList(categorizedTools.desktop, t('toolManagement.docs.empty.desktop'))}
              <OutputSchemaPatterns patterns={DESKTOP_APP_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'file' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.file.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.file.description')}
              </p>
              {renderToolList(categorizedTools.file, t('toolManagement.docs.empty.file'))}
              <OutputSchemaPatterns patterns={FILE_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'system' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.system.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.system.description')}
              </p>
              {renderToolList(categorizedTools.system, t('toolManagement.docs.empty.system'))}
              <OutputSchemaPatterns patterns={SYSTEM_TOOL_OUTPUT_PATTERNS} />
            </section>
          </>
        )}

        {activeTab === 'other' && isDevMode && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.docs.sections.other.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.docs.sections.other.description')}
              </p>
              {renderToolList(categorizedTools.other, t('toolManagement.docs.empty.other'))}
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
