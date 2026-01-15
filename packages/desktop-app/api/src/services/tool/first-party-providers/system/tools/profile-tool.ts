import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BrowserProfileTool } from './browser-profile-tool';
import { DesktopAppProfileTool } from './desktop-app-profile-tool';
import { TerminalProfileTool } from './terminal-profile-tool';

type ProfileTarget = 'browser' | 'terminal' | 'desktop';

/**
 * Consolidated profile tool for browser, terminal, and desktop profiles.
 */
export class ProfileTool extends BaseTool {
  private readonly tools: Map<ProfileTarget, BaseTool>;

  constructor() {
    super();
    this.tools = new Map<ProfileTarget, BaseTool>([
      ['browser', new BrowserProfileTool()],
      ['terminal', new TerminalProfileTool()],
      ['desktop', new DesktopAppProfileTool()],
    ]);
  }

  get id(): string {
    return 'p1_profile';
  }

  get name(): string {
    return 'p1_profile';
  }

  get displayName(): string {
    return getToolSchema('p1_profile')?.displayName ?? 'Profile';
  }

  get description(): string {
    return getToolSchema('p1_profile')?.description ?? 'Manage browser/terminal/desktop profiles.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profile, action, args: nestedArgs, ...rest } = args ?? {};
    if (!profile) {
      return this.createErrorResult('profile is required');
    }
    if (!action) {
      return this.createErrorResult('action is required');
    }

    const target = String(profile) as ProfileTarget;
    const delegate = this.tools.get(target);
    if (!delegate) {
      return this.createErrorResult(`Unsupported profile type: ${profile}`);
    }

    const forwardedArgs = { action, ...(nestedArgs ?? {}), ...rest };
    const result = await delegate.execute(forwardedArgs, context);
    if (result?._meta) {
      result._meta.toolName = this.name;
    }
    return result;
  }
}
