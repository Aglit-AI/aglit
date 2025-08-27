import { singleton, inject } from 'tsyringe';
import { LLMService } from '../core/llm-service.js';
import { ToolExecutor } from '../tools/tool-executor.js';
import { Tool } from '../types/tools.js';

// =====================================================================
// Base Agent Types and Interfaces
// =====================================================================

export interface ToolCall {
  name: string;
  arguments: Record<string, any>;
}

export interface ToolResult {
  success: boolean;
  data?: any;
  error?: string;
}

export interface EvidenceArtifact {
  type: 'screenshot' | 'html' | 'data' | 'text';
  path?: string;
  key?: string;
  bytes?: number;
  hash?: string;
  rows?: number;
  content?: string;
}

export interface EvidenceToolLog {
  tool: string;
  args: Record<string, any>;
  ok: boolean;
  ts: string;
  result_ref?: string;
  expected_state?: string;
  data_hash?: string;
  rows?: number;
  error?: string;
}

export interface Evidence {
  tool_log: EvidenceToolLog[];
  artifacts: EvidenceArtifact[];
  sources: Array<{url: string; domain: string}>;
}

export interface AgentContext {
  userRequest: string;
  conversationHistory: Array<{role: string; content: string}>;
  evidence: Evidence;
  metadata?: Record<string, any>;
}

export interface ParsedResponse {
  thought?: string;
  toolCalls: ToolCall[];
  continue: boolean;
  agentComplete?: {
    score: number;
    reasoning: string;
  };
  metadata?: Record<string, any>;
}

export interface AgentConfig {
  maxSteps: number;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
}

export interface AgentResult {
  success: boolean;
  result?: string;
  error?: string;
  steps: number;
  evidence: Evidence;
}

// =====================================================================
// Base Agent Class
// =====================================================================

export abstract class BaseAgent {
  protected evidence: Evidence;
  protected conversationHistory: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  protected stepCounter: number = 0;
  protected lastToolCallHash: string = '';
  protected consecutiveIdenticalCalls: number = 0;
  protected maxIdenticalRetries: number = 3;
  protected llmService: LLMService;
  protected toolExecutor: ToolExecutor;

  constructor(llmService: LLMService, toolExecutor: ToolExecutor) {
    this.llmService = llmService;
    this.toolExecutor = toolExecutor;
    this.evidence = {
      tool_log: [],
      artifacts: [],
      sources: []
    };
  }

  // Abstract methods that must be implemented by subclasses
  abstract getAvailableTools(): Tool[];
  abstract parseResponse(content: string): ParsedResponse | null;
  abstract buildPrompt(context: AgentContext): string;
  abstract validateModelResponse(response: string, context: AgentContext): { valid: boolean; error?: string };

  // Configuration - moved to initialization
  protected abstract getAgentConfig(): AgentConfig;

  // Optional methods that can be overridden
  protected hashToolCalls(toolCalls: ToolCall[]): string {
    const toolCallString = toolCalls.map(tc => 
      `${tc.name}:${JSON.stringify(tc.arguments)}`
    ).join('|');
    
    let hash = 0;
    for (let i = 0; i < toolCallString.length; i++) {
      const char = toolCallString.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return hash.toString();
  }

  protected updateEvidence(toolCalls: ToolCall[], toolResults: ToolResult[]): void {
    const timestamp = new Date().toISOString();
    
    for (let i = 0; i < toolCalls.length; i++) {
      const toolCall = toolCalls[i];
      const result = toolResults[i];
      
      const toolLog: EvidenceToolLog = {
        tool: toolCall.name,
        args: toolCall.arguments,
        ok: result.success,
        ts: timestamp,
        expected_state: this.getExpectedState(toolCall, result)
      };
      
      if (!result.success && result.error) {
        toolLog.error = result.error;
      }
      
      if (result.success && result.data) {
        toolLog.data_hash = `sha256:${this.hashData(result.data)}`;
      }
      
      this.evidence.tool_log.push(toolLog);
    }
  }

  protected hashData(data: any): string {
    return Buffer.from(JSON.stringify(data)).toString('base64').substring(0, 8);
  }

  protected getExpectedState(toolCall: ToolCall, result: ToolResult): string {
    if (!result.success) {
      return `Action failed due to error`;
    }
    return `Successfully executed ${toolCall.name}`;
  }

  // Main execution method
  async execute(
    userRequest: string,
    conversationHistory: Array<{role: string; content: string}> = [],
    sender?: (data: any) => void
  ): Promise<AgentResult> {
    try {
      const config = this.getAgentConfig();
      this.stepCounter = 0;
      this.conversationHistory = [];
      
      // Initialize with system prompt
      this.conversationHistory.push({
        role: 'system',
        content: config.systemPrompt
      });
      
      // Add user request
      this.conversationHistory.push({
        role: 'user',
        content: userRequest
      });
      
      while (this.stepCounter < config.maxSteps) {
        this.stepCounter++;
        
        const context: AgentContext = {
          userRequest,
          conversationHistory,
          evidence: this.evidence
        };
        
        // Get LLM response
        const response = await this.getLLMResponse(context, sender);
        if (!response.success) {
          return { 
            success: false, 
            error: response.error, 
            steps: this.stepCounter,
            evidence: this.evidence
          };
        }
        
        // Parse response
        const parsed = this.parseResponse(response.response!.content);
        if (!parsed) {
          return { 
            success: false, 
            error: 'Failed to parse LLM response', 
            steps: this.stepCounter,
            evidence: this.evidence
          };
        }
        
        // Validate response
        const validation = this.validateModelResponse(response.response!.content, context);
        if (!validation.valid) {
          // Re-prompt with validation error
          this.conversationHistory.push({
            role: 'user',
            content: `Validation failed: ${validation.error}. Please try again.`
          });
          continue;
        }
        
        // Add response to conversation history
        this.conversationHistory.push({
          role: 'assistant',
          content: response.response!.content
        });
        
        if (parsed.continue) {
          // Execute tools
          const toolResults = await this.executeToolCalls(parsed.toolCalls);
          if (!toolResults.success) {
            return { 
              success: false, 
              error: toolResults.error, 
              steps: this.stepCounter,
              evidence: this.evidence
            };
          }
          
          if (toolResults.results) {
            this.updateEvidence(parsed.toolCalls, toolResults.results);
          }
        } else {
          // Task complete
          return { 
            success: true, 
            result: parsed.thought || 'Task completed',
            steps: this.stepCounter,
            evidence: this.evidence
          };
        }
      }
      
      return { 
        success: false, 
        error: 'Maximum steps exceeded', 
        steps: this.stepCounter,
        evidence: this.evidence
      };
      
    } catch (error) {
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error',
        steps: this.stepCounter,
        evidence: this.evidence
      };
    }
  }

  private async getLLMResponse(context: AgentContext, sender?: (data: any) => void) {
    const config = this.getAgentConfig();
    
    return await this.llmService.generateStreamingResponse({
      messages: this.conversationHistory,
      max_tokens: config.maxTokens,
      temperature: config.temperature
    }, sender);
  }

  private async executeToolCalls(toolCalls: ToolCall[]): Promise<{ success: boolean; results?: ToolResult[]; error?: string }> {
    const results: ToolResult[] = [];
    
    for (const toolCall of toolCalls) {
      try {
        const response = await this.toolExecutor.executeTool('browser', toolCall.name, toolCall.arguments);
        results.push({
          success: response.success,
          data: response.data,
          error: response.error
        });
      } catch (error) {
        results.push({ 
          success: false, 
          error: error instanceof Error ? error.message : 'Unknown error' 
        });
      }
    }
    
    return { success: true, results };
  }
}