import { singleton, inject } from 'tsyringe';
import { AgentToolContext } from '@aglit-ai/types';
import { ProviderTool, SampleUtteranceResolution } from './tool-provider-types';
import { perfLog } from '../../utils/perf-log';
import {
  getSampleUtteranceTokenDelta,
  normalizeSampleUtterance,
  normalizeSampleUtterances,
  scoreSampleUtteranceSimilarity,
  stripSampleUtteranceFillers,
} from './sample-utterance-matching-service';
import { SemanticMatchingService } from './semantic-matching-service';

@singleton()
export class ToolMatchingService {
  constructor(
    @inject(SemanticMatchingService)
    private readonly semanticService?: SemanticMatchingService
  ) {}

  async resolveCustomToolSampleUtterance(params: {
    utterance: string;
    allTools: ProviderTool[];
    toolIds?: string[];
    toolContexts?: Partial<Record<string, AgentToolContext>>;
  }): Promise<SampleUtteranceResolution> {
    const totalStart = performance.now();
    const normalized = normalizeSampleUtterance(params.utterance);
    const stripped = stripSampleUtteranceFillers(params.utterance);
    if (!normalized) {
      perfLog(
        `[PERF] resolveCustomToolSampleUtterance: early exit (no normalized) ${(performance.now() - totalStart).toFixed(1)}ms`
      );
      return { normalized: null, matches: [] };
    }

    const allowedToolIds =
      Array.isArray(params.toolIds) && params.toolIds.length > 0 ? new Set(params.toolIds) : null;
    const toolContexts = params.toolContexts ?? {};

    const exactMatches: Array<{
      tool: ProviderTool;
      matchType: 'exact' | 'pattern';
      args?: Record<string, unknown>;
      fixedInputs?: Record<string, unknown>;
      spokenOverview?: string;
      disableLLMFollowUp?: boolean;
    }> = [];
    const fuzzyCandidates: Array<{
      tool: ProviderTool;
      score: number;
      matchType: 'fuzzy';
      fixedInputs?: Record<string, unknown>;
      spokenOverview?: string;
      disableLLMFollowUp?: boolean;
    }> = [];

    const MIN_FUZZY_SCORE = 0.85; // Lowered slightly to allow good semantic matches
    const MAX_TOKEN_DELTA = 3; // Increased to allow semantic matches with different word counts
    const COLLISION_SCORE_DELTA = 0.02;

    // Optimization: cache input embedding once if service is available
    const inputForEmbedding = stripped || normalized;
    const embeddingStart = performance.now();
    const inputEmbedding = this.semanticService
      ? await this.semanticService.getEmbedding(inputForEmbedding)
      : null;
    const embeddingElapsed = performance.now() - embeddingStart;
    if (embeddingElapsed > 100) {
      perfLog(
        `[PERF] resolveCustomToolSampleUtterance getEmbedding(input): ${embeddingElapsed.toFixed(1)}ms`
      );
    }

    for (const tool of params.allTools) {
      // Allow all tools to participate in sample utterance matching (custom, first-party, MCP, etc.)
      const toolId = tool.id || tool.name;
      if (!toolId) {
        continue;
      }
      if (allowedToolIds && !allowedToolIds.has(toolId)) {
        continue;
      }
      const context = toolContexts[toolId] || toolContexts[tool.name || ''];
      const contextSamples = Array.isArray(context?.sampleUtterances)
        ? context.sampleUtterances
        : [];
      const toolSamples = Array.isArray(tool.sampleUtterances) ? tool.sampleUtterances : [];
      const samples = contextSamples.length > 0 ? contextSamples : toolSamples;
      if (samples.length === 0) {
        continue;
      }

      // Normalize samples to SampleUtteranceConfig[]
      const normalizedSamples = normalizeSampleUtterances(samples);
      let exactMatch = false;
      let exactMatchType: 'exact' | 'pattern' | null = null;
      let exactMatchArgs: Record<string, unknown> | undefined;
      let exactMatchFixedInputs: Record<string, unknown> | undefined;
      let exactMatchSpokenOverview: string | undefined;
      let exactMatchDisableLLMFollowUp: boolean | undefined;
      let bestScore = 0;
      let bestFixedInputs: Record<string, unknown> | undefined;
      let bestSpokenOverview: string | undefined;
      let bestDisableLLMFollowUp: boolean | undefined;

      for (const sampleConfig of normalizedSamples) {
        const { utterance: sample, fixedInputs, spokenOverview, disableLLMFollowUp } = sampleConfig;

        if (sample.includes('{') && sample.includes('}')) {
          const patternArgs = this.matchSampleUtterancePattern(sample, normalized, stripped);
          if (patternArgs) {
            exactMatch = true;
            exactMatchType = 'pattern';
            exactMatchArgs = patternArgs;
            exactMatchFixedInputs = fixedInputs;
            exactMatchSpokenOverview = spokenOverview;
            if (disableLLMFollowUp !== undefined) {
              exactMatchDisableLLMFollowUp = disableLLMFollowUp;
            }
            break; // Found exact pattern match
          }
        }

        const normalizedSample = normalizeSampleUtterance(sample);
        if (!normalizedSample) {
          continue;
        }
        if (normalizedSample === normalized || (stripped && normalizedSample === stripped)) {
          exactMatch = true;
          exactMatchType = 'exact';
          exactMatchFixedInputs = fixedInputs;
          exactMatchSpokenOverview = spokenOverview;
          if (disableLLMFollowUp !== undefined) {
            exactMatchDisableLLMFollowUp = disableLLMFollowUp;
          }
          break; // Found exact match
        }

        const tokenDelta = getSampleUtteranceTokenDelta(stripped || normalized, normalizedSample);

        // Base score: Structural/Phonetic
        let score = 0;

        // Only compute structural score if token delta is reasonable
        if (Math.abs(tokenDelta) <= 1) {
          score = scoreSampleUtteranceSimilarity(stripped || normalized, normalizedSample);
        }

        // Semantic Boost
        if (this.semanticService && inputEmbedding) {
          const sampleEmbedding = await this.semanticService.getEmbedding(normalizedSample);
          if (sampleEmbedding) {
            const semanticScore = this.semanticService.cosineSimilarity(
              inputEmbedding,
              sampleEmbedding
            );
            // Hybrid scoring: Max of phonetic and semantic
            if (Math.abs(tokenDelta) <= MAX_TOKEN_DELTA) {
              if (semanticScore > score) {
                score = semanticScore;
              }
            }
          }
        }

        if (score > bestScore) {
          bestScore = score;
          bestFixedInputs = fixedInputs;
          bestSpokenOverview = spokenOverview;
          bestDisableLLMFollowUp = disableLLMFollowUp;
        }
      }

      if (exactMatch) {
        exactMatches.push({
          tool,
          matchType: exactMatchType ?? 'exact',
          args: exactMatchArgs,
          fixedInputs: exactMatchFixedInputs,
          spokenOverview: exactMatchSpokenOverview,
          disableLLMFollowUp: exactMatchDisableLLMFollowUp,
        });
        continue;
      }

      if (bestScore >= MIN_FUZZY_SCORE) {
        fuzzyCandidates.push({
          tool,
          score: bestScore,
          matchType: 'fuzzy',
          fixedInputs: bestFixedInputs,
          spokenOverview: bestSpokenOverview,
          disableLLMFollowUp: bestDisableLLMFollowUp,
        });
      }
    }

    // Helper to substitute slots in spokenOverview
    const substituteSlots = (
      template: string | undefined,
      args: Record<string, unknown> | undefined
    ): string | undefined => {
      if (!template || !args) return template;
      let result = template;
      for (const [key, value] of Object.entries(args)) {
        if (typeof value === 'string') {
          result = result.replace(new RegExp(`{${key}}`, 'gi'), value);
        }
      }
      return result;
    };

    if (exactMatches.length > 0) {
      const matchType = exactMatches[0]?.matchType ?? 'exact';
      const matchedArgs = exactMatches.length === 1 ? exactMatches[0]?.args : undefined;
      const matchedFixedInputs =
        exactMatches.length === 1 ? exactMatches[0]?.fixedInputs : undefined;
      const rawSpokenOverview =
        exactMatches.length === 1 ? exactMatches[0]?.spokenOverview : undefined;
      const matchedDisableLLMFollowUp =
        exactMatches.length === 1 ? exactMatches[0]?.disableLLMFollowUp : undefined;
      const matchedSpokenOverview = substituteSlots(rawSpokenOverview, matchedArgs);
      perfLog(
        `[PERF] resolveCustomToolSampleUtterance: ${(performance.now() - totalStart).toFixed(1)}ms (${exactMatches.length} exact matches, ${params.allTools.length} tools checked)`
      );
      return {
        normalized: stripped || normalized,
        matches: exactMatches.map(entry => entry.tool),
        matchType,
        matchedArgs,
        matchedFixedInputs,
        matchedSpokenOverview,
        matchedDisableLLMFollowUp,
        candidates: exactMatches.map(entry => ({
          tool: entry.tool,
          score: 1,
          matchType: entry.matchType,
          fixedInputs: entry.fixedInputs,
          spokenOverview: entry.spokenOverview,
          disableLLMFollowUp: entry.disableLLMFollowUp,
        })),
      };
    }

    if (fuzzyCandidates.length === 0) {
      perfLog(
        `[PERF] resolveCustomToolSampleUtterance: ${(performance.now() - totalStart).toFixed(1)}ms (no matches, ${params.allTools.length} tools checked)`
      );
      return { normalized: stripped || normalized, matches: [] };
    }

    fuzzyCandidates.sort((a, b) => b.score - a.score);
    const topScore = fuzzyCandidates[0].score;
    const topCandidates = fuzzyCandidates.filter(
      candidate => topScore - candidate.score <= COLLISION_SCORE_DELTA
    );

    const matchedFixedInputs =
      topCandidates.length === 1 ? topCandidates[0]?.fixedInputs : undefined;
    const matchedSpokenOverview =
      topCandidates.length === 1 ? topCandidates[0]?.spokenOverview : undefined;
    const matchedDisableLLMFollowUp =
      topCandidates.length === 1 ? topCandidates[0]?.disableLLMFollowUp : undefined;

    perfLog(
      `[PERF] resolveCustomToolSampleUtterance: ${(performance.now() - totalStart).toFixed(1)}ms (${topCandidates.length} fuzzy matches, ${params.allTools.length} tools checked)`
    );
    return {
      normalized: stripped || normalized,
      matches: topCandidates.map(candidate => candidate.tool),
      matchType: 'fuzzy',
      matchedFixedInputs,
      matchedSpokenOverview,
      matchedDisableLLMFollowUp,
      candidates: topCandidates,
    };
  }

  private matchSampleUtterancePattern(
    sample: string,
    normalizedInput: string,
    strippedInput: string
  ): Record<string, unknown> | null {
    const tokens = this.tokenizePatternSample(sample);
    if (tokens.length === 0 || !tokens.some(token => token.type === 'slot')) {
      return null;
    }
    const parts = tokens.map(token =>
      token.type === 'text' ? this.escapeRegex(token.value) : '(.+?)'
    );
    const regex = new RegExp(`^${parts.join('\\s+')}$`);
    const match = regex.exec(normalizedInput) || (strippedInput ? regex.exec(strippedInput) : null);
    if (!match) {
      return null;
    }
    const args: Record<string, unknown> = {};
    let index = 1;
    tokens.forEach(token => {
      if (token.type !== 'slot') {
        return;
      }
      const value = match[index];
      index += 1;
      if (typeof value === 'string' && value.trim()) {
        args[token.value] = value.trim();
      }
    });
    return Object.keys(args).length > 0 ? args : null;
  }

  private tokenizePatternSample(sample: string): Array<{ type: 'text' | 'slot'; value: string }> {
    const tokens: Array<{ type: 'text' | 'slot'; value: string }> = [];
    const pattern = /\{([^}]+)\}/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(sample)) !== null) {
      const text = sample.slice(lastIndex, match.index);
      const normalizedText = normalizeSampleUtterance(text);
      if (normalizedText) {
        normalizedText.split(' ').forEach(token => {
          if (token) {
            tokens.push({ type: 'text', value: token });
          }
        });
      }
      const name = match[1]?.trim();
      if (name) {
        tokens.push({ type: 'slot', value: name });
      }
      lastIndex = match.index + match[0].length;
    }

    const tail = sample.slice(lastIndex);
    const normalizedTail = normalizeSampleUtterance(tail);
    if (normalizedTail) {
      normalizedTail.split(' ').forEach(token => {
        if (token) {
          tokens.push({ type: 'text', value: token });
        }
      });
    }

    return tokens;
  }

  private escapeRegex(value: string): string {
    return value.replace(/[-/\\^$*+?.()|[\\\]{}]/g, '\\$&');
  }
}
