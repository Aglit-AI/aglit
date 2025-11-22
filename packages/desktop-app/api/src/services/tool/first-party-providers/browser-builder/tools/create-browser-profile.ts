import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { CreateProfileRequest } from '../../../../profile/browser-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserBuilderTool } from '../base-browser-builder-tool';

interface CreateArgs {
  name: string;
  description?: string;
  securitySettings?: {
    allowedOrigins?: string[];
  };
  settings?: Record<string, any>;
}

export class CreateBrowserProfileTool extends BaseBrowserBuilderTool {
  get id(): string {
    return 'p1_browser_builder_create_browser_profile';
  }

  get name(): string {
    return 'p1_browser_builder_create_browser_profile';
  }

  get description(): string {
    return 'Create a new browser profile with optional security restrictions.';
  }

  get shortDescription(): string {
    return 'Create browser profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-builder';
  }

  get autoExecute(): boolean {
    return true; // Safe default profile creation should not require manual approval
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          description: 'Display name for the new browser profile',
        },
        description: {
          type: 'string',
          description: 'Optional description explaining when to use this profile',
        },
        securitySettings: {
          type: 'object',
          description: 'Security settings restricting allowed origins',
          properties: {
            allowedOrigins: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of allowed origins (leave empty for unrestricted access)',
            },
          },
        },
        settings: {
          type: 'object',
          description: 'Additional profile settings to persist (advanced)',
        },
      },
      required: ['name'],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Created profile serialized with ISO timestamps',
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
    const { name, description, securitySettings, settings } = rawArgs as CreateArgs;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return this.createErrorResult('Name is required to create a browser profile.');
    }

    try {
      const service = this.ensureService();
      const payload: CreateProfileRequest = {
        name: name.trim(),
        description: description?.trim() || '',
        settings: {},
      };

      if (settings && typeof settings === 'object') {
        payload.settings = { ...settings };
      }

      if (securitySettings && typeof securitySettings === 'object') {
        payload.settings = {
          ...(payload.settings || {}),
          securitySettings: {
            ...(payload.settings?.securitySettings || {}),
            ...securitySettings,
          },
        };
      }

      const profile = await service.createProfile(payload);
      const serialized = this.serializeProfile(profile);

      return this.createSuccessResult(
        { profile: serialized },
        `Browser profile created successfully. Current state:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create browser profile: ${message}`);
    }
  }
}
