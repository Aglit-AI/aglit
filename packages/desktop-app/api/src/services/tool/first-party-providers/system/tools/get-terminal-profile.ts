import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

export class GetTerminalProfileTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_terminal_profile';
  }

  get name(): string {
    return 'Get Terminal Profile';
  }

  get description(): string {
    return 'Return the current configuration for a terminal profile, including sandbox rules and metadata.';
  }

  get shortDescription(): string {
    return 'Inspect terminal profile settings';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'container-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the terminal profile to inspect',
        },
      },
      required: ['profileId'],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Serialized terminal profile with ISO timestamps and version metadata',
        },
      },
      required: ['profile'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to load a terminal profile.');
    }

    try {
      this.logExecution('Fetching terminal profile', { profileId });

      const service = this.ensureService();
      const profile = await service.getProfile(profileId);

      if (!profile) {
        return this.createErrorResult(`Terminal profile not found: ${profileId}`);
      }

      const serialized = this.serializeProfile(profile);

      return this.createSuccessResult(
        { profile: serialized },
        `Terminal profile details:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get terminal profile: ${message}`);
    }
  }
}
