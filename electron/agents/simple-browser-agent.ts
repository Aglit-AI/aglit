import { singleton, inject } from 'tsyringe';
import { BaseAgent, AgentConfig, ToolCall, ToolResult, ParsedResponse, AgentContext } from './agent.js';
import { LLMService } from '../core/llm-service.js';
import { ToolExecutor } from '../tools/tool-executor.js';
import { ToolRegistry } from '../tools/tool-registry.js';

@singleton()
export class SimpleBrowserAgent extends BaseAgent {
  private toolManager!: ToolRegistry;

  constructor(
    @inject(LLMService) llmService: LLMService,
    @inject(ToolExecutor) toolExecutor: ToolExecutor
  ) {
    super(llmService, toolExecutor);
  }

  getAvailableTools(): any[] {
    return [
      {
        name: 'navigate',
        description: 'Navigate to a URL in the default browser',
        parameters: [
          {
            name: 'url',
            type: 'string',
            description: 'The URL to navigate to',
            required: true
          }
        ]
      },
      {
        name: 'click',
        description: 'Click an element on the current page',
        parameters: [
          {
            name: 'selector',
            type: 'string',
            description: 'CSS selector for the element to click',
            required: true
          }
        ]
      },
      {
        name: 'type',
        description: 'Type text into an input field',
        parameters: [
          {
            name: 'selector',
            type: 'string',
            description: 'CSS selector for the input field',
            required: true
          },
          {
            name: 'text',
            type: 'string',
            description: 'Text to type',
            required: true
          }
        ]
      },
      {
        name: 'extract_text',
        description: 'Extract text from elements on the page',
        parameters: [
          {
            name: 'selector',
            type: 'string',
            description: 'CSS selector for elements to extract text from',
            required: true
          }
        ]
      },
      {
        name: 'screenshot',
        description: 'Take a screenshot of the current page',
        parameters: []
      }
    ];
  }

  parseResponse(content: string): ParsedResponse | null {
    try {
      const result: ParsedResponse = {
        toolCalls: [],
        continue: false
      };

      // Parse THOUGHT
      const thoughtMatch = content.match(/<THOUGHT>([\s\S]*?)<\/THOUGHT>/);
      if (thoughtMatch) {
        result.thought = thoughtMatch[1].trim();
      }

      // Parse TOOL_CALLS
      const toolCallsMatch = content.match(/<TOOL_CALLS>([\s\S]*?)<\/TOOL_CALLS>/);
      if (toolCallsMatch) {
        const toolCallsSection = toolCallsMatch[1].trim();
        if (toolCallsSection && !toolCallsSection.includes('[]')) {
          const lines = toolCallsSection.split('\n').filter(line => line.trim());
          let currentTool: Partial<ToolCall> = {};

          for (const line of lines) {
            if (line.startsWith('- name:')) {
              if (currentTool.name) {
                result.toolCalls.push(currentTool as ToolCall);
              }
              let toolName = line.split(':')[1].trim();
              toolName = toolName.replace(/^["']|["']$/g, '');
              currentTool = { name: toolName };
            } else if (line.startsWith('  arguments:')) {
              const argsStr = line.split('arguments:')[1].trim();
              try {
                currentTool.arguments = JSON.parse(argsStr);
              } catch (e) {
                currentTool.arguments = {};
              }
            }
          }

          if (currentTool.name) {
            result.toolCalls.push(currentTool as ToolCall);
          }
        }
      }

      // Parse CONTINUE
      const continueMatch = content.match(/<CONTINUE>(true|false)(?:[^<]*)?<\/CONTINUE>/);
      if (continueMatch) {
        result.continue = continueMatch[1] === 'true';

        if (!result.continue) {
          const confidenceMatch = content.match(/<CONTINUE>false[^<]*confidence[=\s]*(\d+)[^<]*<\/CONTINUE>/i);
          const confidence = confidenceMatch ? parseInt(confidenceMatch[1]) : 95;

          result.agentComplete = {
            score: confidence,
            reasoning: result.thought || 'Task completed'
          };
        }
      }

      return result;
    } catch (error) {
      console.error('❌ Parse error:', error);
      return null;
    }
  }

  buildPrompt(context: AgentContext): string {
    return `User Request: ${context.userRequest || 'No request provided'}`;
  }

  validateModelResponse(response: string, context: AgentContext): { valid: boolean; error?: string } {
    // Check for ongoing step format
    const thoughtMatch = response.match(/<THOUGHT>([\s\S]*?)<\/THOUGHT>/);
    const toolCallsMatch = response.match(/<TOOL_CALLS>([\s\S]*?)<\/TOOL_CALLS>/);
    const continueMatch = response.match(/<CONTINUE>(true|false)(?:[^<]*)?<\/CONTINUE>/);
    
    if (!thoughtMatch) {
      return { valid: false, error: 'Missing <THOUGHT> block' };
    }
    
    if (!continueMatch) {
      return { valid: false, error: 'Missing <CONTINUE> block' };
    }
    
    const isContinue = continueMatch[1] === 'true';
    
    if (isContinue) {
      if (!toolCallsMatch) {
        return { valid: false, error: 'Missing <TOOL_CALLS> block for ongoing step' };
      }
      
      const toolCallsContent = toolCallsMatch[1].trim();
      if (!toolCallsContent || toolCallsContent === '[]') {
        return { valid: false, error: 'TOOL_CALLS cannot be empty when CONTINUE is true' };
      }
    } else {
      // Final step should not have tool calls
      if (toolCallsMatch) {
        return { valid: false, error: 'Final step should not contain <TOOL_CALLS> block' };
      }
    }
    
    return { valid: true };
  }

  protected getAgentConfig(): AgentConfig {
    return {
      maxSteps: 10,
      temperature: 0.1,
      maxTokens: 2000,
      systemPrompt: this.getSystemPrompt()
    };
  }

  private getSystemPrompt(): string {
    return `You are a Simple Browser Agent that uses Playwright to control the user's default browser.

    🎯 BROWSER AUTOMATION STRATEGY:
    - Use Playwright MCP server to control the default browser
    - Navigate to websites and extract information
    - Keep automation simple and focused
    - Provide clear results to the user
    
    🎯 TOOL USAGE RULES:
    - Always start with 'navigate' to go to the target website
    - Use 'extract_text' to get information from the page
    - Use 'click' and 'type' for interactions when needed
    - Take 'screenshot' if visual confirmation is needed
    - Keep the number of steps minimal (max 5-6 steps)
    
    Available tools:
    - navigate: Navigate to a URL in the default browser
      Parameters: url (string)
    - click: Click an element on the current page
      Parameters: selector (string)
    - type: Type text into an input field
      Parameters: selector (string), text (string)
    - extract_text: Extract text from elements on the page
      Parameters: selector (string)
    - screenshot: Take a screenshot of the current page
      Parameters: none
    
    Respond in this EXACT format with ALL blocks:
    <THOUGHT>
    [Your reasoning about what to do next]
    </THOUGHT>
    
    <TOOL_CALLS>
    - name: [tool_name]
      arguments: {"param": "value"}
    </TOOL_CALLS>
    
    <CONTINUE>true</CONTINUE>
    
    CRITICAL: You MUST include ALL 3 blocks: THOUGHT, TOOL_CALLS, and CONTINUE. Do not skip any blocks.
    
    CRITICAL: You MUST read and consider ALL tool outputs in your reasoning. If a tool returns data, use it.
    
    IMPORTANT: You should use as few tools and steps as possible to complete the task.
    
    IMPORTANT: Tool arguments must be valid JSON objects with quotes around keys and string values.
    
    🎯 TASK COMPLETION RULES:
    - When you have successfully completed the user's request, use CONTINUE=false
    - If the task is impossible or cannot be completed, use CONTINUE=false with explanation
    - Do NOT continue indefinitely - complete the task and provide a final answer
    
    CRITICAL: When you believe the task is complete, you MUST use this EXACT format:
    
    <THOUGHT>
    [Brief final reasoning about task completion]
    </THOUGHT>
    
    <CONTINUE>false</CONTINUE>
    
    That's it! No other blocks needed for completion.`;
  }

  private getAvailableToolsPrompt(): string {
    if (!this.toolManager) {
      return 'No tools available - tool manager not initialized';
    }
    return this.toolManager.getToolPrompt();
  }

  async initialize(): Promise<void> {
    this.toolManager = this.toolExecutor.getToolManager();
  }
}




