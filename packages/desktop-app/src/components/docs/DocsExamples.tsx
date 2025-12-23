import { CopyableCodeSnippet } from '@/components/CopyableCodeSnippet';
import { typedApi } from '@/api/typed-api';
import { executeTool } from '@/hooks/useToolsAPI';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  DOCS_EXAMPLES,
  DOCS_LANGUAGE_OPTIONS,
  type DocsExampleEntry,
  type DocsExampleGroup,
  type DocsExampleLanguage,
  type DocsExampleRequest,
  buildDocsSnippets,
  resolveDocsInstallCommand,
} from '@aglit-ai/types';
import { Play } from 'lucide-react';
import type { components } from '@aglit-ai/types/generated/api-types';

interface DocsExamplesProps {
  baseUrl: string;
  examples?: DocsExampleEntry[];
  operationIds?: string[];
  exampleIds?: string[];
  exampleGroup?: DocsExampleGroup;
  toolIds?: string[];
  toolTitles?: Record<string, string>;
  toolDescriptions?: Record<string, string>;
  toolArgsOverrides?: Record<string, Record<string, unknown>>;
  defaultLanguage?: DocsExampleLanguage;
  contextOverrides?: Partial<DocsExampleContext>;
  className?: string;
}

type DocsExampleContext = {
  agentId: string;
  createdAgentId?: string;
  sessionId?: string;
  profileId?: string;
  browserProfileId?: string;
  terminalProfileId?: string;
  desktopProfileId?: string;
  toolId?: string;
  toolName?: string;
  challengeId?: string;
};

const DEFAULT_CONTEXT: DocsExampleContext = {
  agentId: 'root-agent',
};

const generateToolArgs = (
  schema: any,
  context: DocsExampleContext,
  toolId?: string,
  overrides?: Record<string, unknown>
) => {
  const args: Record<string, unknown> = {};

  args.x_aglit_ai_tool_reason = 'Docs example execution';
  const normalizedToolId = toolId?.toLowerCase() ?? '';
  const preferredAgentId =
    normalizedToolId.includes('create_chat') || normalizedToolId.includes('send_follow_up_chat')
      ? context.agentId
      : context.createdAgentId || context.agentId;

  if (schema?.properties) {
    const props = schema.properties as Record<string, any>;
    const required = new Set((schema.required as string[]) || []);

    for (const [key, propSchema] of Object.entries(props)) {
      if (key.startsWith('_') || key === 'x_aglit_ai_tool_reason') {
        continue;
      }

      if (propSchema?.example !== undefined) {
        args[key] = propSchema.example;
      } else if (propSchema?.default !== undefined) {
        args[key] = propSchema.default;
      } else if (required.has(key)) {
        switch (propSchema?.type) {
          case 'string':
            if (key.toLowerCase().includes('url')) {
              args[key] = 'https://example.com';
            } else if (key.toLowerCase().includes('path')) {
              args[key] = '/path/to/file';
            } else if (key.toLowerCase().includes('selector')) {
              args[key] = 'button.submit';
            } else if (key.toLowerCase().includes('code') || key.toLowerCase().includes('script')) {
              args[key] = 'console.log("Hello, World!")';
            } else if (
              key.toLowerCase().includes('text') ||
              key.toLowerCase().includes('content')
            ) {
              args[key] = 'Example text content';
            } else {
              args[key] = `<${key}>`;
            }
            break;
          case 'number':
          case 'integer':
            args[key] = propSchema.minimum ?? 0;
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

  const keyMap: Array<{ match: RegExp; value?: string }> = [
    { match: /^agentId$/i, value: preferredAgentId },
    { match: /^agent_id$/i, value: preferredAgentId },
    { match: /^sessionId$/i, value: context.sessionId },
    { match: /^session_id$/i, value: context.sessionId },
    { match: /browserProfileId/i, value: context.browserProfileId },
    { match: /terminalProfileId/i, value: context.terminalProfileId },
    { match: /desktopProfileId/i, value: context.desktopProfileId },
    { match: /^challengeId$/i, value: context.challengeId },
    { match: /^challenge_id$/i, value: context.challengeId },
  ];

  keyMap.forEach(entry => {
    if (!entry.value) {
      return;
    }
    Object.keys(args).forEach(key => {
      if (entry.match.test(key)) {
        args[key] = entry.value;
      }
    });
  });

  if (toolId && /browser_profile/i.test(toolId) && context.browserProfileId) {
    Object.keys(args).forEach(key => {
      if (/^profileId$/i.test(key)) {
        args[key] = context.browserProfileId;
      }
    });
  }

  if (toolId && /terminal_profile/i.test(toolId) && context.terminalProfileId) {
    Object.keys(args).forEach(key => {
      if (/^profileId$/i.test(key)) {
        args[key] = context.terminalProfileId;
      }
    });
  }

  if (toolId && /desktop_app_profile/i.test(toolId) && context.desktopProfileId) {
    Object.keys(args).forEach(key => {
      if (/^profileId$/i.test(key)) {
        args[key] = context.desktopProfileId;
      }
    });
  }

  if (overrides) {
    Object.entries(overrides).forEach(([key, value]) => {
      args[key] = value;
    });
  }

  return args;
};

const buildToolRequest = (
  tool: components['schemas']['Tool'],
  context: DocsExampleContext,
  overrides?: Record<string, unknown>
): DocsExampleRequest => {
  const args = generateToolArgs(tool.inputSchema, context, tool.id, overrides);
  return {
    method: 'POST',
    path: '/agents/root-agent/tools/execute',
    body: {
      jsonrpc: '2.0',
      id: `docs-${tool.id}`,
      params: {
        name: tool.id,
        arguments: args,
      },
      context: {
        sessionId: 'docs-session',
        agentId: context.agentId,
      },
      _meta: {
        sessionId: 'docs-session',
      },
    },
  };
};

const resolveTemplateString = (value: string, context: DocsExampleContext) => {
  return value.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    const contextValue = (context as Record<string, unknown>)[key];
    if (contextValue === undefined || contextValue === null) {
      return match;
    }
    return String(contextValue);
  });
};

const resolveRequestValue = (value: unknown, context: DocsExampleContext): unknown => {
  if (typeof value === 'string') {
    return resolveTemplateString(value, context);
  }
  if (Array.isArray(value)) {
    return value.map(entry => resolveRequestValue(entry, context));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        resolveRequestValue(entry, context),
      ])
    );
  }
  return value;
};

const resolveExampleRequest = (request: DocsExampleRequest, context: DocsExampleContext) => {
  return {
    ...request,
    path: resolveTemplateString(request.path, context),
    headers: request.headers
      ? (resolveRequestValue(request.headers, context) as Record<string, string>)
      : undefined,
    body: request.body ? resolveRequestValue(request.body, context) : undefined,
  };
};

const extractContext = (
  response: unknown,
  toolId?: string,
  requestPath?: string
): Partial<DocsExampleContext> => {
  if (!response || typeof response !== 'object') {
    return {};
  }
  const responseObj = response as any;
  const result = responseObj.result ?? responseObj;
  const meta =
    result?._meta || result?.meta || result?.metadata || responseObj?._meta || responseObj?.meta;
  const updates: Partial<DocsExampleContext> = {};

  const sessionId = meta?.sessionId || result?.sessionId || result?.session_id;
  if (typeof sessionId === 'string' && sessionId.trim().length > 0) {
    updates.sessionId = sessionId;
  }

  const agentId = meta?.agentId || result?.agentId || result?.agent_id;
  if (typeof agentId === 'string' && agentId.trim().length > 0) {
    updates.agentId = agentId;
  }

  const desktopProfileId = meta?.desktopProfileId || result?.desktopProfileId;
  if (typeof desktopProfileId === 'string' && desktopProfileId.trim().length > 0) {
    updates.desktopProfileId = desktopProfileId;
    updates.profileId = desktopProfileId;
  }

  const sessionIdFromList =
    result?.sessions?.[0]?.id ||
    result?.sessions?.[0]?.sessionId ||
    result?.sessions?.[0]?.session_id ||
    result?.chats?.[0]?.sessionId ||
    result?.chats?.[0]?.session_id;
  if (typeof sessionIdFromList === 'string' && sessionIdFromList.trim().length > 0) {
    updates.sessionId = sessionIdFromList;
  }

  const challengeIdFromList =
    result?.challenges?.[0]?.id ||
    result?.challenges?.[0]?.challengeId ||
    result?.challenges?.[0]?.challenge_id;
  if (typeof challengeIdFromList === 'string' && challengeIdFromList.trim().length > 0) {
    updates.challengeId = challengeIdFromList;
  }

  if (toolId && /agent/i.test(toolId)) {
    const createdAgentId = result?.agentId || result?.agent_id;
    if (typeof createdAgentId === 'string' && createdAgentId.trim().length > 0) {
      updates.createdAgentId = createdAgentId;
    }
  }

  if (toolId && /browser_profile/i.test(toolId)) {
    const profileId = result?.profile?.id || result?.profileId;
    if (typeof profileId === 'string' && profileId.trim().length > 0) {
      updates.browserProfileId = profileId;
      updates.profileId = profileId;
    }
  }

  if (toolId && /terminal_profile/i.test(toolId)) {
    const profileId = result?.profile?.id || result?.profileId;
    if (typeof profileId === 'string' && profileId.trim().length > 0) {
      updates.terminalProfileId = profileId;
      updates.profileId = profileId;
    }
  }

  const toolIdCandidate =
    result?.toolId || result?.tool_id || result?.id || result?.tool?.id || responseObj?.tool?.id;
  if (typeof toolIdCandidate === 'string' && toolIdCandidate.trim().length > 0) {
    updates.toolId = toolIdCandidate;
  }

  if (typeof requestPath === 'string') {
    const normalizedPath = requestPath.toLowerCase();
    const profileIdFromResponse =
      result?.profile?.id ||
      result?.profileId ||
      responseObj?.profile?.id ||
      responseObj?.profileId;
    if (typeof profileIdFromResponse === 'string' && profileIdFromResponse.trim().length > 0) {
      updates.profileId = profileIdFromResponse;
      if (normalizedPath.includes('/browser-profiles')) {
        updates.browserProfileId = profileIdFromResponse;
      } else if (normalizedPath.includes('/terminal-profiles')) {
        updates.terminalProfileId = profileIdFromResponse;
      } else if (normalizedPath.includes('/desktop-app-profiles')) {
        updates.desktopProfileId = profileIdFromResponse;
      }
    }
  }

  return updates;
};

export function DocsExamples({
  baseUrl,
  examples = [],
  operationIds,
  exampleIds,
  exampleGroup = 'api',
  toolIds,
  toolTitles,
  toolDescriptions,
  toolArgsOverrides,
  defaultLanguage = 'curl',
  contextOverrides,
  className,
}: DocsExamplesProps) {
  const [context, setContext] = useState<DocsExampleContext>(DEFAULT_CONTEXT);
  const [activeLanguages, setActiveLanguages] = useState<Record<string, DocsExampleLanguage>>({});
  const [executionState, setExecutionState] = useState<
    Record<
      string,
      | { status: 'idle' | 'running' }
      | { status: 'success'; data: unknown }
      | { status: 'error'; data: unknown }
    >
  >({});
  const [toolExamples, setToolExamples] = useState<DocsExampleEntry[]>([]);
  const [loadingTools, setLoadingTools] = useState(false);

  useEffect(() => {
    if (!toolIds || toolIds.length === 0) {
      setToolExamples([]);
      return;
    }

    const fetchTools = async () => {
      setLoadingTools(true);
      try {
        const response = await typedApi.get('/user/tools');
        const availableTools = response.tools ?? [];
        const entries = toolIds
          .map(toolId => availableTools.find(tool => tool.id === toolId))
          .filter((tool): tool is components['schemas']['Tool'] => Boolean(tool))
          .map(tool => {
            const title = toolTitles?.[tool.id] || tool.name || tool.id;
            const description = toolDescriptions?.[tool.id] || tool.description;
            return {
              id: tool.id,
              title,
              description,
              request: buildToolRequest(tool, context, toolArgsOverrides?.[tool.id] ?? undefined),
            };
          });
        setToolExamples(entries);
      } catch (error) {
        console.error('Failed to load tools for docs examples:', error);
        setToolExamples([]);
      } finally {
        setLoadingTools(false);
      }
    };

    void fetchTools();
  }, [context, toolArgsOverrides, toolDescriptions, toolIds, toolTitles]);

  const operationExamples = useMemo(() => {
    if (!operationIds || operationIds.length === 0) {
      return [];
    }
    const groupExamples = DOCS_EXAMPLES?.[exampleGroup] ?? {};
    return operationIds.flatMap(operationId => groupExamples[operationId] ?? []);
  }, [exampleGroup, operationIds]);

  const mergedExamples = useMemo(() => {
    const combined = [...examples, ...operationExamples, ...toolExamples];
    if (!exampleIds || exampleIds.length === 0) {
      return combined;
    }
    const allowed = new Set(exampleIds);
    return combined.filter(example => allowed.has(example.id));
  }, [exampleIds, examples, operationExamples, toolExamples]);

  const mergedContext = useMemo(() => {
    return { ...context, ...(contextOverrides ?? {}) };
  }, [context, contextOverrides]);

  const resolvedExamples = useMemo(() => {
    return mergedExamples.map(example => ({
      ...example,
      request: resolveExampleRequest(example.request, mergedContext),
    }));
  }, [mergedContext, mergedExamples]);

  const snippetsByExample = useMemo(() => {
    return resolvedExamples.reduce<Record<string, Record<DocsExampleLanguage, string>>>(
      (acc, example) => {
        acc[example.id] = buildDocsSnippets(baseUrl, example.request);
        return acc;
      },
      {}
    );
  }, [baseUrl, resolvedExamples]);

  useEffect(() => {
    setActiveLanguages(prev => {
      const next: Record<string, DocsExampleLanguage> = { ...prev };
      resolvedExamples.forEach(example => {
        if (!next[example.id]) {
          next[example.id] = defaultLanguage;
        }
      });
      return next;
    });
  }, [defaultLanguage, resolvedExamples]);

  const handleExecute = useCallback(async (example: DocsExampleEntry) => {
    setExecutionState(prev => ({ ...prev, [example.id]: { status: 'running' } }));
    try {
      if (example.request.responseMode === 'stream') {
        const response = await typedApi.call<Response>({
          method: example.request.method,
          path: example.request.path,
          body: example.request.body,
          headers: example.request.headers,
          rawResponse: true,
        });
        const reader = response.body?.getReader();
        const chunk = reader ? await reader.read() : null;
        if (reader) {
          await reader.cancel();
        }
        const decoded = chunk?.value
          ? new TextDecoder().decode(chunk.value)
          : 'Stream opened successfully.';
        setExecutionState(prev => ({
          ...prev,
          [example.id]: { status: 'success', data: decoded },
        }));
        return;
      }
      const toolResult = await executeTool({
        toolName: 'p1_system_execute_api',
        args: {
          method: example.request.method,
          path: example.request.path,
          body: example.request.body,
          headers: example.request.headers,
        },
        reason: 'UI: Execute docs example',
      });
      const result = toolResult.success ? toolResult.data?.data : toolResult.error;
      setExecutionState(prev => ({ ...prev, [example.id]: { status: toolResult.success ? 'success' : 'error', data: result } }));
      setContext(prev => ({
        ...prev,
        ...extractContext(result, example.id, example.request.path),
      }));
    } catch (error: any) {
      setExecutionState(prev => ({
        ...prev,
        [example.id]: {
          status: 'error',
          data: error?.message || error?.toString() || 'Unknown error',
        },
      }));
    }
  }, []);

  const handleLanguageChange = useCallback((exampleId: string, language: DocsExampleLanguage) => {
    setActiveLanguages(prev => ({ ...prev, [exampleId]: language }));
  }, []);

  if (loadingTools && resolvedExamples.length === 0) {
    return (
      <div className={`text-sm text-slate-500 ${className ?? ''}`.trim()}>Loading examples…</div>
    );
  }

  if (resolvedExamples.length === 0) {
    return null;
  }

  return (
    <div className={`space-y-4 ${className ?? ''}`.trim()}>
      {resolvedExamples.map(example => {
        const activeLanguage = activeLanguages[example.id] ?? defaultLanguage;
        const snippet = snippetsByExample[example.id]?.[activeLanguage] ?? '';
        const languageMeta =
          DOCS_LANGUAGE_OPTIONS.find(option => option.id === activeLanguage) ??
          DOCS_LANGUAGE_OPTIONS[0];
        const installCommand = resolveDocsInstallCommand(activeLanguage, exampleGroup);
        const state = executionState[example.id] ?? { status: 'idle' };
        const isRunning = state.status === 'running';
        const hasResult = state.status === 'success' || state.status === 'error';
        const resultValue = hasResult ? state.data : null;

        return (
          <div
            key={example.id}
            className="rounded-xl border border-slate-700/60 bg-slate-900/40 overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-700/50">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  {example.title && (
                    <h4 className="text-sm font-semibold text-sky-100">{example.title}</h4>
                  )}
                  {example.description && (
                    <p className="text-xs text-slate-400">{example.description}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleExecute(example)}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-sky-600/80 text-white hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {isRunning ? (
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
              <div className="flex flex-wrap gap-2 mt-3">
                {DOCS_LANGUAGE_OPTIONS.map(option => {
                  const isActive = activeLanguage === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => handleLanguageChange(example.id, option.id)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                        isActive
                          ? 'bg-sky-500/30 text-sky-100 border border-sky-400/40'
                          : 'bg-slate-800/70 text-slate-400 border border-slate-700/60 hover:text-slate-200'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="px-4 py-4">
              {installCommand && (
                <div className="mb-3">
                  <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-1">
                    {installCommand.label}
                  </div>
                  <CopyableCodeSnippet
                    code={installCommand.command}
                    language={installCommand.language}
                  />
                </div>
              )}
              <CopyableCodeSnippet code={snippet} language={languageMeta.codeLanguage} />
            </div>
            {hasResult && (
              <div className="px-4 pb-4">
                <div
                  className={`rounded-lg p-3 overflow-x-auto ${
                    state.status === 'success'
                      ? 'bg-emerald-950/40 border border-emerald-700/40'
                      : 'bg-red-950/40 border border-red-700/40'
                  }`}
                >
                  <pre className="text-xs text-slate-300 font-mono whitespace-pre-wrap">
                    {typeof resultValue === 'string'
                      ? resultValue
                      : JSON.stringify(resultValue, null, 2)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
