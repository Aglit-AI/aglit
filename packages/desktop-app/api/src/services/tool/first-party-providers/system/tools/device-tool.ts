import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { PrintersTool } from '../../printers/tools/printers-tool';
import { SmartHomeTool } from '../../smart-home/tools/smart-home-tool';
import { TvTool } from '../../tv/tools/tv-tool';

type DeviceTarget = 'smart_home' | 'tv' | 'printers';
type DeviceToolDelegate = {
  execute: (args: Record<string, any>, context?: ToolExecutionContext) => Promise<CallToolResult>;
};

/**
 * Consolidated device tool for smart home, TVs, and printers.
 */
export class DeviceTool extends BaseTool {
  private readonly tools: Map<DeviceTarget, DeviceToolDelegate>;

  constructor() {
    super();
    this.tools = new Map<DeviceTarget, DeviceToolDelegate>([
      ['smart_home', new SmartHomeTool()],
      ['tv', new TvTool()],
      ['printers', new PrintersTool()],
    ]);
  }

  get id(): string {
    return 'p1_device';
  }

  get name(): string {
    return 'p1_device';
  }

  get displayName(): string {
    return getToolSchema('p1_device')?.displayName ?? 'Device';
  }

  get description(): string {
    return getToolSchema('p1_device')?.description ?? 'Control smart home, TVs, and printers.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { device, action, args: nestedArgs, ...rest } = args ?? {};
    if (!device) {
      return this.createErrorResult('device is required');
    }
    if (!action) {
      return this.createErrorResult('action is required');
    }

    const target = String(device) as DeviceTarget;
    const delegate = this.tools.get(target);
    if (!delegate) {
      return this.createErrorResult(`Unsupported device type: ${device}`);
    }

    const forwardedArgs = { action, ...(nestedArgs ?? {}), ...rest };
    const result = await delegate.execute(forwardedArgs, context);
    if (result?._meta) {
      result._meta.toolName = this.name;
    }
    return result;
  }
}
