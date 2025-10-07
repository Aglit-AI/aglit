import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import {
  TerminalSecuritySettings,
  UpdateTerminalProfileRequest,
} from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalBuilderTool } from '../base-terminal-builder-tool';

interface UpdateArgs {
  profileId: string;
  name?: string;
  description?: string;
  securitySettings?: TerminalSecuritySettings;
  settings?: Record<string, any>;
}

export class UpdateTerminalProfileTool extends BaseTerminalBuilderTool {
  get id(): string {
    return '1p_terminal_builder_update_terminal_profile';
  }

  get name(): string {
    return 'Update Terminal Profile';
  }

  get description(): string {
    return 'Modify terminal profile metadata or sandbox settings. Provide only the fields you wish to change.';
  }

  get shortDescription(): string {
    return 'Adjust terminal sandbox rules';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'terminal-builder';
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
          description: 'ID of the terminal profile to update'
        },
        name: {
          type: 'string',
          description: 'New display name for the profile'
        },
        description: {
          type: 'string',
          description: 'New description that explains when to use this profile'
        },
        securitySettings: {
          type: 'object',
          description: 'Terminal sandbox configuration to merge into the existing profile',
          properties: {
            shell: { type: 'string' },
            workingDirectory: { type: 'string' },
            allowedCommands: {
              type: 'array',
              items: { type: 'string' }
            },
            allowedReadDirectories: {
              type: 'array',
              items: { type: 'string' }
            },
            allowedWriteDirectories: {
              type: 'array',
              items: { type: 'string' }
            },
            environmentVariables: {
              type: 'object',
              // Codex CLI expects additionalProperties to be boolean; allow any keys here.
              additionalProperties: true
            },
            timeoutSeconds: { type: 'number' },
            maxProcesses: { type: 'number' },
            primaryProvider: { type: 'string', enum: ['claude', 'codex', 'default'] }
          }
        },
        settings: {
          type: 'object',
          description: 'Additional settings object merged into the profile settings (advanced)'
        }
      },
      required: ['profileId']
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Updated terminal profile serialized with ISO timestamps'
        }
      },
      required: ['profile']
    };
    return schema;
  }

  async execute(rawArgs: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const { profileId, name, description, securitySettings, settings } = rawArgs as UpdateArgs;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to update a terminal profile.');
    }

    if (
      name === undefined &&
      description === undefined &&
      securitySettings === undefined &&
      settings === undefined
    ) {
      return this.createErrorResult('Provide at least one of name, description, securitySettings, or settings to update.');
    }

    try {
      this.logExecution('Updating terminal profile', { profileId, hasSecuritySettings: Boolean(securitySettings) });

      const service = this.ensureService();

      const updatePayload: UpdateTerminalProfileRequest = {};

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
          ...securitySettings
        };
      }

      if (Object.keys(mergedSettings).length > 0) {
        updatePayload.settings = mergedSettings;
      }

      const updatedProfile = await service.updateProfile(profileId, updatePayload);
      const serialized = this.serializeProfile(updatedProfile);

      return this.createSuccessResult(
        { profile: serialized },
        `Terminal profile updated successfully. Current state:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to update terminal profile: ${message}`);
    }
  }
}
