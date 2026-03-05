import * as fs from 'fs/promises';
import * as path from 'path';

import {
  AgentConfig,
  AgentScenario,
  CallToolResult,
  GlobalMemoryOperation,
  isHiddenAgentId,
  ProviderModelSettings,
  sanitizeBugReports,
  SessionBugReport,
} from '@aglit-ai/types';
import { inject, singleton, delay } from 'tsyringe';

import { emitEventToSession } from '../chat/chat-orchestrator-service';
import { ChatHistoryService } from '../chat/chat-history-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { normalizeSampleUtterances } from '../tool/sample-utterance-matching-service';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { AgentManagementService } from './agent-management-service';
import {
  applyAgentGlobalMemoryUpdates,
  readAgentMemories,
  writeAgentMemories,
} from './agent-memory-storage';
import { readSuggestedPhrases, writeSuggestedPhrases } from './agent-suggested-phrases-storage';
import { SystemSettingsService } from '../system-settings-service';
import { EvaluationStorageService } from './evaluation-storage-service';
import { buildIntroPhraseFromMemory } from './memory-intro-phrase';
import {
  addGlobalSkillsToAgent,
  createGlobalSkill,
  GlobalSkillActionInput,
  GlobalSkillKind,
  GlobalSkillRecord,
  listGlobalSkills,
  updateGlobalSkill,
} from '../skills/global-skills-service';

const LEARNING_DB_NAME = 'agent-learning';
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_CONTEXT_MESSAGES = 24;
const MAX_TOOL_SUMMARY = 16;
const MAX_TOOL_PROPOSALS = 200;
const MAX_TOOL_SUGGESTIONS_PER_PASS = 3;
const MAX_TOOL_HINTS = 8;
const PROCESSED_SESSIONS_MAX_ENTRIES = 2000;
const PROCESSED_SESSIONS_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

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

interface LearningEvaluationOutput {
  summary?: string;
  feedback?: string;
  overallScore?: number;
  subscores?: Record<string, number>;
  followUpSuggestions?: string[];
  bugs?: SessionBugReport[];
}

interface LearningOutput {
  memory?: string;
  globalMemoryUpdates?: GlobalMemoryOperation[];
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  introductionPhrases?: string[];
  scenarios?: AgentScenario[];
  evaluation?: LearningEvaluationOutput;
  skillSuggestions?: LearningSkillSuggestion[];
  toolSuggestions?: LearningToolSuggestion[];
}

interface LearningSkillSuggestion {
  id?: string;
  name?: string;
  description?: string;
  kind?: GlobalSkillKind;
  website?: string;
  appId?: string;
  tags?: string[];
  content?: string;
  actions?: GlobalSkillActionInput[];
}

interface LearningToolSuggestion {
  id?: string;
  name?: string;
  description?: string;
  rationale?: string;
  targetToolId?: string;
  strategy?: 'create' | 'update';
  triggers?: string[];
  steps?: string[];
}

interface LearningToolProposalRecord {
  id: string;
  name: string;
  description: string;
  rationale?: string;
  targetToolId?: string;
  strategy: 'create' | 'update';
  triggers?: string[];
  steps?: string[];
  source: 'tool_failure' | 'session_learning';
  agentId: string;
  sessionId?: string;
  occurrences: number;
  latestError?: string;
  updatedAt: string;
  createdAt: string;
}

interface LearningProposalsFile {
  agents: unknown[];
  tools: LearningToolProposalRecord[];
  updatedAt?: string;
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
  private immediateProcessingScheduled = false;

  constructor(
    @inject(delay(() => AgentManagementService)) private agentService: AgentManagementService,
    @inject(delay(() => ChatHistoryService)) private chatHistoryService: ChatHistoryService,
    @inject(delay(() => ToolsProviderService)) private toolsProvider: ToolsProviderService,
    @inject('StorageManager') private storageManager: FileStorageManager,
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

  private async isLearningEnabled(): Promise<boolean> {
    if (!this.systemSettingsService) {
      return false;
    }
    try {
      return await this.systemSettingsService.isAgentLearningEnabled();
    } catch (error) {
      console.warn('⚠️ [AgentLearning] Failed to read agent learning setting:', error);
      return false;
    }
  }

  async recordFinalizedSession(entry: PendingLearningSessionInput): Promise<void> {
    if (!(await this.isLearningEnabled())) {
      return;
    }

    const agentConfig = await this.safeGetAgent(entry.agentId);
    if (!this.isEligibleForLearning(entry.agentId, agentConfig)) {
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
    if (!(await this.isLearningEnabled())) {
      return;
    }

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
        if (!this.isEligibleForLearning(agentId, agentConfig)) {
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
    if (!(await this.isLearningEnabled())) {
      return;
    }

    try {
      const agentConfig = await this.safeGetAgent(failure.agentId);
      if (!this.isEligibleForLearning(failure.agentId, agentConfig)) {
        return;
      }

      let sessionProviderSettings: ProviderModelSettings | null = null;
      if (failure.sessionId) {
        try {
          const conversation = await this.chatHistoryService.getConversationById(
            failure.sessionId,
            failure.agentId
          );
          sessionProviderSettings = this.extractSessionProviderSettings(conversation);
        } catch (error) {
          console.warn(
            `⚠️ [AgentLearning] Failed to resolve session provider settings for ${failure.sessionId}:`,
            error
          );
        }
      }

      const prompt = this.buildToolFailurePrompt(agentConfig, failure);
      const learningResult = await this.requestLearningOutput(
        agentConfig,
        prompt,
        'tool-fix',
        sessionProviderSettings
      );
      const output = this.parseLearningJson<LearningOutput>(learningResult) ?? {};

      const toolUpdates = await this.applyToolLearningUpdates({
        agentId: failure.agentId,
        sessionId: failure.sessionId,
        rawToolSuggestions: output.toolSuggestions,
        source: 'tool_failure',
        latestError: failure.errorMessage,
      });

      if (toolUpdates.applied && failure.sessionId) {
        emitEventToSession(failure.sessionId, {
          type: 'agent_learning_updated',
          agentId: failure.agentId,
          sessionId: failure.sessionId,
          updates: {
            tools: {
              created: toolUpdates.created,
              improved: toolUpdates.improved,
            },
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      console.warn(
        `⚠️ [AgentLearning] Failed to process tool failure for ${failure.toolId}:`,
        error
      );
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

    const sessionProviderSettings = this.extractSessionProviderSettings(conversation);
    const learningResult = await this.requestLearningOutput(
      agentConfig,
      prompt,
      'session-learning',
      sessionProviderSettings
    );
    const output = this.parseLearningJson<LearningOutput>(learningResult) ?? {};

    const updates: Record<string, unknown> = {};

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

    const memoryText = await this.applyMemoryUpdates(
      agentConfig,
      entry,
      output.memory,
      output.globalMemoryUpdates
    );
    if (memoryText) {
      updates.memories = true;
      const suggestedPhrasesUpdated = await this.applySuggestedPhraseUpdates(
        agentConfig,
        entry,
        memoryText
      );
      if (suggestedPhrasesUpdated) {
        updates.suggestedPhrases = true;
      }
    }

    const skillUpdates = await this.applySkillLearningUpdates(agentConfig, output.skillSuggestions);
    if (skillUpdates.applied) {
      updates.skills = {
        created: skillUpdates.created,
        improved: skillUpdates.improved,
        linked: skillUpdates.linked,
      };
    }

    const toolUpdates = await this.applyToolLearningUpdates({
      agentId: agentConfig.id,
      sessionId: entry.sessionId,
      rawToolSuggestions: output.toolSuggestions,
      source: 'session_learning',
    });
    if (toolUpdates.applied) {
      updates.tools = {
        created: toolUpdates.created,
        improved: toolUpdates.improved,
      };
    }

    return { applied: Object.keys(updates).length > 0, updates };
  }

  private normalizeGlobalMemoryUpdates(input: unknown): GlobalMemoryOperation[] {
    if (!Array.isArray(input)) {
      return [];
    }

    const normalized: GlobalMemoryOperation[] = [];
    for (const rawEntry of input) {
      if (!rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      const content = typeof entry.content === 'string' ? entry.content.trim() : '';
      const shouldDelete = entry.delete === true;

      if (shouldDelete) {
        if (!id) {
          continue;
        }
        normalized.push({ id, content: '', delete: true });
        continue;
      }

      if (!content) {
        continue;
      }
      normalized.push(id ? { id, content } : { content });
    }

    return normalized;
  }

  private async applyMemoryUpdates(
    agentConfig: AgentConfig,
    entry: PendingLearningSession,
    learnedMemory: string | undefined,
    learnedGlobalMemoryUpdates: unknown
  ): Promise<string | null> {
    if (agentConfig.memoryEnabled === false) {
      return null;
    }

    const globalMemoryUpdates = this.normalizeGlobalMemoryUpdates(learnedGlobalMemoryUpdates);
    if (globalMemoryUpdates.length > 0) {
      try {
        const before = await readAgentMemories(agentConfig.id);
        const updated = await applyAgentGlobalMemoryUpdates(agentConfig.id, globalMemoryUpdates);
        const after = updated.text?.trim() || '';
        if ((before || '').trim() === after) {
          return null;
        }
        return updated.text;
      } catch (error) {
        console.warn(
          `⚠️ [AgentLearning] Failed to apply global memory updates for agent ${agentConfig.id}:`,
          error
        );
        return null;
      }
    }

    const memoryCandidate =
      (typeof learnedMemory === 'string' ? learnedMemory.trim() : '') ||
      (typeof entry.memories === 'string' ? entry.memories.trim() : '');
    if (!memoryCandidate) {
      return null;
    }

    try {
      const existing = await readAgentMemories(agentConfig.id);
      if ((existing || '').trim() === memoryCandidate) {
        return null;
      }
      await writeAgentMemories(agentConfig.id, memoryCandidate);
      return memoryCandidate;
    } catch (error) {
      console.warn(
        `⚠️ [AgentLearning] Failed to write memories for agent ${agentConfig.id}:`,
        error
      );
      return null;
    }
  }

  private normalizeSuggestedExamplePhrases(
    input: unknown
  ): Array<{ phrase: string; tags?: string[] }> {
    if (!Array.isArray(input)) {
      return [];
    }

    const normalized: Array<{ phrase: string; tags?: string[] }> = [];
    for (const rawEntry of input) {
      if (!rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      const entry = rawEntry as { phrase?: unknown; tags?: unknown };
      const phrase = typeof entry.phrase === 'string' ? entry.phrase.trim() : '';
      if (!phrase) {
        continue;
      }
      const tags =
        Array.isArray(entry.tags) && entry.tags.length > 0
          ? entry.tags
              .filter(tag => typeof tag === 'string')
              .map(tag => String(tag).trim())
              .filter(Boolean)
              .slice(0, 5)
          : undefined;
      normalized.push(tags && tags.length > 0 ? { phrase, tags } : { phrase });
      if (normalized.length >= 3) {
        break;
      }
    }
    return normalized;
  }

  private async applySuggestedPhraseUpdates(
    agentConfig: AgentConfig,
    entry: PendingLearningSession,
    memoryText: string
  ): Promise<boolean> {
    const explicitIntro =
      typeof entry.suggestedIntroductionPhrase === 'string'
        ? entry.suggestedIntroductionPhrase.trim()
        : '';
    const introPhrase = explicitIntro || buildIntroPhraseFromMemory(memoryText) || '';
    const examplePhrases = this.normalizeSuggestedExamplePhrases(entry.suggestedExamplePhrases);
    if (!introPhrase && examplePhrases.length === 0) {
      return false;
    }

    const existing = await readSuggestedPhrases(agentConfig.id).catch(() => null);
    const resolvedIntro = introPhrase || existing?.introductionPhrase;
    const resolvedExamples =
      examplePhrases.length > 0 ? examplePhrases : (existing?.examplePhrases ?? undefined);
    if (!resolvedIntro && (!resolvedExamples || resolvedExamples.length === 0)) {
      return false;
    }

    try {
      await writeSuggestedPhrases(agentConfig.id, {
        introductionPhrase: resolvedIntro,
        examplePhrases: resolvedExamples,
        sessionId: entry.sessionId,
      });
      return true;
    } catch (error) {
      console.warn(
        `⚠️ [AgentLearning] Failed to write suggested phrases for agent ${agentConfig.id}:`,
        error
      );
      return false;
    }
  }

  private normalizeLearningSkillKind(value: unknown): GlobalSkillKind | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }
    const normalized = value.trim().toLowerCase();
    if (normalized === 'website' || normalized === 'app' || normalized === 'general') {
      return normalized;
    }
    return undefined;
  }

  private normalizeLearningSkillSuggestions(input: unknown): LearningSkillSuggestion[] {
    if (!Array.isArray(input)) {
      return [];
    }

    const normalized: LearningSkillSuggestion[] = [];
    for (const rawSuggestion of input) {
      if (!rawSuggestion || typeof rawSuggestion !== 'object') {
        continue;
      }
      const suggestion = rawSuggestion as Record<string, unknown>;
      const id = typeof suggestion.id === 'string' ? suggestion.id.trim() : '';
      const name = typeof suggestion.name === 'string' ? suggestion.name.trim() : '';
      const description =
        typeof suggestion.description === 'string' ? suggestion.description.trim() : '';
      const kind = this.normalizeLearningSkillKind(suggestion.kind);
      const website = typeof suggestion.website === 'string' ? suggestion.website.trim() : '';
      const appId = typeof suggestion.appId === 'string' ? suggestion.appId.trim() : '';
      const content = typeof suggestion.content === 'string' ? suggestion.content.trim() : '';
      const tags = Array.isArray(suggestion.tags)
        ? suggestion.tags
            .filter(tag => typeof tag === 'string')
            .map(tag => tag.trim())
            .filter(Boolean)
        : [];

      const actions = Array.isArray(suggestion.actions)
        ? suggestion.actions
            .filter(action => action && typeof action === 'object')
            .map(action => action as Record<string, unknown>)
            .map(action => {
              const actionName =
                typeof action.name === 'string' ? action.name.trim().replace(/\s+/g, '_') : '';
              if (!actionName) {
                return null;
              }
              const actionDescription =
                typeof action.description === 'string' ? action.description.trim() : '';
              const actionContent = typeof action.content === 'string' ? action.content.trim() : '';
              const actionTags = Array.isArray(action.tags)
                ? action.tags
                    .filter(tag => typeof tag === 'string')
                    .map(tag => tag.trim())
                    .filter(Boolean)
                : [];
              return {
                name: actionName,
                ...(actionDescription ? { description: actionDescription } : {}),
                ...(actionContent ? { content: actionContent } : {}),
                ...(actionTags.length > 0 ? { tags: actionTags } : {}),
              } as GlobalSkillActionInput;
            })
            .filter((action): action is GlobalSkillActionInput => action !== null)
            .slice(0, 16)
        : [];

      if (!id && !name) {
        continue;
      }

      normalized.push({
        ...(id ? { id } : {}),
        ...(name ? { name } : {}),
        ...(description ? { description } : {}),
        ...(kind ? { kind } : {}),
        ...(website ? { website } : {}),
        ...(appId ? { appId } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(content ? { content } : {}),
        ...(actions.length > 0 ? { actions } : {}),
      });

      if (normalized.length >= 3) {
        break;
      }
    }

    return normalized;
  }

  private mergeSkillTags(existing: string[], incoming?: string[]): string[] | undefined {
    if (!incoming || incoming.length === 0) {
      return undefined;
    }
    const seen = new Set<string>();
    const merged: string[] = [];

    for (const tag of [...existing, ...incoming]) {
      const trimmed = typeof tag === 'string' ? tag.trim() : '';
      if (!trimmed) {
        continue;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(trimmed);
    }
    return merged;
  }

  private mergeSkillActions(
    existing: GlobalSkillRecord['actions'],
    incoming?: GlobalSkillActionInput[]
  ): GlobalSkillActionInput[] | undefined {
    if (!incoming || incoming.length === 0) {
      return undefined;
    }

    const byName = new Map<string, GlobalSkillActionInput>();
    const order: string[] = [];

    for (const action of existing) {
      const name = action.name.trim();
      if (!name) {
        continue;
      }
      const key = name.toLowerCase();
      byName.set(key, {
        id: action.id,
        name,
        description: action.description,
        content: action.content,
        tags: [...(action.tags || [])],
      });
      order.push(key);
    }

    for (const action of incoming) {
      const name = typeof action.name === 'string' ? action.name.trim() : '';
      if (!name) {
        continue;
      }
      const key = name.toLowerCase();
      const current = byName.get(key);
      const incomingTags = Array.isArray(action.tags)
        ? action.tags
            .filter(tag => typeof tag === 'string')
            .map(tag => tag.trim())
            .filter(Boolean)
        : [];

      if (!current) {
        byName.set(key, {
          ...(action.id ? { id: action.id } : {}),
          name,
          ...(action.description ? { description: action.description } : {}),
          ...(action.content ? { content: action.content } : {}),
          ...(incomingTags.length > 0 ? { tags: incomingTags } : {}),
        });
        order.push(key);
        continue;
      }

      byName.set(key, {
        ...current,
        name,
        ...(action.description ? { description: action.description } : {}),
        ...(action.content ? { content: action.content } : {}),
        tags: this.mergeSkillTags(current.tags || [], incomingTags) || current.tags,
      });
    }

    return order
      .map(key => byName.get(key))
      .filter((action): action is GlobalSkillActionInput => Boolean(action));
  }

  private async applySkillLearningUpdates(
    agentConfig: AgentConfig,
    rawSkillSuggestions: unknown
  ): Promise<{ applied: boolean; created: number; improved: number; linked: number }> {
    const suggestions = this.normalizeLearningSkillSuggestions(rawSkillSuggestions);
    if (suggestions.length === 0) {
      return { applied: false, created: 0, improved: 0, linked: 0 };
    }

    const existingSkills = await listGlobalSkills();
    const byId = new Map(existingSkills.map(skill => [skill.id, skill]));
    const byName = new Map(
      existingSkills
        .map(skill => [skill.name.trim().toLowerCase(), skill] as const)
        .filter(([name]) => Boolean(name))
    );

    const touchedIds = new Set<string>();
    let created = 0;
    let improved = 0;

    for (const suggestion of suggestions) {
      const matchById =
        suggestion.id && byId.has(suggestion.id) ? byId.get(suggestion.id) || null : null;
      const matchByName =
        suggestion.name && byName.has(suggestion.name.trim().toLowerCase())
          ? byName.get(suggestion.name.trim().toLowerCase()) || null
          : null;
      const target = matchById || matchByName;

      if (target) {
        const mergedActions = this.mergeSkillActions(target.actions, suggestion.actions);
        const mergedTags = this.mergeSkillTags(target.tags, suggestion.tags);

        const updated = await updateGlobalSkill(target.id, {
          ...(suggestion.name ? { name: suggestion.name } : {}),
          ...(suggestion.description !== undefined ? { description: suggestion.description } : {}),
          ...(suggestion.kind ? { kind: suggestion.kind } : {}),
          ...(suggestion.website !== undefined ? { website: suggestion.website } : {}),
          ...(suggestion.appId !== undefined ? { appId: suggestion.appId } : {}),
          ...(mergedTags ? { tags: mergedTags } : {}),
          ...(suggestion.content !== undefined ? { content: suggestion.content } : {}),
          ...(mergedActions ? { actions: mergedActions } : {}),
        });

        if (updated) {
          touchedIds.add(updated.id);
          byId.set(updated.id, updated);
          byName.set(updated.name.trim().toLowerCase(), updated);
          improved += 1;
        }
        continue;
      }

      const skillName = suggestion.name?.trim() || '';
      if (!skillName) {
        continue;
      }

      const createdSkill = await createGlobalSkill({
        name: skillName,
        ...(suggestion.description ? { description: suggestion.description } : {}),
        ...(suggestion.kind ? { kind: suggestion.kind } : {}),
        ...(suggestion.website ? { website: suggestion.website } : {}),
        ...(suggestion.appId ? { appId: suggestion.appId } : {}),
        ...(suggestion.tags ? { tags: suggestion.tags } : {}),
        content:
          suggestion.content ||
          `Skill seed learned from session ${new Date().toISOString()} for improving repeated workflow efficiency.`,
        actions:
          suggestion.actions && suggestion.actions.length > 0
            ? suggestion.actions
            : [
                {
                  name: 'open',
                  description: 'Open workflow target',
                  content:
                    'Open the target app/site/workspace and confirm the workflow starts in the correct context.',
                  tags: ['open', 'workflow'],
                },
              ],
      });

      touchedIds.add(createdSkill.id);
      byId.set(createdSkill.id, createdSkill);
      byName.set(createdSkill.name.trim().toLowerCase(), createdSkill);
      created += 1;
    }

    if (touchedIds.size === 0) {
      return { applied: false, created: 0, improved: 0, linked: 0 };
    }

    if (agentConfig.id === 'root-agent') {
      return { applied: true, created, improved, linked: touchedIds.size };
    }

    const linkedSkills = await addGlobalSkillsToAgent(agentConfig.id, Array.from(touchedIds));
    const linkedIds = new Set(linkedSkills.map(skill => skill.id));
    const linked = Array.from(touchedIds).filter(skillId => linkedIds.has(skillId)).length;
    return { applied: true, created, improved, linked };
  }

  private buildToolFailurePrompt(agentConfig: AgentConfig, failure: ToolFailureRecord): string {
    const toolArgsText = failure.toolArgs ? JSON.stringify(failure.toolArgs) : '{}';
    const toolReason =
      typeof failure.toolReason === 'string' && failure.toolReason.trim().length > 0
        ? failure.toolReason.trim()
        : '';

    return [
      'You are the Agent Learning Service. A tool execution failed.',
      'Return JSON ONLY, no markdown.',
      'Output schema:',
      '{',
      '  "toolSuggestions"?: [{',
      '    "id"?: string,',
      '    "name"?: string,',
      '    "description"?: string,',
      '    "rationale"?: string,',
      '    "targetToolId"?: string,',
      '    "strategy"?: "create" | "update",',
      '    "triggers"?: string[],',
      '    "steps"?: string[]',
      '  }]',
      '}',
      `Agent: ${agentConfig.name || agentConfig.id}`,
      `Failed tool id: ${failure.toolId}`,
      `Failed tool name: ${failure.toolDisplayName || failure.toolName}`,
      failure.toolDescription ? `Tool description: ${failure.toolDescription}` : null,
      `Tool args: ${toolArgsText}`,
      toolReason ? `Tool reason: ${toolReason}` : null,
      `Error: ${failure.errorMessage}`,
      'If helpful, include up to 2 toolSuggestions focused on reliability and lower friction.',
      'Prefer non-invasive approaches: avoid focus stealing and unnecessary approvals.',
      'Prefer read-only actions for lookups/checks that do not mutate state.',
      'Do not propose shortcuts, scenarios, phrase updates, or direct code execution.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private normalizeLearningToolStrategy(value: unknown): 'create' | 'update' {
    if (typeof value !== 'string') {
      return 'update';
    }
    return value.trim().toLowerCase() === 'create' ? 'create' : 'update';
  }

  private normalizeToolHints(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        continue;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      normalized.push(trimmed);
      if (normalized.length >= MAX_TOOL_HINTS) {
        break;
      }
    }

    return normalized;
  }

  private normalizeLearningToolSuggestions(input: unknown): LearningToolSuggestion[] {
    if (!Array.isArray(input)) {
      return [];
    }

    const normalized: LearningToolSuggestion[] = [];
    for (const rawSuggestion of input) {
      if (!rawSuggestion || typeof rawSuggestion !== 'object') {
        continue;
      }
      const suggestion = rawSuggestion as Record<string, unknown>;
      const id = typeof suggestion.id === 'string' ? suggestion.id.trim() : '';
      const name = typeof suggestion.name === 'string' ? suggestion.name.trim() : '';
      const description =
        typeof suggestion.description === 'string' ? suggestion.description.trim() : '';
      const rationale = typeof suggestion.rationale === 'string' ? suggestion.rationale.trim() : '';
      const targetToolId =
        typeof suggestion.targetToolId === 'string' ? suggestion.targetToolId.trim() : '';
      const strategy = this.normalizeLearningToolStrategy(suggestion.strategy);
      const triggers = this.normalizeToolHints(suggestion.triggers);
      const steps = this.normalizeToolHints(suggestion.steps);

      if (!id && !name && !targetToolId) {
        continue;
      }

      normalized.push({
        ...(id ? { id } : {}),
        ...(name ? { name } : {}),
        ...(description ? { description } : {}),
        ...(rationale ? { rationale } : {}),
        ...(targetToolId ? { targetToolId } : {}),
        strategy,
        ...(triggers.length > 0 ? { triggers } : {}),
        ...(steps.length > 0 ? { steps } : {}),
      });

      if (normalized.length >= MAX_TOOL_SUGGESTIONS_PER_PASS) {
        break;
      }
    }

    return normalized;
  }

  private mergeDistinctStrings(
    existing: string[] | undefined,
    incoming: string[]
  ): string[] | undefined {
    const current = Array.isArray(existing) ? existing : [];
    const merged = this.normalizeToolHints([...current, ...incoming]);
    return merged.length > 0 ? merged : undefined;
  }

  private async readLearningProposalsFile(): Promise<LearningProposalsFile> {
    const proposalsPath = path.join(this.storageManager.userDataPath, 'learning', 'proposals.json');
    try {
      const raw = await fs.readFile(proposalsPath, 'utf8');
      const parsed = JSON.parse(raw) as {
        agents?: unknown;
        tools?: unknown;
        updatedAt?: unknown;
      };

      const tools = Array.isArray(parsed.tools)
        ? parsed.tools.filter(entry => entry && typeof entry === 'object')
        : [];
      return {
        agents: Array.isArray(parsed.agents) ? parsed.agents : [],
        tools: tools as LearningToolProposalRecord[],
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
      };
    } catch {
      return {
        agents: [],
        tools: [],
        updatedAt: new Date().toISOString(),
      };
    }
  }

  private async writeLearningProposalsFile(data: LearningProposalsFile): Promise<void> {
    const proposalsPath = path.join(this.storageManager.userDataPath, 'learning', 'proposals.json');
    await fs.mkdir(path.dirname(proposalsPath), { recursive: true });
    await fs.writeFile(
      proposalsPath,
      JSON.stringify(
        {
          agents: Array.isArray(data.agents) ? data.agents : [],
          tools: Array.isArray(data.tools) ? data.tools : [],
          updatedAt: data.updatedAt || new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
  }

  private async applyToolLearningUpdates(params: {
    agentId: string;
    sessionId?: string;
    rawToolSuggestions: unknown;
    source: 'tool_failure' | 'session_learning';
    latestError?: string;
  }): Promise<{ applied: boolean; created: number; improved: number }> {
    const suggestions = this.normalizeLearningToolSuggestions(params.rawToolSuggestions);
    if (suggestions.length === 0) {
      return { applied: false, created: 0, improved: 0 };
    }

    const proposals = await this.readLearningProposalsFile();
    const now = new Date().toISOString();
    let created = 0;
    let improved = 0;

    for (const suggestion of suggestions) {
      const suggestionId =
        typeof suggestion.id === 'string' && suggestion.id.trim().length > 0
          ? suggestion.id.trim()
          : null;
      const targetToolId =
        typeof suggestion.targetToolId === 'string' && suggestion.targetToolId.trim().length > 0
          ? suggestion.targetToolId.trim()
          : undefined;
      const strategy = this.normalizeLearningToolStrategy(suggestion.strategy);
      const name = (suggestion.name || targetToolId || 'Tool Improvement').trim();
      const description =
        suggestion.description?.trim() ||
        suggestion.rationale?.trim() ||
        (strategy === 'create'
          ? 'Create a focused tool to reduce user friction.'
          : 'Improve tool reliability and reduce friction.');
      const triggers = this.normalizeToolHints(suggestion.triggers);
      const steps = this.normalizeToolHints(suggestion.steps);

      const matchingIndex = proposals.tools.findIndex(existing => {
        if (!existing || typeof existing !== 'object') {
          return false;
        }
        if (existing.agentId !== params.agentId) {
          return false;
        }
        if (suggestionId && existing.id === suggestionId) {
          return true;
        }
        if (
          targetToolId &&
          typeof existing.targetToolId === 'string' &&
          existing.targetToolId === targetToolId &&
          existing.strategy === strategy
        ) {
          return true;
        }
        return existing.name.trim().toLowerCase() === name.toLowerCase();
      });

      if (matchingIndex >= 0) {
        const existing = proposals.tools[matchingIndex];
        proposals.tools[matchingIndex] = {
          ...existing,
          ...(suggestionId ? { id: suggestionId } : {}),
          name,
          description,
          rationale: suggestion.rationale?.trim() || existing.rationale,
          targetToolId: targetToolId || existing.targetToolId,
          strategy,
          triggers: this.mergeDistinctStrings(existing.triggers, triggers),
          steps: this.mergeDistinctStrings(existing.steps, steps),
          source: params.source,
          agentId: params.agentId,
          sessionId: params.sessionId || existing.sessionId,
          occurrences: Math.max(1, Number(existing.occurrences || 0) + 1),
          latestError: params.latestError || existing.latestError,
          updatedAt: now,
          createdAt: existing.createdAt || now,
        };
        improved += 1;
        continue;
      }

      proposals.tools.push({
        id: suggestionId || `tool-proposal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        description,
        rationale: suggestion.rationale?.trim() || undefined,
        targetToolId,
        strategy,
        triggers: triggers.length > 0 ? triggers : undefined,
        steps: steps.length > 0 ? steps : undefined,
        source: params.source,
        agentId: params.agentId,
        sessionId: params.sessionId,
        occurrences: 1,
        latestError: params.latestError,
        updatedAt: now,
        createdAt: now,
      });
      created += 1;
    }

    if (created === 0 && improved === 0) {
      return { applied: false, created: 0, improved: 0 };
    }

    proposals.tools = proposals.tools
      .sort((a, b) => {
        const left = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const right = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return right - left;
      })
      .slice(0, MAX_TOOL_PROPOSALS);
    proposals.updatedAt = now;
    await this.writeLearningProposalsFile(proposals);

    return { applied: true, created, improved };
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
      'You are the Agent Learning Service. Produce a concise session evaluation and optional memory updates.',
      'Return JSON ONLY, no markdown.',
      'Output schema:',
      '{',
      '  "memory"?: string,',
      '  "globalMemoryUpdates"?: [{ "id"?: string, "content": string, "delete"?: boolean }],',
      '  "evaluation": {',
      '    "summary"?: string,',
      '    "feedback"?: string,',
      '    "overallScore"?: number,',
      '    "subscores"?: Record<string, number>,',
      '    "followUpSuggestions"?: string[],',
      '    "bugs"?: [{ "name": string, "description": string, "date": string, "stacktrace": string }]',
      '  } | undefined,',
      '  "skillSuggestions"?: [{',
      '    "id"?: string,',
      '    "name"?: string,',
      '    "description"?: string,',
      '    "kind"?: "website" | "app" | "general",',
      '    "website"?: string,',
      '    "appId"?: string,',
      '    "tags"?: string[],',
      '    "content"?: string,',
      '    "actions"?: [{ "name": string, "description"?: string, "content"?: string, "tags"?: string[] }]',
      '  }],',
      '  "toolSuggestions"?: [{',
      '    "id"?: string,',
      '    "name"?: string,',
      '    "description"?: string,',
      '    "rationale"?: string,',
      '    "targetToolId"?: string,',
      '    "strategy"?: "create" | "update",',
      '    "triggers"?: string[],',
      '    "steps"?: string[]',
      '  }],',
      '}',
      '',
      `Agent: ${agent.name || agent.id}`,
      entry.summary ? `Session summary: ${entry.summary}` : null,
      entry.finalMessage ? `Final message: ${entry.finalMessage}` : null,
      entry.feedback ? `Feedback: ${entry.feedback}` : null,
      messageText ? `Conversation:\n${messageText}` : null,
      toolText ? `Tools used:\n${toolText}` : null,
      customToolsUsed.length > 0
        ? `Custom tools observed in session:\n${toolCatalog}`
        : 'Custom tools observed in session: none',
      'When runs repeatedly fail or are inefficient, include up to 2 skillSuggestions to create or improve skills.',
      'Skill suggestions must be additive and efficiency-focused: avoid removing existing actions unless absolutely required.',
      'When tool runs are flaky, invasive, slow, or approval-heavy, include up to 2 toolSuggestions.',
      'Tool suggestions should prioritize read-only actions when possible and avoid focus-stealing behavior.',
      'Do not propose scenarios, shortcuts, or phrase updates.',
      'Prefer additive globalMemoryUpdates when memory changed; avoid rewriting unchanged memory.',
      'If "memory" is provided, keep it <=5KB and only when a full rewrite is necessary.',
      'Do not include testArgs or attempt to execute tools.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private async requestLearningOutput(
    agentConfig: AgentConfig,
    prompt: string,
    taskLabel: string,
    sessionProviderSettings?: ProviderModelSettings | null
  ): Promise<CallToolResult> {
    const sourceAgentId = agentConfig.id;
    if (!this.isEligibleForLearning(sourceAgentId, agentConfig)) {
      throw new Error(
        `[AgentLearning] Refusing to invoke learning model for hidden/ephemeral agent ${sourceAgentId}`
      );
    }

    const mockResponse = await this.getMockLearningResponse(taskLabel);
    if (mockResponse) {
      return mockResponse;
    }

    const ephemeralAgentId = `agent-learning-${taskLabel}-${sourceAgentId}-${Date.now()}`;
    const learningProviderSettings = this.resolveLearningProviderSettings(
      agentConfig.providerSettings,
      sessionProviderSettings
    );
    const hiddenAgent = this.agentService.registerEphemeralAgent(
      {
        id: ephemeralAgentId,
        name: 'Agent Learning',
        hidden: true,
        toolIds: [],
        systemPrompt: 'Respond only with JSON as instructed.',
        providerSettings: learningProviderSettings,
      },
      { ttlMs: 5 * 60 * 1000 }
    );

    return this.toolsProvider.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message: prompt,
        agentId: hiddenAgent.id,
        session_id: 'hidden',
        focus: false,
        await_response: true,
      },
      {
        id: `agent-learning:${taskLabel}:${Date.now()}`,
        agentId: hiddenAgent.id,
        sessionId: 'hidden',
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

  private extractSessionProviderSettings(conversation: any): ProviderModelSettings | null {
    const providerSettings =
      conversation &&
      typeof conversation === 'object' &&
      conversation.sessionContext &&
      typeof conversation.sessionContext === 'object' &&
      conversation.sessionContext.providerSettings &&
      typeof conversation.sessionContext.providerSettings === 'object'
        ? (conversation.sessionContext.providerSettings as ProviderModelSettings)
        : null;

    if (!providerSettings) {
      return null;
    }

    return this.sanitizeLearningProviderSettings(providerSettings);
  }

  private sanitizeLearningProviderSettings(
    settings: ProviderModelSettings | null | undefined
  ): ProviderModelSettings | null {
    if (!settings || typeof settings !== 'object') {
      return null;
    }

    const normalized: ProviderModelSettings = {};
    const chatProvider =
      typeof settings.chatProvider === 'string' ? settings.chatProvider.trim() : '';
    const chatModel = typeof settings.chatModel === 'string' ? settings.chatModel.trim() : '';
    const chatEndpointId =
      typeof settings.chatEndpointId === 'string' ? settings.chatEndpointId.trim() : '';

    if (chatProvider) {
      normalized.chatProvider = chatProvider as ProviderModelSettings['chatProvider'];
    }
    if (chatModel) {
      normalized.chatModel = chatModel;
    }
    if (chatEndpointId) {
      normalized.chatEndpointId = chatEndpointId;
    }

    return Object.keys(normalized).length > 0 ? normalized : null;
  }

  private resolveLearningProviderSettings(
    agentProviderSettings: ProviderModelSettings | undefined,
    sessionProviderSettings?: ProviderModelSettings | null
  ): ProviderModelSettings {
    const base = this.sanitizeLearningProviderSettings(agentProviderSettings) ?? {};
    if (!sessionProviderSettings) {
      return base;
    }
    const sessionResolved = this.sanitizeLearningProviderSettings(sessionProviderSettings) ?? {};

    // Prefer provider/model used by the originating user session to avoid learning calls
    // silently drifting to stale defaults from the source agent.
    return {
      ...base,
      ...sessionResolved,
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

  private isEligibleForLearning(
    agentId: string,
    agentConfig: AgentConfig | null
  ): agentConfig is AgentConfig {
    if (!agentConfig || agentConfig.memoryEnabled === false) {
      return false;
    }
    if (agentConfig.hidden === true) {
      return false;
    }
    if (isHiddenAgentId(agentId) || isHiddenAgentId(agentConfig.id)) {
      return false;
    }
    return true;
  }

  private pruneProcessedSessions(
    processedSessions: Record<string, string>
  ): Record<string, string> {
    const now = Date.now();
    const cutoff = now - PROCESSED_SESSIONS_RETENTION_MS;

    const sortedEntries = Object.entries(processedSessions)
      .map(([sessionId, isoTimestamp]) => ({
        sessionId,
        isoTimestamp,
        numericTimestamp: Date.parse(isoTimestamp),
      }))
      .filter(entry => Number.isFinite(entry.numericTimestamp) && entry.numericTimestamp >= cutoff)
      .sort((a, b) => b.numericTimestamp - a.numericTimestamp)
      .slice(0, PROCESSED_SESSIONS_MAX_ENTRIES);

    const pruned: Record<string, string> = {};
    for (const entry of sortedEntries) {
      pruned[entry.sessionId] = entry.isoTimestamp;
    }
    return pruned;
  }

  private async loadQueue(agentId: string): Promise<AgentLearningQueue> {
    const cached = this.queueCache.get(agentId);
    if (cached) {
      return cached;
    }

    const stored = await this.storageManager.get<AgentLearningQueue>(LEARNING_DB_NAME, agentId);
    const rawProcessedSessions = stored?.processedSessions || {};
    const processedSessions = this.pruneProcessedSessions(rawProcessedSessions);
    const queue: AgentLearningQueue = {
      pendingSessions: stored?.pendingSessions || {},
      processedSessions,
    };

    this.queueCache.set(agentId, queue);

    const rawCount = Object.keys(rawProcessedSessions).length;
    const prunedCount = Object.keys(processedSessions).length;
    if (prunedCount !== rawCount) {
      try {
        await this.storageManager.put(LEARNING_DB_NAME, agentId, queue);
      } catch (error) {
        console.warn(
          `⚠️ [AgentLearning] Failed to persist pruned processed sessions for ${agentId}:`,
          error
        );
      }
    }

    return queue;
  }

  private async saveQueue(agentId: string, queue: AgentLearningQueue): Promise<void> {
    queue.processedSessions = this.pruneProcessedSessions(queue.processedSessions);
    this.queueCache.set(agentId, queue);
    await this.storageManager.put(LEARNING_DB_NAME, agentId, queue);
  }
}
