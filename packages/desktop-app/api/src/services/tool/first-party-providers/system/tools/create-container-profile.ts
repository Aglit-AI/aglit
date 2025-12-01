import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import containerProfileSchema from '@aglit-ai/types/schema/container-profile-config.schema.json';
import {
  CreateTerminalProfileRequest as CreateContainerProfileRequest,
  TerminalSecuritySettings as ContainerSecuritySettings,
} from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseContainerBuilderTool } from '../base-container-builder-tool';

interface CreateArgs {
  name: string;
  description?: string;
  securitySettings?: ContainerSecuritySettings;
  settings?: Record<string, any>;
}

export class CreateContainerProfileTool extends BaseContainerBuilderTool {
  get id(): string {
    return 'p1_system_create_container_profile';
  }

  get name(): string {
    return 'Create Container Profile';
  }

  get description(): string {
    return 'Create a new container sandbox profile with optional command and filesystem restrictions.';
  }

  get shortDescription(): string {
    return 'Create container profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Container'];
  }

  get providerId(): string {
    return 'container-builder';
  }

  get autoExecute(): boolean {
    return true; // Sandbox creation is safe to run without manual approval
  }

  get inputSchema() {
    const schema = JSON.parse(JSON.stringify(containerProfileSchema)) as ExtendedJSONSchema;
    schema.required = ['name'];
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Created container profile serialized with ISO timestamps',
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
      return this.createErrorResult('Name is required to create a container profile.');
    }

    try {
      const service = this.ensureService();
      const payload: CreateContainerProfileRequest = {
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
        `Container profile created successfully. Current state:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create container profile: ${message}`);
    }
  }
}
