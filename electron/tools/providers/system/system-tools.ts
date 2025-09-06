import { CallToolResult, TextContent } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';
import { ToolExecutionContext } from '../../tool-registry.js';
import { ModelManagementService } from '../../../routers/services/model-management-service.js';
import { ContextManager } from '../../../services/context-manager.js';

export class SystemToolsProvider extends ToolProvider {
  name = 'System';
  requiresAuth = false;
  authProviderId = '';
  
  private modelManagementService = new ModelManagementService();
  private contextManager = new ContextManager();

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
      {
        id: 'analyze_context',
        name: 'analyze_context',
        description:
          'REQUIRED when you need to access the content of context variables (like VAR_1, VAR_2, etc). Use this tool to retrieve and analyze the actual content stored in context variables. Never make up or guess variable content - always use this tool to access real data from variables.',
        category: 'system',
        providerId: 'system', 
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            variableNames: {
              type: 'array',
              items: {
                type: 'string'
              },
              description: 'Array of variable names to analyze (e.g., ["VAR_1", "VAR_2"]). Optional if vectorSetIds is provided.',
            },
            vectorSetIds: {
              type: 'array',
              items: {
                type: 'string'
              },
              description: 'Array of vector set IDs to analyze. Optional if variableNames is provided.',
            },
            query: {
              type: 'string',
              description: 'The analysis query to send to the model along with the variable values and vector set data',
            }
          },
          required: ['query'],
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

  /**
   * Helper to create MCP success response
   */
  private createSuccessResult(data: any, context?: ToolExecutionContext): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: JSON.stringify(data)
    };

    return {
      content: [content],
      isError: false,
      _meta: {
        contextVariables: context?.chat?.contextVariables,
        contextVectorSets: context?.chat?.contextVectorSets
      }
    };
  }

  /**
   * Helper to create MCP error response
   */
  private createErrorResult(error: string, meta?: any): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: error
    };

    return {
      content: [content],
      isError: true,
      _meta: meta
    };
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'conversation_complete': {
        const result = {
          summary: args.summary || 'Task completed',
          reason: args.reason || 'User request fulfilled',
          conversationComplete: true,
        };
        return this.createSuccessResult(result, context);
      }
      case 'prompt_user': {
        const result = {
          question: args.question,
          context: args.context,
          reason: args.reason,
          conversationComplete: true,
          userPrompt: true,
        };
        return this.createSuccessResult(result, context);
      }
      case 'analyze_context': {
        return await this.handleAnalyzeContext(args, context);
      }
      case 'cite_document': {
        const result = {
          citation: this.formatCitation(args),
          sourceVerification: this.createSourceVerification(args),
          formatted: this.formatCitationResponse(args)
        };
        return this.createSuccessResult(result, context);
      }

      default:
        return this.createErrorResult(`Unknown tool: ${toolName}`);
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

  private async handleAnalyzeContext(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    
    console.log('🟡 [ANALYZE CONTEXT] Starting analysis with args:', args);
    console.log('🟡 [ANALYZE CONTEXT] Context:', { hasContext: !!context, chatId: context?.chatId, hasChat: !!context?.chat });
    
    const { variableNames = [], vectorSetIds = [], query } = args;
    console.log('🟡 [ANALYZE CONTEXT] Extracted params:', { variableNames, vectorSetIds, query });

    // If no specific variables or vector sets are provided, auto-discover them from chat context
    let finalVariableNames = [...variableNames];
    let finalVectorSetIds = [...vectorSetIds];
    
    // Validate that at least one of variableNames or vectorSetIds is provided, OR auto-discover them
    if (finalVariableNames.length === 0 && finalVectorSetIds.length === 0) {
      console.log('🟡 [ANALYZE CONTEXT] No variables specified, attempting auto-discovery...');
      
      
      // Try to get chat context and auto-discover variables
      const chat = context?.chat;
      if (chat?.contextVariables) {
        const availableVars = Object.keys(chat.contextVariables);
        console.log(`🟡 [ANALYZE CONTEXT] Found ${availableVars.length} context variables:`, availableVars.slice(0, 5));
        
        if (availableVars.length > 0) {
          // Take first 10 variables to avoid overwhelming the analysis
          finalVariableNames = availableVars.slice(0, 10);
          console.log(`🟡 [ANALYZE CONTEXT] Auto-selected variables:`, finalVariableNames);
        }
      }
      
      if (chat?.contextVectorSets) {
        const availableVectorSets = Object.keys(chat.contextVectorSets);
        console.log(`🟡 [ANALYZE CONTEXT] Found ${availableVectorSets.length} vector sets:`, availableVectorSets);
        if (availableVectorSets.length > 0) {
          finalVectorSetIds = availableVectorSets.slice(0, 5);
        }
      }
      
      // Still no data found
      if (finalVariableNames.length === 0 && finalVectorSetIds.length === 0) {
        return this.createErrorResult('No context data available for analysis. Chat has no context variables or vector sets.');
      }
    }

    // Extract data from chat context
    if (!context?.chat) {
      return this.createErrorResult('No chat context available for variable analysis');
    }

    const contextVariables = context.chat.contextVariables || {};
    const contextVectorSets = context.chat.contextVectorSets || {};

    // Collect all content and intelligently decide how to process it
    const collectedContent: Array<{ source: string; content: string; type: 'variable' | 'vectorSet' }> = [];
    const notFound: string[] = [];

    // Collect variable data (using finalVariableNames which may be auto-discovered)
    
    console.log('🟡 [ANALYZE CONTEXT] Debug variable access:');
    console.log('🟡 [ANALYZE CONTEXT] finalVariableNames:', finalVariableNames);
    console.log('🟡 [ANALYZE CONTEXT] available contextVariables keys:', Object.keys(contextVariables));
    console.log('🟡 [ANALYZE CONTEXT] sample contextVariable values:', Object.keys(contextVariables).slice(0, 3).map(k => `${k}: ${contextVariables[k]?.length || 0} chars`));
    
    for (const varName of finalVariableNames) {
      if (contextVariables[varName]) {
        const content = contextVariables[varName];
        console.log(`🟡 [ANALYZE CONTEXT] Found variable ${varName}: ${content.length} chars`);
        collectedContent.push({
          source: `Variable_${varName}`,
          content: content,
          type: 'variable'
        });
      } else {
        console.log(`🟡 [ANALYZE CONTEXT] Variable ${varName} not found in contextVariables`);
        notFound.push(`Variable_${varName}`);
      }
    }

    // Collect vector set data (metadata) (using finalVectorSetIds which may be auto-discovered)
    for (const setId of finalVectorSetIds) {
      if (contextVectorSets[setId]) {
        // Convert vector set metadata to string representation
        const vectorSetContent = typeof contextVectorSets[setId] === 'string' 
          ? contextVectorSets[setId]
          : JSON.stringify(contextVectorSets[setId], null, 2);
        
        collectedContent.push({
          source: `VectorSet_${setId}`,
          content: vectorSetContent,
          type: 'vectorSet'
        });
      } else {
        notFound.push(`VectorSet_${setId}`);
      }
    }

    if (collectedContent.length === 0) {
      return this.createErrorResult(`No data found for any of the requested items: ${[...variableNames, ...vectorSetIds].join(', ')}`);
    }

    // Get the default model for analysis
    const modelId = this.modelManagementService.getDefaultModelId();
    const modelConfig = await this.modelManagementService.getModel(modelId);

    if (!modelConfig) {
      return this.createErrorResult(`Model ${modelId} not found`);
    }

    try {
      // Process content intelligently - decide between direct context vs RAG
      let finalAnalysisContent: string;
      let processingApproach: string;
      const processedItems: Array<{ source: string; approach: string; contentLength: number }> = [];

      // Calculate total content size
      const totalContentSize = collectedContent.reduce((sum, item) => sum + item.content.length, 0);


      // Decision logic: if total content is small enough, send directly to model
      // For analyze_context, we want to analyze ALL content directly, not use RAG search
      const DIRECT_CONTEXT_THRESHOLD = 50000; // Increased to ensure direct context for variable analysis
      
      if (totalContentSize <= DIRECT_CONTEXT_THRESHOLD) {
        // Small content - send directly to model
        processingApproach = 'direct_context';
        const dataSection = collectedContent
          .map(({ source, content }) => `**${source}:**\n${content}`)
          .join('\n\n');
        
        finalAnalysisContent = `${query}

DATA TO ANALYZE (sent directly in context):
${dataSection}`;

        processedItems.push(...collectedContent.map(item => ({
          source: item.source,
          approach: 'direct_context',
          contentLength: item.content.length
        })));

      } else {
        // Large content - use intelligent processing and RAG
        processingApproach = 'rag_approach';
        const ragResults: Array<{ source: string; chunks: string[] }> = [];

        for (const item of collectedContent) {
          const processResult = await this.contextManager.autoProcess(item.content);
          
          if (processResult.type === 'vector' || processResult.type === 'both') {
            // Use vector search for large content
            const setId = processResult.type === 'both' 
              ? (processResult.result as any).setId 
              : (processResult.result as any).setId;
            
            try {
              const chunks = await this.contextManager.retrieveChunks(setId, query, 5);
              ragResults.push({
                source: item.source,
                chunks: chunks.map(chunk => `${chunk.text} (score: ${chunk.score.toFixed(3)})`)
              });
              
              processedItems.push({
                source: item.source,
                approach: 'rag_vector_search',
                contentLength: item.content.length
              });
            } catch (error) {
              console.warn(`Vector search failed for ${item.source}, falling back to truncation`);
              ragResults.push({
                source: item.source,
                chunks: [item.content.substring(0, 2000) + '... (truncated)']
              });
              
              processedItems.push({
                source: item.source,
                approach: 'truncated_fallback',
                contentLength: item.content.length
              });
            }
          } else if (processResult.type === 'variable') {
            // Content was variablized but doesn't need vector search - use directly but truncated
            const truncated = item.content.length > 2000 
              ? item.content.substring(0, 2000) + '... (truncated)'
              : item.content;
              
            ragResults.push({
              source: item.source,
              chunks: [truncated]
            });
            
            processedItems.push({
              source: item.source,
              approach: 'direct_truncated',
              contentLength: item.content.length
            });
          } else {
            // Original content, use as-is
            ragResults.push({
              source: item.source,
              chunks: [item.content]
            });
            
            processedItems.push({
              source: item.source,
              approach: 'direct_original',
              contentLength: item.content.length
            });
          }
        }

        // Prepare RAG-based analysis content
        const ragDataSection = ragResults
          .map(({ source, chunks }) => `**${source}:**\n${chunks.join('\n')}`)
          .join('\n\n');

        finalAnalysisContent = `${query}

RELEVANT DATA CHUNKS (processed via RAG approach):
${ragDataSection}`;
      }


      // Make request to Ollama API
      const response = await fetch('http://localhost:11434/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelConfig.id,
          messages: [
            {
              role: 'user',
              content: finalAnalysisContent
            }
          ],
          stream: false
        }),
      });

      if (!response.ok) {
        throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      const analysis = result.message?.content || 'No analysis returned from model';


      const toolResult = {
        query,
        analyzedVariables: finalVariableNames,
        analyzedVectorSets: finalVectorSetIds,
        foundVariables: finalVariableNames.filter((name: string): boolean => contextVariables[name] !== undefined),
        foundVectorSets: finalVectorSetIds.filter((id: string): boolean => contextVectorSets[id] !== undefined),
        notFound,
        processingApproach,
        totalContentSize,
        processedItems,
        analysis,
        model: modelConfig.id
      };

      return this.createSuccessResult(toolResult, context);

    } catch (error) {
      console.error('🔴 [ANALYZE CONTEXT] Context analysis error:', error);
      console.error('🔴 [ANALYZE CONTEXT] Error details:', {
        message: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : 'No stack trace',
        type: typeof error,
        error: error
      });
      return this.createErrorResult(`Failed to analyze context: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

}
