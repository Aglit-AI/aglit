import { CallToolResult } from '@aglit-ai/types';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { StopRecordingTool as DesktopStopRecordingTool } from '../../desktop/tools/stop-recording';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * App Stop Recording tool – wraps the desktop stop recording flow so recordings appear under the app provider.
 */
export class DesktopStopRecordingTool extends DesktopStopRecordingTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_stop_recording';
  }

  get name(): string {
    return 'p1_desktop_stop_recording';
  }

  get displayName(): string {
    return 'Stop Application Recording';
  }

  get description(): string {
    return 'Stop the active recording started by the app start recording tool and save the video to session assets.';
  }

  get shortDescription(): string {
    return 'Stop app recording';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Recording'];
  }

  get providerId(): string {
    return 'app';
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const result = await super.execute(args, context);
    result._meta = {
      ...(result._meta || {}),
      provider: 'app',
    };
    return result;
  }
}
