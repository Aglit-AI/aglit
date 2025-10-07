import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import {
  CreateTerminalProfileRequest,
  TerminalSecuritySettings,
} from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalBuilderTool } from '../base-terminal-builder-tool';

interface CreateArgs {
  name: string;
  description?: string;
  securitySettings?: TerminalSecuritySettings;
  settings?: Record<string, any>;
}

export class CreateTerminalProfileTool extends BaseTerminalBuilderTool {
  get id(): string {
    return '1p_terminal_builder_create_terminal_profile';
  }

  get name(): string {
    return 'Create Terminal Profile';
  }

  get description(): string {
    return 'Create a new terminal sandbox profile with optional command and filesystem restrictions.';
  }

  get shortDescription(): string {
    return 'Create terminal profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'terminal-builder';
  }

  get autoExecute(): boolean {
    return true; // Sandbox creation is safe to run without manual approval
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          description: 'Display name for the terminal profile'
        },
        description: {
          type: 'string',
          description: 'Optional description for when this sandbox should be used'
        },
        securitySettings: {
          type: 'object',
          description: 'Terminal sandbox configuration',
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
              // Codex CLI's schema parser only supports boolean additionalProperties.
              // Allow arbitrary keys and validate values during execution.
              additionalProperties: true
            },
            timeoutSeconds: { type: 'number' },
            maxProcesses: { type: 'number' },
            primaryProvider: { type: 'string', enum: ['claude', 'codex', 'default'] },
            executionMode: { type: 'string', enum: ['container', 'unrestricted'] }
          }
        },
        settings: {
          type: 'object',
          description: 'Additional profile settings (advanced)'
        }
      },
      required: ['name']
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Created terminal profile serialized with ISO timestamps'
        }
      },
      required: ['profile']
    };
    return schema;
  }

  async execute(rawArgs: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const { name, description, securitySettings, settings } = rawArgs as CreateArgs;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return this.createErrorResult('Name is required to create a terminal profile.');
    }

    try {
      const service = this.ensureService();
      const payload: CreateTerminalProfileRequest = {
        name: name.trim(),
        description: description?.trim() || '',
        settings: {}
      };

      if (settings && typeof settings === 'object') {
        payload.settings = { ...settings };
      }

      if (securitySettings && typeof securitySettings === 'object') {
        payload.settings = {
          ...(payload.settings || {}),
          securitySettings: {
            ...(payload.settings?.securitySettings || {}),
            ...securitySettings
          }
        };
      }

      const profile = await service.createProfile(payload);
      const serialized = this.serializeProfile(profile);

      return this.createSuccessResult(
        { profile: serialized },
        `Terminal profile created successfully. Current state:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create terminal profile: ${message}`);
    }
  }
}
