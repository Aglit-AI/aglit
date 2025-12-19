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
