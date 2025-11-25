import { AgentMemoryRecord, AgentMemoryType } from '@aglit-ai/types';
import { AgentMemoryService } from '../../../../agent/agent-memory-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

const MEMORY_TYPES: AgentMemoryType[] = ['website', 'path', 'entity'];

// Shared memory tool description
const UPDATE_MEMORY_TOOL_DESCRIPTION =
  'You MUST call this at the end of every session. Create or update a memory for the current agent. Provide a concise name, the grouping key (e.g., URL, folder, or entity), the type (website, path, entity), and the raw text value to remember. You MUST use this when you discover or need to revise a reusable memory that can help in future situations.';

export class UpdateMemoryTool extends BaseTool {
  constructor(private readonly memoryService: AgentMemoryService) {
    super();
  }

  get id(): string {
    return 'p1_system_update_memory';
  }

  get description(): string {
    return UPDATE_MEMORY_TOOL_DESCRIPTION;
  }

  get shortDescription(): string {
    return 'Create or update agent memory';
  }

  get categories(): string[] {
    return ['System'];
  }

  override get autoExecute(): boolean {
    return true; // Memory writes are safe to run without extra approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Short label for the memory (keep it concise and descriptive).',
        },
        type: {
          type: 'string',
          enum: MEMORY_TYPES,
          description:
            'Memory category: website (site-specific context), path (filesystem location), or entity (person/organization).',
        },
        grouping: {
          type: 'string',
          description:
            'Grouping key for organizing memories. For websites this is usually the URL, for paths the filesystem location, and for entities the canonical name.',
        },
        value: {
          type: 'string',
          description:
            'Raw text to store. This should contain the factual content or helper notes you want to persist.',
        },
      },
      required: ['name', 'type', 'grouping', 'value'],
    };
  }

  async execute(args: any, context?: ToolExecutionContext) {
    try {
      if (!context?.agentId) {
        return this.createErrorResult('Cannot update memory without an active agent context.');
      }

      const record: AgentMemoryRecord = await this.memoryService.updateMemory(context.agentId, {
        type: args.type,
        grouping: args.grouping,
        name: args.name,
        value: args.value,
      });

      const messageLines = [
        `🧠 **Memory Saved**`,
        `- Name: ${record.name}`,
        `- Type: ${record.type}`,
        `- Grouping: ${record.grouping}`,
        `- Updated: ${record.updatedAt}`,
        `- Preview: ${record.valuePreview ?? '(no preview available)'}`,
      ];

      return this.createSuccessResult({ memory: record }, messageLines.join('\n'));
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to update memory');
    }
  }
}
