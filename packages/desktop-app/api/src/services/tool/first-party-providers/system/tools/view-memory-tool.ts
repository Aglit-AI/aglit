import { AgentMemoryRecord, AgentMemoryType } from '@aglit-ai/types';
import { AgentMemoryService } from '../../../../agent/agent-memory-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

const MEMORY_TYPES: AgentMemoryType[] = ['website', 'path', 'entity'];

export class ViewMemoryTool extends BaseTool {
  constructor(private readonly memoryService: AgentMemoryService) {
    super();
  }

  get id(): string {
    return '1p_system_view_memory';
  }

  get description(): string {
    return 'Read the full contents of a stored memory for the current agent.';
  }

  get shortDescription(): string {
    return 'View memory details';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Exact name of the memory to retrieve.',
        },
        type: {
          type: 'string',
          enum: MEMORY_TYPES,
          description: 'Type of the memory (website, path, entity).',
        },
        grouping: {
          type: 'string',
          description: 'Grouping label used when the memory was stored (URL, path, or entity name).',
        },
      },
      required: ['name', 'type', 'grouping'],
    };
  }

  async execute(args: any, context?: ToolExecutionContext) {
    try {
      if (!context?.agentId) {
        return this.createErrorResult('Cannot view memory without an active agent context.');
      }

      const memory: AgentMemoryRecord = await this.memoryService.viewMemory(
        context.agentId,
        args.type,
        args.grouping,
        args.name
      );

      const message = [
        `🧠 **Memory: ${memory.name}** (${memory.type})`,
        `Grouping: ${memory.grouping}`,
        `Created: ${memory.createdAt}`,
        `Updated: ${memory.updatedAt}`,
        '',
        '```',
        memory.value,
        '```',
      ].join('\n');

      return this.createSuccessResult(
        { memory },
        message
      );
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to view memory');
    }
  }
}
