import { ROOT_AGENT_ID, type AgentConfig, type CallToolResult } from '@aglit-ai/types';
import { delay, inject, singleton } from 'tsyringe';

import { AgentManagementService } from '../agent/agent-management-service';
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
const MAX_TAB_SNIPPETS_TO_INCLUDE = 6;
const MAX_TAB_SNIPPET_LENGTH = 240;
const MAX_CONTEXT_HIGHLIGHTS = 24;
const TAB_SNIPPET_TOTAL_BUDGET_MS = 1200;
const TAB_SNIPPET_PER_TAB_TIMEOUT_MS = 220;
const GENERATOR_AGENT_TTL_MS = 2 * 60 * 1000;
const HIDDEN_SESSION_ID = 'hidden';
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
const GENERIC_PERSON_STOPWORDS = new Set([
  'The',
  'This',
  'That',
  'These',
  'Those',
  'Today',
  'Tomorrow',
  'Yesterday',
  'Please',
  'Thanks',
  'Team',
  'Codex',
  'API',
  'Auth',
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
}

interface GenerateParams {
  sessionId?: string | null;
  agentId: string;
  limit?: number;
}

interface ProactiveContextPayload {
  agentId: string;
  sessionId: string;
  runningApplications: RunningApplicationEntry[];
  openWindows: WindowEntry[];
  openTabs: TabEntry[];
  recentBrowserHistory: HistoryEntry[];
  tabContentSnippets: TabContentSnippet[];
}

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
    const generatedAt = new Date().toISOString();
    const sessionId =
      typeof params.sessionId === 'string' && params.sessionId.trim().length > 0
        ? params.sessionId.trim()
        : HIDDEN_SESSION_ID;

    const proactiveEnabled = await this.systemSettingsService
      .isProactiveAgentModeEnabled()
      .catch(() => false);

    if (!proactiveEnabled) {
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

    const toolContext: ToolExecutionContext = {
      id: `proactive-phrases:${sessionId}:${Date.now()}`,
      agentId: params.agentId,
      sessionId,
    };

    const [applications, windows, browsers, browserProfileId] = await Promise.all([
      this.fetchRunningApplications(toolContext),
      this.fetchWindows(toolContext),
      this.fetchBrowserSessions(params.agentId, toolContext),
      this.fetchBrowserProfileId(sessionId, params.agentId),
    ]);

    const tabs = await this.fetchOpenTabs(params.agentId, browsers, toolContext);
    const [tabContentSnippets, historyEntries] = await Promise.all([
      this.fetchTabContentSnippets(params.agentId, tabs, toolContext),
      this.fetchHistoryEntries(params.agentId, browserProfileId, toolContext),
    ]);

    const contextPayload: ProactiveContextPayload = {
      agentId: params.agentId,
      sessionId,
      runningApplications: applications,
      openWindows: windows,
      openTabs: tabs,
      recentBrowserHistory: historyEntries,
      tabContentSnippets,
    };

    let generatedPhrases: string[] = [];
    try {
      generatedPhrases = await this.generateWithHiddenAgent(contextPayload, limit);
    } catch (error) {
      console.warn('[ProactiveExamplePhrasesService] Hidden phrase generation failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const contextAnchoredPhrases = this.filterContextAnchoredPhrases(generatedPhrases, contextPayload);
    const fallbackPhrases = this.buildFallbackPhrases(contextPayload, limit);
    const normalized = this.normalizePhrases([...contextAnchoredPhrases, ...fallbackPhrases], limit);
    const phrases = this.ensurePhraseCount(normalized, contextPayload, limit);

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

  private normalizeLimit(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return DEFAULT_LIMIT;
    }
    return Math.max(1, Math.min(MAX_LIMIT, Math.floor(value)));
  }

  private async fetchRunningApplications(
    context: ToolExecutionContext
  ): Promise<RunningApplicationEntry[]> {
    const result = await this.executeTool('p1_system', { action: 'running_applications' }, context);
    const entries = this.extractArray<RunningApplicationEntry>(result, ['applications']);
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
    const result = await this.executeTool('p1_system', { action: 'windows' }, context);
    const entries = this.extractArray<WindowEntry>(result, ['windows']);
    return entries
      .map(entry => ({
        appId: this.toTrimmedString(entry?.appId),
        appName: this.toTrimmedString(entry?.appName),
        windowName: this.toTrimmedString(entry?.windowName) ?? this.toTrimmedString(entry?.title),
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

    const snippets: TabContentSnippet[] = [];
    const deduped = new Set<string>();
    const startedAt = Date.now();

    for (const tab of prioritizedTabs) {
      if (Date.now() - startedAt >= TAB_SNIPPET_TOTAL_BUDGET_MS) {
        break;
      }
      if (!tab.windowId || typeof tab.tabId !== 'number') {
        continue;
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
      const snippet = this.extractTabSnippet(result);
      if (!snippet) {
        continue;
      }

      const key = snippet.toLowerCase();
      if (deduped.has(key)) {
        continue;
      }
      deduped.add(key);
      snippets.push({
        windowId: tab.windowId,
        tabId: tab.tabId,
        title: tab.title,
        url: tab.url,
        snippet: this.compactLabel(snippet, MAX_TAB_SNIPPET_LENGTH),
      });
    }

    return snippets;
  }

  private buildTabSnippetScript(): string {
    return `(() => {
      const normalize = value => (typeof value === 'string' ? value.replace(/\\s+/g, ' ').trim() : '');
      const pickTexts = (selectors, maxItems = 6, maxLength = 120) => {
        const out = [];
        for (const selector of selectors) {
          for (const el of Array.from(document.querySelectorAll(selector))) {
            if (out.length >= maxItems) break;
            const text = normalize(el.textContent || el.innerText || '');
            if (!text) continue;
            const clipped = text.length > maxLength ? text.slice(0, maxLength) + '...' : text;
            out.push(clipped);
          }
          if (out.length >= maxItems) break;
        }
        return out;
      };
      const headings = pickTexts(['main h1', 'h1', 'main h2', 'h2', '[role="heading"]'], 5, 110);
      const actionText = pickTexts(['button', '[role="button"]', 'a[aria-label]', 'input[placeholder]'], 5, 80);
      const bodyText = normalize(document.querySelector('main')?.innerText || document.body?.innerText || '');
      const joined = [...headings, ...actionText].filter(Boolean).join(' | ');
      const snippet = joined || bodyText.slice(0, 320);
      return {
        title: normalize(document.title || ''),
        url: normalize(String(window.location?.href || '')),
        snippet: normalize(snippet),
      };
    })()`;
  }

  private extractTabSnippet(result: CallToolResult | null): string | null {
    if (!result || result.isError) {
      return null;
    }
    const meta = (result._meta ?? {}) as Record<string, unknown>;
    const structured = this.asRecord(meta.structuredResponse);
    const fromStructured = this.asRecord(structured?.result);
    const fromReturn = this.asRecord(meta.returnValue);
    const fromContent = this.asRecord(this.tryParseJsonRecord(this.extractText(result)));
    const candidates = [fromStructured, fromReturn, fromContent];

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      const snippet = this.toTrimmedString(candidate.snippet);
      if (snippet) {
        return snippet;
      }
      const title = this.toTrimmedString(candidate.title);
      if (title) {
        return title;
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

  private async generateWithHiddenAgent(contextPayload: ProactiveContextPayload, limit: number): Promise<string[]> {
    const generatorAgent = await this.createGeneratorAgent();
    const prompt = this.buildPrompt(contextPayload, limit);

    const response = await this.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message: prompt,
        agent_id: generatorAgent.id,
        session_id: 'hidden',
        await_response: true,
        focus: false,
      },
      {
        id: `proactive-phrases-hidden:${Date.now()}`,
        agentId: generatorAgent.id,
        sessionId: 'hidden',
      }
    );

    const responseText = this.extractText(response);
    return this.parsePhraseList(responseText, limit);
  }

  private async createGeneratorAgent(): Promise<AgentConfig> {
    const id = `proactive-phrase-generator-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

    const preferredProviderSettings = await this.resolveProviderSettings();

    return this.agentManagementService.registerEphemeralAgent(
      {
        id,
        name: 'Proactive Phrase Generator',
        hidden: true,
        toolIds: [],
        providerSettings: preferredProviderSettings,
        systemPrompt:
          'You are a ranking engine. Output strict JSON only. Never use markdown. Never ask questions.',
      },
      { ttlMs: GENERATOR_AGENT_TTL_MS }
    );
  }

  private async resolveProviderSettings(): Promise<AgentConfig['providerSettings'] | undefined> {
    try {
      const rootAgent = await this.agentManagementService.getAgent(ROOT_AGENT_ID);
      return rootAgent?.providerSettings;
    } catch {
      return undefined;
    }
  }

  private buildPrompt(contextPayload: ProactiveContextPayload, limit: number): string {
    const contextHighlights = this.buildContextHighlights(contextPayload);
    return [
      'Generate concise command phrases for an AI computer agent UI.',
      `Return exactly ${limit} phrases sorted by highest likely click probability first.`,
      '',
      'Output format (strict JSON only):',
      '{"phrases":["..."]}',
      '',
      'Hard rules:',
      '- Imperative command style only (no questions).',
      '- 5 to 20 words each.',
      '- Every phrase must include a concrete target (person, page title, feature, PR, or topic).',
      '- Personalize using concrete app/tab/window titles from context when available.',
      '- Use tabContentSnippets to reference specific in-page work when possible.',
      '- If a person name appears (for example Danny), include it directly in at least one phrase.',
      '- Prefer detailed commands like "Send a reply to Danny with implementation status".',
      '- Prefer detailed commands like "Test automation permissions implemented by Codex".',
      '- Do not output misspellings, malformed words, or broken spacing.',
      '- Avoid generic filler like "current workflow", "current context", or "next steps".',
      '- Prefer action verbs like finish, implement, fix, test, review, deploy.',
      '- Keep commands executable and specific.',
      '- No markdown, no commentary, no extra keys.',
      '',
      'Context highlights (highest priority):',
      ...(contextHighlights.length > 0 ? contextHighlights.map(line => `- ${line}`) : ['- none']),
      '',
      'Context JSON:',
      JSON.stringify(contextPayload),
    ].join('\n');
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
      if (text && title) {
        push(`SNIPPET: ${title} -> ${text}`);
      } else if (text) {
        push(`SNIPPET: ${text}`);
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

  private filterContextAnchoredPhrases(
    phrases: string[],
    contextPayload: ProactiveContextPayload
  ): string[] {
    if (phrases.length === 0) {
      return [];
    }
    const tokenSources = [
      ...contextPayload.runningApplications.map(app => this.toTrimmedString(app.appName) ?? ''),
      ...contextPayload.openWindows.map(win => this.toTrimmedString(win.windowName) ?? ''),
      ...contextPayload.openTabs.map(tab => this.toTrimmedString(tab.title) ?? ''),
      ...contextPayload.tabContentSnippets.map(snippet => this.toTrimmedString(snippet.snippet) ?? ''),
    ].filter(Boolean);

    const anchors = new Set<string>();
    for (const source of tokenSources) {
      const tokens = source
        .toLowerCase()
        .split(/[^a-z0-9]+/g)
        .map(token => token.trim())
        .filter(token => token.length >= 4 && !CONTEXT_TOKEN_STOPWORDS.has(token));
      for (const token of tokens) {
        anchors.add(token);
      }
    }

    if (anchors.size === 0) {
      return phrases;
    }

    const phraseHasStrongSignal = (value: string): boolean =>
      /\b(api key|auth|token|oauth|permission|permissions|codex|reply|message|pull request|pr|test|deploy|bug|error)\b/i.test(
        value
      );

    const filtered = phrases.filter(phrase => {
      const lower = phrase.toLowerCase();
      if (phraseHasStrongSignal(lower)) {
        return true;
      }
      for (const anchor of anchors) {
        if (lower.includes(anchor)) {
          return true;
        }
      }
      return false;
    });

    return filtered.length > 0 ? filtered : phrases.slice(0, 2);
  }

  private ensurePhraseCount(
    phrases: string[],
    contextPayload: ProactiveContextPayload,
    limit: number
  ): string[] {
    if (phrases.length >= limit) {
      return phrases.slice(0, limit);
    }

    const topTabs = contextPayload.openTabs
      .map(tab => this.toTrimmedString(tab.title))
      .filter((value): value is string => Boolean(value))
      .slice(0, 6)
      .map(title => this.compactLabel(title, 54));
    const topApps = contextPayload.runningApplications
      .map(app => this.toTrimmedString(app.appName))
      .filter((value): value is string => Boolean(value))
      .slice(0, 4)
      .map(name => this.compactLabel(name, 30));
    const snippets = contextPayload.tabContentSnippets
      .map(entry => this.toTrimmedString(entry.snippet))
      .filter((value): value is string => Boolean(value))
      .slice(0, 4)
      .map(text => this.compactLabel(text, 56));

    const recovery: string[] = [];
    for (const title of topTabs) {
      recovery.push(`Finish pending work in "${title}" and verify changes`);
      recovery.push(`Test the implementation shown in "${title}" and fix failures`);
    }
    for (const app of topApps) {
      recovery.push(`Complete the active ${app} task and capture final status`);
    }
    for (const text of snippets) {
      recovery.push(`Execute "${text}" and confirm the expected output`);
    }

    const emergency = this.normalizePhrases(
      [
        ...phrases,
        ...recovery,
        'Finish the top implementation task from your open tabs',
        'Run focused validation on the feature currently being built',
        'Send a concrete status reply with completed and pending items',
      ],
      limit
    );
    return emergency.slice(0, limit);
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
      if (!cleaned || !this.isAcceptablePhrase(cleaned)) {
        continue;
      }
      const key = cleaned.toLowerCase();
      if (deduped.has(key)) {
        continue;
      }
      deduped.add(key);
      phrases.push(cleaned);
      if (phrases.length >= limit) {
        break;
      }
    }

    return phrases;
  }

  private buildFallbackPhrases(contextPayload: ProactiveContextPayload, limit: number): string[] {
    const intentPhrases = this.deriveIntentPhrasesFromContent(contextPayload);
    const recipientName = this.extractLikelyPersonName(contextPayload);
    const topTabTitles = contextPayload.openTabs
      .map(tab => this.toTrimmedString(tab.title))
      .filter((value): value is string => Boolean(value))
      .slice(0, 3)
      .map(title => this.compactLabel(title));

    const topWindowNames = contextPayload.openWindows
      .map(windowEntry => this.toTrimmedString(windowEntry.windowName))
      .filter((value): value is string => Boolean(value))
      .slice(0, 2)
      .map(title => this.compactLabel(title));

    const topApps = contextPayload.runningApplications
      .map(app => this.toTrimmedString(app.appName))
      .filter((value): value is string => Boolean(value))
      .slice(0, 2)
      .map(name => this.compactLabel(name, 30));

    const historyTarget = contextPayload.recentBrowserHistory
      .map(entry => this.toTrimmedString(entry.title) ?? this.toTrimmedString(entry.currentUrl))
      .find((value): value is string => Boolean(value));
    const topContentSnippet = contextPayload.tabContentSnippets
      .map(entry => this.toTrimmedString(entry.snippet))
      .find((value): value is string => Boolean(value));

    const fallback: string[] = [];
    fallback.push(...intentPhrases);

    if (recipientName && topContentSnippet) {
      fallback.push(
        `Send a reply to ${recipientName} about "${this.compactLabel(topContentSnippet, 42)}"`
      );
    } else if (recipientName) {
      fallback.push(`Send a reply to ${recipientName} with implementation status`);
    }
    if (topTabTitles[0]) {
      fallback.push(`Finish the implementation work in "${topTabTitles[0]}"`);
    }
    if (topTabTitles[0] && topTabTitles[1]) {
      fallback.push(`Compare "${topTabTitles[0]}" and "${topTabTitles[1]}" for blocking gaps`);
    }
    if (topWindowNames[0]) {
      fallback.push(`Capture action items from "${topWindowNames[0]}" and execute first one`);
    }
    if (topApps[0]) {
      fallback.push(`Complete pending work in ${topApps[0]} and verify output`);
    }
    if (historyTarget) {
      fallback.push(`Resume "${this.compactLabel(historyTarget)}" and finish pending implementation`);
    }
    if (topContentSnippet) {
      fallback.push(this.buildSnippetDrivenFallback(topContentSnippet));
    }

    if (topTabTitles[2]) {
      fallback.push(`Run validation for changes related to "${topTabTitles[2]}"`);
    }
    if (topApps[1]) {
      fallback.push(`Check ${topApps[1]} for pending errors and resolve them`);
    }
    if (topWindowNames[1]) {
      fallback.push(`Extract unfinished actions from "${topWindowNames[1]}" and complete them`);
    }

    return this.normalizePhrases(fallback, limit);
  }

  private deriveIntentPhrasesFromContent(contextPayload: ProactiveContextPayload): string[] {
    const signalText = [
      ...contextPayload.openTabs.map(entry => this.toTrimmedString(entry.title) ?? ''),
      ...contextPayload.openWindows.map(entry => this.toTrimmedString(entry.windowName) ?? ''),
      ...contextPayload.tabContentSnippets.map(entry => this.toTrimmedString(entry.snippet) ?? ''),
    ]
      .filter(Boolean)
      .join(' \n ')
      .toLowerCase();

    const phrases: string[] = [];
    const recipientName = this.extractLikelyPersonName(contextPayload);

    if (/\b(api key|apikey|token|oauth|authentication|auth)\b/.test(signalText)) {
      if (/\b(implement|implementation|finish|todo|wip|in progress)\b/.test(signalText)) {
        phrases.push('Finish API key implementation and run auth regression tests');
      } else {
        phrases.push('Implement API key validation and harden token handling');
      }
    }
    if (/\b(bug|error|failing|exception|stack trace|regression)\b/.test(signalText)) {
      phrases.push('Fix the failing flow and add a targeted regression test');
    }
    if (/\b(test|unit test|integration test|e2e|coverage)\b/.test(signalText)) {
      phrases.push('Add focused tests for the implementation currently in progress');
    }
    if (/\b(pull request|pr review|code review)\b/.test(signalText)) {
      phrases.push('Review the open pull request and apply requested code changes');
    }
    if (/\b(release|deploy|deployment|production)\b/.test(signalText)) {
      phrases.push('Prepare deployment steps and validate production safeguards');
    }
    if (/\b(automation)\b/.test(signalText) && /\b(permission|permissions)\b/.test(signalText)) {
      if (/\bcodex\b/.test(signalText)) {
        phrases.push('Test automation permissions implemented by Codex across key workflows');
      } else {
        phrases.push('Test automation permissions across the current critical workflows');
      }
    }
    if (/\b(reply|message|email|dm|chat)\b/.test(signalText)) {
      if (recipientName) {
        phrases.push(`Send a reply to ${recipientName} with implementation status`);
      } else {
        phrases.push('Send a detailed status reply in the active conversation thread');
      }
    }

    return this.normalizePhrases(phrases, MAX_LIMIT);
  }

  private extractLikelyPersonName(contextPayload: ProactiveContextPayload): string | null {
    const signals = [
      ...contextPayload.openTabs.map(entry => this.toTrimmedString(entry.title) ?? ''),
      ...contextPayload.openWindows.map(entry => this.toTrimmedString(entry.windowName) ?? ''),
      ...contextPayload.tabContentSnippets.map(entry => this.toTrimmedString(entry.snippet) ?? ''),
    ].filter(Boolean);

    const contextualPattern =
      /\b(?:reply|message|email|dm|chat|send)\s+(?:to|for)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/;
    for (const signal of signals) {
      const contextualMatch = signal.match(contextualPattern);
      const contextualCandidate = contextualMatch?.[1]?.trim();
      if (
        contextualCandidate &&
        !GENERIC_PERSON_STOPWORDS.has(contextualCandidate.split(/\s+/)[0] ?? '')
      ) {
        return contextualCandidate;
      }
    }

    const broadPattern = /\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/g;
    for (const signal of signals) {
      const matches = signal.matchAll(broadPattern);
      for (const match of matches) {
        const candidate = match[1]?.trim();
        if (!candidate) {
          continue;
        }
        const first = candidate.split(/\s+/)[0] ?? '';
        if (GENERIC_PERSON_STOPWORDS.has(first)) {
          continue;
        }
        return candidate;
      }
    }

    return null;
  }

  private buildSnippetDrivenFallback(snippet: string): string {
    const lower = snippet.toLowerCase();
    if (/\b(api key|apikey|token|oauth|auth)\b/.test(lower)) {
      return 'Finish API key implementation and verify authentication end to end';
    }
    if (/\b(automation)\b/.test(lower) && /\b(permission|permissions)\b/.test(lower)) {
      if (/\bcodex\b/.test(lower)) {
        return 'Test automation permissions implemented by Codex across critical flows';
      }
      return 'Test automation permissions across critical product workflows';
    }
    if (/\b(reply|message|email|dm|chat)\b/.test(lower)) {
      return 'Draft and send the pending reply with concrete implementation details';
    }
    if (/\b(pr|pull request|review)\b/.test(lower)) {
      return 'Review the open pull request and address requested fixes';
    }
    return `Execute "${this.compactLabel(snippet, 56)}" and validate the result`;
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
    if (words.length < 5 || words.length > 20) {
      return false;
    }
    const singleLetterWords = words.filter(word => word.length === 1).length;
    if (singleLetterWords > 1) {
      return false;
    }
    const lower = value.toLowerCase();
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
      return await this.toolsProviderService.executeTool(toolId, args as Record<string, any>, context);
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
