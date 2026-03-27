import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import type { ToolId } from '@aglit-ai/types';
import { SessionConversation, Provider as SessionProvider } from '@aglit-ai/types';
import { Code, Eye, Earth as Globe, Play, Sparkles, Terminal, X } from 'lucide-react';

import { resolveUrl } from '../../api/desktop-api';
import { MarkdownRenderer, hasMarkdownMimeType } from '../../components/MarkdownRenderer';
import { ChatDialog } from '../../components/chat/dialog/ChatDialog';
import { ROOT_AGENT_ID } from '../../components/chat/dialog/types';
import { TabContent } from '../../components/layouts/TabContent';
import { type ToolExecutionResult, p1_profileTools } from '../../generated/tool-client';
import type { ApiAgent } from '../../types/api';
import { MCPTool } from '../../types/toolTypes';

// Helper functions for tool type checking
function isCustomTool(target: MCPTool): boolean {
  const providerId = (target.providerId || '').toLowerCase();

  // First-party providers (these are not custom)
  const firstPartyProviders = [
    'terminal',
    'container',
    'browser',
    '1p-tools',
    'terminalbrowser',
    'container-builder',
  ];

  // If it's not a first-party provider, it's a custom/MCP tool
  if (!firstPartyProviders.includes(providerId)) {
    return true;
  }

  return false;
}

function isToolBrowserRelated(target: MCPTool): boolean {
  const providerId = (target.providerId || '').toLowerCase();
  const categories = (target.categories || []).map((category: string) => category.toLowerCase());

  // Check provider ID
  if (providerId.includes('browser')) {
    return true;
  }

  // Check categories
  if (categories.some((category: string) => category.includes('browser'))) {
    return true;
  }

  // Custom/MCP tools support browser profiles
  if (isCustomTool(target)) {
    return true;
  }

  return false;
}

function isToolContainerRelated(target: MCPTool): boolean {
  const providerId = (target.providerId || '').toLowerCase();
  const categories = (target.categories || []).map((category: string) => category.toLowerCase());

  // Match tools from the container or terminal providers
  if (providerId.includes('terminal') || providerId.includes('container')) {
    return true;
  }

  // Check categories for container/terminal semantics
  if (
    categories.some(
      (category: string) => category.includes('terminal') || category.includes('container')
    )
  ) {
    return true;
  }

  // Custom/MCP tools support container profiles
  if (isCustomTool(target)) {
    return true;
  }

  return false;
}

const ManualTab = ({
  tool,
  parameters,
  setParameters: _setParameters,
  result,
  isExecuting,
  error,
  browserProfiles,
  containerProfiles,
  selectedBrowserProfile,
  setSelectedBrowserProfile,
  selectedContainerProfile,
  setSelectedContainerProfile,
  loadingProfiles,
  renderAsMarkdown,
  setRenderAsMarkdown,
  sessionId,
  setSessionId,
  hideBrowserAndContainerProfiles: _hideBrowserAndContainerProfiles,
  getNestedValue,
  updateParameter,
  flattenSchema: _flattenSchema,
  sessionParamKeys: _sessionParamKeys,
  visibleParams,
  shouldShowSecuritySection,
  displayScreenshotSrc,
  screenshotDataUrl,
  screenshotLoadError,
  screenshotMedia,
  t,
}: any) => {
  return (
    <TabContent className="flex-1 overflow-hidden min-h-0">
      <div className="grid grid-cols-3 h-full">
        {/* Left side: Profile Selection and Parameters (1/3 width) */}
        <div className="col-span-1 border-r border-gray-200 dark:border-gray-700 overflow-y-scroll">
          <div className="h-full">
            <div className="p-6 space-y-6">
              {/* Parameters */}
              <div>
                <h3 className="font-semibold mb-3">{t('toolManagement.parameters')}</h3>
                <div className="space-y-3">
                  {visibleParams.length > 0 ? (
                    visibleParams.map((param: any) => {
                      const currentValue = getNestedValue(parameters, param.key);
                      return (
                        <div key={param.key} className="space-y-1">
                          {param.schema.type === 'boolean' ? (
                            <label className="flex items-center text-sm font-medium text-gray-700 dark:text-gray-300">
                              <input
                                type="checkbox"
                                checked={currentValue ?? false}
                                onChange={e => updateParameter(param.key, e.target.checked)}
                                className="h-4 w-4 text-blue-600 border-gray-300 dark:border-gray-600 rounded focus:ring-blue-500 focus:ring-2 mr-2"
                              />
                              {param.key}
                              {param.required && <span className="text-red-500 ml-1">*</span>}
                            </label>
                          ) : (
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                              {param.key}
                              {param.required && <span className="text-red-500 ml-1">*</span>}
                            </label>
                          )}
                          <div className="relative">
                            {param.schema.type !== 'boolean' &&
                              (Array.isArray(param.schema.enum) ? (
                                <select
                                  value={currentValue ?? param.schema.enum[0] ?? ''}
                                  onChange={e => updateParameter(param.key, e.target.value)}
                                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                                >
                                  {param.schema.enum.map((enumValue: string | number) => (
                                    <option key={String(enumValue)} value={enumValue}>
                                      {String(enumValue)}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  type={param.schema.type === 'number' ? 'number' : 'text'}
                                  value={currentValue ?? ''}
                                  onChange={e =>
                                    updateParameter(
                                      param.key,
                                      param.schema.type === 'number'
                                        ? Number(e.target.value)
                                        : e.target.value
                                    )
                                  }
                                  placeholder={
                                    param.schema.description ||
                                    t('toolManagement.test.enterParameter', {
                                      parameter: param.key,
                                    })
                                  }
                                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                                />
                              ))}
                          </div>
                          {param.schema.description && (
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                              {param.schema.description}
                            </p>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      {t('toolManagement.test.noParametersRequired')}
                    </p>
                  )}
                </div>
              </div>

              {/* Security */}
              {shouldShowSecuritySection && (
                <div>
                  <h3 className="font-semibold mb-3">{t('toolManagement.security')}</h3>
                  <div className="space-y-4">
                    {/* Browser profiles only for browser-capable tools */}
                    {tool && isToolBrowserRelated(tool) && (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          <Globe size={16} className="inline mr-1" />
                          {t('toolManagement.test.browserProfile')}
                        </label>
                        <select
                          value={selectedBrowserProfile}
                          onChange={e => setSelectedBrowserProfile(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                          disabled={loadingProfiles || browserProfiles.length === 0}
                        >
                          {browserProfiles.map((profile: any) => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name}{' '}
                              {profile.isActive ? t('toolManagement.test.activeLabel') : ''}
                            </option>
                          ))}
                        </select>
                        {selectedBrowserProfile && (
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {
                              browserProfiles.find((p: any) => p.id === selectedBrowserProfile)
                                ?.description
                            }
                          </p>
                        )}
                      </div>
                    )}

                    {tool && isToolContainerRelated(tool) && (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          <Terminal size={16} className="inline mr-1" />
                          {t('toolManagement.test.containerProfile')}
                        </label>
                        <select
                          value={selectedContainerProfile}
                          onChange={e => setSelectedContainerProfile(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                          disabled={loadingProfiles}
                        >
                          <option value="">{t('toolManagement.test.noContainerProfile')}</option>
                          {containerProfiles.map((profile: any) => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name}{' '}
                              {profile.isActive ? t('toolManagement.test.activeLabel') : ''}
                            </option>
                          ))}
                        </select>
                        {selectedContainerProfile && (
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {
                              containerProfiles.find((p: any) => p.id === selectedContainerProfile)
                                ?.description
                            }
                          </p>
                        )}
                      </div>
                    )}

                    {loadingProfiles && (
                      <div className="text-sm text-gray-600 dark:text-gray-400 flex items-center">
                        <div className="animate-spin h-4 w-4 border-2 border-gray-300 dark:border-gray-600 border-t-gray-600 dark:border-t-gray-300 rounded-full mr-2"></div>
                        {t('toolManagement.test.loadingProfiles')}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Session */}
              <div>
                <h3 className="font-semibold mb-3">{t('toolManagement.session')}</h3>
                <div className="space-y-2">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      {t('toolManagement.test.sessionId')}
                    </label>
                    <input
                      type="text"
                      value={sessionId}
                      onChange={e => setSessionId(e.target.value)}
                      placeholder={t('toolManagement.test.sessionIdPlaceholder')}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                    />
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      {t('toolManagement.test.sessionIdHint')}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right side: Results (2/3 width) */}
        <div className="col-span-2 flex flex-col min-h-0">
          <div className="overflow-y-auto flex-1 min-h-0">
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">{t('toolManagement.results')}</h3>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setRenderAsMarkdown(false)}
                    className={`inline-flex items-center gap-1 px-3 py-1 text-xs rounded-md transition-colors ${
                      !renderAsMarkdown
                        ? 'bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-gray-100'
                        : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Code size={12} />
                    {t('toolManagement.test.raw')}
                  </button>
                  <button
                    onClick={() => setRenderAsMarkdown(true)}
                    className={`inline-flex items-center gap-1 px-3 py-1 text-xs rounded-md transition-colors ${
                      renderAsMarkdown
                        ? 'bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-gray-100'
                        : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Eye size={12} />
                    {t('toolManagement.test.markdown')}
                  </button>
                </div>
              </div>

              {isExecuting && (
                <div className="border border-blue-200 dark:border-blue-800 rounded-lg p-8 bg-blue-50 dark:bg-blue-900/50 text-center">
                  <div className="flex items-center justify-center mb-4">
                    <svg className="animate-spin h-8 w-8 text-blue-600" viewBox="0 0 24 24">
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      ></circle>
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                      ></path>
                    </svg>
                  </div>
                  <p className="text-blue-700 dark:text-blue-300 font-medium mb-2">
                    {t('toolManagement.test.executing')}
                  </p>
                  <p className="text-sm text-blue-600 dark:text-blue-400">
                    {t('toolManagement.test.executingHint')}
                  </p>
                </div>
              )}

              {error && !isExecuting && (
                <div className="border border-red-200 dark:border-red-800 rounded-lg p-4 bg-red-50 dark:bg-red-900/50">
                  <div className="flex items-center gap-2 text-red-800 dark:text-red-300 font-medium mb-2">
                    <Code size={16} />
                    {t('toolManagement.test.error')}
                  </div>
                  <pre className="text-sm text-red-700 dark:text-red-300 whitespace-pre-wrap">
                    {error}
                  </pre>
                </div>
              )}

              {result && !isExecuting && (
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-gray-50 dark:bg-gray-800">
                  {displayScreenshotSrc ? (
                    <div className="space-y-3 mb-4">
                      <div className="flex items-center justify-between text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        <span>
                          {screenshotMedia?.label || t('toolManagement.test.capturedScreenshot')}
                        </span>
                        <span className="text-[10px] text-gray-400 dark:text-gray-500">
                          {screenshotMedia?.mimeType}
                        </span>
                      </div>
                      {screenshotDataUrl ? (
                        <div className="overflow-hidden rounded-lg border border-gray-200 dark:border-gray-700 bg-black/10">
                          <img
                            src={screenshotDataUrl}
                            alt={screenshotMedia?.label || t('toolManagement.test.screenshotAlt')}
                            className="w-full max-h-[320px] object-contain bg-black"
                          />
                        </div>
                      ) : screenshotLoadError ? (
                        <div className="rounded-md border border-red-300 dark:border-red-700 bg-red-50/70 dark:bg-red-900/30 px-3 py-2 text-xs text-red-600 dark:text-red-300">
                          {screenshotLoadError}
                        </div>
                      ) : (
                        <div className="flex h-40 items-center justify-center rounded-lg border border-gray-200 dark:border-gray-700 bg-black/10 text-xs text-gray-500 dark:text-gray-400">
                          {t('toolManagement.test.loadingScreenshot')}
                        </div>
                      )}
                    </div>
                  ) : null}
                  {(() => {
                    const processedResult = result;
                    const resultText =
                      typeof processedResult === 'string'
                        ? processedResult
                        : JSON.stringify(processedResult, null, 2);

                    const isMarkdownResult = hasMarkdownMimeType(processedResult);

                    // Extract text from nested result structure: result.content[0].text
                    let markdownContent = resultText;
                    if (processedResult?.result?.content?.[0]?.text) {
                      markdownContent = processedResult.result.content[0].text;
                    } else if (processedResult?.content?.[0]?.text) {
                      markdownContent = processedResult.content[0].text;
                    } else if (processedResult?.content?.[0]) {
                      markdownContent =
                        typeof processedResult.content[0] === 'string'
                          ? processedResult.content[0]
                          : JSON.stringify(processedResult.content[0], null, 2);
                    }

                    if (renderAsMarkdown || isMarkdownResult) {
                      return (
                        <div className="space-y-3">
                          <MarkdownRenderer
                            content={markdownContent}
                            enableBreaks
                            className="text-sm text-gray-700 dark:text-gray-300 overflow-auto max-h-96 prose prose-sm max-w-none dark:prose-invert"
                            components={{
                              p: ({ children }: any) => <p className="mb-2">{children}</p>,
                            }}
                          />

                          {!renderAsMarkdown && isMarkdownResult && (
                            <details className="text-xs text-gray-500 dark:text-gray-400">
                              <summary className="cursor-pointer select-none">
                                {t('toolManagement.test.viewRawContent')}
                              </summary>
                              <pre className="mt-2 text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap overflow-auto max-h-64 border border-gray-200 dark:border-gray-700 rounded-md p-3 bg-white dark:bg-gray-900">
                                {resultText}
                              </pre>
                            </details>
                          )}
                        </div>
                      );
                    }

                    return (
                      <pre className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap overflow-auto max-h-96">
                        {resultText}
                      </pre>
                    );
                  })()}
                </div>
              )}

              {!result && !error && !isExecuting && (
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-8 bg-gray-50 dark:bg-gray-800 text-center">
                  <Code size={24} className="mx-auto text-gray-400 dark:text-gray-500 mb-2" />
                  <p className="text-gray-600 dark:text-gray-400">
                    {t('toolManagement.test.executeToSeeResults')}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </TabContent>
  );
};

const AssistedTab = ({
  tool,
  onClose,
  t,
}: {
  tool: MCPTool;
  onClose: () => void;
  t: TypedTFunction;
}) => {
  const [_provider, _setProvider] = useState<SessionProvider>('claude');
  const [_model, _setModel] = useState<string | null>(null);
  const initialSession: SessionConversation | null = null;

  const toolIdentifier = tool?.id || tool?.name || 'tool';
  const toolDisplayName =
    tool?.displayName || tool?.humanReadableName || tool?.name || toolIdentifier;

  const generatedExamplePhrases = useMemo(() => {
    const target = toolIdentifier || 'this tool';
    return [
      `Test the ${target} tool with a few inputs.`,
      `Can you explain what the fields do for ${target}?`,
      `What does ${target} do?`,
    ];
  }, [toolIdentifier]);

  const providedExamplePhrases = useMemo(() => {
    if (!Array.isArray(tool?.examplePhrases)) {
      return [];
    }
    return tool.examplePhrases
      .map(entry => {
        if (typeof entry === 'string') {
          return entry;
        }
        if (entry && typeof entry === 'object' && typeof entry.phrase === 'string') {
          return entry.phrase;
        }
        return '';
      })
      .filter(Boolean);
  }, [tool?.examplePhrases]);

  const combinedExamplePhrases = useMemo(() => {
    const deduped = new Set<string>();
    const phrases: string[] = [];
    [...generatedExamplePhrases, ...providedExamplePhrases].forEach(raw => {
      const trimmed = raw.trim();
      if (!trimmed) {
        return;
      }
      const key = trimmed.toLowerCase();
      if (deduped.has(key)) {
        return;
      }
      deduped.add(key);
      phrases.push(trimmed);
    });
    return phrases;
  }, [generatedExamplePhrases, providedExamplePhrases]);

  const agentConfigOverride = useMemo<ApiAgent>(() => {
    const phraseObjects = combinedExamplePhrases.map(phrase => ({ phrase }));
    const toolIds: ToolId[] = [toolIdentifier as ToolId];
    return {
      id: ROOT_AGENT_ID,
      name: toolDisplayName,
      shortDescription: `Assisted testing for ${toolDisplayName}`,
      description: tool?.description,
      examplePhrases: phraseObjects,
      toolIds,
    };
  }, [combinedExamplePhrases, tool?.description, toolDisplayName, toolIdentifier]);

  const toolContext = useMemo(() => {
    if (!tool) {
      return '';
    }
    return `This session is for testing the "${toolDisplayName}" tool. The user wants to use this tool, so guide them through any prerequisite steps before invoking it.

Tool Details:
${JSON.stringify(tool, null, 2)}`;
  }, [tool, toolDisplayName]);

  return (
    <div className="flex h-full min-h-0 w-full flex-1">
      <ChatDialog
        key={toolIdentifier}
        isOpen={true}
        onClose={onClose}
        agentId={ROOT_AGENT_ID}
        initialSession={initialSession}
        sessionContext={toolContext}
        layout="public"
        useOverlayChrome={false}
        useCardChrome={false}
        allowAgentNavigation={false}
        containerClassName="flex flex-1 min-h-0 max-h-full bg-transparent"
        hideHeader
        agentConfigOverride={agentConfigOverride}
        messagePlaceholder={combinedExamplePhrases[0] ?? t('toolManagement.test.testPlaceholder')}
      />
    </div>
  );
};

interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
}

interface ContainerProfile {
  id: string;
  name: string;
  description: string;
  isActive?: boolean;
}

// Profile list response types moved to tools API (p1_system_list_browser_profiles, p1_system_list_terminal_profiles)

interface ToolTestModalProps {
  tool: MCPTool | null;
  isOpen: boolean;
  onClose: () => void;
  onExecuteTool: (
    tool: MCPTool,
    parameters: Record<string, any>,
    browserProfileId?: string,
    containerProfileId?: string,
    sessionId?: string
  ) => Promise<any>;
  chatId?: string; // Optional chat context for variable substitution
  hideBrowserAndContainerProfiles?: boolean; // Hide browser/container profiles for agent-based testing
}

const DEFAULT_BROWSER_PROFILE_ID = 'browser-profile-no-sandbox';

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const collectMetadataRecords = (...values: unknown[]): Record<string, unknown>[] => {
  const records: Record<string, unknown>[] = [];
  values.forEach(value => {
    const record = asRecord(value);
    if (!record) {
      return;
    }
    records.push(record);
    const nestedData = asRecord(record.data);
    if (nestedData) {
      records.push(nestedData);
    }
    const nestedMetadata = asRecord(record.metadata);
    if (nestedMetadata) {
      records.push(nestedMetadata);
    }
  });
  return records;
};

const inferMimeTypeFromFormat = (format?: string | null, src?: string): string => {
  if (typeof format === 'string' && format.length > 0) {
    const normalized = format.toLowerCase();
    if (normalized.includes('jpg') || normalized.includes('jpeg')) {
      return 'image/jpeg';
    }
    if (normalized.includes('webp')) {
      return 'image/webp';
    }
    if (normalized.includes('png')) {
      return 'image/png';
    }
  }

  if (typeof src === 'string') {
    const normalizedSrc = src.split('?')[0]?.toLowerCase() ?? '';
    if (normalizedSrc.endsWith('.jpg') || normalizedSrc.endsWith('.jpeg')) {
      return 'image/jpeg';
    }
    if (normalizedSrc.endsWith('.webp')) {
      return 'image/webp';
    }
    if (normalizedSrc.endsWith('.png')) {
      return 'image/png';
    }
  }

  return 'image/png';
};

const deriveSessionAssetCandidate = (value: string): string | undefined => {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  let pathCandidate = value;
  try {
    if (value.startsWith('file://')) {
      const fileUrl = new URL(value);
      pathCandidate = fileUrl.pathname;
    }
  } catch {
    // ignore URL parsing errors
  }

  const match = pathCandidate.match(/\/\.aglit-ai\/(.+)$/);
  if (!match) {
    return undefined;
  }

  const relative = match[1];
  if (!relative) {
    return undefined;
  }

  const segments = relative.split('/').filter(Boolean);
  if (segments.length < 4 || segments[0] !== 'agents' || segments[2] !== 'sessions') {
    return undefined;
  }

  const agentId = encodeURIComponent(segments[1]);
  const sessionId = encodeURIComponent(segments[3]);
  const remaining = segments.slice(4);
  const encodedRemaining = remaining.map(part => encodeURIComponent(part)).join('/');

  return encodedRemaining
    ? `/session-assets/${agentId}/${sessionId}/${encodedRemaining}`
    : `/session-assets/${agentId}/${sessionId}`;
};

interface ScreenshotMedia {
  src: string;
  mimeType: string;
  label?: string | null;
}

const extractScreenshotMedia = (payload: unknown): ScreenshotMedia | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const rootRecord = asRecord(payload);
  const resultRecord = rootRecord?.result ? asRecord(rootRecord.result) : null;
  const metaRecord = rootRecord?._meta ? asRecord(rootRecord._meta) : null;
  const resultMetaRecord = resultRecord?._meta ? asRecord(resultRecord._meta) : null;
  const resultMetadataRecord = resultRecord?.metadata ? asRecord(resultRecord.metadata) : null;

  const records = collectMetadataRecords(
    rootRecord,
    metaRecord,
    rootRecord?.metadata,
    rootRecord?.data,
    resultRecord,
    resultMetaRecord,
    resultMetadataRecord,
    resultRecord?.data
  );

  if (records.length === 0) {
    return null;
  }

  const candidateKeys = [
    'sessionAssetUri',
    'fileUri',
    'outputPath',
    'hostScreenshotPath',
    'screenshotPath',
    'latestScreenshot',
    'uri',
  ];

  const candidates: string[] = [];
  records.forEach(record => {
    candidateKeys.forEach(key => {
      const value = record[key as keyof typeof record];
      if (typeof value === 'string' && value.trim().length > 0) {
        candidates.push(value.trim());
      }
    });
  });

  if (candidates.length === 0) {
    return null;
  }

  const expandedCandidates = [...candidates];
  candidates.forEach(candidate => {
    const derived = deriveSessionAssetCandidate(candidate);
    if (derived) {
      expandedCandidates.unshift(derived);
    }
  });

  const resolvedSrc = resolveSessionAssetSrc(expandedCandidates);
  if (!resolvedSrc) {
    return null;
  }

  const formatCandidate = records
    .map(record => record.format)
    .find(value => typeof value === 'string') as string | undefined;

  const labelCandidate =
    (records.find(record => typeof record.appName === 'string')?.appName as string | undefined) ??
    (records.find(record => typeof record.windowTitle === 'string')?.windowTitle as
      | string
      | undefined) ??
    (records.find(record => typeof record.label === 'string')?.label as string | undefined);

  return {
    src: resolvedSrc,
    mimeType: inferMimeTypeFromFormat(formatCandidate, resolvedSrc),
    label: labelCandidate ?? null,
  };
};

let cachedBrowserProfiles: BrowserProfile[] | null = null;
let browserProfilesPromise: Promise<BrowserProfile[]> | null = null;
let cachedContainerProfiles: ContainerProfile[] | null = null;
let containerProfilesPromise: Promise<ContainerProfile[]> | null = null;

async function requestBrowserProfiles(): Promise<BrowserProfile[]> {
  if (cachedBrowserProfiles) {
    return cachedBrowserProfiles;
  }

  if (!browserProfilesPromise) {
    browserProfilesPromise = p1_profileTools
      .profile(
        { profile: 'browser', action: 'list' as const },
        'UI: List browser profiles for tool test modal'
      )
      .then((result: ToolExecutionResult) => {
        const data = result.data as
          | {
              profiles?: Array<{
                id: string;
                name: string;
                description?: string;
                isActive?: boolean;
              }>;
            }
          | undefined;
        const profiles: BrowserProfile[] =
          result.success && data?.profiles
            ? data.profiles.map(p => ({
                id: p.id,
                name: p.name,
                description: p.description ?? '',
                isActive: p.isActive ?? false,
              }))
            : [];
        cachedBrowserProfiles = profiles;
        return profiles;
      })
      .finally(() => {
        browserProfilesPromise = null;
      });
  }

  return browserProfilesPromise;
}

async function requestContainerProfiles(): Promise<ContainerProfile[]> {
  if (cachedContainerProfiles) {
    return cachedContainerProfiles;
  }

  if (!containerProfilesPromise) {
    containerProfilesPromise = p1_profileTools
      .profile(
        { profile: 'terminal', action: 'list' as const },
        'UI: List terminal profiles for tool test modal'
      )
      .then((result: ToolExecutionResult) => {
        const data = result.data as
          | {
              profiles?: Array<{
                id: string;
                name: string;
                description?: string;
                isActive?: boolean;
              }>;
            }
          | undefined;
        const profiles: ContainerProfile[] =
          result.success && data?.profiles
            ? data.profiles.map(p => ({
                id: p.id,
                name: p.name,
                description: p.description ?? '',
                isActive: p.isActive ?? false,
              }))
            : [];
        cachedContainerProfiles = profiles;
        return profiles;
      })
      .finally(() => {
        containerProfilesPromise = null;
      });
  }

  return containerProfilesPromise;
}

export function ToolTestModal({
  tool,
  isOpen,
  onClose,
  onExecuteTool,
  hideBrowserAndContainerProfiles = false,
}: ToolTestModalProps) {
  const { t } = useTypedTranslation();
  const [parameters, setParameters] = useState<Record<string, any>>({});
  const [result, setResult] = useState<any>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [containerProfiles, setContainerProfiles] = useState<ContainerProfile[]>([]);
  const [selectedBrowserProfile, setSelectedBrowserProfile] = useState<string>('');
  const [selectedContainerProfile, setSelectedContainerProfile] = useState<string>('');
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [renderAsMarkdown, setRenderAsMarkdown] = useState(true);
  const [sessionId, setSessionId] = useState<string>('');
  const isMountedRef = useRef(false);
  const [activeTab, setActiveTab] = useState<'assisted' | 'manual'>('assisted');

  const isBrowserTool = tool ? isToolBrowserRelated(tool) : false;
  const isContainerTool = tool ? isToolContainerRelated(tool) : false;

  const toolSecurity =
    tool && typeof (tool as any).security === 'object'
      ? ((tool as any).security as { browserProfileId?: string; terminalProfileId?: string })
      : undefined;

  const preferredBrowserProfileId =
    typeof toolSecurity?.browserProfileId === 'string' ? toolSecurity.browserProfileId : '';
  const preferredTerminalProfileId =
    typeof toolSecurity?.terminalProfileId === 'string' ? toolSecurity.terminalProfileId : '';

  const screenshotMedia = useMemo(() => {
    if (!result) {
      return null;
    }
    return extractScreenshotMedia(result);
  }, [result]);

  const displayScreenshotSrc = useMemo(() => {
    if (!screenshotMedia) {
      return null;
    }
    if (/^https?:\/\//i.test(screenshotMedia.src)) {
      const rewritten = resolveSessionAssetSrc([screenshotMedia.src]);
      return rewritten ?? screenshotMedia.src;
    }
    return screenshotMedia.src;
  }, [screenshotMedia]);

  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null);
  const [screenshotLoadError, setScreenshotLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!displayScreenshotSrc) {
      setScreenshotDataUrl(null);
      setScreenshotLoadError(null);
      return;
    }

    const loadScreenshot = async () => {
      try {
        setScreenshotLoadError(null);
        const absoluteUrl = resolveUrl(displayScreenshotSrc);
        const response = await fetch(absoluteUrl, { credentials: 'include' });
        if (!response.ok) {
          throw new Error(`Failed to load screenshot (${response.status})`);
        }
        const blob = await response.blob();
        const reader = new FileReader();
        reader.onloadend = () => {
          if (!cancelled) {
            setScreenshotDataUrl(typeof reader.result === 'string' ? reader.result : null);
          }
        };
        reader.readAsDataURL(blob);
      } catch (error) {
        console.warn('[ToolTestModal] Failed to load screenshot asset:', error);
        if (!cancelled) {
          setScreenshotDataUrl(null);
          setScreenshotLoadError(
            error instanceof Error ? error.message : t('toolManagement.test.screenshotLoadFailed')
          );
        }
      }
    };

    void loadScreenshot();

    return () => {
      cancelled = true;
    };
  }, [displayScreenshotSrc]);

  const selectDefaultBrowserProfileId = useCallback((profiles: BrowserProfile[]): string => {
    if (!profiles || profiles.length === 0) {
      return '';
    }
    const preferred = profiles.find(profile => profile.id === DEFAULT_BROWSER_PROFILE_ID);
    const active = profiles.find(profile => profile.isActive);
    return preferred?.id ?? active?.id ?? profiles[0].id;
  }, []);

  // Load browser and container profiles
  useEffect(() => {
    if (isOpen) {
      void loadProfiles(isBrowserTool, isContainerTool);
    }
  }, [isOpen, isBrowserTool, isContainerTool]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (isBrowserTool && !cachedBrowserProfiles && !browserProfilesPromise) {
      void requestBrowserProfiles().catch(error => {
        console.error('Failed to prefetch browser profiles:', error);
      });
    }
  }, [isBrowserTool]);

  useEffect(() => {
    if (isContainerTool && !cachedContainerProfiles && !containerProfilesPromise) {
      void requestContainerProfiles().catch(error => {
        console.error('Failed to prefetch container profiles:', error);
      });
    }
  }, [isContainerTool]);

  const loadProfiles = async (loadBrowserProfiles: boolean, loadContainerProfiles: boolean) => {
    if (!loadBrowserProfiles && !loadContainerProfiles) {
      setBrowserProfiles([]);
      setSelectedBrowserProfile('');
      setContainerProfiles([]);
      setSelectedContainerProfile('');
      setLoadingProfiles(false);
      return;
    }

    const needsNetworkFetch =
      (loadBrowserProfiles && !cachedBrowserProfiles) ||
      (loadContainerProfiles && !cachedContainerProfiles);
    setLoadingProfiles(needsNetworkFetch);

    if (loadBrowserProfiles && cachedBrowserProfiles) {
      setBrowserProfiles(cachedBrowserProfiles ?? []);
      const defaultBrowserProfile = selectDefaultBrowserProfileId(cachedBrowserProfiles);
      const nextBrowserProfile = cachedBrowserProfiles.some(
        profile => profile.id === preferredBrowserProfileId
      )
        ? preferredBrowserProfileId
        : defaultBrowserProfile;
      setSelectedBrowserProfile(nextBrowserProfile);
    } else if (!loadBrowserProfiles) {
      setBrowserProfiles([]);
      setSelectedBrowserProfile('');
    }

    if (loadContainerProfiles && cachedContainerProfiles) {
      setContainerProfiles(cachedContainerProfiles ?? []);
      const activeContainer = cachedContainerProfiles.find(profile => profile.isActive);
      const fallbackContainer =
        activeContainer ||
        (cachedContainerProfiles.length === 1 ? cachedContainerProfiles[0] : undefined);
      const defaultTerminalProfile = fallbackContainer?.id ?? '';
      const nextTerminalProfile = cachedContainerProfiles.some(
        profile => profile.id === preferredTerminalProfileId
      )
        ? preferredTerminalProfileId
        : defaultTerminalProfile;
      setSelectedContainerProfile(nextTerminalProfile);
    } else if (!loadContainerProfiles) {
      setContainerProfiles([]);
      setSelectedContainerProfile('');
    }

    try {
      if (loadBrowserProfiles && !cachedBrowserProfiles) {
        const profiles = await requestBrowserProfiles();
        if (!isMountedRef.current) {
          return;
        }
        cachedBrowserProfiles = profiles;
        setBrowserProfiles(profiles);
        const defaultBrowserProfile = selectDefaultBrowserProfileId(profiles);
        const nextBrowserProfile = profiles.some(
          profile => profile.id === preferredBrowserProfileId
        )
          ? preferredBrowserProfileId
          : defaultBrowserProfile;
        setSelectedBrowserProfile(nextBrowserProfile);
      }

      if (loadContainerProfiles && !cachedContainerProfiles) {
        const profiles = await requestContainerProfiles();
        if (!isMountedRef.current) {
          return;
        }
        cachedContainerProfiles = profiles;
        setContainerProfiles(profiles);
        const activeContainer = profiles.find(profile => profile.isActive);
        const fallbackContainer =
          activeContainer || (profiles.length === 1 ? profiles[0] : undefined);
        const defaultTerminalProfile = fallbackContainer?.id ?? '';
        const nextTerminalProfile = profiles.some(
          profile => profile.id === preferredTerminalProfileId
        )
          ? preferredTerminalProfileId
          : defaultTerminalProfile;
        setSelectedContainerProfile(nextTerminalProfile);
      }
    } catch (err) {
      console.error('Failed to load profiles:', err);
    } finally {
      if (needsNetworkFetch && isMountedRef.current) {
        setLoadingProfiles(false);
      }
    }
  };

  // Generate example parameters based on tool schema
  const getExampleParameters = (tool: MCPTool): Record<string, any> => {
    if (!tool.inputSchema?.properties) return {};

    const examples: Record<string, any> = {};

    switch (tool.id) {
      case 'google_calendar_list':
        return {
          calendarId: 'primary',
          timeMin: new Date().toISOString(),
          timeMax: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          maxResults: 10,
        };
      case 'google_drive_list':
        return {
          search: 'presentation',
          maxResults: 10,
        };
      case 'google_gmail_list':
        return {
          query: 'from:me',
          maxResults: 10,
        };
      case 'google_gmail_send':
        return {
          to: 'example@example.com',
          subject: 'Test email',
          body: 'This is a test email from the tool test interface.',
        };
      case 'google_find_contact':
        return {
          query: 'John',
          pageSize: 5,
        };
      default:
        // Generate defaults based on schema
        Object.entries(tool.inputSchema.properties).forEach(([key, schema]: [string, any]) => {
          if (schema.default !== undefined) {
            examples[key] = schema.default;
          } else if (Array.isArray(schema.enum) && schema.enum.length > 0) {
            // Default enum fields to the first value
            examples[key] = schema.enum[0];
          } else if (schema.type === 'string') {
            if (schema.description?.includes('email')) {
              examples[key] = 'example@example.com';
            } else if (key.toLowerCase().includes('url')) {
              examples[key] = 'https://example.com';
            } else {
              examples[key] = '';
            }
          } else if (schema.type === 'number') {
            examples[key] = 0;
          } else if (schema.type === 'boolean') {
            examples[key] = false;
          }
        });
    }

    return examples;
  };

  useEffect(() => {
    if (tool && isOpen) {
      const exampleParams = getExampleParameters(tool);
      const { sanitizedParams, extractedSessionId } = extractSessionIdFromParameters(exampleParams);
      const defaultSessionId =
        extractedSessionId || (isBrowserTool || isContainerTool ? 'default' : '');

      setParameters(sanitizedParams);
      setSessionId(defaultSessionId);
      setResult(null);
      setError(null);
    }
  }, [tool, isOpen, isBrowserTool, isContainerTool]);

  useEffect(() => {
    if (!tool) {
      return;
    }

    if (isBrowserTool && preferredBrowserProfileId) {
      const availableBrowserProfile = browserProfiles.some(
        profile => profile.id === preferredBrowserProfileId
      );
      if (availableBrowserProfile) {
        setSelectedBrowserProfile(preferredBrowserProfileId);
      }
    }

    if (isContainerTool && preferredTerminalProfileId) {
      const availableTerminalProfile = containerProfiles.some(
        profile => profile.id === preferredTerminalProfileId
      );
      if (availableTerminalProfile) {
        setSelectedContainerProfile(preferredTerminalProfileId);
      }
    }
  }, [
    tool,
    isBrowserTool,
    isContainerTool,
    preferredBrowserProfileId,
    preferredTerminalProfileId,
    browserProfiles,
    containerProfiles,
  ]);

  const handleExecute = async () => {
    if (!tool) return;

    setIsExecuting(true);
    setError(null);

    try {
      const preparedParameters = prepareParametersWithSession(
        parameters,
        sessionParamKeys,
        sessionId
      );
      const result = await onExecuteTool(
        tool,
        preparedParameters,
        isBrowserTool ? selectedBrowserProfile || undefined : undefined,
        isContainerTool ? selectedContainerProfile || undefined : undefined,
        sessionId || undefined
      );
      setResult(result);
    } catch (err: any) {
      setError(err.message || t('toolManagement.test.executeFailed'));
    } finally {
      setIsExecuting(false);
    }
  };

  const updateParameter = (key: string, value: any) => {
    // Handle nested paths (e.g., "params.user_id")
    if (key.includes('.')) {
      setParameters(prev => {
        const newParams = { ...prev };
        const keys = key.split('.');
        let current: any = newParams;

        // Navigate to the nested object, creating objects as needed
        for (let i = 0; i < keys.length - 1; i++) {
          if (!current[keys[i]] || typeof current[keys[i]] !== 'object') {
            current[keys[i]] = {};
          }
          current = current[keys[i]];
        }

        // Set the final value
        current[keys[keys.length - 1]] = value;
        return newParams;
      });
    } else {
      setParameters(prev => ({ ...prev, [key]: value }));
    }
  };

  // Flatten nested schema properties into dot notation
  const flattenSchema = (
    schema: any,
    prefix = ''
  ): Array<{ key: string; schema: any; required: boolean }> => {
    if (!schema?.properties) return [];

    const flattened: Array<{ key: string; schema: any; required: boolean }> = [];

    Object.entries(schema.properties).forEach(([key, propSchema]: [string, any]) => {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      const isRequired = schema.required?.includes(key) || false;

      if (propSchema.type === 'object' && propSchema.properties) {
        // Recursively flatten nested objects
        flattened.push(...flattenSchema(propSchema, fullKey));
      } else {
        flattened.push({ key: fullKey, schema: propSchema, required: isRequired });
      }
    });

    return flattened;
  };

  // Early return if modal is not open or tool is null
  if (!isOpen || !tool) return null;

  // Get flattened parameters for display
  const flattenedParams = tool.inputSchema ? flattenSchema(tool.inputSchema) : [];
  const sessionParamKeys = flattenedParams
    .filter(param => param.key.toLowerCase().endsWith('sessionid'))
    .map(param => param.key);
  const visibleParams = flattenedParams.filter(param => !sessionParamKeys.includes(param.key));

  // Helper to get nested value from parameters
  const getNestedValue = (obj: any, path: string): any => {
    const keys = path.split('.');
    let current = obj;
    for (const key of keys) {
      if (current === undefined || current === null) return '';
      current = current[key];
    }
    return current ?? '';
  };

  const shouldShowSecuritySection =
    !hideBrowserAndContainerProfiles && (isBrowserTool || isContainerTool);

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
      onClick={onClose}
    >
      <div
        className="relative max-w-5xl w-full h-[90vh] bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
          <div className="flex-1 pr-8">
            <div className="flex items-center gap-3 mb-2">
              <Sparkles className="h-6 w-6 text-cyan-300" />
              <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
                {tool.displayName || tool.name}
              </h2>
            </div>
            <p className="text-sm text-blue-100/70 line-clamp-2">{tool.description}</p>
          </div>
          <div className="flex space-x-1 border border-slate-700 rounded-lg p-1">
            <button
              onClick={() => setActiveTab('assisted')}
              className={`px-4 py-2 text-sm font-semibold rounded-md ${
                activeTab === 'assisted'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              {t('toolManagement.test.assisted')}
            </button>
            <button
              onClick={() => setActiveTab('manual')}
              className={`px-4 py-2 text-sm font-semibold rounded-md ${
                activeTab === 'manual'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              {t('toolManagement.test.manual')}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
          >
            <X className="h-6 w-6 text-blue-300" />
          </button>
        </div>

        {activeTab === 'manual' ? (
          <ManualTab
            tool={tool}
            parameters={parameters}
            setParameters={setParameters}
            result={result}
            isExecuting={isExecuting}
            error={error}
            browserProfiles={browserProfiles}
            containerProfiles={containerProfiles}
            selectedBrowserProfile={selectedBrowserProfile}
            setSelectedBrowserProfile={setSelectedBrowserProfile}
            selectedContainerProfile={selectedContainerProfile}
            setSelectedContainerProfile={setSelectedContainerProfile}
            loadingProfiles={loadingProfiles}
            renderAsMarkdown={renderAsMarkdown}
            setRenderAsMarkdown={setRenderAsMarkdown}
            sessionId={sessionId}
            setSessionId={setSessionId}
            hideBrowserAndContainerProfiles={hideBrowserAndContainerProfiles}
            getNestedValue={getNestedValue}
            updateParameter={updateParameter}
            flattenSchema={flattenSchema}
            sessionParamKeys={sessionParamKeys}
            visibleParams={visibleParams}
            shouldShowSecuritySection={shouldShowSecuritySection}
            displayScreenshotSrc={displayScreenshotSrc}
            screenshotDataUrl={screenshotDataUrl}
            screenshotLoadError={screenshotLoadError}
            screenshotMedia={screenshotMedia}
            t={t}
          />
        ) : (
          <AssistedTab tool={tool} onClose={onClose} t={t} />
        )}

        {/* Footer with Test button */}
        {activeTab === 'manual' && (
          <div className="border-t border-blue-400/20 px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleExecute}
                disabled={isExecuting}
                className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isExecuting ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    {t('toolManagement.test.executingButton')}
                  </>
                ) : (
                  <>
                    <Play
                      size={16}
                      className="group-hover:rotate-[360deg] transition-all duration-500"
                    />
                    {t('toolManagement.test.executeButton')}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

function extractSessionIdFromParameters(params: Record<string, any> | undefined) {
  if (!params) {
    return { sanitizedParams: {}, extractedSessionId: undefined as string | undefined };
  }

  const clonedParams = JSON.parse(JSON.stringify(params));
  let extractedSessionId: string | undefined;

  if (typeof clonedParams.sessionId === 'string') {
    extractedSessionId = clonedParams.sessionId;
    delete clonedParams.sessionId;
  }

  if (clonedParams.context && typeof clonedParams.context === 'object') {
    const context = { ...clonedParams.context };
    if (typeof context.sessionId === 'string' && !extractedSessionId) {
      extractedSessionId = context.sessionId;
    }
    delete context.sessionId;
    if (Object.keys(context).length === 0) {
      delete clonedParams.context;
    } else {
      clonedParams.context = context;
    }
  }

  return { sanitizedParams: clonedParams, extractedSessionId };
}

function prepareParametersWithSession(
  params: Record<string, any>,
  sessionParamKeys: string[],
  sessionId?: string
) {
  const preparedParams: Record<string, any> = JSON.parse(JSON.stringify(params || {}));

  const trimmedSessionId = sessionId?.trim();

  if (trimmedSessionId) {
    preparedParams.sessionId = trimmedSessionId;

    if (typeof preparedParams.context === 'object' && preparedParams.context !== null) {
      preparedParams.context = { ...preparedParams.context, sessionId: trimmedSessionId };
    }

    sessionParamKeys.forEach(path => {
      const keys = path.split('.');
      let current = preparedParams;

      for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        if (typeof current[key] !== 'object' || current[key] === null) {
          current[key] = {};
        }
        current = current[key];
      }

      current[keys[keys.length - 1]] = trimmedSessionId;
    });
  } else {
    delete preparedParams.sessionId;

    if (preparedParams.context && typeof preparedParams.context === 'object') {
      const { sessionId: _removed, ...rest } = preparedParams.context;
      if (Object.keys(rest).length === 0) {
        delete preparedParams.context;
      } else {
        preparedParams.context = rest;
      }
    }

    sessionParamKeys.forEach(path => {
      const keys = path.split('.');
      const parents: Array<{ parent: any; key: string }> = [];
      let current: any = preparedParams;

      for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        if (current?.[key] === undefined) {
          current = undefined;
          break;
        }
        parents.push({ parent: current, key });
        current = current[key];
      }

      if (current && typeof current === 'object') {
        delete current[keys[keys.length - 1]];

        for (let i = parents.length - 1; i >= 0; i--) {
          const { parent, key } = parents[i];
          if (
            parent[key] &&
            typeof parent[key] === 'object' &&
            Object.keys(parent[key]).length === 0
          ) {
            delete parent[key];
          } else {
            break;
          }
        }
      }
    });
  }

  return preparedParams;
}
