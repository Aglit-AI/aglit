import * as fs from 'fs';
import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { openAndSearchFriend, captureFinMyWindow } from './find-my-friends-bridge';

/**
 * Tool for locating friends and family via macOS Find My app.
 * Opens the app, searches for a friend by name, takes a screenshot,
 * and returns it for visual analysis.
 */
export class FindMyFriendsTool extends BaseAppleTool {
  get id(): string {
    return 'office_app_find_my_friends';
  }

  get name(): string {
    return 'office_app_find_my_friends';
  }

  get displayName(): string {
    return 'Find My Friends';
  }

  get description(): string {
    return 'Locate friends and family who share their location via Find My. Opens the Find My app, searches for a person by name, and returns a screenshot for visual analysis of their location.';
  }

  get shortDescription(): string {
    return 'Locate friends via Find My';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'FindMy';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.findmy';
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { action, name, query } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'find_my_friend':
          return await this.findMyFriend(name || query);
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }
    } catch (error: any) {
      console.error(`❌ [FindMyFriendsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute Find My Friends operation');
    }
  }

  private async findMyFriend(name: string): Promise<CallToolResult> {
    if (!name || name.trim().length === 0) {
      return this.formatErrorResult('Name is required for find_my_friend action');
    }

    const trimmedName = name.trim();

    try {
      // Open Find My and search for the friend
      console.log(`📍 [FindMyFriendsTool] Searching for "${trimmedName}" in Find My...`);
      await openAndSearchFriend(trimmedName);

      // Wait for the UI to settle after searching
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Capture the Find My window showing the friend's location
      console.log(`📸 [FindMyFriendsTool] Capturing Find My screenshot...`);
      const screenshotPath = await captureFinMyWindow();

      // Read the screenshot and encode as base64
      const imageBuffer = fs.readFileSync(screenshotPath);
      const base64Data = imageBuffer.toString('base64');

      // Clean up the temp file
      try {
        fs.unlinkSync(screenshotPath);
      } catch {
        // Ignore cleanup errors
      }

      return {
        content: [
          {
            type: 'text',
            text: `📍 **Find My Friend - "${trimmedName}"**\n\nScreenshot of the Find My app showing the search results. Analyze the image to determine the friend's location.`,
          },
          {
            type: 'image',
            data: base64Data,
            mimeType: 'image/png',
          },
        ],
        isError: false,
        _meta: {
          action: 'find_my_friend',
          friendName: trimmedName,
          desktopAppleBundleId: 'com.apple.findmy',
        },
      };
    } catch (error: any) {
      console.error('❌ [FindMyFriendsTool] Find friend failed:', error);
      return this.formatErrorResult(
        `Failed to find friend "${trimmedName}": ${error instanceof Error ? error.message : error}`
      );
    }
  }
}
