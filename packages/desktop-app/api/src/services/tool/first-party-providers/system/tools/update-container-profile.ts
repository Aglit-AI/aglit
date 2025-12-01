import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import containerProfileSchema from '@aglit-ai/types/schema/container-profile-config.schema.json';
import {
  TerminalSecuritySettings as ContainerSecuritySettings,
  UpdateTerminalProfileRequest as UpdateContainerProfileRequest,
} from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseContainerBuilderTool } from '../base-container-builder-tool';

interface UpdateArgs {
  profileId: string;
  name?: string;
  description?: string;
  securitySettings?: ContainerSecuritySettings;
  settings?: Record<string, any>;
}

export class UpdateContainerProfileTool extends BaseContainerBuilderTool {
  get id(): string {
    return 'p1_system_update_container_profile';
  }

  get name(): string {
    return 'Update Container Profile';
  }

  get description(): string {
    return 'Modify container profile metadata or sandbox settings. Provide only the fields you wish to change.';
  }

  get shortDescription(): string {
    return 'Adjust container sandbox rules';
  }

  get categories(): string[] {
    return ['Profiles', 'Container'];
  }

  get providerId(): string {
    return 'container-builder';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    const schema = JSON.parse(JSON.stringify(containerProfileSchema)) as ExtendedJSONSchema;
    schema.required = ['profileId'];
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Updated container profile serialized with ISO timestamps',
        },
      },
      required: ['profile'],
    };
    return schema;
  }

  async execute(
    rawArgs: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId, name, description, securitySettings, settings } = rawArgs as UpdateArgs;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to update a container profile.');
    }

    if (
      name === undefined &&
      description === undefined &&
      securitySettings === undefined &&
      settings === undefined
    ) {
      return this.createErrorResult(
        'Provide at least one of name, description, securitySettings, or settings to update.'
      );
    }

    try {
      this.logExecution('Updating container profile', {
        profileId,
        hasSecuritySettings: Boolean(securitySettings),
      });

      const service = this.ensureService();

      const updatePayload: UpdateContainerProfileRequest = {};

      if (name !== undefined) {
        updatePayload.name = name;
      }

      if (description !== undefined) {
        updatePayload.description = description;
      }

      const mergedSettings: Record<string, any> = {};

      if (settings && typeof settings === 'object') {
        Object.assign(mergedSettings, settings);
      }

      if (securitySettings && typeof securitySettings === 'object') {
        mergedSettings.securitySettings = {
          ...(mergedSettings.securitySettings || {}),
          ...securitySettings,
        };
      }

      if (Object.keys(mergedSettings).length > 0) {
        updatePayload.settings = mergedSettings;
      }

      const updatedProfile = await service.updateProfile(profileId, updatePayload);
      const serialized = this.serializeProfile(updatedProfile);

      return this.createSuccessResult(
        { profile: serialized },
        `Container profile updated successfully. Current state:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to update container profile: ${message}`);
    }
  }
}
