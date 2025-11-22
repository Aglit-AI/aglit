import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { UpdateProfileRequest } from '../../../../profile/browser-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserBuilderTool } from '../base-browser-builder-tool';

interface UpdateArgs {
  profileId: string;
  name?: string;
  description?: string;
  securitySettings?: {
    allowedOrigins?: string[];
  };
  settings?: Record<string, any>;
}

export class UpdateBrowserProfileTool extends BaseBrowserBuilderTool {
  get id(): string {
    return 'p1_browser_builder_update_browser_profile';
  }

  get name(): string {
    return 'p1_browser_builder_update_browser_profile';
  }

  get description(): string {
    return 'Update browser profile metadata or security settings. Provide only the fields you want to change.';
  }

  get shortDescription(): string {
    return 'Modify browser profile configuration';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-builder';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the browser profile to update',
        },
        name: {
          type: 'string',
          description: 'New display name for the profile',
        },
        description: {
          type: 'string',
          description: 'New description explaining the profile usage',
        },
        securitySettings: {
          type: 'object',
          description: 'Security settings such as allowedOrigins constraints',
          properties: {
            allowedOrigins: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of allowed origins (empty allows all)',
            },
          },
        },
        settings: {
          type: 'object',
          description: 'Additional settings object merged into the existing profile settings',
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
          description: 'Updated browser profile serialized with ISO timestamps',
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
      return this.createErrorResult('profileId is required to update a browser profile.');
    }

    if (
      name === undefined &&
      description === undefined &&
      securitySettings === undefined &&
      settings === undefined
    ) {
      return this.createErrorResult(
        'Provide at least one field (name, description, securitySettings, or settings) to update.'
      );
    }

    try {
      this.logExecution('Updating browser profile', {
        profileId,
        name,
        hasSecuritySettings: Boolean(securitySettings),
      });

      const service = this.ensureService();

      const updatePayload: UpdateProfileRequest = {};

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
        `Browser profile updated successfully. Current state:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to update browser profile: ${message}`);
    }
  }
}
