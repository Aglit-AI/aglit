import { AgentMemoryType } from '@aglit-ai/types';
import { AgentMemoryService } from '../../../../agent/agent-memory-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

const MEMORY_TYPES: AgentMemoryType[] = ['website', 'path', 'entity'];

export class DeleteMemoryTool extends BaseTool {
  constructor(private readonly memoryService: AgentMemoryService) {
    super();
  }

  get id(): string {
    return 'p1_system_delete_memory';
  }

  get description(): string {
    return 'Delete a stored memory for the current agent. Use cautiously, as this permanently removes the stored information.';
  }

  get shortDescription(): string {
    return 'Delete a memory';
  }

  get categories(): string[] {
    return ['System'];
  }

  override get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Exact name of the memory to delete.',
        },
        type: {
          type: 'string',
          enum: MEMORY_TYPES,
          description: 'Type of the memory (website, path, entity).',
        },
        grouping: {
          type: 'string',
          description:
            'Grouping label used when the memory was stored (URL, path, or entity name).',
        },
      },
      required: ['name', 'type', 'grouping'],
    };
  }

  async execute(args: any, context?: ToolExecutionContext) {
    try {
      if (!context?.agentId) {
        return this.createErrorResult('Cannot delete memory without an active agent context.');
      }

      await this.memoryService.deleteMemory(context.agentId, args.type, args.grouping, args.name);

      return this.createSuccessResult(
        { deleted: true },
        `🧠 Memory "${args.name}" (${args.type}, grouping: ${args.grouping}) has been deleted.`
      );
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to delete memory');
    }
  }
}
