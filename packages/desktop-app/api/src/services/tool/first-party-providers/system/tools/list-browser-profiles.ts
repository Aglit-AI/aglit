import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class ListBrowserProfilesTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_list_browser_profiles';
  }

  get name(): string {
    return 'p1_list_browser_profiles';
  }

  get description(): string {
    return 'List all available browser profiles with their configurations and usage stats.';
  }

  get shortDescription(): string {
    return 'List all browser profiles';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-profile-builder';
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
          description: 'Array of browser profiles with serialized timestamps',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              settings: { type: 'object' },
              createdAt: { type: 'string', format: 'date-time' },
              updatedAt: { type: 'string', format: 'date-time' },
              lastUsed: { type: 'string', format: 'date-time', nullable: true },
              isActive: { type: 'boolean' },
              isManaged: { type: 'boolean' },
            },
          },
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
      this.logExecution('Listing browser profiles');

      const service = this.ensureService();
      const profiles = await service.listProfiles();

      const serializedProfiles = profiles.map(profile => this.serializeProfile(profile));

      return this.createSuccessResult(
        { profiles: serializedProfiles, total: serializedProfiles.length },
        `Found ${serializedProfiles.length} browser profile(s):\n\n${serializedProfiles.map(p => `- ${p.name} (${p.id})`).join('\n')}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list browser profiles: ${message}`);
    }
  }
}
