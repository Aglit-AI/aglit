import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

export class ListTerminalProfilesTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_list_terminal_profiles';
  }

  get name(): string {
    return 'p1_list_terminal_profiles';
  }

  get description(): string {
    return 'List all available terminal profiles with their configurations and security settings.';
  }

  get shortDescription(): string {
    return 'List all terminal profiles';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'terminal-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {},
      required: [],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profiles: {
          type: 'array',
          description: 'Array of terminal profiles',
        },
        total: {
          type: 'integer',
          description: 'Total number of profiles',
        },
      },
      required: ['profiles', 'total'],
    };
    return schema;
  }

  async execute(
    _args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.logExecution('Listing terminal profiles');

      const service = this.ensureService();
      const profiles = await service.listProfiles();

      const serializedProfiles = profiles.map(profile => this.serializeProfile(profile));

      return this.createSuccessResult(
        { profiles: serializedProfiles, total: serializedProfiles.length },
        `Found ${serializedProfiles.length} terminal profile(s)`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list terminal profiles: ${message}`);
    }
  }
}
