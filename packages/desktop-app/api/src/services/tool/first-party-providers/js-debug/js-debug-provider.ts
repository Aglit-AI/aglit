import type { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { JsDebugService } from '../../../core/js-debug-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { BaseJsDebugTool } from './base-js-debug-tool';
import { AddJsDebugBreakpointTool } from './tools/add-breakpoint';
import { AttachJsDebugTool } from './tools/attach';
import { EvaluateJsDebugExpressionTool } from './tools/evaluate';
import { GetJsDebugCallStackTool } from './tools/get-call-stack';
import { ListJsDebugBreakpointsTool } from './tools/list-breakpoints';
import { RemoveJsDebugBreakpointTool } from './tools/remove-breakpoint';
import { ResumeJsDebugTool } from './tools/resume';
import { StartJsDebugSessionTool } from './tools/start-session';
import { StepJsDebugTool } from './tools/step';

type JsDebugToolCtor = new (jsDebugService: JsDebugService) => BaseJsDebugTool;

@singleton()
export class JsDebugProvider {
  name = 'js_debug';
  requiresAuth = false;
  private tools: Map<string, BaseJsDebugTool> = new Map();

  constructor(@inject(JsDebugService) private readonly jsDebugService: JsDebugService) {
    this.registerTools([
      StartJsDebugSessionTool,
      AttachJsDebugTool,
      AddJsDebugBreakpointTool,
      ListJsDebugBreakpointsTool,
      RemoveJsDebugBreakpointTool,
      ResumeJsDebugTool,
      StepJsDebugTool,
      GetJsDebugCallStackTool,
      EvaluateJsDebugExpressionTool,
    ]);
    console.log(`🔧 [JsDebugProvider] Registered ${this.tools.size} js-debug tools.`);
  }

  private registerTools(toolClasses: JsDebugToolCtor[]) {
    for (const ToolClass of toolClasses) {
      try {
        const instance = new ToolClass(this.jsDebugService);
        this.tools.set(instance.id, instance);
      } catch (error) {
        console.warn(`⚠️ [JsDebugProvider] Failed to register tool ${ToolClass.name}:`, error);
      }
    }
  }

  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        id: tool.id,
        name: tool.name,
        description: tool.description,
        shortDescription:
          tool.description && tool.description.length > 100
            ? `${tool.description.slice(0, 97)}...`
            : tool.description,
        categories: ['Debugging'],
        providerId: providerType,
        providerType,
        providerName,
        displayName: tool.displayName,
        inputSchema: tool.inputSchema as any,
        outputSchema: tool.outputSchema as any,
        autoExecute: typeof tool.autoExecute === 'boolean' ? tool.autoExecute : undefined,
        requiresAuth: false,
      };
    });
  }

  async executeTool(
    toolId: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    await this.ensureRegistered();
    const tool = this.tools.get(toolId);
    if (!tool) {
      throw new Error(`Unknown js-debug tool: ${toolId}`);
    }
    tool.validateArgs(args);
    return tool.execute(args, context);
  }

  private async ensureRegistered() {
    if (this.tools.size === 0) {
      this.registerTools([
        StartJsDebugSessionTool,
        AttachJsDebugTool,
        AddJsDebugBreakpointTool,
        ListJsDebugBreakpointsTool,
        RemoveJsDebugBreakpointTool,
        ResumeJsDebugTool,
        StepJsDebugTool,
        GetJsDebugCallStackTool,
        EvaluateJsDebugExpressionTool,
      ]);
    }
  }

  async setup(): Promise<{ status: 'ready'; message: string }> {
    return {
      status: 'ready',
      message: 'js-debug tools are ready to attach to Node.js inspector targets.',
    };
  }
}
