import { AgentMemorySummary, AgentMemoryType } from '@aglit-ai/types';
import { AgentMemoryService } from '../../../../agent/agent-memory-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

const MEMORY_TYPES: AgentMemoryType[] = ['website', 'path', 'entity'];

export class ListMemoriesTool extends BaseTool {
  constructor(private readonly memoryService: AgentMemoryService) {
    super();
  }

  get id(): string {
    return 'p1_system_list_memories';
  }

  get description(): string {
    return 'List stored memories for the current agent. Use this to discover available memories and decide which ones to view in detail.';
  }

  get shortDescription(): string {
    return 'List stored memories';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        type: {
          type: 'string',
          enum: MEMORY_TYPES,
          description: 'Optional filter by memory type (website, path, or entity).',
        },
        grouping: {
          type: 'string',
          description:
            'Optional filter by grouping (e.g., a specific URL, folder path, or entity name).',
        },
      },
      required: [],
    };
  }

  async execute(args: any, context?: ToolExecutionContext) {
    try {
      if (!context?.agentId) {
        return this.createErrorResult('Cannot list memories without an active agent context.');
      }

      const memories: AgentMemorySummary[] = await this.memoryService.listMemories(
        context.agentId,
        {
          type: args.type,
          grouping: args.grouping,
        }
      );

      if (memories.length === 0) {
        return this.createSuccessResult(
          { memories: [] },
          'ℹ️ No stored memories found for this agent.'
        );
      }

      const lines = memories.map(
        memory =>
          `- ${memory.name} (${memory.type}, grouping: ${memory.grouping}, updated: ${memory.updatedAt})`
      );

      const message = [
        `🧠 **Stored Memories (${memories.length})**`,
        ...lines,
        '',
        'Use `p1_system_view_memory` with the name, grouping, and type to read a specific memory.',
      ].join('\n');

      return this.createSuccessResult({ memories }, message);
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to list memories');
    }
  }
}
