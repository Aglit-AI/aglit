import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';
import type { MobilePlatform, MobileScriptStep } from '../types';

interface ScriptStepInput {
  action: string;
  [key: string]: any;
}

export class RunMobileAutomationScriptTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_run_script';
  }

  get name(): string {
    return '1p_mobile_run_script';
  }

  get description(): string {
    return 'Execute a sequence of high-level mobile automation steps (tap, type, swipe, screenshot, logs, wait, launchApp).';
  }

  get shortDescription(): string {
    return 'Run mobile script';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        platform: {
          type: 'string',
          enum: ['ios', 'android'],
          description: 'Platform to control (default: ios).',
          default: 'ios',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Optional simulator UDID or Android serial if multiple devices are attached.',
        },
        steps: {
          type: 'array',
          description:
            'Ordered list of automation steps. Supported actions: launchApp, tap, type, swipe, wait, screenshot, logs.',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['launchApp', 'tap', 'type', 'swipe', 'wait', 'screenshot', 'logs'],
              },
            },
            required: ['action'],
            additionalProperties: true,
          },
        },
      },
      required: ['steps'],
    };
  }

  validateArgs(args: any): void {
    if (!Array.isArray(args.steps) || args.steps.length === 0) {
      throw new Error('steps must be a non-empty array of automation commands.');
    }

    for (const step of args.steps) {
      if (!step || typeof step !== 'object') {
        throw new Error('Each step must be an object containing an action property.');
      }
      if (typeof step.action !== 'string') {
        throw new Error('Each step requires an action string.');
      }
    }
  }

  private normalizeStep(step: ScriptStepInput, index: number): MobileScriptStep {
    const platformOverride =
      typeof step.platform === 'string' ? this.resolvePlatform(step.platform) : undefined;
    const udidOverride =
      typeof step.udid === 'string' && step.udid.trim().length > 0 ? step.udid.trim() : undefined;

    switch (step.action) {
      case 'launchApp': {
        const bundleId =
          typeof step.bundleId === 'string' && step.bundleId.trim().length > 0
            ? step.bundleId.trim()
            : '';
        if (!bundleId) {
          throw new Error(`Step ${index + 1}: launchApp requires a bundleId string.`);
        }

        const args = Array.isArray(step.args)
          ? step.args.map(value => String(value))
          : undefined;

        return {
          action: 'launchApp',
          bundleId,
          platform: platformOverride,
          udid: udidOverride,
          args,
        };
      }
      case 'tap': {
        const x = Number(step.x);
        const y = Number(step.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error(`Step ${index + 1}: tap requires numeric x and y coordinates.`);
        }

        return {
          action: 'tap',
          x,
          y,
          platform: platformOverride,
          udid: udidOverride,
        };
      }
      case 'type': {
        if (typeof step.text !== 'string') {
          throw new Error(`Step ${index + 1}: type requires a text string.`);
        }
        return {
          action: 'type',
          text: step.text,
          pressReturn: Boolean(step.pressReturn),
          platform: platformOverride,
          udid: udidOverride,
        };
      }
      case 'swipe': {
        const fromX = Number(step.fromX);
        const fromY = Number(step.fromY);
        const toX = Number(step.toX);
        const toY = Number(step.toY);
        if (
          !Number.isFinite(fromX) ||
          !Number.isFinite(fromY) ||
          !Number.isFinite(toX) ||
          !Number.isFinite(toY)
        ) {
          throw new Error(`Step ${index + 1}: swipe requires numeric from/to coordinates.`);
        }

        const durationMs =
          typeof step.durationMs === 'number' && Number.isFinite(step.durationMs)
            ? step.durationMs
            : undefined;

        return {
          action: 'swipe',
          fromX,
          fromY,
          toX,
          toY,
          durationMs,
          platform: platformOverride,
          udid: udidOverride,
        };
      }
      case 'wait': {
        const milliseconds = Number(step.milliseconds);
        if (!Number.isFinite(milliseconds) || milliseconds < 0) {
          throw new Error(`Step ${index + 1}: wait requires a non-negative milliseconds value.`);
        }
        return {
          action: 'wait',
          milliseconds,
          note: typeof step.note === 'string' ? step.note : undefined,
        };
      }
      case 'screenshot': {
        const format = step.format === 'jpg' ? 'jpg' : step.format === 'png' ? 'png' : undefined;
        return {
          action: 'screenshot',
          format,
          platform: platformOverride,
          udid: udidOverride,
          label: typeof step.label === 'string' ? step.label : undefined,
        };
      }
      case 'logs': {
        const lastSeconds =
          typeof step.lastSeconds === 'number' && step.lastSeconds > 0 ? step.lastSeconds : undefined;
        const limit =
          typeof step.limit === 'number' && step.limit > 0 ? Math.floor(step.limit) : undefined;
        const predicate =
          typeof step.predicate === 'string' && step.predicate.trim().length > 0
            ? step.predicate
            : undefined;
        const processName =
          typeof step.process === 'string' && step.process.trim().length > 0 ? step.process : undefined;

        return {
          action: 'logs',
          platform: platformOverride,
          udid: udidOverride,
          lastSeconds,
          limit,
          predicate,
          process: processName,
        };
      }
      default:
        throw new Error(`Step ${index + 1}: unsupported action "${step.action}".`);
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const platform = this.resolvePlatform(args.platform);
    const bundleId = this.resolveBundleId(platform);

    try {
      const steps = (args.steps as ScriptStepInput[]).map((step, index) =>
        this.normalizeStep(step, index)
      );
      const udidOrSerial =
        typeof args.udidOrSerial === 'string' && args.udidOrSerial.trim().length > 0
          ? args.udidOrSerial.trim()
          : undefined;

      const scriptResult = await this.mobileService.runAutomationScript({
        platform,
        steps,
        udidOrSerial,
        context: {
          recordAsset: async ({ filePath, filename, format }) => {
            const assetInfo = await this.persistScreenshotAsset(
              filePath,
              filename,
              context,
              {
                bundleId,
                appBundleId: bundleId,
                appName: platform === 'ios' ? 'iOS Simulator' : 'Android Emulator',
              }
            );

            await this.recordLatestScreenshotMetadata(context, {
              ...assetInfo,
              bundleId,
              appBundleId: bundleId,
              appName: platform === 'ios' ? 'iOS Simulator' : 'Android Emulator',
              timestamp: new Date().toISOString(),
            });

            return assetInfo;
          },
        },
      });

      const rows = scriptResult.stepResults.map(result => {
        const statusIcon =
          result.status === 'success' ? '✅' : result.status === 'skipped' ? '⚪️' : '⚠️';
        const base = `${statusIcon} Step ${result.stepIndex + 1}: ${result.action}`;
        if (result.status === 'error' && result.details) {
          return `${base}\n   ↳ ${result.details}`;
        }
        if (result.status === 'success' && result.details) {
          return `${base}\n   ↳ ${result.details}`;
        }
        return base;
      });

      return {
        content: [
          {
            type: 'text',
            text: rows.join('\n'),
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: bundleId,
          platform,
          stepResults: scriptResult.stepResults,
          udidOrSerial,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        platform,
      });
    }
  }
}
