import { inject, singleton } from 'tsyringe';

import type { AgentConfig } from '@aglit-ai/types';

import { ToolsProviderService } from '../tool/tools-provider-service';

@singleton()
export class ChatContextBuilder {
  constructor(
    @inject('ToolsProviderService')
    private readonly toolsProviderService?: ToolsProviderService | null
  ) {}

  private collapseWhitespace(value: string): string {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  }

  private summarizeInputSchema(schema: any): string | null {
    if (!schema || typeof schema !== 'object') {
      return null;
    }
    const properties = (schema as Record<string, any>).properties;
    if (!properties || typeof properties !== 'object') {
      return null;
    }
    const required = new Set<string>(
      Array.isArray((schema as Record<string, any>).required)
        ? (schema as Record<string, any>).required
        : []
    );
    const segments: string[] = [];
    for (const [name, rawDef] of Object.entries(properties)) {
      const def = (rawDef ?? {}) as Record<string, any>;
      const typeField = def.type;
      let typeValue: string | undefined;
      if (Array.isArray(typeField)) {
        typeValue = typeField.map(value => String(value)).join('|');
      } else if (typeof typeField === 'string') {
        typeValue = typeField;
      }
      const notes: string[] = [];
      if (typeValue) {
        notes.push(typeValue);
      }
      if (required.has(name)) {
        notes.push('required');
      }
      const desc =
        typeof def.description === 'string' ? this.collapseWhitespace(def.description) : '';
      const detailParts: string[] = [];
      if (notes.length) {
        detailParts.push(notes.join(', '));
      }
      if (desc) {
        detailParts.push(desc);
      }
      const detail = detailParts.length ? ` (${detailParts.join(' — ')})` : '';
      segments.push(`${name}${detail}`);
    }
    if (!segments.length) {
      return null;
    }
    const maxSegments = 5;
    const limitedSegments =
      segments.length > maxSegments ? [...segments.slice(0, maxSegments), '…'] : segments;
    return limitedSegments.join('; ');
  }

  async buildToolCatalogSection(agent?: AgentConfig | null): Promise<string | null> {
    if (!agent?.toolIds || agent.toolIds.length === 0) {
      return null;
    }

    // PERF: Fetch all tools once instead of calling findTool 38+ times sequentially
    // This reduces latency from ~1000ms to ~10ms
    const allTools = this.toolsProviderService
      ? await this.toolsProviderService.getAllProviderTools()
      : [];

    // Build a lookup map for O(1) access
    const toolLookup = new Map<string, any>();
    for (const tool of allTools) {
      if (tool.id) toolLookup.set(tool.id, tool);
      if (tool.name) toolLookup.set(tool.name, tool);
      // Also index by displayName for fuzzy matching
      if (tool.displayName) toolLookup.set(tool.displayName.toLowerCase(), tool);
    }

    const seen = new Set<string>();
    const lines: string[] = [];
    for (const toolId of agent.toolIds) {
      if (seen.has(toolId)) {
        continue;
      }
      seen.add(toolId);

      let line = `- ${toolId}`;

      // Look up tool from pre-fetched map (O(1) instead of async findTool)
      const tool = toolLookup.get(toolId) || toolLookup.get(toolId.toLowerCase());
      if (tool) {
        try {
          const nameCandidates = [
            tool?.displayName,
            (tool as any)?.humanReadableName,
            tool?.name,
            toolId,
          ];
          const displayNameCandidate = nameCandidates.find(
            candidate => typeof candidate === 'string' && candidate.trim().length > 0
          );
          const displayName =
            typeof displayNameCandidate === 'string' ? displayNameCandidate : toolId;
          let description = '';
          if (
            typeof tool.shortDescription === 'string' &&
            tool.shortDescription.trim().length > 0
          ) {
            description = this.collapseWhitespace(tool.shortDescription);
          } else if (typeof tool.description === 'string' && tool.description.trim().length > 0) {
            description = this.collapseWhitespace(tool.description);
          }
          const inputSummary = this.summarizeInputSchema(tool.inputSchema);

          const details: string[] = [];
          if (displayName && displayName !== toolId) {
            details.push(displayName);
          }
          if (description) {
            details.push(description);
          }

          let detailText = details.length ? ` — ${details.join(' — ')}` : '';
          if (inputSummary) {
            detailText += detailText
              ? ` (inputs: ${inputSummary})`
              : ` (inputs: ${inputSummary})`;
          }

          line = `- ${toolId}${detailText}`;
        } catch (error) {
          console.warn(`⚠️ [ChatContextBuilder] Failed to describe tool ${toolId}:`, error);
        }
      }

      lines.push(line);
    }

    if (!lines.length) {
      return null;
    }

    return [...lines].join('\n');
  }

  appendToolCatalog(basePrompt: string | undefined, catalog: string | null): string | undefined {
    if (!catalog) {
      return basePrompt;
    }
    if (!basePrompt || basePrompt.trim().length === 0) {
      return catalog;
    }
    return `${basePrompt}\n\n${catalog}`;
  }
}
