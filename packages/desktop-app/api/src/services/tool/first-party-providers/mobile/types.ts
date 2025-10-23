import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../tool-provider-types';

export interface MobileTool {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  shortDescription?: string;
  categories: string[];
  providerId: string;
  autoExecute: boolean;
  desktopAppleBundleId?: string;
  browserStreamLabel?: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  validateArgs?: (args: any) => void;
  execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult>;
}

export type MobilePlatform = 'ios' | 'android';

export type MobileScriptStep =
  | {
      action: 'launchApp';
      bundleId: string;
      platform?: MobilePlatform;
      udid?: string;
      args?: string[];
    }
  | {
      action: 'tap';
      x: number;
      y: number;
      platform?: MobilePlatform;
      udid?: string;
    }
  | {
      action: 'type';
      text: string;
      pressReturn?: boolean;
      platform?: MobilePlatform;
      udid?: string;
    }
  | {
      action: 'swipe';
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      durationMs?: number;
      platform?: MobilePlatform;
      udid?: string;
    }
  | { action: 'wait'; milliseconds: number; note?: string }
  | {
      action: 'screenshot';
      platform?: MobilePlatform;
      udid?: string;
      format?: 'png' | 'jpg';
      label?: string;
    }
  | {
      action: 'logs';
      platform?: MobilePlatform;
      udid?: string;
      lastSeconds?: number;
      process?: string;
      limit?: number;
      predicate?: string;
    };

export interface SimulatorInfo {
  udid: string;
  name: string;
  runtime: string;
  state: string;
  platform: MobilePlatform;
  osVersion?: string;
}

export interface AutomationStepResult {
  stepIndex: number;
  action: string;
  status: 'success' | 'skipped' | 'error';
  details?: string;
  metadata?: Record<string, any>;
}
