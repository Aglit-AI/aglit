import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { DesktopTypeTool } from './type';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * EnterStringTool - convenience wrapper that types a string and confirms with Enter.
 * Useful for command palettes or prompts where a final return keystroke is required.
 */
export class DesktopEnterStringTool extends DesktopTypeTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_enter';
  }

  get name(): string {
    return 'p1_desktop_enter';
  }

  get displayName(): string {
    return 'Enter Text in Application';
  }

  get description(): string {
    return `Type a string into the target application (no focus change required) and automatically press Enter afterwards.

This builds on \`p1_desktop_type\` but saves you from appending \\r manually — perfect for command prompts or search boxes that require confirmation.`;
  }

  get shortDescription(): string {
    return 'Type text and press Enter';
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const clonedArgs = { ...args };
    if (typeof clonedArgs.text !== 'string') {
      throw new Error('text is required and must be a string');
    }

    const alreadyTerminated = /[\r\n]$/.test(clonedArgs.text);

    if (!alreadyTerminated) {
      clonedArgs.text = `${clonedArgs.text}\r`;
    }

    return await super.execute(clonedArgs, context);
  }
}
