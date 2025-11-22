import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseContainerBuilderTool } from '../base-container-builder-tool';

export class GetContainerProfileTool extends BaseContainerBuilderTool {
  get id(): string {
    return 'p1_container_builder_get_container_profile';
  }

  get name(): string {
    return 'Get Container Profile';
  }

  get description(): string {
    return 'Return the current configuration for a container profile, including sandbox rules and metadata.';
  }

  get shortDescription(): string {
    return 'Inspect container profile settings';
  }

  get categories(): string[] {
    return ['Profiles', 'Container'];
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
          description: 'ID of the container profile to inspect',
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
          description: 'Serialized container profile with ISO timestamps and version metadata',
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
      return this.createErrorResult('profileId is required to load a container profile.');
    }

    try {
      this.logExecution('Fetching container profile', { profileId });

      const service = this.ensureService();
      const profile = await service.getProfile(profileId);

      if (!profile) {
        return this.createErrorResult(`Container profile not found: ${profileId}`);
      }

      const serialized = this.serializeProfile(profile);

      return this.createSuccessResult(
        { profile: serialized },
        `Container profile details:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get container profile: ${message}`);
    }
  }
}
