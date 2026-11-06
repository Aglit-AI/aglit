import { getToolSchema, type CallToolResult } from '@aglit-ai/types';
import { singleton } from 'tsyringe';

import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { PdfTool } from './tools/pdf-tool';

@singleton()
export class PdfProvider implements FirstPartyToolProvider {
  name = 'pdf';
  requiresAuth = false;

  private readonly pdfTool = new PdfTool();

  getTools(): ProviderTool[] {
    const { providerType, providerName } = deriveProviderMetadata(this.pdfTool.id);
    const schema = getToolSchema(this.pdfTool.id);
    const description = schema?.description || this.pdfTool.description || '';
    const shortDescription =
      description
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean)[0] || '';

    return [
      {
        id: this.pdfTool.id,
        name: this.pdfTool.name,
        displayName: schema?.displayName || this.pdfTool.displayName,
        description,
        shortDescription,
        categories: schema?.categories || ['System'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: schema?.isReadOnly,
        inputSchema: (schema?.inputSchema ?? this.pdfTool.inputSchema) as any,
        outputSchema: (schema?.outputSchema ?? this.pdfTool.outputSchema) as any,
      },
    ];
  }

  async executeTool(toolName: string, args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    if (toolName !== this.pdfTool.id) {
      return {
        content: [{ type: 'text', text: `Unknown pdf tool: ${toolName}` }],
        isError: true,
      };
    }

    return this.pdfTool.execute(args, context);
  }
}
