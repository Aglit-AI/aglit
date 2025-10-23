import * as path from 'path';
import type { ToolExecutionContext } from '../../tool-provider-types';
import { BaseDesktopTool } from '../desktop/base-desktop-tool';
import { DesktopService } from '../desktop/desktop-service';
import {
  ANDROID_EMULATOR_BUNDLE_ID,
  IOS_SIMULATOR_BUNDLE_ID,
  MOBILE_CATEGORIES,
} from './constants';
import type { MobilePlatform } from './types';
import { MobileService } from './mobile-service';

export abstract class BaseMobileTool extends BaseDesktopTool {
  protected constructor(
    desktopService: DesktopService,
    protected readonly mobileService: MobileService
  ) {
    super(desktopService);
  }

  get categories(): string[] {
    return [...MOBILE_CATEGORIES];
  }

  get providerId(): string {
    return 'mobile';
  }

  get desktopAppleBundleId(): string | undefined {
    return IOS_SIMULATOR_BUNDLE_ID;
  }

  protected resolvePlatform(value: unknown): MobilePlatform {
    if (value === 'android') {
      return 'android';
    }
    return 'ios';
  }

  protected resolveBundleId(platform: MobilePlatform): string {
    return platform === 'ios' ? IOS_SIMULATOR_BUNDLE_ID : ANDROID_EMULATOR_BUNDLE_ID;
  }

  protected async captureAndPersistScreenshot(
    platform: MobilePlatform,
    options: {
      udidOrSerial?: string;
      format?: 'png' | 'jpg';
      label?: string;
    },
    context?: ToolExecutionContext
  ): Promise<{
    fileUri: string;
    sessionAssetUri?: string;
    sharedPath?: string;
    assetPath?: string;
    filename: string;
  }> {
    const capture = await this.mobileService.captureScreenshot({
      platform,
      udidOrSerial: options.udidOrSerial,
      format: options.format,
      label: options.label,
    });

    const filename =
      path.basename(capture.filePath) || `screenshot-${Date.now()}.${capture.format}`;
    const assetInfo = await this.persistScreenshotAsset(
      capture.filePath,
      filename,
      context,
      {
        bundleId: this.resolveBundleId(platform),
        appBundleId: this.resolveBundleId(platform),
        appName: platform === 'ios' ? 'iOS Simulator' : 'Android Emulator',
      }
    );

    await this.recordLatestScreenshotMetadata(context, {
      ...assetInfo,
      bundleId: this.resolveBundleId(platform),
      appBundleId: this.resolveBundleId(platform),
      appName: platform === 'ios' ? 'iOS Simulator' : 'Android Emulator',
      timestamp: new Date().toISOString(),
    });

    return {
      filename,
      ...assetInfo,
    };
  }
}
