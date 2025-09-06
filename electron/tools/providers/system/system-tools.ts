import { ToolExecutionResponse } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';

export class SystemToolsProvider implements ToolProvider {
  name = 'System';
  requiresAuth = false;
  authProviderId = '';

  getTools(): ExtendedTool[] {
    return [
      {
        id: 'conversation_complete',
        name: 'conversation_complete',
        description:
          "Indicate that the conversation is complete and no further responses are needed. Use this when you have fully addressed the user's request and the conversation can naturally end. Make sure to format the response in a clean format for the user to parse. You can use markdown.",
        category: 'system',
        providerId: 'system',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        id: 'prompt_user',
        name: 'prompt_user',
        description:
          'Ask the user for clarification or additional information. Only use this when you are 100% certain that it is impossible to solve the task with the available tools. Often times, you can get information from the other tools.',
        category: 'system',
        providerId: 'system',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      // {
      //   id: 'cite_document',
      //   name: 'Cite Document Content',
      //   description: 'Create proper citations for specific content within a document using coordinate mapping and provenance information. Use this when you need to cite specific quotes, data, or sections from documents with verifiable source locations.',
      //   category: 'citation',
      //   providerId: 'system',
      //   requiresAuth: false,
      //   inputSchema: {
      //     type: 'object',
      //     properties: {
      //       content: {
      //         type: 'string',
      //         description: 'The specific text content to cite from the document'
      //       },
      //       sourceDocument: {
      //         type: 'string',
      //         description: 'Name or identifier of the source document'
      //       },
      //       pageNumber: {
      //         type: 'number',
      //         description: 'Page number where the content is located (if known)'
      //       },
      //       coordinates: {
      //         type: 'object',
      //         description: 'Bounding box coordinates of the content in the original document',
      //         properties: {
      //           x1: { type: 'number' },
      //           y1: { type: 'number' },
      //           x2: { type: 'number' },
      //           y2: { type: 'number' },
      //           coordinate_system: { type: 'string' }
      //         }
      //       },
      //       contextBefore: {
      //         type: 'string',
      //         description: 'Text that appears before the cited content for context'
      //       },
      //       contextAfter: {
      //         type: 'string',
      //         description: 'Text that appears after the cited content for context'
      //       },
      //       citationStyle: {
      //         type: 'string',
      //         description: 'Citation style to use (academic, legal, apa, mla, etc.)',
      //         enum: ['academic', 'legal', 'apa', 'mla', 'chicago', 'simple']
      //       }
      //     },
      //     required: ['content', 'sourceDocument']
      //   },
      // },
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: any
  ): Promise<ToolExecutionResponse> {
    switch (toolName) {
      case 'conversation_complete': {
        const result = {
          summary: args.summary || 'Task completed',
          reason: args.reason || 'User request fulfilled',
          conversationComplete: true,
        };
        return {
          success: true,
          data: {
            forUI: result,
            forModel: result,
          },
          message: 'Conversation marked as complete',
          executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        };
      }
      case 'prompt_user': {
        const result = {
          question: args.question,
          context: args.context,
          reason: args.reason,
          conversationComplete: true, // Stop the conversation so user can respond
          userPrompt: true,
        };
        return {
          success: true,
          data: {
            forUI: result,
            forModel: result,
          },
          message: 'User input requested',
          executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        };
      }
      case 'cite_document': {
        const result = {
          citation: this.formatCitation(args),
          sourceVerification: this.createSourceVerification(args),
          formatted: this.formatCitationResponse(args)
        };
        return {
          success: true,
          data: {
            forUI: result,
            forModel: result,
          },
          message: 'Document citation created',
          executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        };
      }

      default:
        return {
          success: false,
          error: `Unknown tool: ${toolName}`,
          executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        };
    }
  }

  private formatCitation(args: any): string {
    const style = args.citationStyle || 'academic';
    const content = args.content;
    const source = args.sourceDocument;
    const page = args.pageNumber;
    const coords = args.coordinates;

    switch (style) {
      case 'legal':
        const coordStr = coords ? ` [Coords: (${coords.x1},${coords.y1})-(${coords.x2},${coords.y2})]` : '';
        return `"${content}" (${source}${page ? `, p. ${page}` : ''}${coordStr})`;

      case 'apa':
        return `"${content}" (${source}${page ? `, p. ${page}` : ''})`;

      case 'mla':
        return `"${content}" (${source}${page ? ` ${page}` : ''})`;

      case 'academic':
      default:
        const location = page ? ` p.${page}` : '';
        const coordinates = coords ? ` [${coords.x1},${coords.y1}-${coords.x2},${coords.y2}]` : '';
        return `"${content}" (${source}${location}${coordinates})`;
    }
  }

  private createSourceVerification(args: any): any {
    return {
      content: args.content,
      source: args.sourceDocument,
      page: args.pageNumber,
      coordinates: args.coordinates,
      contextBefore: args.contextBefore,
      contextAfter: args.contextAfter,
      verifiable: !!(args.coordinates || args.pageNumber),
      timestamp: new Date().toISOString()
    };
  }

  private formatCitationResponse(args: any): string {
    let response = `# 📝 Document Citation\n\n`;

    // Citation
    response += `## Citation\n`;
    response += `${this.formatCitation(args)}\n\n`;

    // Source verification details
    response += `## 🔍 Source Verification\n\n`;
    response += `| Property | Value |\n`;
    response += `|----------|-------|\n`;
    response += `| **Document** | ${args.sourceDocument} |\n`;

    if (args.pageNumber) {
      response += `| **Page** | ${args.pageNumber} |\n`;
    }

    if (args.coordinates) {
      response += `| **Coordinates** | (${args.coordinates.x1},${args.coordinates.y1}) to (${args.coordinates.x2},${args.coordinates.y2}) |\n`;
      response += `| **Coordinate System** | ${args.coordinates.coordinate_system || 'top_left'} |\n`;
    }

    response += `| **Citation Style** | ${args.citationStyle || 'academic'} |\n`;
    response += `\n`;

    // Context
    if (args.contextBefore || args.contextAfter) {
      response += `## 📖 Context\n\n`;

      if (args.contextBefore) {
        response += `**Before:** "${args.contextBefore}"\n\n`;
      }

      response += `**Cited Content:** "${args.content}"\n\n`;

      if (args.contextAfter) {
        response += `**After:** "${args.contextAfter}"\n\n`;
      }
    }

    // Verification status
    const isVerifiable = !!(args.coordinates || args.pageNumber);
    response += `## ✅ Verification Status\n\n`;
    response += isVerifiable
      ? `This citation is **verifiable** with ${args.coordinates ? 'coordinate mapping' : 'page reference'}.`
      : `This citation has **limited verification** - no coordinates or page number provided.`;

    return response;
  }

}
