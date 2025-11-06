import type { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import * as logger from '../../../../utils/mcp-logger';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DesktopService } from '../desktop/desktop-service';
import { MobileService } from './mobile-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import type { MobileTool } from './types';
import { BaseMobileTool } from './base-mobile-tool';

import { OpenSimulatorTool } from './tools/open-simulator';
import { LaunchMobileAppTool } from './tools/launch-app';
import { TapMobileTool } from './tools/tap';
import { TypeMobileTool } from './tools/type';
import { ScrollMobileTool } from './tools/scroll';
import { ViewSimulatorTool } from './tools/view-simulator';
import { ViewMobileLogsTool } from './tools/view-logs';
import { RunMobileAutomationScriptTool } from './tools/run-automation-script';
import { OpenIPhoneMirroringTool } from './tools/open-mirroring';
import { ViewIPhoneMirroringTool } from './tools/view-mirroring';
import {
  ANDROID_EMULATOR_BUNDLE_ID,
  IOS_SIMULATOR_BUNDLE_ID,
  IPHONE_MIRRORING_APP_NAME,
  IPHONE_MIRRORING_BUNDLE_ID,
} from './constants';

@injectable()
export class MobileProvider {
  name = 'mobile';
  requiresAuth = false;

  private tools = new Map<string, MobileTool>();
  private readonly desktopService: DesktopService;
  private readonly mobileService: MobileService;

  constructor(@inject('StorageManager') storageManager: FileStorageManager) {
    this.desktopService = new DesktopService(storageManager, undefined);
    this.mobileService = new MobileService(this.desktopService);

    this.registerTools([
      OpenSimulatorTool,
      LaunchMobileAppTool,
      TapMobileTool,
      TypeMobileTool,
      ScrollMobileTool,
      ViewSimulatorTool,
      ViewMobileLogsTool,
      RunMobileAutomationScriptTool,
      OpenIPhoneMirroringTool,
      ViewIPhoneMirroringTool,
    ]);

    logger.log(`📱 [MobileProvider] Initialized with ${this.tools.size} mobile tools`);
  }

  private registerTools(toolClasses: Array<new (...args: any[]) => MobileTool>): void {
    for (const ToolClass of toolClasses) {
      try {
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        const tool = new ToolClass(this.desktopService, this.mobileService);
        if (!tool.id || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} is missing id or execute implementation.`);
        }

        this.tools.set(tool.id, tool);
        // logger.log(`✅ [MobileProvider] Registered tool: ${tool.id}`);
      } catch (error) {
        console.error(`❌ [MobileProvider] Failed to register tool ${ToolClass?.name}:`, error);
        throw error;
      }
    }
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Check macOS compatibility - mobile tools require Xcode/iOS Simulator
      if (process.platform !== 'darwin') {
        return {
          content: [
            {
              type: 'text',
              text: '❌ **Error**: Mobile tools require macOS with Xcode installed. iOS Simulator and iPhone Mirroring are macOS-only features.',
            },
          ],
          isError: true,
        };
      }

      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown mobile tool: ${toolName}`);
      }

      tool.validateArgs?.(args);

      let result = await tool.execute(args, context);

      if (tool instanceof BaseMobileTool) {
        const bundleId =
          tool.desktopAppleBundleId ||
          (result?._meta && typeof (result._meta as any).desktopAppleBundleId === 'string'
            ? ((result._meta as any).desktopAppleBundleId as string)
            : undefined);

        if (bundleId) {
          const appName =
            bundleId === IOS_SIMULATOR_BUNDLE_ID
              ? 'iOS Simulator'
              : bundleId === ANDROID_EMULATOR_BUNDLE_ID
                ? 'Android Emulator'
                : bundleId === IPHONE_MIRRORING_BUNDLE_ID
                  ? IPHONE_MIRRORING_APP_NAME
                  : undefined;

          result = await tool.augmentWithScreenshotHint(result, context, {
            bundleId,
            appName,
          });
        }
      }

      return result;
    } catch (error: any) {
      console.error(`❌ [MobileProvider] Error executing ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `❌ **Error executing ${toolName}**: ${error?.message || error}`,
            mimeType: 'text/markdown',
          },
        ],
        isError: true,
      };
    }
  }

  getTools(): ProviderTool[] {
    // Don't show mobile tools on non-macOS platforms
    // Mobile tools require Xcode/iOS Simulator (macOS-only)
    if (process.platform !== 'darwin') {
      logger.log(
        `ℹ️  [MobileProvider] Mobile tools not available on platform: ${process.platform}`
      );
      return [];
    }

    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);

      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName ?? tool.name,
        description: tool.description,
        shortDescription:
          tool.shortDescription ??
          (tool.description.length > 100
            ? `${tool.description.substring(0, 97)}...`
            : tool.description),
        categories: tool.categories ?? ['Mobile'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: tool.inputSchema as any,
        desktopAppleBundleId: tool.desktopAppleBundleId,
        browserStreamLabel: (tool as any).browserStreamLabel,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    _userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return this.callTool(toolName, args, context);
  }
}
