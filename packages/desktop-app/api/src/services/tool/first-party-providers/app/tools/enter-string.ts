import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../desktop/desktop-service';
import { AppTypeTool } from './type';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * EnterStringTool - convenience wrapper that types a string and confirms with Enter.
 * Useful for command palettes or prompts where a final return keystroke is required.
 */
export class AppEnterStringTool extends AppTypeTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_app_enter_string';
  }

  get name(): string {
    return '1p_app_enter_string';
  }

  get description(): string {
    return `Type a string into the focused application and automatically press Enter afterwards.

This builds on \`1p_app_type\` but saves you from appending \\r manually — perfect for command prompts or search boxes that require confirmation.`;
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
