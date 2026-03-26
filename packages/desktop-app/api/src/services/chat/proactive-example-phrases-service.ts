import { ROOT_AGENT_ID, type AgentConfig, type CallToolResult } from '@aglit-ai/types';
import { delay, inject, singleton } from 'tsyringe';

import { AgentManagementService } from '../agent/agent-management-service';
import {
  readSuggestedPhrases,
  writeSuggestedPhrases,
} from '../agent/agent-suggested-phrases-storage';
import { ToolExecutionContext } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { SystemSettingsService } from '../system-settings-service';
import { ChatHistoryService } from './chat-history-service';

const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 6;
const MAX_BROWSERS_TO_SCAN = 8;
const MAX_TABS_TO_INCLUDE = 40;
const MAX_WINDOWS_TO_INCLUDE = 20;
const MAX_APPS_TO_INCLUDE = 24;
const MAX_HISTORY_TO_INCLUDE = 20;
const MAX_TAB_SNIPPETS_TO_INCLUDE = 8;
const MAX_TAB_SNIPPET_LENGTH = 240;
const MAX_CONTEXT_HIGHLIGHTS = 24;
const TAB_SNIPPET_PER_TAB_TIMEOUT_MS = 220;
const GENERATOR_AGENT_TTL_MS = 2 * 60 * 1000;
const MAX_GENERATION_ATTEMPTS = 2;
const MAX_TASK_CANDIDATES = 20;
const MAX_PERSISTED_SUGGESTED_PHRASES = 6;
const MAX_AGENT_PURPOSE_HIGHLIGHTS = 12;
const MAX_AGENT_PURPOSE_TOKENS = 40;
const MAX_AGENT_PURPOSE_PHRASES = 20;
const MAX_AGENT_DESCRIPTION_LENGTH = 420;
const MAX_SYSTEM_PROMPT_SCOPE_LENGTH = 1600;
const PROACTIVE_GENERATION_CACHE_TTL_MS = 20_000;
const PROACTIVE_EXAMPLE_PHRASES_ENABLED = false;
const HIDDEN_SESSION_ID = 'hidden';
const GENERIC_HIDDEN_PROVIDER_GREETING_PATTERNS = [
  /^i(?:'m| am) ready to help[!.]*$/i,
  /^i(?:'m| am) ready to assist[!.]*$/i,
  /^(?:hi|hello)(?:[!.,\s]+.*)?how can i help(?: you)?(?: today)?\??$/i,
  /^(?:hi|hello)(?:[!.,\s]+.*)?what would you like to work on\??$/i,
];
const COMMAND_START_VERBS = new Set([
  'finish',
  'implement',
  'fix',
  'test',
  'review',
  'deploy',
  'send',
  'reply',
  'draft',
  'compare',
  'check',
  'resume',
  'run',
  'capture',
  'extract',
  'complete',
  'verify',
  'prepare',
  'execute',
  'address',
  'validate',
  'update',
  'merge',
  'ship',
  'close',
  'create',
  'post',
  'publish',
]);
const VAGUE_PHRASE_PATTERNS = [
  /\bseems off\b/i,
  /\bnot sure\b/i,
  /\bsomething\b/i,
  /\bstuff\b/i,
  /\bthings\b/i,
  /\bwork on this\b/i,
  /\bhandle this\b/i,
  /\breview active tabs?\b/i,
  /\bprioriti[sz]e\b.*\btask\b/i,
  /\bmost urgent unresolved\b/i,
  /\bexecute the most urgent\b/i,
  /\blook into this\b/i,
  /\bcheck this\b/i,
  /\bdo this\b/i,
  /\bfrom context\b/i,
  /\bcurrent context\b/i,
  /\bactive context\b/i,
  /\bwhatever\b/i,
];
const GENERIC_COMMAND_PATTERNS = [
  /\bactive tabs?\b/i,
  /\bcurrent workflow\b/i,
  /\bcurrent context\b/i,
  /\bnext steps\b/i,
  /\bunresolved task\b/i,
  /\bin progress\b/i,
  /^ask me\b/i,
  /^help me\b/i,
  /^can you\b/i,
  /^could you\b/i,
  /^would you\b/i,
];
const TASK_SIGNAL_PATTERN =
  /\b(fix|implement|reply|send|review|merge|deploy|test|permission|api key|token|oauth|auth|bug|error|failed|todo|blocked|follow up|deadline|regression|automation)\b/i;
const CONTEXT_TOKEN_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'your',
  'into',
  'about',
  'page',
  'tab',
  'window',
  'browser',
  'application',
  'project',
  'task',
  'todo',
  'work',
  'status',
  'view',
  'open',
  'new',
]);
const PURPOSE_TOKEN_STOPWORDS = new Set([
  ...CONTEXT_TOKEN_STOPWORDS,
  'agent',
  'assistant',
  'user',
  'users',
  'help',
  'using',
  'mode',
  'tools',
  'function',
  'functions',
  'system',
  'prompt',
  'must',
  'should',
  'always',
  'never',
  'only',
  'task',
  'tasks',
  'actions',
  'action',
  'requests',
  'request',
]);
interface RunningApplicationEntry {
  appId?: string;
  appName?: string;
  bundleId?: string;
  [key: string]: unknown;
}

interface WindowEntry {
  appId?: string;
  appName?: string;
  windowName?: string;
  title?: string;
  [key: string]: unknown;
}

interface BrowserEntry {
  windowId?: string;
  title?: string;
  url?: string;
  runtime?: string;
  [key: string]: unknown;
}

interface TabEntry {
  windowId?: string;
  tabId?: number;
  index?: number;
  title?: string;
  url?: string;
  active?: boolean;
  [key: string]: unknown;
}

interface HistoryEntry {
  sessionId?: string;
  createdAt?: string;
  status?: string;
  currentUrl?: string;
  title?: string;
  [key: string]: unknown;
}

interface TabContentSnippet {
  windowId?: string;
  tabId?: number;
  title?: string;
  url?: string;
  snippet: string;
  highlights?: string[];
}

interface GenerateParams {
  sessionId?: string | null;
  agentId: string;
  limit?: number;
}

type ProviderSettings = NonNullable<AgentConfig['providerSettings']>;

interface ProactiveContextPayload {
  agentId: string;
  sessionId: string;
  runningApplications: RunningApplicationEntry[];
  openWindows: WindowEntry[];
  openTabs: TabEntry[];
  recentBrowserHistory: HistoryEntry[];
  tabContentSnippets: TabContentSnippet[];
}

interface AgentPurposeContext {
  agentId: string;
  agentName?: string;
  agentDescription?: string;
  systemPromptScope?: string;
  purposeHighlights: string[];
  purposeTokens: string[];
  purposePhrases: string[];
  examplePhraseHints: string[];
}

class NonRetryableHiddenGenerationError extends Error {}

export interface ProactiveExamplePhraseResult {
  phrases: string[];
  generatedAt: string;
  contextSummary: {
    applications: number;
    windows: number;
    tabs: number;
    historyEntries: number;
  };
}

@singleton()
export class ProactiveExamplePhrasesService {
  private readonly inFlightGenerationByKey = new Map<
    string,
    Promise<ProactiveExamplePhraseResult>
  >();

  private readonly recentGenerationByKey = new Map<
    string,
    { expiresAt: number; result: ProactiveExamplePhraseResult }
  >();

  constructor(
    @inject(delay(() => ToolsProviderService))
    private readonly toolsProviderService: ToolsProviderService,
    @inject(delay(() => SystemSettingsService))
    private readonly systemSettingsService: SystemSettingsService,
    @inject(delay(() => AgentManagementService))
    private readonly agentManagementService: AgentManagementService,
    @inject(delay(() => ChatHistoryService))
    private readonly chatHistoryService: ChatHistoryService
  ) {}

  async generateForSession(params: GenerateParams): Promise<ProactiveExamplePhraseResult> {
    const limit = this.normalizeLimit(params.limit);
    const normalizedAgentId = this.normalizeAgentId(params.agentId);
    const cacheKey = `${normalizedAgentId}::${limit}`;
    const cached = this.recentGenerationByKey.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }

    const inFlight = this.inFlightGenerationByKey.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const generationPromise = this.generateForSessionUncached(params, normalizedAgentId, limit)
      .then(result => {
        this.recentGenerationByKey.set(cacheKey, {
          expiresAt: Date.now() + PROACTIVE_GENERATION_CACHE_TTL_MS,
          result,
        });
        this.purgeExpiredGenerationCache();
        return result;
      })
      .finally(() => {
        this.inFlightGenerationByKey.delete(cacheKey);
      });

    this.inFlightGenerationByKey.set(cacheKey, generationPromise);
    return generationPromise;
  }

  private async generateForSessionUncached(
    params: GenerateParams,
    normalizedAgentId: string,
    limit: number
  ): Promise<ProactiveExamplePhraseResult> {
    const generatedAt = new Date().toISOString();
    if (!PROACTIVE_EXAMPLE_PHRASES_ENABLED) {
      return this.buildEmptyResult(generatedAt);
    }

    const sessionId =
      typeof params.sessionId === 'string' && params.sessionId.trim().length > 0
        ? params.sessionId.trim()
        : HIDDEN_SESSION_ID;

    const proactiveEnabled = await this.systemSettingsService
      .isProactiveAgentModeEnabled()
      .catch(() => false);

    if (!proactiveEnabled) {
      return this.buildEmptyResult(generatedAt);
    }

    const toolContext: ToolExecutionContext = {
      id: `proactive-phrases:${sessionId}:${Date.now()}`,
      agentId: normalizedAgentId,
      sessionId,
    };

    const [applications, windows, browsers, browserProfileId, agentPurposeContext] =
      await Promise.all([
        this.fetchRunningApplications(toolContext),
        this.fetchWindows(toolContext),
        this.fetchBrowserSessions(normalizedAgentId, toolContext),
        this.fetchBrowserProfileId(sessionId, normalizedAgentId),
        this.buildAgentPurposeContext(normalizedAgentId),
      ]);

    const tabs = await this.fetchOpenTabs(normalizedAgentId, browsers, toolContext);
    const [tabContentSnippets, historyEntries] = await Promise.all([
      this.fetchTabContentSnippets(normalizedAgentId, tabs, toolContext),
      this.fetchHistoryEntries(normalizedAgentId, browserProfileId, toolContext),
    ]);

    const contextPayload: ProactiveContextPayload = {
      agentId: normalizedAgentId,
      sessionId,
      runningApplications: applications,
      openWindows: windows,
      openTabs: tabs,
      recentBrowserHistory: historyEntries,
      tabContentSnippets,
    };

    const preferredProviderSettings = await this.resolveProviderSettings(normalizedAgentId);
    const generatedPhrases = await this.generateWithRetries(
      contextPayload,
      limit,
      preferredProviderSettings,
      agentPurposeContext
    );
    const purposeAlignedPhrases = this.filterPurposeAlignedPhrases(
      generatedPhrases,
      agentPurposeContext
    );
    const contextAnchoredPhrases = this.filterContextAnchoredPhrases(
      purposeAlignedPhrases.length > 0 ? purposeAlignedPhrases : generatedPhrases,
      contextPayload
    );
    const normalized = this.normalizePhrases(
      contextAnchoredPhrases.length > 0
        ? contextAnchoredPhrases
        : purposeAlignedPhrases.length > 0
          ? purposeAlignedPhrases
          : generatedPhrases,
      limit
    );
    const phrases = normalized.slice(0, limit);

    await this.persistSuggestedPhrases(normalizedAgentId, sessionId, phrases);

    return {
      phrases,
      generatedAt,
      contextSummary: {
        applications: applications.length,
        windows: windows.length,
        tabs: tabs.length,
        historyEntries: historyEntries.length,
      },
    };
  }

  private purgeExpiredGenerationCache(): void {
    const now = Date.now();
    for (const [key, entry] of this.recentGenerationByKey) {
      if (entry.expiresAt <= now) {
        this.recentGenerationByKey.delete(key);
      }
    }
  }

  private buildEmptyResult(generatedAt: string): ProactiveExamplePhraseResult {
    return {
      phrases: [],
      generatedAt,
      contextSummary: {
        applications: 0,
        windows: 0,
        tabs: 0,
        historyEntries: 0,
      },
    };
  }

  private normalizeLimit(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return DEFAULT_LIMIT;
    }
    return Math.max(1, Math.min(MAX_LIMIT, Math.floor(value)));
  }

  private async fetchRunningApplications(
    context: ToolExecutionContext
  ): Promise<RunningApplicationEntry[]> {
    const result = await this.executeTool('p1_desktop', { action: 'list_apps' }, context);
    const entries = this.extractArray<RunningApplicationEntry>(result, ['apps', 'applications']);
    return entries
      .map(entry => ({
        appId: this.toTrimmedString(entry?.appId),
        appName: this.toTrimmedString(entry?.appName),
        bundleId: this.toTrimmedString(entry?.bundleId),
      }))
      .filter(entry => entry.appName || entry.appId)
      .slice(0, MAX_APPS_TO_INCLUDE);
  }

  private async fetchWindows(context: ToolExecutionContext): Promise<WindowEntry[]> {
    const result = await this.executeTool('p1_desktop', { action: 'list_apps' }, context);
    const entries = this.extractArray<WindowEntry>(result, ['apps', 'applications']);
    return entries
      .map(entry => ({
        appId: this.toTrimmedString(entry?.appId),
        appName: this.toTrimmedString(entry?.appName),
        windowName:
          this.toTrimmedString(entry?.windowName) ??
          this.toTrimmedString(entry?.title) ??
          this.toTrimmedString(entry?.appName),
      }))
      .filter(entry => entry.appName || entry.windowName)
      .slice(0, MAX_WINDOWS_TO_INCLUDE);
  }

  private async fetchBrowserSessions(
    agentId: string,
    context: ToolExecutionContext
  ): Promise<BrowserEntry[]> {
    const result = await this.executeTool('p1_browser', { action: 'list', agentId }, context);
    const entries = this.extractArray<BrowserEntry>(result, ['browsers']);
    return entries
      .map(entry => ({
        windowId: this.toTrimmedString(entry?.windowId),
        title: this.toTrimmedString(entry?.title),
        url: this.toTrimmedString(entry?.url),
        runtime: this.toTrimmedString(entry?.runtime),
      }))
      .filter(entry => entry.windowId)
      .slice(0, MAX_BROWSERS_TO_SCAN);
  }

  private async fetchOpenTabs(
    agentId: string,
    browsers: BrowserEntry[],
    context: ToolExecutionContext
  ): Promise<TabEntry[]> {
    if (browsers.length === 0) {
      return [];
    }

    const tabResults = await Promise.all(
      browsers.map(async browser => {
        if (!browser.windowId) {
          return [] as TabEntry[];
        }
        const listTabsResult = await this.executeTool(
          'p1_browser',
          {
            action: 'list_tabs',
            agentId,
            windowId: browser.windowId,
          },
          context
        );
        const tabs = this.extractArray<TabEntry>(listTabsResult, ['tabs']);
        return tabs.map(tab => ({
          windowId: browser.windowId,
          tabId: typeof tab?.tabId === 'number' ? tab.tabId : undefined,
          index: typeof tab?.index === 'number' ? tab.index : undefined,
          title: this.toTrimmedString(tab?.title),
          url: this.toTrimmedString(tab?.url),
          active: tab?.active === true,
        }));
      })
    );

    const flattened = tabResults.flat();
    const deduped = new Map<string, TabEntry>();
    for (const tab of flattened) {
      const key = `${(tab.url ?? '').toLowerCase()}::${(tab.title ?? '').toLowerCase()}`;
      if (!key || key === '::') {
        continue;
      }
      if (!deduped.has(key)) {
        deduped.set(key, tab);
      }
    }

    return Array.from(deduped.values()).slice(0, MAX_TABS_TO_INCLUDE);
  }

  private async fetchTabContentSnippets(
    agentId: string,
    tabs: TabEntry[],
    context: ToolExecutionContext
  ): Promise<TabContentSnippet[]> {
    if (tabs.length === 0) {
      return [];
    }

    const prioritizedTabs = [...tabs]
      .sort((a, b) => {
        const activeDelta = (b.active === true ? 1 : 0) - (a.active === true ? 1 : 0);
        if (activeDelta !== 0) {
          return activeDelta;
        }
        return (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER);
      })
      .slice(0, MAX_TAB_SNIPPETS_TO_INCLUDE);

    const snippetResults = await Promise.all(
      prioritizedTabs.map(async tab => {
        if (!tab.windowId || typeof tab.tabId !== 'number') {
          return null;
        }
        const result = await this.executeToolWithTimeout(
          'p1_browser',
          {
            action: 'execute_javascript',
            agentId,
            windowId: tab.windowId,
            tabId: tab.tabId,
            auto_download_data_url: false,
            code: this.buildTabSnippetScript(),
          },
          context,
          TAB_SNIPPET_PER_TAB_TIMEOUT_MS
        );
        const payload = this.extractTabSnippetPayload(result);
        if (!payload?.snippet) {
          return null;
        }
        return {
          windowId: tab.windowId,
          tabId: tab.tabId,
          title: tab.title,
          url: tab.url,
          snippet: this.compactLabel(payload.snippet, MAX_TAB_SNIPPET_LENGTH),
          highlights: (payload.highlights ?? [])
            .map(value => this.compactLabel(value, 140))
            .filter(Boolean)
            .slice(0, 6),
        } as TabContentSnippet;
      })
    );

    const snippets: TabContentSnippet[] = [];
    const deduped = new Set<string>();
    for (const snippet of snippetResults) {
      if (!snippet) {
        continue;
      }
      const base = [snippet.title ?? '', snippet.snippet, ...(snippet.highlights ?? [])]
        .join(' | ')
        .toLowerCase();
      if (!base.trim() || deduped.has(base)) {
        continue;
      }
      deduped.add(base);
      snippets.push(snippet);
    }

    return snippets.slice(0, MAX_TAB_SNIPPETS_TO_INCLUDE);
  }

  private buildTabSnippetScript(): string {
    return `(() => {
      const normalize = value => (typeof value === 'string' ? value.replace(/\\s+/g, ' ').trim() : '');
      const isVisible = el => {
        if (!el) return false;
        const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        if (!rect || rect.width < 2 || rect.height < 2) return false;
        const style = window.getComputedStyle(el);
        const opacity = style ? Number.parseFloat(style.opacity || '1') : 1;
        return style && style.display !== 'none' && style.visibility !== 'hidden' && opacity > 0.01;
      };
      const pickTexts = (selectors, maxItems = 6, maxLength = 120) => {
        const out = [];
        for (const selector of selectors) {
          for (const el of Array.from(document.querySelectorAll(selector))) {
            if (out.length >= maxItems) break;
            if (!isVisible(el)) continue;
            const text = normalize(el.textContent || el.innerText || '');
            if (!text) continue;
            const clipped = text.length > maxLength ? text.slice(0, maxLength) + '...' : text;
            out.push(clipped);
          }
          if (out.length >= maxItems) break;
        }
        return out;
      };
      const scoreLine = line => {
        let score = 0;
        if (/(fix|implement|reply|send|review|merge|deploy|test|permission|api key|token|oauth|auth|bug|error|failed|todo|blocked|follow up|deadline|regression|automation)/i.test(line)) score += 5;
        if (/[A-Z][a-z]+\\s+[A-Z][a-z]+/.test(line)) score += 3;
        if (/:/.test(line)) score += 2;
        if (/\\d/.test(line)) score += 1;
        if (line.length >= 24 && line.length <= 120) score += 1;
        return score;
      };
      const pickTaskLines = (text, maxItems = 8) => {
        const lines = String(text || '')
          .split(/\\n+/g)
          .map(line => normalize(line))
          .filter(line => line.length >= 14 && line.length <= 160);
        const seen = new Set();
        const ranked = [];
        for (const line of lines) {
          const key = line.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          ranked.push({ line, score: scoreLine(line) });
        }
        ranked.sort((a, b) => b.score - a.score || b.line.length - a.line.length);
        return ranked.filter(item => item.score >= 3).slice(0, maxItems).map(item => item.line);
      };
      const headings = pickTexts(['main h1', 'h1', 'main h2', 'h2', '[role="heading"]'], 5, 110);
      const actionText = pickTexts(['button', '[role="button"]', 'a[aria-label]', 'input[placeholder]'], 5, 80);
      const bodyText = (document.querySelector('main')?.innerText || document.body?.innerText || '').slice(0, 12000);
      const taskLines = pickTaskLines(bodyText, 8);
      const highlightLines = [...taskLines, ...headings, ...actionText].filter(Boolean);
      const joined = highlightLines.slice(0, 8).join(' | ');
      const snippet = joined || normalize(bodyText).slice(0, 320);
      return {
        title: normalize(document.title || ''),
        url: normalize(String(window.location?.href || '')),
        snippet: normalize(snippet),
        highlights: highlightLines.slice(0, 10),
      };
    })()`;
  }

  private extractTabSnippetPayload(
    result: CallToolResult | null
  ): { snippet: string; highlights?: string[] } | null {
    if (!result || result.isError) {
      return null;
    }
    const meta = (result._meta ?? {}) as Record<string, unknown>;
    const structured = this.asRecord(meta.structuredResponse);
    const fromStructured = this.asRecord(structured?.result);
    const fromStructuredNested = this.asRecord(fromStructured?.result);
    const fromReturn = this.asRecord(meta.returnValue);
    const fromContent = this.asRecord(this.tryParseJsonRecord(this.extractText(result)));
    const candidates = [fromStructured, fromStructuredNested, fromReturn, fromContent];

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      const snippet =
        this.toTrimmedString(candidate.snippet) ??
        this.toTrimmedString(candidate.summary) ??
        this.toTrimmedString(candidate.text);
      const highlights = Array.isArray(candidate.highlights)
        ? candidate.highlights
            .map(value => this.toTrimmedString(value))
            .filter((value): value is string => Boolean(value))
        : [];
      if (snippet) {
        return { snippet, highlights };
      }
      const title = this.toTrimmedString(candidate.title);
      if (title) {
        return { snippet: title, highlights };
      }
    }
    return null;
  }

  private async fetchHistoryEntries(
    agentId: string,
    browserProfileId: string | null,
    context: ToolExecutionContext
  ): Promise<HistoryEntry[]> {
    if (!browserProfileId) {
      return [];
    }

    const result = await this.executeTool(
      'p1_browser',
      {
        action: 'list_history',
        agentId,
        browserProfileId,
        activeOnly: false,
        limit: MAX_HISTORY_TO_INCLUDE,
      },
      context
    );

    const entries = this.extractArray<HistoryEntry>(result, ['sessions']);
    return entries
      .map(entry => ({
        sessionId: this.toTrimmedString(entry?.sessionId),
        createdAt: this.toTrimmedString(entry?.createdAt),
        status: this.toTrimmedString(entry?.status),
        currentUrl: this.toTrimmedString(entry?.currentUrl),
        title: this.toTrimmedString(entry?.title),
      }))
      .filter(entry => entry.currentUrl || entry.title)
      .slice(0, MAX_HISTORY_TO_INCLUDE);
  }

  private async fetchBrowserProfileId(sessionId: string, agentId: string): Promise<string | null> {
    if (!sessionId || sessionId === HIDDEN_SESSION_ID) {
      return null;
    }
    try {
      const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId);
      const candidate =
        conversation?.sessionContext?.profiles &&
        typeof conversation.sessionContext.profiles.browserProfileId === 'string'
          ? conversation.sessionContext.profiles.browserProfileId.trim()
          : '';
      return candidate.length > 0 ? candidate : null;
    } catch {
      return null;
    }
  }

  private async generateWithRetries(
    contextPayload: ProactiveContextPayload,
    limit: number,
    preferredProviderSettings?: ProviderSettings,
    agentPurposeContext?: AgentPurposeContext
  ): Promise<string[]> {
    const generatorLimit = Math.max(limit, 12);
    const aggregated: string[] = [];

    for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
      try {
        const generated = await this.generateWithHiddenAgent(
          contextPayload,
          generatorLimit,
          attempt,
          aggregated,
          preferredProviderSettings,
          agentPurposeContext
        );
        aggregated.push(...generated);
      } catch (error) {
        console.warn('[ProactiveExamplePhrasesService] Hidden phrase generation failed:', {
          attempt: attempt + 1,
          error: error instanceof Error ? error.message : String(error),
        });
        if (error instanceof NonRetryableHiddenGenerationError) {
          break;
        }
      }

      const purposeAligned = this.filterPurposeAlignedPhrases(aggregated, agentPurposeContext);
      const anchored = this.filterContextAnchoredPhrases(
        purposeAligned.length > 0 ? purposeAligned : aggregated,
        contextPayload
      );
      const normalized = this.normalizePhrases(
        anchored.length > 0 ? anchored : purposeAligned.length > 0 ? purposeAligned : aggregated,
        Math.max(limit, 12)
      );
      if (normalized.length >= limit) {
        return normalized;
      }
    }

    return this.normalizePhrases(aggregated, Math.max(limit, 12));
  }

  private async generateWithHiddenAgent(
    contextPayload: ProactiveContextPayload,
    limit: number,
    attempt: number,
    existing: string[],
    preferredProviderSettings?: ProviderSettings,
    agentPurposeContext?: AgentPurposeContext
  ): Promise<string[]> {
    const generatorAgent = await this.createGeneratorAgent(preferredProviderSettings);
    const prompt = this.buildPrompt(contextPayload, limit, attempt, existing, agentPurposeContext);
    const preferredProvider = this.toTrimmedString(preferredProviderSettings?.chatProvider);

    const response = await this.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message: prompt,
        agent_id: generatorAgent.id,
        session_id: 'hidden',
        await_response: true,
        focus: false,
        ...(preferredProvider ? { provider: preferredProvider } : {}),
      },
      {
        id: `proactive-phrases-hidden:${Date.now()}`,
        agentId: generatorAgent.id,
        sessionId: 'hidden',
      }
    );

    const responseText = this.extractText(response);
    if (this.isGenericHiddenProviderGreeting(responseText)) {
      throw new NonRetryableHiddenGenerationError(
        'Provider returned a generic greeting for hidden proactive phrase generation.'
      );
    }
    return this.parsePhraseList(responseText, limit);
  }

  private async createGeneratorAgent(
    preferredProviderSettings?: ProviderSettings
  ): Promise<AgentConfig> {
    const id = `proactive-phrase-generator-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const sanitizedProviderSettings =
      this.sanitizeGeneratorProviderSettings(preferredProviderSettings) ?? undefined;

    return this.agentManagementService.registerEphemeralAgent(
      {
        id,
        name: 'Proactive Phrase Generator',
        hidden: true,
        toolIds: [],
        providerSettings: sanitizedProviderSettings,
        systemPrompt:
          'You are a ranking engine. Output strict JSON only. Never use markdown. Never ask questions.',
      },
      { ttlMs: GENERATOR_AGENT_TTL_MS }
    );
  }

  private sanitizeGeneratorProviderSettings(
    settings: AgentConfig['providerSettings'] | undefined
  ): ProviderSettings | null {
    const normalizeProvider = (value: string | undefined): ProviderSettings['chatProvider'] => {
      if (!value) {
        return undefined;
      }
      const normalized = value.trim().toLowerCase();
      if (normalized === 'claude' || normalized === 'anthropic') {
        return 'claude';
      }
      if (normalized === 'codex' || normalized === 'openai') {
        return 'codex';
      }
      if (normalized === 'gemini' || normalized === 'google') {
        return 'gemini';
      }
      if (normalized === 'qwen' || normalized === 'alibaba') {
        return 'qwen';
      }
      if (normalized === 'mock') {
        return 'mock';
      }
      return undefined;
    };

    const provider = normalizeProvider(
      typeof settings?.chatProvider === 'string' ? settings.chatProvider : undefined
    );
    if (!provider) {
      return null;
    }
    const model =
      typeof settings?.chatModel === 'string' && settings.chatModel.trim().length > 0
        ? settings.chatModel.trim()
        : undefined;
    return model ? { chatProvider: provider, chatModel: model } : { chatProvider: provider };
  }

  private async resolveProviderSettings(agentId: string): Promise<ProviderSettings | undefined> {
    try {
      const [agentConfig, systemSettings] = await Promise.all([
        this.agentManagementService.getAgent(agentId).catch(() => null),
        this.systemSettingsService.getSettings().catch(() => null),
      ]);

      const fromAgent = this.sanitizeGeneratorProviderSettings(agentConfig?.providerSettings);
      if (fromAgent) {
        return fromAgent;
      }

      const fromSystem = this.sanitizeGeneratorProviderSettings(systemSettings?.providerSettings);
      if (fromSystem) {
        return fromSystem;
      }

      const rootAgent = await this.agentManagementService.getAgent(ROOT_AGENT_ID).catch(() => null);
      return this.sanitizeGeneratorProviderSettings(rootAgent?.providerSettings) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private buildPrompt(
    contextPayload: ProactiveContextPayload,
    limit: number,
    attempt: number,
    existing: string[],
    agentPurposeContext?: AgentPurposeContext
  ): string {
    const contextHighlights = this.buildContextHighlights(contextPayload);
    const taskCandidates = this.buildTaskCandidates(contextPayload);
    const purposeHighlights = agentPurposeContext?.purposeHighlights ?? [];
    const examplePhraseHints = agentPurposeContext?.examplePhraseHints ?? [];
    const agentIdentityLine = [
      agentPurposeContext?.agentName ? `name="${agentPurposeContext.agentName}"` : null,
      `id="${contextPayload.agentId}"`,
    ]
      .filter(Boolean)
      .join(', ');
    const retrySection =
      attempt > 0 && existing.length > 0
        ? [
            '',
            'Previous outputs to avoid repeating:',
            ...existing.slice(0, 16).map(line => `- ${line}`),
          ]
        : [];

    return [
      'Generate concise command phrases for an AI computer agent UI.',
      `Return exactly ${limit} phrases sorted by highest likely click probability first.`,
      '',
      'Output format (strict JSON only):',
      '{"phrases":["..."]}',
      '',
      'Hard rules:',
      '- Imperative command style only (no questions).',
      '- Write them exactly how the user would send them in chat.',
      '- Never start with "Ask me", "Help me", "Can you", "Could you", or "Would you".',
      '- 7 to 20 words each.',
      '- Every phrase must include a concrete target (person, page title, feature, PR, or topic).',
      '- Every phrase must include both WHAT to do and WHERE to do it.',
      '- Mention a concrete app/tab/window/person in each phrase.',
      '- Reuse at least one exact 2+ word fragment from taskCandidates or tabContentSnippets in every phrase.',
      '- Every phrase must align with the target agent purpose and system prompt scope.',
      '- Do not suggest functionality outside the target agent scope, even if present in context.',
      '- Personalize using concrete app/tab/window titles from context when available.',
      '- Continue specific work that appears unresolved in context.',
      '- If a person name appears, include it directly in at least one phrase.',
      '- If messaging context appears, include the recipient and a short message intent.',
      '- If coding context appears, include the feature/bug name and artifact to verify.',
      '- Do not output misspellings, malformed words, or broken spacing.',
      '- Never output vague wording like "seems off", "check this", or "look into this".',
      '- Avoid generic filler like "current workflow", "current context", or "next steps".',
      '- Prefer action verbs like finish, implement, fix, test, review, deploy.',
      '- Keep commands executable and specific.',
      '- No placeholders like <name>, [task], or "the task".',
      '- No markdown, no commentary, no extra keys.',
      '',
      'Target agent scope (hard constraint):',
      `- Agent identity: ${agentIdentityLine}`,
      `- Description: ${agentPurposeContext?.agentDescription ?? 'none'}`,
      `- System prompt scope: ${agentPurposeContext?.systemPromptScope ?? 'none'}`,
      'Purpose highlights:',
      ...(purposeHighlights.length > 0 ? purposeHighlights.map(line => `- ${line}`) : ['- none']),
      'Existing example phrase hints:',
      ...(examplePhraseHints.length > 0 ? examplePhraseHints.map(line => `- ${line}`) : ['- none']),
      '',
      'Task candidates from visible content:',
      ...(taskCandidates.length > 0 ? taskCandidates.map(line => `- ${line}`) : ['- none']),
      '',
      'Context highlights (highest priority):',
      ...(contextHighlights.length > 0 ? contextHighlights.map(line => `- ${line}`) : ['- none']),
      ...retrySection,
      '',
      'Context JSON:',
      JSON.stringify(contextPayload),
    ].join('\n');
  }

  private async buildAgentPurposeContext(agentId: string): Promise<AgentPurposeContext> {
    try {
      const config = await this.agentManagementService.getAgent(agentId).catch(() => null);
      const agentName = this.toTrimmedString(config?.name);
      const agentDescription = this.compactLabel(
        this.toTrimmedString(config?.description) ?? '',
        MAX_AGENT_DESCRIPTION_LENGTH
      );
      const systemPromptScope = this.extractSystemPromptScope(
        this.toTrimmedString(config?.systemPrompt)
      );
      const examplePhraseHints = Array.isArray(config?.examplePhrases)
        ? config.examplePhrases
            .map(entry => this.toTrimmedString(typeof entry === 'string' ? entry : entry?.phrase))
            .filter((value): value is string => Boolean(value))
            .map(value => this.compactLabel(value, 120))
            .slice(0, 8)
        : [];

      const purposeHighlights = this.buildPurposeHighlights({
        agentName,
        agentDescription: agentDescription || undefined,
        systemPromptScope,
        examplePhraseHints,
      });
      const { purposeTokens, purposePhrases } = this.buildPurposeAnchors({
        agentName,
        agentDescription: agentDescription || undefined,
        systemPromptScope,
        purposeHighlights,
        examplePhraseHints,
      });

      return {
        agentId,
        agentName,
        agentDescription: agentDescription || undefined,
        systemPromptScope,
        purposeHighlights,
        purposeTokens,
        purposePhrases,
        examplePhraseHints,
      };
    } catch {
      return {
        agentId,
        purposeHighlights: [],
        purposeTokens: [],
        purposePhrases: [],
        examplePhraseHints: [],
      };
    }
  }

  private extractSystemPromptScope(systemPrompt: string | undefined): string | undefined {
    if (!systemPrompt) {
      return undefined;
    }
    const cleanLines = systemPrompt
      .split('\n')
      .map(line =>
        line
          .replace(/^\s*[-*#>\d.)]+\s*/, '')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter(line => line.length >= 12 && !/^IMPORTANT\b/i.test(line))
      .slice(0, 12);
    if (cleanLines.length === 0) {
      return undefined;
    }
    return this.compactLabel(cleanLines.join(' | '), MAX_SYSTEM_PROMPT_SCOPE_LENGTH);
  }

  private buildPurposeHighlights(source: {
    agentName?: string;
    agentDescription?: string;
    systemPromptScope?: string;
    examplePhraseHints: string[];
  }): string[] {
    const lines: string[] = [];
    const push = (value: string | undefined) => {
      if (!value) {
        return;
      }
      const compact = this.compactLabel(value, 160);
      if (!compact) {
        return;
      }
      lines.push(compact);
    };

    if (source.agentName) {
      push(`Agent Name: ${source.agentName}`);
    }
    if (source.agentDescription) {
      push(`Description: ${source.agentDescription}`);
    }
    if (source.systemPromptScope) {
      const fragments = source.systemPromptScope
        .split(/\s\|\s|\. /g)
        .map(fragment => fragment.trim())
        .filter(fragment => fragment.length >= 18);
      for (const fragment of fragments.slice(0, 8)) {
        push(`System Prompt: ${fragment}`);
      }
    }
    for (const hint of source.examplePhraseHints.slice(0, 4)) {
      push(`Example: ${hint}`);
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const line of lines) {
      const key = line.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      deduped.push(line);
      if (deduped.length >= MAX_AGENT_PURPOSE_HIGHLIGHTS) {
        break;
      }
    }
    return deduped;
  }

  private buildPurposeAnchors(source: {
    agentName?: string;
    agentDescription?: string;
    systemPromptScope?: string;
    purposeHighlights: string[];
    examplePhraseHints: string[];
  }): { purposeTokens: string[]; purposePhrases: string[] } {
    const seedText = [
      source.agentName ?? '',
      source.agentDescription ?? '',
      source.systemPromptScope ?? '',
      ...source.purposeHighlights,
      ...source.examplePhraseHints,
    ]
      .filter(Boolean)
      .join(' \n ');
    if (!seedText) {
      return { purposeTokens: [], purposePhrases: [] };
    }

    const tokens = seedText
      .toLowerCase()
      .split(/[^a-z0-9]+/g)
      .map(token => token.trim())
      .filter(token => token.length >= 4 && !PURPOSE_TOKEN_STOPWORDS.has(token));

    const purposeTokens: string[] = [];
    const seenTokens = new Set<string>();
    for (const token of tokens) {
      if (seenTokens.has(token)) {
        continue;
      }
      seenTokens.add(token);
      purposeTokens.push(token);
      if (purposeTokens.length >= MAX_AGENT_PURPOSE_TOKENS) {
        break;
      }
    }

    const normalizedLines = seedText
      .split('\n')
      .map(line => line.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter(line => line.length >= 8);
    const purposePhrases: string[] = [];
    const seenPhrases = new Set<string>();
    for (const line of normalizedLines) {
      const words = line
        .split(/\s+/g)
        .map(word => word.replace(/[^a-z0-9]/g, '').trim())
        .filter(word => word.length >= 3 && !PURPOSE_TOKEN_STOPWORDS.has(word));
      for (let i = 0; i < words.length - 1; i += 1) {
        const twoWord = `${words[i]} ${words[i + 1]}`;
        if (twoWord.length < 8 || seenPhrases.has(twoWord)) {
          continue;
        }
        seenPhrases.add(twoWord);
        purposePhrases.push(twoWord);
        if (purposePhrases.length >= MAX_AGENT_PURPOSE_PHRASES) {
          return { purposeTokens, purposePhrases };
        }
      }
    }

    return { purposeTokens, purposePhrases };
  }

  private buildContextHighlights(contextPayload: ProactiveContextPayload): string[] {
    const highlights: string[] = [];
    const push = (value: string | undefined) => {
      if (!value) {
        return;
      }
      const compact = this.compactLabel(value, 140);
      if (!compact) {
        return;
      }
      highlights.push(compact);
    };

    for (const app of contextPayload.runningApplications.slice(0, 8)) {
      const appName = this.toTrimmedString(app.appName);
      if (appName) {
        push(`APP: ${appName}`);
      }
    }
    for (const win of contextPayload.openWindows.slice(0, 10)) {
      const appName = this.toTrimmedString(win.appName);
      const windowName = this.toTrimmedString(win.windowName);
      if (windowName && appName) {
        push(`WINDOW: ${appName} - ${windowName}`);
      } else if (windowName) {
        push(`WINDOW: ${windowName}`);
      }
    }
    for (const tab of contextPayload.openTabs.slice(0, 14)) {
      const title = this.toTrimmedString(tab.title);
      const url = this.toTrimmedString(tab.url);
      if (title && url) {
        push(`TAB: ${title} (${this.compactLabel(url, 90)})`);
      } else if (title) {
        push(`TAB: ${title}`);
      } else if (url) {
        push(`TAB URL: ${this.compactLabel(url, 90)}`);
      }
    }
    for (const snippet of contextPayload.tabContentSnippets.slice(0, 10)) {
      const title = this.toTrimmedString(snippet.title);
      const text = this.toTrimmedString(snippet.snippet);
      const snippetHighlights = Array.isArray(snippet.highlights) ? snippet.highlights : [];
      if (text && title) {
        push(`SNIPPET: ${title} -> ${text}`);
      } else if (text) {
        push(`SNIPPET: ${text}`);
      }
      for (const highlight of snippetHighlights.slice(0, 4)) {
        push(`SNIPPET HIGHLIGHT: ${highlight}`);
      }
    }
    for (const item of contextPayload.recentBrowserHistory.slice(0, 6)) {
      const title = this.toTrimmedString(item.title);
      const url = this.toTrimmedString(item.currentUrl);
      if (title) {
        push(`HISTORY: ${title}`);
      } else if (url) {
        push(`HISTORY URL: ${this.compactLabel(url, 90)}`);
      }
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of highlights) {
      const key = item.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      deduped.push(item);
      if (deduped.length >= MAX_CONTEXT_HIGHLIGHTS) {
        break;
      }
    }
    return deduped;
  }

  private buildTaskCandidates(contextPayload: ProactiveContextPayload): string[] {
    const candidates: string[] = [];
    const push = (value: string | undefined) => {
      if (!value) {
        return;
      }
      const compact = this.compactLabel(value, 120);
      if (!compact || !this.isLikelyTaskCandidate(compact)) {
        return;
      }
      candidates.push(compact);
    };

    for (const tab of contextPayload.openTabs.slice(0, 14)) {
      const title = this.toTrimmedString(tab.title);
      if (title) {
        const splitTitle = title
          .split(/\s(?:-|·|•|:|\|)\s/g)
          .map(chunk => chunk.trim())
          .filter(Boolean);
        for (const part of splitTitle.slice(0, 2)) {
          push(part);
        }
      }
    }
    for (const snippet of contextPayload.tabContentSnippets.slice(0, 10)) {
      const snippetText = this.toTrimmedString(snippet.snippet);
      if (snippetText) {
        const segments = snippetText
          .split(/\s\|\s|\. /g)
          .map(chunk => chunk.trim())
          .filter(Boolean);
        for (const segment of segments.slice(0, 4)) {
          push(segment);
        }
      }
      const highlights = Array.isArray(snippet.highlights) ? snippet.highlights : [];
      for (const highlight of highlights.slice(0, 6)) {
        push(this.toTrimmedString(highlight));
      }
    }
    for (const win of contextPayload.openWindows.slice(0, 10)) {
      const windowName = this.toTrimmedString(win.windowName);
      if (windowName) {
        push(windowName);
      }
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const key = candidate.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      deduped.push(candidate);
      if (deduped.length >= MAX_TASK_CANDIDATES) {
        break;
      }
    }
    return deduped;
  }

  private filterContextAnchoredPhrases(
    phrases: string[],
    contextPayload: ProactiveContextPayload
  ): string[] {
    if (phrases.length === 0) {
      return [];
    }
    const taskCandidates = this.buildTaskCandidates(contextPayload);
    const tokenSources = [
      ...contextPayload.runningApplications.map(app => this.toTrimmedString(app.appName) ?? ''),
      ...contextPayload.openWindows.map(win => this.toTrimmedString(win.windowName) ?? ''),
      ...contextPayload.openTabs.map(tab => this.toTrimmedString(tab.title) ?? ''),
      ...contextPayload.tabContentSnippets.map(
        snippet => this.toTrimmedString(snippet.snippet) ?? ''
      ),
      ...taskCandidates,
    ].filter(Boolean);

    const anchors = new Set<string>();
    const phraseAnchors = new Set<string>();
    for (const source of tokenSources) {
      const tokens = source
        .toLowerCase()
        .split(/[^a-z0-9]+/g)
        .map(token => token.trim())
        .filter(token => token.length >= 4 && !CONTEXT_TOKEN_STOPWORDS.has(token));
      for (const token of tokens) {
        anchors.add(token);
      }

      const compactSource = source.replace(/\s+/g, ' ').trim().toLowerCase();
      const words = compactSource
        .split(/\s+/g)
        .filter(word => word.length >= 3 && !CONTEXT_TOKEN_STOPWORDS.has(word));
      if (words.length >= 2 && words.length <= 8) {
        phraseAnchors.add(words.join(' '));
      }
    }

    if (anchors.size === 0) {
      return phrases;
    }

    const phraseHasStrongSignal = (value: string): boolean =>
      /\b(api key|auth|token|oauth|permission|permissions|reply|message|pull request|pr|test|deploy|bug|error)\b/i.test(
        value
      );

    const filtered = phrases.filter(phrase => {
      if (!this.isConcreteCommandPhrase(phrase)) {
        return false;
      }
      const lower = phrase.toLowerCase();
      if (GENERIC_COMMAND_PATTERNS.some(pattern => pattern.test(lower))) {
        return false;
      }
      if (phraseHasStrongSignal(lower)) {
        return this.hasAnchorMatch(lower, anchors, phraseAnchors, taskCandidates);
      }
      return this.hasAnchorMatch(lower, anchors, phraseAnchors, taskCandidates);
    });

    if (filtered.length > 0) {
      return filtered;
    }
    return phrases.filter(phrase => this.isConcreteCommandPhrase(phrase)).slice(0, 3);
  }

  private filterPurposeAlignedPhrases(
    phrases: string[],
    agentPurposeContext?: AgentPurposeContext
  ): string[] {
    if (phrases.length === 0) {
      return [];
    }
    const purposeTokens = agentPurposeContext?.purposeTokens ?? [];
    const purposePhrases = agentPurposeContext?.purposePhrases ?? [];
    if (purposeTokens.length === 0 && purposePhrases.length === 0) {
      return phrases;
    }

    const filtered = phrases.filter(phrase => {
      const lower = phrase.toLowerCase();
      for (const purposePhrase of purposePhrases) {
        if (purposePhrase.length >= 8 && lower.includes(purposePhrase)) {
          return true;
        }
      }

      let tokenMatches = 0;
      for (const token of purposeTokens) {
        if (lower.includes(token)) {
          tokenMatches += 1;
        }
        if (tokenMatches >= 2) {
          return true;
        }
      }

      return false;
    });

    return filtered.length > 0 ? filtered : phrases;
  }

  private hasAnchorMatch(
    phraseLower: string,
    anchors: Set<string>,
    phraseAnchors: Set<string>,
    taskCandidates: string[]
  ): boolean {
    for (const anchor of phraseAnchors) {
      if (anchor.length >= 8 && phraseLower.includes(anchor)) {
        return true;
      }
    }
    let tokenMatches = 0;
    for (const anchor of anchors) {
      if (phraseLower.includes(anchor)) {
        tokenMatches += 1;
      }
      if (tokenMatches >= 2) {
        return true;
      }
    }
    for (const candidate of taskCandidates) {
      const compact = candidate.toLowerCase();
      if (compact.length >= 8 && phraseLower.includes(compact)) {
        return true;
      }
    }
    return false;
  }

  private isLikelyTaskCandidate(value: string): boolean {
    const compact = value.replace(/\s+/g, ' ').trim();
    if (!compact) {
      return false;
    }
    const words = compact.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 12) {
      return false;
    }
    const lower = compact.toLowerCase();
    if (GENERIC_COMMAND_PATTERNS.some(pattern => pattern.test(lower))) {
      return false;
    }
    if (TASK_SIGNAL_PATTERN.test(compact)) {
      return true;
    }
    const hasName = /\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?\b/.test(compact);
    const hasDigits = /\d/.test(compact);
    return hasName || hasDigits;
  }

  private async persistSuggestedPhrases(
    agentId: string,
    sessionId: string,
    phrases: string[]
  ): Promise<void> {
    if (!agentId || phrases.length === 0) {
      return;
    }
    try {
      const existing = await readSuggestedPhrases(agentId).catch(() => null);
      const existingEntries = Array.isArray(existing?.examplePhrases)
        ? existing.examplePhrases
        : [];
      const merged: Array<{ phrase: string; tags?: string[] }> = [];
      const seen = new Set<string>();

      const push = (entry: { phrase?: unknown; tags?: unknown }) => {
        const phrase = typeof entry?.phrase === 'string' ? entry.phrase.trim() : '';
        if (!phrase) {
          return;
        }
        const key = phrase.toLowerCase();
        if (seen.has(key)) {
          return;
        }
        seen.add(key);
        const tags = Array.isArray(entry?.tags)
          ? entry.tags
              .filter(tag => typeof tag === 'string')
              .map(tag => tag.trim())
              .filter(Boolean)
          : [];
        merged.push(tags.length > 0 ? { phrase, tags } : { phrase });
      };

      for (const phrase of phrases) {
        push({
          phrase,
          tags: ['suggested', 'proactive'],
        });
      }
      for (const entry of existingEntries) {
        if (merged.length >= MAX_PERSISTED_SUGGESTED_PHRASES) {
          break;
        }
        push(entry);
      }

      if (merged.length === 0) {
        return;
      }

      await writeSuggestedPhrases(agentId, {
        introductionPhrase: existing?.introductionPhrase,
        examplePhrases: merged.slice(0, MAX_PERSISTED_SUGGESTED_PHRASES),
        sessionId: sessionId !== HIDDEN_SESSION_ID ? sessionId : existing?.sessionId,
      });
    } catch (error) {
      console.warn('[ProactiveExamplePhrasesService] Failed to persist suggested phrases:', {
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private isConcreteCommandPhrase(value: string): boolean {
    const phrase = value.trim();
    if (!phrase) {
      return false;
    }
    for (const pattern of VAGUE_PHRASE_PATTERNS) {
      if (pattern.test(phrase)) {
        return false;
      }
    }
    for (const pattern of GENERIC_COMMAND_PATTERNS) {
      if (pattern.test(phrase)) {
        return false;
      }
    }
    const words = phrase.split(/\s+/).filter(Boolean);
    if (words.length < 7) {
      return false;
    }
    const firstWord = words[0]?.toLowerCase() ?? '';
    if (!COMMAND_START_VERBS.has(firstWord)) {
      return false;
    }
    const hasExecutionDetail = /\b(on|in|for|to|from|with|within|against|under)\b/i.test(phrase);
    if (!hasExecutionDetail) {
      return false;
    }
    const hasConcreteTarget =
      /"[^"]{4,}"/.test(phrase) ||
      /\b(api key|oauth|token|permission|pull request|pr|regression|auth|deployment|reply)\b/i.test(
        phrase
      ) ||
      /\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?\b/.test(phrase);
    return hasConcreteTarget;
  }

  private parsePhraseList(raw: string, limit: number): string[] {
    if (!raw || raw.trim().length === 0) {
      return [];
    }

    const candidates: string[] = [raw.trim()];
    const fencedMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fencedMatch?.[1]) {
      candidates.push(fencedMatch[1].trim());
    }

    for (const candidate of candidates) {
      const parsed = this.tryParseJsonPhraseList(candidate, limit);
      if (parsed.length > 0) {
        return parsed;
      }

      const jsonSlice = this.extractJsonSlice(candidate);
      if (jsonSlice) {
        const parsedSlice = this.tryParseJsonPhraseList(jsonSlice, limit);
        if (parsedSlice.length > 0) {
          return parsedSlice;
        }
      }
    }

    return this.parseLineBasedFallback(raw, limit);
  }

  private isGenericHiddenProviderGreeting(raw: string): boolean {
    if (!raw || raw.trim().length === 0) {
      return false;
    }
    const normalized = raw.replace(/\s+/g, ' ').trim();
    if (normalized.length > 160) {
      return false;
    }
    if (normalized.includes('{') || normalized.includes('[') || normalized.includes('"phrases"')) {
      return false;
    }
    return GENERIC_HIDDEN_PROVIDER_GREETING_PATTERNS.some(pattern => pattern.test(normalized));
  }

  private tryParseJsonPhraseList(raw: string, limit: number): string[] {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return this.normalizePhrases(parsed, limit);
      }
      if (parsed && typeof parsed === 'object') {
        const record = parsed as { phrases?: unknown };
        if (Array.isArray(record.phrases)) {
          return this.normalizePhrases(record.phrases, limit);
        }
      }
    } catch {
      // Ignore parse failures, try additional strategies.
    }
    return [];
  }

  private extractJsonSlice(raw: string): string | null {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      return null;
    }
    return raw.slice(start, end + 1);
  }

  private parseLineBasedFallback(raw: string, limit: number): string[] {
    const lines = raw
      .split('\n')
      .map(line => line.replace(/^\s*[-*\d.)\s]+/, '').trim())
      .filter(line => line.length > 0);
    return this.normalizePhrases(lines, limit);
  }

  private normalizePhrases(input: unknown[], limit: number): string[] {
    const deduped = new Set<string>();
    const phrases: string[] = [];

    for (const candidate of input) {
      if (typeof candidate !== 'string') {
        continue;
      }
      const cleaned = candidate
        .trim()
        .replace(/^['"`]+|['"`]+$/g, '')
        .replace(/\s+/g, ' ')
        .replace(/[?]+$/g, '')
        .trim();
      const normalized = cleaned
        .replace(/^ask me to\s+/i, '')
        .replace(/^ask me\s+/i, '')
        .replace(/^help me\s+/i, '')
        .replace(/^can you\s+/i, '')
        .replace(/^could you\s+/i, '')
        .replace(/^would you\s+/i, '')
        .replace(/^please\s+/i, '')
        .trim();
      if (!normalized || !this.isAcceptablePhrase(normalized)) {
        continue;
      }
      const key = normalized.toLowerCase();
      if (deduped.has(key)) {
        continue;
      }
      deduped.add(key);
      phrases.push(normalized.charAt(0).toUpperCase() + normalized.slice(1));
      if (phrases.length >= limit) {
        break;
      }
    }

    return phrases;
  }

  private compactLabel(value: string, maxLength: number = 56): string {
    const compact = value.replace(/\s+/g, ' ').trim();
    if (compact.length <= maxLength) {
      return compact;
    }
    return `${compact.slice(0, maxLength - 3).trimEnd()}...`;
  }

  private isAcceptablePhrase(value: string): boolean {
    const words = value.split(/\s+/).filter(Boolean);
    if (words.length < 7 || words.length > 20) {
      return false;
    }
    if (!this.isConcreteCommandPhrase(value)) {
      return false;
    }
    const singleLetterWords = words.filter(word => word.length === 1).length;
    if (singleLetterWords > 1) {
      return false;
    }
    const lower = value.toLowerCase();
    for (const pattern of GENERIC_COMMAND_PATTERNS) {
      if (pattern.test(lower)) {
        return false;
      }
    }
    if (
      /\b(current workflow|browser workflow|current context|visible context|next steps|right now|highest-impact|top six actions|active tabs|unresolved task|currently in progress|most urgent)\b/.test(
        lower
      )
    ) {
      return false;
    }
    if (/[^\x20-\x7E]/.test(value)) {
      return false;
    }
    const brokenWordMatch = /\b[a-z]{1,2}\s+[a-z]{2,}\b/i.test(value);
    if (brokenWordMatch && singleLetterWords > 0) {
      return false;
    }
    return true;
  }

  private normalizeAgentId(value: string): string {
    if (typeof value !== 'string') {
      return ROOT_AGENT_ID;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return ROOT_AGENT_ID;
    }
    const normalized = trimmed.replace(/^agent:/i, '').trim();
    return normalized.length > 0 ? normalized : ROOT_AGENT_ID;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object') {
      return null;
    }
    return value as Record<string, unknown>;
  }

  private tryParseJsonRecord(raw: string): Record<string, unknown> | null {
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      return this.asRecord(parsed);
    } catch {
      return null;
    }
  }

  private async executeTool(
    toolId: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext
  ): Promise<CallToolResult | null> {
    try {
      return await this.toolsProviderService.executeTool(
        toolId,
        args as Record<string, any>,
        context
      );
    } catch (error) {
      console.warn('[ProactiveExamplePhrasesService] Tool execution failed:', {
        toolId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async executeToolWithTimeout(
    toolId: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
    timeoutMs: number
  ): Promise<CallToolResult | null> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<CallToolResult | null>(resolve => {
        timeoutId = setTimeout(() => resolve(null), timeoutMs);
      });
      return await Promise.race([this.executeTool(toolId, args, context), timeoutPromise]);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }

  private extractArray<T extends Record<string, unknown>>(
    result: CallToolResult | null,
    keys: string[]
  ): T[] {
    if (!result || result.isError) {
      return [];
    }

    const meta = (result._meta ?? {}) as Record<string, unknown>;
    const candidateObjects: Array<Record<string, unknown>> = [];

    if (meta && typeof meta === 'object') {
      candidateObjects.push(meta);
      if (meta.result && typeof meta.result === 'object') {
        candidateObjects.push(meta.result as Record<string, unknown>);
      }
    }

    for (const candidate of candidateObjects) {
      for (const key of keys) {
        const value = candidate[key];
        if (Array.isArray(value)) {
          return value as T[];
        }
      }
    }

    return [];
  }

  private extractText(result: CallToolResult | null): string {
    if (!result || result.isError || !Array.isArray(result.content)) {
      return '';
    }

    return result.content
      .map(item => {
        if (!item || typeof item !== 'object') {
          return '';
        }
        const maybeText = (item as { text?: unknown }).text;
        return typeof maybeText === 'string' ? maybeText : '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  private toTrimmedString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
}
