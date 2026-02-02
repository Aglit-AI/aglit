import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
  AgentConfig,
  AgentExamplePhrase,
  AgentScenario,
  CallToolResult,
  ToolId,
  normalizeExamplePhraseList,
  sanitizeBugReports,
  SessionBugReport,
} from '@aglit-ai/types';
import { inject, singleton, delay } from 'tsyringe';

import { emitEventToSession } from '../chat/chat-orchestrator-service';
import { ChatHistoryService, readSessionConfig } from '../chat/chat-history-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { normalizeSampleUtterances } from '../tool/sample-utterance-matching-service';
import { resolveToolDirectory } from '../tool/shared/tool-filesystem';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { LocalToolsProviderService } from '../tool/local-tools-provider-service';
import { AgentManagementService } from './agent-management-service';
import { AgentScenarioService } from './agent-scenario-service';
import { readAgentMemories, writeAgentMemories } from './agent-memory-storage';
import { writeSuggestedPhrases } from './agent-suggested-phrases-storage';
import { SystemSettingsService } from '../system-settings-service';
import { EvaluationStorageService } from './evaluation-storage-service';

const LEARNING_DB_NAME = 'agent-learning';
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const TOOL_FIX_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_EXAMPLE_PHRASES = 3;
const MAX_INTRO_PHRASES = 2;
const MAX_SHORTCUTS_PER_TOOL = 4;
const MAX_SCENARIOS = 2;
const MAX_CUSTOM_TOOLS = 2;
const MAX_CONTEXT_MESSAGES = 24;
const MAX_TOOL_SUMMARY = 16;
const MAX_LEARNING_PROPOSALS = 50;

interface PendingLearningSession {
  agentId: string;
  sessionId: string;
  recordedAt: string;
  summary?: string;
  finalMessage?: string;
  feedback?: string;
  overallScore?: number;
  subscores?: Record<string, unknown>;
  memories?: string;
  followUpSuggestions?: string[];
  bugs?: SessionBugReport[];
  suggestedExamplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  suggestedIntroductionPhrase?: string;
}

type PendingLearningSessionInput = Omit<PendingLearningSession, 'recordedAt'>;

interface AgentLearningQueue {
  pendingSessions: Record<string, PendingLearningSession>;
  processedSessions: Record<string, string>;
}

interface ShortcutSuggestion {
  toolId: string;
  utterances: string[];
  spokenOverview?: string;
}

interface LearningEvaluationOutput {
  summary?: string;
  feedback?: string;
  overallScore?: number;
  subscores?: Record<string, number>;
  followUpSuggestions?: string[];
  bugs?: SessionBugReport[];
}

interface LearningToolProposal {
  name?: string;
  description?: string;
  categories?: string[];
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  script?: string;
  useTemplate?: 'typescript' | 'bash';
  sampleUtterances?: string[];
  appId?: string;
  website?: string;
}

interface LearningOutput {
  memory?: string;
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  introductionPhrases?: string[];
  shortcuts?: ShortcutSuggestion[];
  scenarios?: AgentScenario[];
  evaluation?: LearningEvaluationOutput;
  customTools?: LearningToolProposal[];
}

interface LearningProposalsFile {
  agents: AgentLearningProposal[];
  tools: ToolLearningProposal[];
  updatedAt?: string;
}

interface AgentLearningProposal {
  id: string;
  agentId: string;
  agentName?: string;
  sessionId?: string;
  createdAt: string;
  summary?: string;
  memory?: string;
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  introductionPhrases?: string[];
  shortcuts?: ShortcutSuggestion[];
  scenarios?: Array<{ id: string; name: string; description?: string }>;
}

interface ToolLearningProposal extends LearningToolProposal {
  id: string;
  agentId: string;
  agentName?: string;
  sessionId?: string;
  createdAt: string;
  sampleUtterances?: string[];
}

interface ToolFailureRecord {
  agentId: string;
  sessionId?: string;
  toolId: string;
  toolName: string;
  toolDisplayName?: string;
  toolDescription?: string;
  toolArgs?: Record<string, any>;
  errorMessage: string;
  toolReason?: string | null;
}

@singleton()
export class AgentLearningService {
  private intervalHandle: NodeJS.Timeout | null = null;
  private processing = false;
  private queueCache = new Map<string, AgentLearningQueue>();
  private toolFixInFlight = new Set<string>();
  private toolFixLastAttempt = new Map<string, number>();
  private immediateProcessingScheduled = false;

  constructor(
    @inject(delay(() => AgentManagementService)) private agentService: AgentManagementService,
    @inject(delay(() => ChatHistoryService)) private chatHistoryService: ChatHistoryService,
    @inject(delay(() => ToolsProviderService)) private toolsProvider: ToolsProviderService,
    @inject(delay(() => LocalToolsProviderService))
    private localToolsProvider: LocalToolsProviderService,
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject(delay(() => AgentScenarioService)) private scenarioService?: AgentScenarioService,
    @inject(delay(() => EvaluationStorageService))
    private evaluationService?: EvaluationStorageService,
    @inject(delay(() => SystemSettingsService))
    private systemSettingsService?: SystemSettingsService
  ) {}

  start(): void {
    if (this.intervalHandle) {
      return;
    }

    const intervalMsRaw = process.env.AGLIT_AGENT_LEARNING_INTERVAL_MS;
    const intervalMs = intervalMsRaw ? Number(intervalMsRaw) : DEFAULT_INTERVAL_MS;
    const normalizedInterval =
      Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_INTERVAL_MS;

    this.intervalHandle = setInterval(() => {
      void this.processPendingSessions();
    }, normalizedInterval);
  }

  stop(): void {
    if (!this.intervalHandle) {
      return;
    }
    clearInterval(this.intervalHandle);
    this.intervalHandle = null;
  }

  private scheduleImmediateProcessing(): void {
    if (this.immediateProcessingScheduled) {
      return;
    }
    this.immediateProcessingScheduled = true;
    setTimeout(() => {
      this.immediateProcessingScheduled = false;
      void this.processPendingSessions();
    }, 0);
  }

  async recordFinalizedSession(entry: PendingLearningSessionInput): Promise<void> {
    const agentConfig = await this.safeGetAgent(entry.agentId);
    if (!agentConfig || agentConfig.memoryEnabled === false) {
      return;
    }

    const queue = await this.loadQueue(entry.agentId);
    if (queue.processedSessions[entry.sessionId]) {
      return;
    }

    queue.pendingSessions[entry.sessionId] = {
      ...entry,
      recordedAt: new Date().toISOString(),
    };

    await this.saveQueue(entry.agentId, queue);
    this.scheduleImmediateProcessing();
  }

  async processPendingSessions(): Promise<void> {
    if (this.processing) {
      return;
    }

    this.processing = true;
    try {
      const agentIds = this.agentService.getAllAgentIds();
      for (const agentId of agentIds) {
        const queue = await this.loadQueue(agentId);
        const pendingEntries = Object.values(queue.pendingSessions);
        if (pendingEntries.length === 0) {
          continue;
        }

        const agentConfig = await this.safeGetAgent(agentId);
        if (!agentConfig || agentConfig.memoryEnabled === false) {
          queue.pendingSessions = {};
          await this.saveQueue(agentId, queue);
          continue;
        }

        let updated = false;
        for (const entry of pendingEntries) {
          if (queue.processedSessions[entry.sessionId]) {
            delete queue.pendingSessions[entry.sessionId];
            updated = true;
            continue;
          }

          try {
            const learningUpdates = await this.processSessionLearning(agentConfig, entry);
            if (learningUpdates.applied) {
              emitEventToSession(entry.sessionId, {
                type: 'agent_learning_updated',
                agentId: agentId,
                sessionId: entry.sessionId,
                updates: learningUpdates.updates,
                timestamp: new Date().toISOString(),
              });
            }
          } catch (error) {
            console.warn(`⚠️ [AgentLearning] Failed to process session ${entry.sessionId}:`, error);
          }

          queue.processedSessions[entry.sessionId] = new Date().toISOString();
          delete queue.pendingSessions[entry.sessionId];
          updated = true;
        }

        if (updated) {
          await this.saveQueue(agentId, queue);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  async handleToolFailure(failure: ToolFailureRecord): Promise<void> {
    if (!failure.toolId || !failure.toolName) {
      return;
    }
    if (!failure.sessionId) {
      return;
    }
    const sessionId = failure.sessionId.trim();
    if (!sessionId || sessionId.toLowerCase() === 'hidden') {
      return;
    }
    const sessionPath = path.join(
      this.storageManager.userDataPath,
      'agents',
      failure.agentId,
      'sessions',
      sessionId
    );
    const config = readSessionConfig(sessionPath);
    const learningEligible =
      config?.userInitiated === true &&
      typeof config?.respondedAt === 'string' &&
      config.respondedAt.trim().length > 0 &&
      config.hiddenUntilUserMessage !== true;
    if (!learningEligible) {
      return;
    }

    const key = `${failure.agentId}:${failure.toolId}`;
    if (this.toolFixInFlight.has(key)) {
      return;
    }

    const lastAttempt = this.toolFixLastAttempt.get(key) ?? 0;
    if (Date.now() - lastAttempt < TOOL_FIX_COOLDOWN_MS) {
      return;
    }

    this.toolFixLastAttempt.set(key, Date.now());
    this.toolFixInFlight.add(key);
    try {
      await this.attemptToolFix(failure);
    } catch (error) {
      console.warn('⚠️ [AgentLearning] Tool auto-fix failed:', error);
    } finally {
      this.toolFixInFlight.delete(key);
    }
  }

  private async attemptToolFix(failure: ToolFailureRecord): Promise<void> {
    const customTool =
      (await this.localToolsProvider.findCustomTool(failure.toolId).catch(() => null)) ??
      (await this.localToolsProvider.findCustomTool(failure.toolName).catch(() => null));
    const toolBody = customTool?.tool?.body;
    if (!customTool) {
      return;
    }

    const toolId = customTool.id || failure.toolId;
    const entryPoint =
      toolBody &&
      typeof toolBody === 'object' &&
      'filePath' in toolBody &&
      typeof (toolBody as { filePath?: unknown }).filePath === 'string'
        ? (toolBody as { filePath: string }).filePath
        : 'main.sh';
    const toolDir = resolveToolDirectory(toolId);
    if (!toolDir) {
      return;
    }

    const absolutePath = path.join(toolDir, entryPoint);
    let currentContent = '';
    try {
      currentContent = await fs.readFile(absolutePath, 'utf-8');
    } catch {
      return;
    }

    const agentConfig = await this.safeGetAgent(failure.agentId);
    if (!agentConfig) {
      return;
    }

    const prompt = this.buildToolFixPrompt({
      toolId,
      toolName: failure.toolName,
      toolDisplayName: failure.toolDisplayName,
      toolDescription: failure.toolDescription,
      toolArgs: failure.toolArgs,
      errorMessage: failure.errorMessage,
      entryPoint,
      currentContent,
      toolReason: failure.toolReason,
    });

    const fixResult = await this.requestLearningOutput(agentConfig, prompt, 'tool-fix');
    const parsed = this.parseLearningJson<{ action?: string; updatedContent?: string }>(fixResult);
    if (!parsed || parsed.action !== 'update' || typeof parsed.updatedContent !== 'string') {
      return;
    }

    const updatedContent = parsed.updatedContent.trim();
    if (!updatedContent) {
      return;
    }

    await fs.writeFile(absolutePath, `${updatedContent}\n`, 'utf-8');

    if (failure.sessionId) {
      emitEventToSession(failure.sessionId, {
        type: 'agent_learning_updated',
        agentId: failure.agentId,
        sessionId: failure.sessionId,
        updates: { toolFix: toolId },
        timestamp: new Date().toISOString(),
      });
    }
  }

  private async processSessionLearning(
    agentConfig: AgentConfig,
    entry: PendingLearningSession
  ): Promise<{ applied: boolean; updates: Record<string, unknown> }> {
    const conversation = await this.chatHistoryService.getConversationById(
      entry.sessionId,
      entry.agentId
    );

    if (!conversation) {
      return { applied: false, updates: {} };
    }

    const customToolsUsed = await this.getCustomToolsUsed(conversation.toolExecutions || []);

    const prompt = this.buildLearningPrompt({
      agent: agentConfig,
      conversation,
      entry,
      customToolsUsed,
    });

    const learningResult = await this.requestLearningOutput(
      agentConfig,
      prompt,
      'session-learning'
    );
    let output = this.parseLearningJson<LearningOutput>(learningResult) ?? {};

    if (Object.keys(output).length === 0) {
      output = this.buildFallbackLearningOutput(entry) ?? {};
    }

    await this.recordLearningProposals(agentConfig, entry, output);

    const updates: Record<string, unknown> = {};

    const customToolUpdates = await this.applyCustomToolUpdates(agentConfig, output.customTools);

    const updatedExamplePhrases = this.mergeExamplePhrases(
      agentConfig.examplePhrases,
      output.examplePhrases
    );

    const updatedIntroductionPhrases = this.mergeIntroductionPhrases(
      agentConfig.introductionPhrases,
      output.introductionPhrases
    );

    const shortcutSuggestions = [
      ...(output.shortcuts || []),
      ...(customToolUpdates.shortcuts || []),
    ];

    const toolContextUpdates = this.mergeShortcutContexts(agentConfig, shortcutSuggestions, [
      ...customToolsUsed.map(tool => tool.id),
      ...customToolUpdates.createdToolIds,
    ]);

    const scenarioUpdates = await this.applyScenarioUpdates(agentConfig.id, output.scenarios);

    const needsAgentUpdate =
      updatedExamplePhrases.changed ||
      updatedIntroductionPhrases.changed ||
      toolContextUpdates.changed ||
      customToolUpdates.changed;

    if (needsAgentUpdate) {
      const updatePayload: Partial<AgentConfig> = {};
      if (updatedExamplePhrases.changed) {
        updatePayload.examplePhrases = updatedExamplePhrases.value;
        updates.examplePhrases = updatedExamplePhrases.value.length;
      }
      if (updatedIntroductionPhrases.changed) {
        updatePayload.introductionPhrases = updatedIntroductionPhrases.value;
        updates.introductionPhrases = updatedIntroductionPhrases.value.length;
      }
      if (toolContextUpdates.changed) {
        updatePayload.toolIdToAgentSpecificToolContext = toolContextUpdates.value;
        updates.shortcuts = toolContextUpdates.count;
      }
      if (customToolUpdates.changed) {
        updatePayload.toolIds = customToolUpdates.toolIds;
        updates.customTools = customToolUpdates.created;
      }

      try {
        await this.agentService.updateAgent(agentConfig.id, updatePayload);
      } catch (error) {
        console.warn('⚠️ [AgentLearning] Failed to persist agent updates:', error);
      }
    }

    if (scenarioUpdates > 0) {
      updates.scenarios = scenarioUpdates;
    }

    const evaluationStored = await this.applyEvaluationUpdates(
      agentConfig,
      entry,
      output.evaluation,
      conversation,
      customToolsUsed
    );
    if (evaluationStored) {
      updates.evaluation = true;
    }

    const suggested = this.buildSuggestedPhrasesPayload(output, entry);
    if (Object.keys(suggested).length > 0) {
      await writeSuggestedPhrases(agentConfig.id, suggested);
      updates.suggestedPhrases = true;
    }

    if (
      typeof output.memory === 'string' &&
      output.memory.trim().length > 0 &&
      (!entry.memories || entry.memories.trim().length === 0)
    ) {
      const memory = output.memory.trim();
      const existing = await readAgentMemories(agentConfig.id);
      if (existing?.trim() !== memory) {
        try {
          await writeAgentMemories(agentConfig.id, memory);
          updates.memories = true;
        } catch (error) {
          console.warn('⚠️ [AgentLearning] Failed to store memory:', error);
        }
      }
    }

    return { applied: Object.keys(updates).length > 0, updates };
  }

  private async applyCustomToolUpdates(
    agentConfig: AgentConfig,
    proposals?: LearningToolProposal[]
  ): Promise<{
    toolIds: ToolId[];
    createdToolIds: ToolId[];
    shortcuts: ShortcutSuggestion[];
    created: number;
    changed: boolean;
  }> {
    const existingToolIds = Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds : [];
    if (!proposals || proposals.length === 0) {
      return {
        toolIds: existingToolIds,
        createdToolIds: [],
        shortcuts: [],
        created: 0,
        changed: false,
      };
    }

    return {
      toolIds: existingToolIds,
      createdToolIds: [],
      shortcuts: [],
      created: 0,
      changed: false,
    };
  }

  private async recordLearningProposals(
    agentConfig: AgentConfig,
    entry: PendingLearningSession,
    output: LearningOutput
  ): Promise<void> {
    try {
      const now = new Date().toISOString();
      const agentProposal = this.buildAgentLearningProposal(agentConfig, entry, output, now);
      const toolProposals = this.normalizeToolProposals(output.customTools).map(proposal => ({
        ...proposal,
        id: randomUUID(),
        agentId: agentConfig.id,
        agentName: agentConfig.name,
        sessionId: entry.sessionId,
        createdAt: now,
      }));

      if (!agentProposal && toolProposals.length === 0) {
        return;
      }

      const stored = await this.loadLearningProposals();
      const updatedAgents = agentProposal ? [agentProposal, ...stored.agents] : stored.agents;
      const updatedTools =
        toolProposals.length > 0 ? [...toolProposals, ...stored.tools] : stored.tools;

      const next: LearningProposalsFile = {
        agents: updatedAgents.slice(0, MAX_LEARNING_PROPOSALS),
        tools: updatedTools.slice(0, MAX_LEARNING_PROPOSALS),
        updatedAt: now,
      };

      await this.writeLearningProposalsFile(next);
    } catch (error) {
      console.warn('⚠️ [AgentLearning] Failed to store learning proposals:', error);
    }
  }

  private buildAgentLearningProposal(
    agentConfig: AgentConfig,
    entry: PendingLearningSession,
    output: LearningOutput,
    createdAt: string
  ): AgentLearningProposal | null {
    const memory =
      typeof output.memory === 'string' && output.memory.trim().length > 0
        ? output.memory.trim()
        : undefined;
    const examplePhrases = normalizeExamplePhraseList(output.examplePhrases || []).slice(
      0,
      MAX_EXAMPLE_PHRASES
    );
    const introductionPhrases = (output.introductionPhrases || [])
      .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
      .filter(Boolean)
      .slice(0, MAX_INTRO_PHRASES);
    const shortcuts = (output.shortcuts || [])
      .map(shortcut => {
        if (!shortcut?.toolId) {
          return null;
        }
        const utterances = normalizeSampleUtterances(shortcut.utterances).map(
          config => config.utterance
        );
        if (utterances.length === 0) {
          return null;
        }
        const spokenOverview =
          typeof shortcut.spokenOverview === 'string' ? shortcut.spokenOverview.trim() : undefined;
        return {
          toolId: shortcut.toolId,
          utterances,
          ...(spokenOverview ? { spokenOverview } : {}),
        };
      })
      .filter(Boolean) as ShortcutSuggestion[];
    const scenarios = (output.scenarios || [])
      .map(scenario => {
        if (!scenario?.id || !scenario?.name) {
          return null;
        }
        return {
          id: scenario.id,
          name: scenario.name,
          description:
            typeof scenario.description === 'string' && scenario.description.trim()
              ? scenario.description.trim()
              : undefined,
        };
      })
      .filter(Boolean)
      .slice(0, MAX_SCENARIOS) as Array<{ id: string; name: string; description?: string }>;
    const summary =
      typeof entry.summary === 'string' && entry.summary.trim().length > 0
        ? entry.summary.trim()
        : undefined;

    if (
      !memory &&
      examplePhrases.length === 0 &&
      introductionPhrases.length === 0 &&
      shortcuts.length === 0 &&
      scenarios.length === 0 &&
      !summary
    ) {
      return null;
    }

    return {
      id: randomUUID(),
      agentId: agentConfig.id,
      agentName: agentConfig.name,
      sessionId: entry.sessionId,
      createdAt,
      summary,
      memory,
      examplePhrases: examplePhrases.length > 0 ? examplePhrases : undefined,
      introductionPhrases: introductionPhrases.length > 0 ? introductionPhrases : undefined,
      shortcuts: shortcuts.length > 0 ? shortcuts : undefined,
      scenarios: scenarios.length > 0 ? scenarios : undefined,
    };
  }

  private normalizeToolProposals(proposals?: LearningToolProposal[]): LearningToolProposal[] {
    if (!Array.isArray(proposals) || proposals.length === 0) {
      return [];
    }

    const normalized: LearningToolProposal[] = [];
    const seenNames = new Set<string>();

    for (const proposal of proposals.slice(0, MAX_CUSTOM_TOOLS)) {
      const name = typeof proposal.name === 'string' ? proposal.name.trim() : '';
      const description =
        typeof proposal.description === 'string' ? proposal.description.trim() : '';
      const categories = Array.isArray(proposal.categories)
        ? proposal.categories.filter(value => typeof value === 'string' && value.trim().length > 0)
        : [];
      const inputSchema =
        proposal.inputSchema && typeof proposal.inputSchema === 'object'
          ? (proposal.inputSchema as Record<string, unknown>)
          : null;
      const outputSchema =
        proposal.outputSchema && typeof proposal.outputSchema === 'object'
          ? (proposal.outputSchema as Record<string, unknown>)
          : null;

      if (!name || !description || categories.length === 0 || !inputSchema || !outputSchema) {
        continue;
      }

      const normalizedName = name.toLowerCase();
      if (seenNames.has(normalizedName)) {
        continue;
      }
      seenNames.add(normalizedName);

      const sampleUtterances = normalizeSampleUtterances(proposal.sampleUtterances).map(
        entry => entry.utterance
      );
      const entry: LearningToolProposal = {
        name,
        description,
        categories,
        inputSchema,
        outputSchema,
        useTemplate: proposal.useTemplate === 'typescript' ? 'typescript' : 'bash',
      };
      if (typeof proposal.script === 'string' && proposal.script.trim()) {
        entry.script = proposal.script.trim();
      }
      if (sampleUtterances.length > 0) {
        entry.sampleUtterances = sampleUtterances;
      }
      if (typeof proposal.appId === 'string' && proposal.appId.trim()) {
        entry.appId = proposal.appId.trim();
      }
      if (typeof proposal.website === 'string' && proposal.website.trim()) {
        entry.website = proposal.website.trim();
      }

      normalized.push(entry);
    }

    return normalized;
  }

  private async loadLearningProposals(): Promise<LearningProposalsFile> {
    const proposalsPath = this.getLearningProposalsPath();
    try {
      const raw = await fs.readFile(proposalsPath, 'utf8');
      const parsed = JSON.parse(raw) as LearningProposalsFile;
      return {
        agents: Array.isArray(parsed.agents) ? parsed.agents : [],
        tools: Array.isArray(parsed.tools) ? parsed.tools : [],
        updatedAt: parsed.updatedAt,
      };
    } catch {
      return { agents: [], tools: [], updatedAt: new Date().toISOString() };
    }
  }

  private async writeLearningProposalsFile(data: LearningProposalsFile): Promise<void> {
    const proposalsPath = this.getLearningProposalsPath();
    await fs.mkdir(path.dirname(proposalsPath), { recursive: true });
    await fs.writeFile(proposalsPath, JSON.stringify(data, null, 2), 'utf8');
  }

  private getLearningProposalsPath(): string {
    const baseDir = this.storageManager.userDataPath;
    return path.join(baseDir, 'learning', 'proposals.json');
  }

  private async applyEvaluationUpdates(
    agentConfig: AgentConfig,
    entry: PendingLearningSession,
    evaluation: LearningEvaluationOutput | undefined,
    conversation: any,
    customToolsUsed: Array<{ id: string; name: string; description?: string }>
  ): Promise<boolean> {
    if (!this.evaluationService) {
      return false;
    }

    const evaluationSummary =
      (typeof evaluation?.summary === 'string' ? evaluation.summary.trim() : '') ||
      (typeof entry.summary === 'string' ? entry.summary.trim() : '') ||
      '';
    const evaluationFeedback =
      (typeof evaluation?.feedback === 'string' ? evaluation.feedback.trim() : '') ||
      (typeof entry.feedback === 'string' ? entry.feedback.trim() : '') ||
      evaluationSummary ||
      (typeof entry.finalMessage === 'string' ? entry.finalMessage.trim() : '');

    if (!evaluationFeedback) {
      return false;
    }

    const normalizedScore = this.normalizeOverallScore(
      evaluation?.overallScore ?? entry.overallScore
    );

    const subscores =
      evaluation?.subscores && typeof evaluation.subscores === 'object'
        ? evaluation.subscores
        : entry.subscores && typeof entry.subscores === 'object'
          ? entry.subscores
          : undefined;

    const followUpSuggestions = this.sanitizeFollowUpSuggestions(
      evaluation?.followUpSuggestions ?? entry.followUpSuggestions
    );

    const bugNormalization = sanitizeBugReports(evaluation?.bugs ?? entry.bugs, {
      required: false,
    });
    const bugs = bugNormalization.error ? undefined : bugNormalization.bugs;

    const toolsUsedCount = Array.isArray(conversation?.toolExecutions)
      ? conversation.toolExecutions.length
      : customToolsUsed.length;
    const startedAt = conversation?.startTime ? new Date(conversation.startTime).getTime() : null;
    const endedAt = conversation?.lastActivity
      ? new Date(conversation.lastActivity).getTime()
      : null;
    const sessionDurationSeconds =
      typeof startedAt === 'number' && typeof endedAt === 'number' && endedAt >= startedAt
        ? Math.round((endedAt - startedAt) / 1000)
        : undefined;

    const providerSettings = conversation?.sessionContext?.providerSettings;
    const metadata: Record<string, any> = {
      summary: evaluationSummary || undefined,
      agentId: agentConfig.id,
      sessionId: entry.sessionId,
      provider: providerSettings?.chatProvider,
      model: providerSettings?.chatModel,
      toolsUsedCount,
      bugs,
    };

    if (normalizedScore !== undefined) {
      metadata.overallScore = normalizedScore;
    }
    if (subscores) {
      metadata.subscores = subscores;
    }
    if (followUpSuggestions.length > 0) {
      metadata.followUpSuggestions = followUpSuggestions;
    }
    if (typeof sessionDurationSeconds === 'number') {
      metadata.sessionDurationSeconds = sessionDurationSeconds;
    }

    try {
      await this.evaluationService.submitEvaluation(agentConfig.id, evaluationFeedback, metadata);
      return true;
    } catch (error) {
      console.warn('⚠️ [AgentLearning] Failed to submit evaluation:', error);
      return false;
    }
  }

  private buildLearningPrompt(params: {
    agent: AgentConfig;
    conversation: any;
    entry: PendingLearningSession;
    customToolsUsed: Array<{ id: string; name: string; description?: string }>;
  }): string {
    const { agent, conversation, entry, customToolsUsed } = params;
    const messageSlice = (conversation.messages || []).slice(-MAX_CONTEXT_MESSAGES);
    const toolSlice = (conversation.toolExecutions || []).slice(-MAX_TOOL_SUMMARY);

    const messageText = messageSlice
      .map((message: any) => {
        const role = message.role || 'assistant';
        const content = typeof message.content === 'string' ? message.content.trim() : '';
        if (!content) {
          return null;
        }
        return `${role.toUpperCase()}: ${content}`;
      })
      .filter(Boolean)
      .join('\n');

    const toolText = toolSlice
      .map((tool: any) => {
        const toolName = tool.toolName || tool.name || '';
        const args = tool.arguments ? JSON.stringify(tool.arguments) : '';
        return toolName ? `- ${toolName}${args ? ` args=${args}` : ''}` : null;
      })
      .filter(Boolean)
      .join('\n');

    const toolCatalog = customToolsUsed
      .map(tool => `- ${tool.id}: ${tool.description || tool.name || ''}`)
      .join('\n');

    return [
      'You are the Agent Learning Service. Use the session data below to propose durable updates.',
      'Return JSON ONLY, no markdown.',
      'Output schema:',
      '{',
      '  "memory": string | undefined,',
      '  "evaluation": {',
      '    "summary"?: string,',
      '    "feedback"?: string,',
      '    "overallScore"?: number,',
      '    "subscores"?: Record<string, number>,',
      '    "followUpSuggestions"?: string[],',
      '    "bugs"?: [{ "name": string, "description": string, "date": string, "stacktrace": string }]',
      '  } | undefined,',
      '  "customTools": [{',
      '    "name": string,',
      '    "description": string,',
      '    "categories": string[],',
      '    "inputSchema": object,',
      '    "outputSchema": object,',
      '    "script"?: string,',
      '    "useTemplate"?: "bash" | "typescript",',
      '    "sampleUtterances"?: string[],',
      '    "appId"?: string,',
      '    "website"?: string',
      '  }] | undefined,',
      '  "examplePhrases": [{ "phrase": string, "tags"?: string[] }] | undefined,',
      '  "introductionPhrases": string[] | undefined,',
      '  "shortcuts": [{ "toolId": string, "utterances": string[], "spokenOverview"?: string }] | undefined,',
      '  "scenarios": [{ "id": string, "name": string, "description"?: string, "toolId"?: string, "entryPoint"?: string, "variables"?: Record<string,string> }] | undefined',
      '}',
      '',
      `Agent: ${agent.name || agent.id}`,
      entry.summary ? `Session summary: ${entry.summary}` : null,
      entry.finalMessage ? `Final message: ${entry.finalMessage}` : null,
      entry.feedback ? `Feedback: ${entry.feedback}` : null,
      messageText ? `Conversation:\n${messageText}` : null,
      toolText ? `Tools used:\n${toolText}` : null,
      customToolsUsed.length > 0
        ? `Available custom tools for shortcuts/scenarios:\n${toolCatalog}`
        : 'Available custom tools for shortcuts/scenarios: none',
      `Constraints: examplePhrases <= ${MAX_EXAMPLE_PHRASES}, introductionPhrases <= ${MAX_INTRO_PHRASES}, shortcuts per tool <= ${MAX_SHORTCUTS_PER_TOOL}, scenarios <= ${MAX_SCENARIOS}, customTools <= ${MAX_CUSTOM_TOOLS}.`,
      'Only propose shortcuts/scenarios for tools listed above or newly proposed tools.',
      'Only propose a new custom tool when the session reveals a repeatable workflow.',
      'Do not include testArgs or attempt to execute tools.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private buildToolFixPrompt(params: {
    toolId: string;
    toolName: string;
    toolDisplayName?: string;
    toolDescription?: string;
    toolArgs?: Record<string, any>;
    errorMessage: string;
    entryPoint: string;
    currentContent: string;
    toolReason?: string | null;
  }): string {
    const args = params.toolArgs ? JSON.stringify(params.toolArgs) : '{}';
    return [
      'You are a tool fixer. A custom tool failed; propose an updated entrypoint file.',
      'Return JSON ONLY:',
      '{ "action": "update" | "skip", "updatedContent"?: string }',
      '',
      `Tool ID: ${params.toolId}`,
      `Tool Name: ${params.toolDisplayName || params.toolName}`,
      params.toolDescription ? `Description: ${params.toolDescription}` : null,
      params.toolReason ? `Tool reason: ${params.toolReason}` : null,
      `Last arguments: ${args}`,
      `Error: ${params.errorMessage}`,
      `Entrypoint: ${params.entryPoint}`,
      'Current file content:',
      params.currentContent,
      'If you can fix the failure, return action="update" and include the full updated file content.',
      'If the failure is unrelated to code changes, return action="skip".',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private async requestLearningOutput(
    agentConfig: AgentConfig,
    prompt: string,
    taskLabel: string
  ): Promise<CallToolResult> {
    const mockResponse = await this.getMockLearningResponse(taskLabel);
    if (mockResponse) {
      return mockResponse;
    }

    const ephemeralAgentId = `agent-learning-${taskLabel}-${agentConfig.id}-${Date.now()}`;
    const hiddenAgent = this.agentService.registerEphemeralAgent(
      {
        id: ephemeralAgentId,
        name: 'Agent Learning',
        hidden: true,
        toolIds: [],
        systemPrompt: 'Respond only with JSON as instructed.',
        providerSettings: agentConfig.providerSettings,
      },
      { ttlMs: 5 * 60 * 1000 }
    );

    return this.toolsProvider.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message: prompt,
        agentId: hiddenAgent.id,
        await_response: true,
      },
      {
        id: `agent-learning:${taskLabel}:${Date.now()}`,
        agentId: hiddenAgent.id,
        sessionId: '',
      }
    );
  }

  private async getMockLearningResponse(taskLabel: string): Promise<CallToolResult | null> {
    const envKey =
      taskLabel === 'tool-fix'
        ? 'AGLIT_AGENT_LEARNING_TOOL_FIX_RESPONSE'
        : 'AGLIT_AGENT_LEARNING_SESSION_RESPONSE';
    const mockText = process.env[envKey];
    if (!mockText) {
      const settingKey =
        taskLabel === 'tool-fix' ? 'agentLearningToolFixResponse' : 'agentLearningSessionResponse';
      if (!this.systemSettingsService) {
        return null;
      }
      const stored = await this.systemSettingsService.getSetting<string | undefined>(settingKey);
      if (typeof stored !== 'string' || stored.trim().length === 0) {
        return null;
      }
      return {
        content: [{ type: 'text', text: stored }],
        isError: false,
      };
    }
    return {
      content: [{ type: 'text', text: mockText }],
      isError: false,
    };
  }

  private parseLearningJson<T>(result: CallToolResult): T | null {
    const contentArray = Array.isArray(result.content) ? result.content : [];
    const firstContent = contentArray[0] as { type?: string; text?: string } | undefined;
    const resultText = firstContent?.type === 'text' && firstContent?.text ? firstContent.text : '';
    if (!resultText) {
      return null;
    }

    try {
      const jsonMatch = resultText.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return null;
      }
      return JSON.parse(jsonMatch[0]) as T;
    } catch {
      return null;
    }
  }

  private buildFallbackLearningOutput(entry: PendingLearningSession): LearningOutput | null {
    const examplePhrases = Array.isArray(entry.suggestedExamplePhrases)
      ? entry.suggestedExamplePhrases
      : undefined;
    const introductionPhrases = entry.suggestedIntroductionPhrase
      ? [entry.suggestedIntroductionPhrase]
      : undefined;

    if (!examplePhrases && !introductionPhrases) {
      return null;
    }

    return {
      examplePhrases,
      introductionPhrases,
    };
  }

  private normalizeOverallScore(score: unknown): number | undefined {
    if (score === undefined || score === null || score === '') {
      return undefined;
    }

    let normalized = Number(score);
    if (!Number.isFinite(normalized)) {
      return undefined;
    }

    if (normalized > 1) {
      normalized = normalized / 100;
    }

    return Math.max(0, Math.min(1, normalized));
  }

  private sanitizeFollowUpSuggestions(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }
    const seen = new Set<string>();
    const normalized: string[] = [];

    value.forEach(entry => {
      if (typeof entry !== 'string') {
        return;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        return;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      normalized.push(trimmed);
    });

    return normalized.slice(0, 3);
  }

  private mergeExamplePhrases(
    existing: AgentExamplePhrase[] | undefined,
    incoming?: Array<{ phrase: string; tags?: string[] }>
  ): { value: AgentExamplePhrase[]; changed: boolean } {
    if (!incoming || incoming.length === 0) {
      return { value: existing || [], changed: false };
    }

    const incomingNormalized = normalizeExamplePhraseList(incoming).slice(0, MAX_EXAMPLE_PHRASES);
    const merged = normalizeExamplePhraseList([...(existing || []), ...incomingNormalized]);
    const changed = JSON.stringify(merged) !== JSON.stringify(existing || []);
    return { value: merged, changed };
  }

  private mergeIntroductionPhrases(
    existing: string[] | undefined,
    incoming?: string[]
  ): { value: string[]; changed: boolean } {
    if (!incoming || incoming.length === 0) {
      return { value: existing || [], changed: false };
    }

    const combined = [...(incoming || []), ...(existing || [])]
      .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
      .filter(Boolean);
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const phrase of combined) {
      const key = phrase.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      normalized.push(phrase);
      if (normalized.length >= MAX_INTRO_PHRASES) {
        break;
      }
    }
    const changed = JSON.stringify(normalized) !== JSON.stringify(existing || []);
    return { value: normalized, changed };
  }

  private mergeShortcutContexts(
    agentConfig: AgentConfig,
    shortcuts?: ShortcutSuggestion[],
    allowedToolIds: string[] = []
  ): { value: AgentConfig['toolIdToAgentSpecificToolContext']; changed: boolean; count: number } {
    if (!shortcuts || shortcuts.length === 0) {
      return { value: agentConfig.toolIdToAgentSpecificToolContext, changed: false, count: 0 };
    }

    const allowedSet = new Set(allowedToolIds);
    const contexts = { ...(agentConfig.toolIdToAgentSpecificToolContext || {}) };
    let updatedCount = 0;

    shortcuts.forEach(shortcut => {
      if (!shortcut?.toolId || !allowedSet.has(shortcut.toolId)) {
        return;
      }
      const normalizedUtterances = normalizeSampleUtterances(shortcut.utterances).slice(
        0,
        MAX_SHORTCUTS_PER_TOOL
      );
      if (normalizedUtterances.length === 0) {
        return;
      }
      const spokenOverview =
        typeof shortcut.spokenOverview === 'string' ? shortcut.spokenOverview.trim() : '';
      const existingContext = contexts[shortcut.toolId] || {};
      const combined = normalizeSampleUtterances([
        ...(existingContext.sampleUtterances || []),
        ...normalizedUtterances,
      ]);
      const nextContext = {
        ...existingContext,
        sampleUtterances: combined,
      };
      if (spokenOverview) {
        nextContext.spokenOverview = spokenOverview;
      }
      contexts[shortcut.toolId] = nextContext;
      updatedCount += combined.length;
    });

    const changed =
      JSON.stringify(contexts) !==
      JSON.stringify(agentConfig.toolIdToAgentSpecificToolContext || {});

    return { value: contexts, changed, count: updatedCount };
  }

  private async applyScenarioUpdates(
    agentId: string,
    scenarios?: AgentScenario[]
  ): Promise<number> {
    if (!this.scenarioService || !scenarios || scenarios.length === 0) {
      return 0;
    }

    let updated = 0;
    for (const scenario of scenarios.slice(0, MAX_SCENARIOS)) {
      if (!scenario?.id || !scenario?.name) {
        continue;
      }
      try {
        await this.scenarioService.upsert(agentId, scenario);
        updated += 1;
      } catch (error) {
        console.warn('⚠️ [AgentLearning] Failed to upsert scenario:', error);
      }
    }
    return updated;
  }

  private buildSuggestedPhrasesPayload(
    output: LearningOutput | null,
    entry: PendingLearningSession
  ): {
    examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
    introductionPhrase?: string;
    sessionId?: string;
  } {
    const suggested: {
      examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
      introductionPhrase?: string;
      sessionId?: string;
    } = {};

    const examplePhrases = output?.examplePhrases?.slice(0, MAX_EXAMPLE_PHRASES);
    if (examplePhrases && examplePhrases.length > 0) {
      suggested.examplePhrases = examplePhrases;
    }

    const introPhrase = output?.introductionPhrases?.[0];
    if (introPhrase && introPhrase.trim().length > 0) {
      suggested.introductionPhrase = introPhrase.trim();
    }

    if (entry.sessionId) {
      suggested.sessionId = entry.sessionId;
    }

    return suggested;
  }

  private async getCustomToolsUsed(
    toolExecutions: Array<{ toolName?: string }>
  ): Promise<Array<{ id: string; name: string; description?: string }>> {
    if (!toolExecutions || toolExecutions.length === 0) {
      return [];
    }

    const toolIds = Array.from(
      new Set(
        toolExecutions
          .map(entry => (typeof entry.toolName === 'string' ? entry.toolName : ''))
          .filter(Boolean)
      )
    );

    const allTools = await this.toolsProvider.getAllProviderTools();
    const localTools = allTools.filter(tool => tool.providerType === 'local');
    const localToolIds = new Map(localTools.map(tool => [tool.id || tool.name, tool]));

    const usedTools: Array<{ id: string; name: string; description?: string }> = [];
    for (const toolId of toolIds) {
      const tool = localToolIds.get(toolId);
      if (!tool) {
        continue;
      }
      usedTools.push({
        id: tool.id || tool.name,
        name: tool.displayName || tool.name || toolId,
        description: tool.description,
      });
    }

    return usedTools;
  }

  private async safeGetAgent(agentId: string): Promise<AgentConfig | null> {
    try {
      return await this.agentService.getAgent(agentId);
    } catch {
      return null;
    }
  }

  private async loadQueue(agentId: string): Promise<AgentLearningQueue> {
    const cached = this.queueCache.get(agentId);
    if (cached) {
      return cached;
    }

    const stored = await this.storageManager.get<AgentLearningQueue>(LEARNING_DB_NAME, agentId);
    const queue: AgentLearningQueue = {
      pendingSessions: stored?.pendingSessions || {},
      processedSessions: stored?.processedSessions || {},
    };

    this.queueCache.set(agentId, queue);
    return queue;
  }

  private async saveQueue(agentId: string, queue: AgentLearningQueue): Promise<void> {
    this.queueCache.set(agentId, queue);
    await this.storageManager.put(LEARNING_DB_NAME, agentId, queue);
  }
}
