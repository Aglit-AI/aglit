/**
 * Reasoning Service (Electron Main Process)
 * 
 * Orchestrates multi-step reasoning workflows:
 * 1. Manages reasoning loop and step execution with configurable timeouts
 * 2. Executes ALL tools via MCP (Playwright, JavaScript)
 * 3. Coordinates with prompt manager and response parser
 * 4. Consolidates all tool execution logic in one place
 */

import { singleton, inject } from 'tsyringe';
import { LLMService } from './llm-service.js';
import { ToolExecutor } from '../tools/tool-executor.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { BrowserManager } from './browser-manager.js';
import {  TOOL_DEFINITIONS, TOOL_NAMES } from '../tools/tool-definitions.js';

// =====================================================================
// BACP Types and Interfaces
// =====================================================================

interface ToolCall {
  name: string;
  arguments: Record<string, any>;
}

interface ToolResult {
  success: boolean;
  data?: any;
  error?: string;
}

interface EvidenceArtifact {
  type: 'screenshot' | 'html' | 'data';
  path?: string;
  key?: string;
  bytes?: number;
  hash?: string;
  rows?: number;
}

interface EvidenceToolLog {
  tool: string;
  args: Record<string, any>;
  ok: boolean;
  ts: string;
  result_ref?: string;
  expected_state?: string;
  data_hash?: string;
  rows?: number;
  error?: string; // Store error details for failed tool executions
}

interface Evidence {
  tool_log: EvidenceToolLog[];
  artifacts: EvidenceArtifact[];
  sources: Array<{url: string; domain: string}>;
}

interface PromptContext {
  userRequest: string;
  conversationHistory: Array<{role: string; content: string}>;
  previousSteps: Array<{
    toolCalls: ToolCall[];
    toolResults: ToolResult[];
  }>;
  evidence: Evidence;
}

interface ParsedResponse {
  thought?: string;
  stateCheck?: string;
  plan?: string;
  toolCalls: ToolCall[];
  continue: boolean;
  agentComplete?: {
    score: number;
    reasoning: string;
  };
  sourceInfo?: {
    url?: string;
    domain?: string;
  };
}

const MAX_STEPS = 100;

// =====================================================================
// BACP Validator
// =====================================================================

@singleton()
class BACPValidator {
  constructor(@inject(ToolRegistry) private toolManager: ToolRegistry) {}

  validateToolCall(call: ToolCall): { valid: boolean; error?: string } {
    if (!call.name || !call.arguments) {
      return { valid: false, error: 'Tool call missing name or arguments' };
    }
    
    // Use tool registry to get valid tool names dynamically
    const validTools = this.toolManager.getToolNames();
    if (!validTools.includes(call.name)) {
      return { valid: false, error: `Unknown tool: ${call.name}. Valid tools: ${validTools.join(', ')}` };
    }
    
    if (typeof call.arguments !== 'object') {
      return { valid: false, error: 'Arguments must be an object' };
    }
    
    return { valid: true };
  }

  static validateOngoingStep(text: string): { valid: boolean; error?: string } {
    const thoughtMatch = text.match(/<THOUGHT>([\s\S]*?)<\/THOUGHT>/);
    const stateCheckMatch = text.match(/<STATE_CHECK>([\s\S]*?)<\/STATE_CHECK>/);
    const planMatch = text.match(/<PLAN>([\s\S]*?)<\/PLAN>/);
    const toolCallsMatch = text.match(/<TOOL_CALLS>([\s\S]*?)<\/TOOL_CALLS>/);
    const continueMatch = text.match(/<CONTINUE>true<\/CONTINUE>/);
    
    if (!thoughtMatch) {
      return { valid: false, error: 'Missing <THOUGHT> block' };
    }
    
    if (!stateCheckMatch) {
      return { valid: false, error: 'Missing <STATE_CHECK> block' };
    }
    
    if (!planMatch) {
      return { valid: false, error: 'Missing <PLAN> block' };
    }
    
    if (!toolCallsMatch) {
      return { valid: false, error: 'Missing <TOOL_CALLS> block' };
    }
    
    if (!continueMatch) {
      return { valid: false, error: 'Missing <CONTINUE>true</CONTINUE>' };
    }
    
    // Check that TOOL_CALLS is not empty when CONTINUE is true
    const toolCallsContent = toolCallsMatch[1].trim();
    if (!toolCallsContent || toolCallsContent === '[]') {
      return { valid: false, error: 'TOOL_CALLS cannot be empty when CONTINUE is true' };
    }
    
    return { valid: true };
  }

  static validateFinalStep(text: string): { valid: boolean; error?: string } {
    const thoughtMatch = text.match(/<THOUGHT>([\s\S]*?)<\/THOUGHT>/);
    const sourceInfoMatch = text.match(/<SOURCE_INFO>([\s\S]*?)<\/SOURCE_INFO>/);
    const continueMatch = text.match(/<CONTINUE>false(?:[^<]*)?<\/CONTINUE>/);
    
    console.log(`🔍 [Validator] Final step validation - thoughtMatch: ${!!thoughtMatch}, continueMatch: ${!!continueMatch}`);
    
    // Check that we have the required completion blocks
    if (!thoughtMatch) {
      return { valid: false, error: 'Missing <THOUGHT> block' };
    }
    
    if (!continueMatch) {
      return { valid: false, error: 'Missing <CONTINUE>false</CONTINUE> block' };
    }
    
    // SOURCE_INFO is optional - not all tasks will have source information
    // if (!sourceInfoMatch) {
    //   return { valid: false, error: 'Missing <SOURCE_INFO> block' };
    // }
    
    // Should NOT have TOOL_CALLS blocks in final step
    const toolCallsMatch = text.match(/<TOOL_CALLS>/);
    if (toolCallsMatch) {
      return { valid: false, error: 'Final step should not contain <TOOL_CALLS> block' };
    }
    
    console.log(`✅ [Validator] Final step validation passed`);
    return { valid: true };
  }

  static validateEvidenceMatch(evidence: Evidence, finalAnswer: string, sourceInfo: any): { valid: boolean; error?: string } {
    // Check that at least one tool was executed
    if (evidence.tool_log.length === 0) {
      return { valid: false, error: 'No tools executed in this session' };
    }
    
    // Check that source info matches visited URLs
    if (sourceInfo?.url && evidence.sources.length > 0) {
      const visitedUrls = evidence.sources.map(s => s.url);
      if (!visitedUrls.some(url => url.includes(sourceInfo.url) || sourceInfo.url.includes(url))) {
        return { valid: false, error: 'Source URL not found in visited URLs' };
      }
    }
    
    return { valid: true };
  }
}

// =====================================================================
// BACP Reasoning Orchestrator
// =====================================================================

@singleton()
export class ReasoningOrchestrator {
  private evidence: Evidence;
  private conversationHistory: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  
  // Loop prevention guardrails
  private lastToolCallHash: string = '';
  private consecutiveIdenticalCalls: number = 0;
  private maxIdenticalRetries: number = 3;
  private stepCounter: number = 0;

  constructor(
    @inject(LLMService) private llmService: LLMService,
    @inject(ToolExecutor) private mcpService: ToolExecutor,
    @inject(ToolRegistry) private toolManager: ToolRegistry,
    @inject(BrowserManager) private browserViewService: BrowserManager,
    @inject(BACPValidator) private validator: BACPValidator
  ) {
    this.evidence = {
      tool_log: [],
      artifacts: [],
      sources: []
    };
    console.log('✅ ReasoningOrchestrator constructed with injected dependencies');
  }

  async initialize(): Promise<void> {
    console.log('🔧 ReasoningOrchestrator.initialize() called');
    
    // Don't re-initialize MCP service as it's already initialized
    console.log('🔧 Getting tool manager from MCPService...');
    // Use the MCPService's tool manager instead of creating our own
    this.toolManager = this.mcpService.getToolManager();
    console.log('✅ Tool manager obtained from MCPService');
    
    console.log('✅ Reasoning orchestrator initialized with dependency injection');
  }

  async executeReasoning(
    userRequest: string,
    conversationHistory: Array<{role: string; content: string}> = [],
    sender?: (data: any) => void
  ): Promise<{ success: boolean; result?: string; error?: string }> {
    try {
      console.log('🚀 Starting BACP reasoning session');
      
      // Initialize conversation history
      this.conversationHistory = [];
      
      // Get current URL from browser view service
      const currentURL = this.getCurrentURL();
      console.log('🔍 Current URL:', currentURL);
      
      // Add system message - consolidated into single prompt
      this.conversationHistory.push({
        role: 'system',
        content: `You are Atlas, an AI Browser Agent. You explore the web ITERATIVELY and extract CURRENT, LIVE information through systematic investigation. You currently are already on a page for the user and should assume that the user may be asking about questions about this page.

        🎯 DATA EXTRACTION STRATEGY:
        - Extract data that fits in your context window (keep it concise)
        - Avoid storing large amounts of HTML - extract only what you need
        - For complex data extraction, write focused JavaScript that returns structured data
        
        🎯 DOM MANIPULATION RULES:
        - Search for exact matches in the DOM
        - If not found, look for text nodes
        - Traverse DOM elements ('querySelectorAll("*")') and check 'element.textContent'
        - If still not found, check attributes (Some buttons and links use 'aria-label', 'alt', 'title', or 'data-*' attributes.)  
        - If the site re-renders, use a 'MutationObserver' to reapply changes whenever new nodes are added or updated.
        - Do NOT overwrite the entire 'document.body.innerHTML'.  
        - Always target the smallest possible node containing the text.
        - If you find the target string as visible text, update 'el.textContent'.
        
        🔍 LOGICAL REASONING RULES:
        - ALWAYS verify your actions with logical checks
        - If a tool reports success but verification fails, investigate further
        - Don't assume success - verify with evidence
        - Question your own reasoning and look for logical inconsistencies
        
        ${this.getAvailableToolsPrompt()}
        
        Respond in this EXACT format with ALL blocks:
        <THOUGHT>
        [Your reasoning about what to do next]
        </THOUGHT>
        
        <TOOL_CALLS>
        - name: [tool_name]
          arguments: {"param": "value"}
        </TOOL_CALLS>
        
        <STATE_CHECK>
        last_tool_name: [tool name or "none"]
        last_tool_status: [success/failed/none]
        last_url: [current URL or "none"]
        claim: "[brief statement about current state]"
        </STATE_CHECK>
        
        <PLAN>
        goal: "[specific goal]"
        observed_url: "[current URL]"
        proposed_action: "[next tool to use]"
        reason_must_act: "[why this action is needed]"
        </PLAN>
        
        <CONTINUE>true</CONTINUE>
        
        CRITICAL: You MUST include ALL 5 blocks: THOUGHT, TOOL_CALLS, STATE_CHECK, PLAN, and CONTINUE. Do not skip any blocks.
        
        CRITICAL: You MUST read and consider ALL tool outputs in your reasoning. If a tool returns data, use it. If a tool returns empty results "[]", this means no matches were found and you should try a different approach.
        
        IMPORTANT: You should use as few tools and steps as possible to complete the task. However you should prioritize accuracy over efficiency.
        
        IMPORTANT: Tool arguments must be valid JSON objects with quotes around keys and string values.
        
        🔍 VERIFICATION REQUIREMENTS:
        - After any text replacement, ALWAYS verify by searching for the new text
        - If search returns empty results, the replacement failed - try again or investigate
        - Don't claim success without verification
        - If verification fails, explain why and try a different approach
        - NEVER say "This task is now complete" in the ongoing format - use CONTINUE=false format instead
        
        🎯 TASK COMPLETION RULES:
        - When you have successfully completed the user's request, use CONTINUE=false
        - If the task is impossible or cannot be completed, use CONTINUE=false with explanation
        - Do NOT continue indefinitely - complete the task and provide a final answer
        - Replace TOOL_CALLS, STATE_CHECK, PLAN, and CONTINUE blocks with the completion blocks below
        
        CRITICAL: When you believe the task is complete, you MUST use this EXACT format:
        
        <THOUGHT>
        [Brief final reasoning about task completion]
        </THOUGHT>
        
        <CONTINUE>false</CONTINUE>
        
        That's it! No other blocks needed for completion.
        
        COMPLETION TRIGGERS:
        - You have successfully performed the requested action AND verified it worked
        - You have confirmed the task is impossible or cannot be completed
        - You have reached a clear conclusion about the task status
        
        OPTIONAL: If you have source information to share, you can add:
        <SOURCE_INFO>
        url: [final URL - optional]
        evidence: [summary of key evidence collected - optional]
        </SOURCE_INFO>`
      });
      
      // Add initial user request
      this.conversationHistory.push({
        role: 'user',
        content: `User Request: ${userRequest}`
      });
      
      let stepNumber = 0;
      
      while (stepNumber < MAX_STEPS) {
        stepNumber++;
        console.log(`\n🔄 Step ${stepNumber}/${MAX_STEPS}`);
        
        // Build context with evidence
        console.log('🔍 [BACP] Building context:', {
          userRequest,
          conversationHistoryLength: conversationHistory?.length,
          evidenceExists: !!this.evidence,
          evidenceToolLogLength: this.evidence?.tool_log?.length
        });
        
        const context: PromptContext = {
          userRequest,
          conversationHistory,
          previousSteps: [], // We'll use evidence instead
          evidence: this.evidence
        };
        
        // Get LLM response
        const response = await this.getLLMResponse(context, sender, stepNumber);
        if (!response.success) {
          return { success: false, error: response.error };
        }
        
        // Parse and validate response
        if (!response.response) {
          return { success: false, error: 'No response content received' };
        }
        
        console.log('🔍 [BACP] Parsing LLM response...');
        const parsed = this.parseResponse(response.response.content);
        
        // Add agent response to conversation history
        this.conversationHistory.push({
          role: 'assistant',
          content: response.response.content
        });
        console.log('🔍 [BACP] Parse result:', {
          hasThought: !!parsed?.thought,
          hasStateCheck: !!parsed?.stateCheck,
          hasPlan: !!parsed?.plan,
          toolCallsCount: parsed?.toolCalls?.length || 0,
          continue: parsed?.continue,
          hasSourceInfo: !!parsed?.sourceInfo
        });
        
        if (!parsed) {
          return { success: false, error: 'Failed to parse LLM response' };
        }
        
        // Determine response type and handle accordingly
        console.log(`🔍 [BACP] Execution decision: continue=${parsed.continue}`);
        if (parsed.continue) {
          // Ongoing step - validate and execute tools
          const validation = BACPValidator.validateOngoingStep(response.response.content);
          if (!validation.valid) {
            console.log(`❌ Validation failed: ${validation.error}`);
            // Re-prompt with schema error
            continue;
          }
          
          // Loop prevention: Check for identical tool calls
          const currentToolCallHash = this.hashToolCalls(parsed.toolCalls);
          if (currentToolCallHash === this.lastToolCallHash) {
            this.consecutiveIdenticalCalls++;
            console.log(`⚠️ Identical tool call detected (${this.consecutiveIdenticalCalls}/${this.maxIdenticalRetries})`);
            
            if (this.consecutiveIdenticalCalls >= this.maxIdenticalRetries) {
              console.log(`⚠️ Agent appears stuck in loop (${this.consecutiveIdenticalCalls} identical calls)`);
              
              // Add stronger unblocking guidance instead of erroring
              this.evidence.tool_log.push({
                tool: 'system_note',
                args: { 
                  note: `You have repeated the same action ${this.consecutiveIdenticalCalls} times. This suggests you are stuck. Consider: 1) If you have the data needed, mark the task complete. 2) If you need more data, try a completely different approach (different website, different search terms, different tools). 3) If the task is impossible with current tools, mark it complete with confidence -1.` 
                },
                ok: true,
                ts: new Date().toISOString()
              });
              
              // Reset counter to give agent another chance
              this.consecutiveIdenticalCalls = 0;
              continue; // Re-prompt with unblocking guidance
            }
            
            // Add loop prevention note to evidence
            this.evidence.tool_log.push({
              tool: 'system_note',
              args: { note: 'The last tool call was already applied. Do not repeat the same action. Try a different approach or mark the task complete.' },
              ok: true,
              ts: new Date().toISOString()
            });
            
            continue; // Re-prompt with loop prevention note
          } else {
            // Reset counter for new tool calls
            this.consecutiveIdenticalCalls = 0;
            this.lastToolCallHash = currentToolCallHash;
          }
        
          // Send tool execution update
          if (sender) {
            const toolDescriptions = parsed.toolCalls.map(tc => {
              const toolDef = TOOL_DEFINITIONS[tc.name];
              return toolDef ? toolDef.description : tc.name;
            });
            
            sender({
              type: 'tool',
              content: parsed.toolCalls.length === 1 
                ? toolDescriptions[0]
                : `${parsed.toolCalls.length} actions: ${toolDescriptions.join(', ')}`,
              stepNumber: stepNumber,
              toolCalls: parsed.toolCalls
            });
          }
          
          // Execute tool calls
          const toolResults = await this.executeToolCalls(parsed.toolCalls);
          if (!toolResults.success) {
            return { success: false, error: toolResults.error };
          }
          
          // Update evidence
          if (toolResults.results) {
            this.updateEvidence(parsed.toolCalls, toolResults.results);
            
            // Add tool execution results to conversation history
            for (let i = 0; i < parsed.toolCalls.length; i++) {
              const toolCall = parsed.toolCalls[i];
              const result = toolResults.results[i];
              
              const toolMessage = `Tool executed: ${toolCall.name}
Arguments: ${JSON.stringify(toolCall.arguments)}
Result: ${result.success ? 'Success' : 'Failed'}
${result.success && result.data ? `Data: ${JSON.stringify(result.data).slice(0, 500)}...` : ''}`;
              
              this.conversationHistory.push({
                role: 'user',
                content: toolMessage
              });
            }
            
            // Send updated tool calls with results to frontend
            if (sender) {
              const toolCallsWithResults = parsed.toolCalls.map((tc, i) => ({
                ...tc,
                result: toolResults.results![i].success ? toolResults.results![i].data : undefined,
                error: toolResults.results![i].success ? undefined : toolResults.results![i].error
              }));
              
              console.log('🔄 [BACP] Sending tool results to frontend:', toolCallsWithResults);
              
              sender({
                type: 'tool',
                content: `Tool execution completed`,
                stepNumber: stepNumber,
                toolCalls: toolCallsWithResults
              });
            }
          }
          
        } else {
          // Final step - validate completion
          console.log(`🔍 [BACP] Attempting final step validation...`);
          console.log(`🔍 [BACP] Response content:`, response.response!.content);
          const validation = BACPValidator.validateFinalStep(response.response!.content);
          if (!validation.valid) {
            console.log(`❌ Final validation failed: ${validation.error}`);
            console.log(`🔍 [BACP] Full response that failed validation:`, response.response!.content);
            // Re-prompt with schema error
            continue;
          }
          
          // Validate evidence match - use thought instead of finalAnswer
          const evidenceValidation = BACPValidator.validateEvidenceMatch(
            this.evidence, 
            parsed.thought || 'Task completed', 
            parsed.sourceInfo
          );
          
          if (!evidenceValidation.valid) {
            console.log(`❌ Evidence validation failed: ${evidenceValidation.error}`);
            // Re-prompt with evidence error
            continue;
          }
          
          // Send completion update to frontend
          if (sender) {
            sender({
              type: 'complete',
              content: response.response.content,
              stepNumber: stepNumber
            });
          }
          
          // Success! Return result with confidence score if available
          console.log(`✅ BACP reasoning completed successfully in ${stepNumber} steps`);
          const confidence = parsed.agentComplete?.score || 95;
          return { 
            success: true, 
            result: `Task completed with confidence ${confidence}%: ${parsed.thought || 'No details provided'}`
          };
        }
      }
      
      return { success: false, error: 'Maximum steps exceeded' };
      
    } catch (error) {
      console.error('❌ BACP reasoning error:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  private async getLLMResponse(context: PromptContext, sender?: (data: any) => void, stepNumber: number = 1) {
    const startTime = Date.now();
    const prompt = this.buildPrompt(context);
    
    // Debug logging for key info only
    console.log('🔍 [BACP] Building LLM request. Prompt length:', prompt?.length || 0);
    
    // Ensure content is not null
    const userContent = context.userRequest || 'Please help me with this request.';
    const systemContent = prompt || 'You are a helpful AI assistant.';
    
    // Create a proper sender object for the LLM service
    let accumulatedContent = '';
    const llmSender = sender ? {
      send: (channel: string, data: any) => {
        // Route LLM streaming chunks to the reasoning update channel
        if (channel === 'llm-stream-chunk') {
          if (data.chunk) {
            accumulatedContent += data.chunk;
            
            // Try to extract tool calls from the accumulated content
            let toolCalls: Array<{name: string; arguments: any}> = [];
            try {
              const toolCallsMatch = accumulatedContent.match(/<TOOL_CALLS>([\s\S]*?)<\/TOOL_CALLS>/);
              if (toolCallsMatch) {
                const toolCallsSection = toolCallsMatch[1].trim();
                if (toolCallsSection && !toolCallsSection.includes('[]')) {
                  const lines = toolCallsSection.split('\n').filter(line => line.trim());
                  let currentTool: Partial<{name: string; arguments: any}> = {};
                  
                  for (const line of lines) {
                    if (line.startsWith('- name:')) {
                      if (currentTool.name) {
                        toolCalls.push(currentTool as {name: string; arguments: any});
                      }
                      let toolName = line.split(':')[1].trim();
                      toolName = toolName.replace(/^["']|["']$/g, '');
                      currentTool = { name: toolName };
                    } else if (line.startsWith('  arguments:')) {
                      const argsStr = line.split('arguments:')[1].trim();
                      try {
                        currentTool.arguments = JSON.parse(argsStr);
                      } catch {
                        currentTool.arguments = {};
                      }
                    }
                  }
                  
                  if (currentTool.name) {
                    toolCalls.push(currentTool as {name: string; arguments: any});
                  }
                }
              }
            } catch (e) {
              // Ignore parsing errors for partial content
            }
            
            // Send update for every chunk (word-by-word streaming)
            sender({
              type: 'thinking',
              content: accumulatedContent,
              stepNumber: stepNumber,
              toolCalls: toolCalls
            });
          }
          
          // When done, send final thinking update
          if (data.done) {
            // Extract final tool calls
            let finalToolCalls: Array<{name: string; arguments: any}> = [];
            try {
              const toolCallsMatch = accumulatedContent.match(/<TOOL_CALLS>([\s\S]*?)<\/TOOL_CALLS>/);
    if (toolCallsMatch) {
                const toolCallsSection = toolCallsMatch[1].trim();
      if (toolCallsSection && !toolCallsSection.includes('[]')) {
                  const lines = toolCallsSection.split('\n').filter(line => line.trim());
                  let currentTool: Partial<{name: string; arguments: any}> = {};
        
        for (const line of lines) {
                    if (line.startsWith('- name:')) {
                      if (currentTool.name) {
                        finalToolCalls.push(currentTool as {name: string; arguments: any});
                      }
                      let toolName = line.split(':')[1].trim();
                      toolName = toolName.replace(/^["']|["']$/g, '');
                      currentTool = { name: toolName };
                    } else if (line.startsWith('  arguments:')) {
                      const argsStr = line.split('arguments:')[1].trim();
                      try {
                        currentTool.arguments = JSON.parse(argsStr);
                      } catch {
                        currentTool.arguments = {};
                      }
                    }
                  }
                  
                  if (currentTool.name) {
                    finalToolCalls.push(currentTool as {name: string; arguments: any});
                  }
                }
              }
            } catch (e) {
              // Ignore parsing errors
            }
            
            sender({
              type: 'thinking',
              content: accumulatedContent,
              stepNumber: stepNumber,
              toolCalls: finalToolCalls
            });
            
            // EARLY TOOL EXECUTION: If we have complete tool calls, execute them immediately
            if (finalToolCalls.length > 0 && this.hasCompleteToolCalls(accumulatedContent)) {
              console.log('🚀 [EARLY EXECUTION] Detected complete tool calls, executing immediately...');
              this.executeToolsEarly(finalToolCalls, sender, stepNumber);
            }
            
            accumulatedContent = '';
          }
        }
      }
    } : undefined;
    
    // Build conversation history for Gemma 3
    const messages = this.buildConversationHistory(context, stepNumber);
    
    const response = await this.llmService.generateStreamingResponse({
      messages: messages,
      max_tokens: 4000, // Reduced from 8000 to prevent memory issues
      temperature: 0.1
    }, llmSender);
    
    const duration = Date.now() - startTime;
    console.log(`🔍 [BACP] LLM Response received in ${duration}ms:`, {
      success: response.success,
      hasResponse: !!response.response,
      hasError: !!response.error,
      contentLength: response.response?.content?.length || 0
    });
    
    if (response.success && response.response) {
      console.log(`✅ [LLM] Completed in ${duration}ms`);
      console.log(`📝 [LLM] VERBATIM RESPONSE:`);
      console.log('═'.repeat(80));
      console.log(response.response.content);
      console.log('═'.repeat(80));
      return response;
    } else {
      console.error(`❌ [LLM] Failed after ${duration}ms:`, response.error);
      return response;
    }
  }

  private parseResponse(content: string): ParsedResponse | null {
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
      
      // Parse STATE_CHECK
      const stateCheckMatch = content.match(/<STATE_CHECK>([\s\S]*?)<\/STATE_CHECK>/);
      if (stateCheckMatch) {
        result.stateCheck = stateCheckMatch[1].trim();
      }
      
      // Parse PLAN
      const planMatch = content.match(/<PLAN>([\s\S]*?)<\/PLAN>/);
      if (planMatch) {
        result.plan = planMatch[1].trim();
      }
      
      // Parse TOOL_CALLS
      const toolCallsMatch = content.match(/<TOOL_CALLS>([\s\S]*?)<\/TOOL_CALLS>/);
    if (toolCallsMatch) {
        const toolCallsSection = toolCallsMatch[1].trim();
      console.log('🔍 Tool calls section:', toolCallsSection);
        console.log('🔍 Tool calls section length:', toolCallsSection.length);
        console.log('🔍 Tool calls section includes []:', toolCallsSection.includes('[]'));
      
      if (toolCallsSection && !toolCallsSection.includes('[]')) {
          // Parse YAML-style tool calls
          console.log('🔍 [Parser] Raw tool calls section:', JSON.stringify(toolCallsSection));
          const lines = toolCallsSection.split('\n').filter(line => line.trim());
          console.log('🔍 [Parser] Parsed lines:', lines);
          let currentTool: Partial<ToolCall> = {};
        
        for (const line of lines) {
            if (line.startsWith('- name:')) {
              if (currentTool.name) {
                result.toolCalls.push(currentTool as ToolCall);
              }
              let toolName = line.split(':')[1].trim();
              // Remove quotes if present
              toolName = toolName.replace(/^["']|["']$/g, '');
              currentTool = { name: toolName };
            } else if (line.startsWith('  arguments:')) {
              const argsStr = line.split('arguments:')[1].trim();
              try {
                currentTool.arguments = JSON.parse(argsStr);
              } catch (e) {
                console.warn('Failed to parse tool arguments:', argsStr);
                currentTool.arguments = {};
              }
            }
          }
          
          if (currentTool.name) {
            result.toolCalls.push(currentTool as ToolCall);
          }
        }
      }
      
      // Parse CONTINUE - handle both true/false values and optional confidence scores
      const continueMatch = content.match(/<CONTINUE>(true|false)(?:[^<]*)?<\/CONTINUE>/);
      if (continueMatch) {
        result.continue = continueMatch[1] === 'true';
        console.log(`🔍 [Parser] CONTINUE parsed: ${continueMatch[1]} -> continue: ${result.continue}`);
        
        // If continue is false, try to extract confidence score from the full match
        if (!result.continue) {
          const confidenceMatch = content.match(/<CONTINUE>false[^<]*confidence[=\s]*(\d+)[^<]*<\/CONTINUE>/i);
          const confidence = confidenceMatch ? parseInt(confidenceMatch[1]) : 95;
          
          result.agentComplete = {
            score: confidence,
            reasoning: result.thought || 'Task completed'
          };
          console.log(`🔍 [Parser] Task completion detected with confidence: ${confidence}`);
        }
      } else {
        console.warn(`⚠️ [Parser] No CONTINUE block found in content`);
      }
      

      
      // Parse SOURCE_INFO
      const sourceInfoMatch = content.match(/<SOURCE_INFO>([\s\S]*?)<\/SOURCE_INFO>/);
      if (sourceInfoMatch) {
        const sourceInfoText = sourceInfoMatch[1].trim();
        const urlMatch = sourceInfoText.match(/url:\s*(.+)/);
        const domainMatch = sourceInfoText.match(/domain:\s*(.+)/);
        
        result.sourceInfo = {
          url: urlMatch ? urlMatch[1].trim() : undefined,
          domain: domainMatch ? domainMatch[1].trim() : undefined
        };
      }
      
      console.log(`🔍 [Parser] Parsed result:`, JSON.stringify({
        thought: result.thought?.substring(0, 100) + '...',
        stateCheck: result.stateCheck?.substring(0, 100) + '...',
        plan: result.plan?.substring(0, 100) + '...',
        toolCallsCount: result.toolCalls.length,
        continue: result.continue,
        confidence: result.agentComplete ? result.agentComplete.score : undefined,
        sourceInfo: result.sourceInfo
      }, null, 2));
    
    return result;
      
    } catch (error) {
      console.error('❌ Parse error:', error);
      return null;
    }
  }

  private async executeToolCalls(toolCalls: ToolCall[]): Promise<{ success: boolean; results?: ToolResult[]; error?: string }> {
    const results: ToolResult[] = [];
    
    // Get the current playwright page from the browser manager
    let playwrightPage = null;
    try {
      console.log('🔧 Attempting to get current tab from browser manager...');
      const currentTab = this.browserViewService.getCurrentTab();
      console.log('🔧 Current tab:', currentTab ? `ID: ${currentTab.id}, CDP: ${currentTab.cdpEndpoint}` : 'null');
      
      if (currentTab && currentTab.browserView) {
        console.log('🔧 Using browser view directly for playwright connection');
        // Try to use the browser view directly
        const { chromium } = await import('playwright');
        
        // For Electron, we need to connect to the browser view's webContents
        // This is a more direct approach than using CDP
        const webContents = currentTab.browserView.webContents;
        
        // Create a simple page object that wraps the webContents
        playwrightPage = {
          // Basic page methods
          goto: async (url: string, options?: any) => {
            await webContents.loadURL(url, options);
          },
          click: async (selector: string) => {
            await webContents.executeJavaScript(`
              document.querySelector('${selector}').click();
            `);
          },
          fill: async (selector: string, text: string) => {
            await webContents.executeJavaScript(`
              document.querySelector('${selector}').value = '${text}';
            `);
          },
          evaluate: async (fn: Function | string, ...args: any[]) => {
            if (typeof fn === 'function') {
              return await webContents.executeJavaScript(`(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`);
            } else {
              return await webContents.executeJavaScript(fn);
            }
          },
          waitForLoadState: async (state: string, options?: any) => {
            // Simple wait implementation
            await new Promise(resolve => setTimeout(resolve, 1000));
          },
          waitForFunction: async (fn: Function | string, ...args: any[]) => {
            // Simple wait implementation
            await new Promise(resolve => setTimeout(resolve, 1000));
          },
          waitForTimeout: async (timeout: number) => {
            await new Promise(resolve => setTimeout(resolve, timeout));
          },
          url: () => webContents.getURL(),
          $: async (selector: string) => {
            const element = await webContents.executeJavaScript(`
              document.querySelector('${selector}');
            `);
            return element ? { click: async () => await webContents.executeJavaScript(`document.querySelector('${selector}').click();`) } : null;
          },
          locator: (selector: string) => ({
            count: async () => {
              const count = await webContents.executeJavaScript(`
                document.querySelectorAll('${selector}').length;
              `);
              return count;
            }
          }),
          screenshot: async (options?: any) => {
            return await webContents.capturePage();
          }
        };
        
        console.log('✅ Created playwright page wrapper for browser view');
      } else {
        console.log('❌ No current tab or browser view available');
      }
    } catch (error) {
      console.error('❌ Failed to get playwright page for tool execution:', error);
    }
    
    console.log('🔧 Playwright page for tool execution:', playwrightPage ? 'available' : 'null');
    
    for (const toolCall of toolCalls) {
      const startTime = Date.now();
      
      try {
        console.log(`🔧 [${new Date().toISOString()}] Starting tool: ${toolCall.name}`);
        console.log(`🔧 [${toolCall.name}] Arguments:`, JSON.stringify(toolCall.arguments, null, 2));
        console.log(`🔧 [${toolCall.name}] Playwright page:`, playwrightPage ? 'available' : 'null');
        
        // Validate tool call
        const validation = this.validator.validateToolCall(toolCall);
        if (!validation.valid) {
          const error = `Tool validation failed: ${validation.error}`;
          console.error(`❌ [${toolCall.name}] ${error}`);
          results.push({ success: false, error });
          continue;
        }
        
        // Execute tool
        const response = await this.toolManager.executeTool(toolCall.name, toolCall.arguments, playwrightPage);
        const duration = Date.now() - startTime;
        
        if (response.success) {
          console.log(`✅ [${toolCall.name}] Completed in ${duration}ms`);
          console.log(`✅ [${toolCall.name}] Result:`, JSON.stringify(response.content, null, 2).slice(0, 1000));
          results.push({ success: true, data: response.content });
        } else {
          console.log(`❌ [${toolCall.name}] Failed in ${duration}ms - Error:`, response.error);
          results.push({ success: false, error: response.error });
        }
        
    } catch (error) {
        const duration = Date.now() - startTime;
        console.error(`❌ [${toolCall.name}] Exception after ${duration}ms:`, error);
        results.push({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
    
    return { success: true, results };
  }

  private updateEvidence(toolCalls: ToolCall[], toolResults: ToolResult[]): void {
    const timestamp = new Date().toISOString();
    
    for (let i = 0; i < toolCalls.length; i++) {
      const toolCall = toolCalls[i];
      const result = toolResults[i];
      
      // Add to tool log with actual result data
      const toolLog: EvidenceToolLog = {
          tool: toolCall.name,
        args: toolCall.arguments,
        ok: result.success,
        ts: timestamp,
        expected_state: this.getExpectedUserState(toolCall, result)
      };
      
      // Store error details for failed executions
      if (!result.success && result.error) {
        toolLog.error = result.error;
      }
      
              // Add result references and data for successful calls
        if (result.success && result.data) {
          // Store data hash for tool results
          toolLog.data_hash = `sha256:${this.hashData(result.data)}`;
        }
      
      this.evidence.tool_log.push(toolLog);
      
      // Add artifacts
      if (result.success && result.data) {
        // Artifacts can be added here for supported tools
      }
      
      // Add sources for navigation
      if (toolCall.name === TOOL_NAMES.NAVIGATE && result.success) {
        const url = toolCall.arguments.url;
        const domain = new URL(url).hostname;
        this.evidence.sources.push({ url, domain });
      }
    }
    
    console.log(`📊 Evidence updated: ${this.evidence.tool_log.length} tools, ${this.evidence.artifacts.length} artifacts, ${this.evidence.sources.length} sources`);
  }

  private hashData(data: any): string {
    // Simple hash for demo - in production use proper crypto
    return Buffer.from(JSON.stringify(data)).toString('base64').substring(0, 8);
  }

  /**
   * Hash tool calls to detect duplicates
   */
  private hashToolCalls(toolCalls: ToolCall[]): string {
    const toolCallString = toolCalls.map(tc => 
      `${tc.name}:${JSON.stringify(tc.arguments)}`
    ).join('|');
    
    // Simple hash function
    let hash = 0;
    for (let i = 0; i < toolCallString.length; i++) {
      const char = toolCallString.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return hash.toString();
  }

  /**
   * Generate expected user state description for tool execution
   */
  private getExpectedUserState(toolCall: ToolCall, result: ToolResult): string {
    if (!result.success) {
      return `Browser state unchanged due to error`;
    }

    switch (toolCall.name) {
      case TOOL_NAMES.NAVIGATE:
        const url = toolCall.arguments.url || 'unknown';
        try {
          const domain = new URL(url).hostname;
          return `The user's browser is currently on ${domain}`;
        } catch {
          return `The user's browser is currently on ${url}`;
        }
      
      case TOOL_NAMES.CLICK:
        return `The user has clicked on an element and may be on a new page or section`;
      
      case TOOL_NAMES.TYPE:
        const text = toolCall.arguments.text || toolCall.arguments.inputText || 'text';
        return `The user has entered "${text}" into a form field`;
      
      case TOOL_NAMES.GET_VISIBLE_ELEMENTS:
        return `The user can see all visible elements on the current page`;
      

      
      case TOOL_NAMES.SCROLL:
        return `The user has scrolled the page`;
      
      case TOOL_NAMES.EVALUATE:
        return `The user has executed JavaScript code on the page`;
      
      default:
        return `The user's browser state has been updated by ${toolCall.name}`;
    }
  }

  private buildConversationHistory(context: PromptContext, stepNumber: number): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
    const messages = [...this.conversationHistory];
    
    // Add evidence/tool execution results to the conversation history
    if (this.evidence && this.evidence.tool_log && this.evidence.tool_log.length > 0) {
      // Add a user message with the tool execution results
      const toolResults = this.evidence.tool_log.map(log => {
        const status = log.ok ? '✅ SUCCESS' : '❌ FAILED';
        const args = log.args ? ` with args: ${JSON.stringify(log.args)}` : '';
        const result = log.result_ref ? ` → ${log.result_ref}` : '';
        const error = log.error ? `\n   ERROR: ${log.error}` : '';
        return `${status} ${log.tool}${args}${result}${error}`;
      }).join('\n');
      
      messages.push({
        role: 'user',
        content: `TOOL EXECUTION RESULTS (Step ${stepNumber}):\n${toolResults}`
      });
    }
    
    return messages;
  }



    private getCurrentURL(): string {
    try {
      // Get current URL from browser view service
      const currentTab = this.browserViewService?.getCurrentTab();
      if (currentTab) {
        return currentTab.url || 'none';
      }
      return 'none';
    } catch (error) {
      console.warn('⚠️ Failed to get current URL:', error);
      return 'none';
    }
  }

  private getAvailableToolsPrompt(): string {
    // Use the tool manager's built-in prompt generation
    if (!this.toolManager) {
      console.error('❌ Tool manager not available in getAvailableToolsPrompt');
      return 'No tools available - tool manager not initialized';
    }
    return this.toolManager.getToolPrompt();
  }

  private buildPrompt(context: PromptContext): string {
    // Simplified prompt - just return the user request since system message has all the guidance
    return `User Request: ${context.userRequest || 'No request provided'}`;
  }

  private buildPreviousOutputsJSONPath(previousSteps: Array<{toolCalls: ToolCall[]; toolResults: ToolResult[]}>): string {
    // This is now handled by the evidence system
    return 'Evidence available in context above';
  }

  /**
   * Check if the accumulated content has complete tool calls (all blocks present)
   */
  private hasCompleteToolCalls(content: string): boolean {
    // Check if we have all required blocks for a complete response
    const hasThought = /<THOUGHT>/.test(content);
    const hasToolCalls = /<TOOL_CALLS>.*?<\/TOOL_CALLS>/.test(content);
    const hasStateCheck = /<STATE_CHECK>/.test(content);
    const hasPlan = /<PLAN>/.test(content);
    const hasContinue = /<CONTINUE>/.test(content);
    
    return hasThought && hasToolCalls && hasStateCheck && hasPlan && hasContinue;
  }

  /**
   * Execute tools early while the LLM is still streaming
   */
  private async executeToolsEarly(
    toolCalls: Array<{name: string; arguments: any}>, 
    sender: (data: any) => void, 
    stepNumber: number
  ): Promise<void> {
    try {
      console.log('🚀 [EARLY EXECUTION] Starting early tool execution...');
      
      // Send tool execution update
      const toolDescriptions = toolCalls.map(tc => {
        const toolDef = TOOL_DEFINITIONS[tc.name];
        return toolDef ? toolDef.description : tc.name;
      });
      
      sender({
        type: 'tool',
        content: toolCalls.length === 1 
          ? toolDescriptions[0]
          : `${toolCalls.length} actions: ${toolDescriptions.join(', ')}`,
        stepNumber: stepNumber,
        toolCalls: toolCalls
      });
      
      // Execute tool calls
      const toolResults = await this.executeToolCalls(toolCalls);
      if (toolResults.success && toolResults.results) {
        // Update evidence with early results
        this.updateEvidence(toolCalls, toolResults.results);
        
        // Add tool execution results to conversation history
        for (let i = 0; i < toolCalls.length; i++) {
          const toolCall = toolCalls[i];
          const result = toolResults.results[i];
          
          const toolMessage = `Tool executed: ${toolCall.name}
Arguments: ${JSON.stringify(toolCall.arguments)}
Result: ${result.success ? 'Success' : 'Failed'}
${result.success && result.data ? `Data: ${JSON.stringify(result.data).slice(0, 500)}...` : ''}`;
          
          this.conversationHistory.push({
            role: 'user',
            content: toolMessage
          });
        }
        
        console.log('✅ [EARLY EXECUTION] Tools executed successfully');
      } else {
        console.error('❌ [EARLY EXECUTION] Tool execution failed:', toolResults.error);
      }
    } catch (error) {
      console.error('❌ [EARLY EXECUTION] Error during early execution:', error);
    }
  }
}

