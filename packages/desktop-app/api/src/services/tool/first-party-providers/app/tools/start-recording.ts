import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { StartRecordingTool as DesktopStartRecordingTool } from '../../desktop/tools/start-recording';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { CallToolResult } from '@aglit-ai/types';

/**
 * App Start Recording tool – thin wrapper around the desktop recorder so apps appear in tooling lists
 */
export class DesktopStartRecordingTool extends DesktopStartRecordingTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_start_recording';
  }

  get name(): string {
    return 'p1_desktop_start_recording';
  }

  get displayName(): string {
    return 'Start Application Recording';
  }

  get description(): string {
    return 'Start recording the screen or focused application. Use the matching stop tool to save the video to session assets.';
  }

  get shortDescription(): string {
    return 'Start app recording';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Recording'];
  }

  get providerId(): string {
    return 'app';
  }

  // Ensure metadata marks this as an app action for downstream UI
  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const result = await super.execute(args, context);
    result._meta = {
      ...(result._meta || {}),
      provider: 'app',
    };
    return result;
  }
}
