import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for generating new MCP tools from scripts or web automation workflows
 * Supports JavaScript execution and Web Agent Protocol based browser automation
 * Only run this command after you have tested both either by executing the script
 */
export class CreateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'create_tool';
  }

  get name(): string {
    return 'Create Tool';
  }

  get description(): string {
    return 'Create a new custom tool from JavaScript code or browser automation workflows. Perfect for building DoorDash tools, API integrations, web scraping, or any custom functionality. Supports JavaScript execution in a secure sandbox. For best results, test your code first before creating the tool.';
  }

  get shortDescription(): string {
    return 'Generate new MCP tools from scripts';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'AI Tools'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Name for the new tool'
        },
        description: {
          type: 'string',
          description: 'Description of what the tool does'
        },
        category: {
          type: 'string',
          description: 'Category for the tool (e.g., browser, api, custom, automation)'
        },
        type: {
          type: 'string',
          enum: ['script', 'web_automation'],
          description: 'Type of tool: script (JavaScript execution) or web_automation (WAP-based browser automation)'
        },
        script: {
          type: 'object',
          description: 'Script configuration (provide when type=script)',
          properties: {
            language: {
              type: 'string',
              enum: ['javascript'],
              default: 'javascript',
              description: 'Programming language for the script'
            },
            code: {
              type: 'string',
              description: 'The JavaScript code to execute'
            },
            parameters: {
              type: 'object',
              description: 'Input parameter schema for the script'
            },
            outputs: {
              type: 'object',
              description: 'Output schema for the script'
            },
            maxTimeout: {
              type: 'number',
              description: 'Maximum execution timeout in milliseconds (default: 30000)',
              default: 30000,
              minimum: 1000,
              maximum: 300000
            }
          },
          required: ['code']
        },
        webAutomation: {
          type: 'object',
          description: 'Web automation configuration (provide when type=web_automation)',
          properties: {
            wapActions: {
              type: 'array',
              description: 'Web Agent Protocol action sequence from recorded interactions',
              items: {
                type: 'object',
                description: 'Individual WAP action'
              }
            },
            replayMode: {
              type: 'string',
              enum: ['exact', 'smart'],
              default: 'smart',
              description: 'Replay mode: exact (reproduce every action) or smart (goal-oriented condensed replay)'
            },
            parameters: {
              type: 'object',
              description: 'Dynamic input parameters for the automation'
            },
            selectors: {
              type: 'object',
              description: 'Element selector mappings for dynamic targeting'
            },
            baseUrl: {
              type: 'string',
              description: 'Base URL for the web automation (optional)'
            },
            maxTimeout: {
              type: 'number',
              description: 'Maximum execution timeout in milliseconds for the entire automation sequence (default: 60000)',
              default: 60000,
              minimum: 1000,
              maximum: 300000
            }
          },
          required: ['wapActions']
        }
      },
      required: ['name', 'description', 'category', 'type']
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        toolCode: { type: 'string', description: 'Generated TypeScript code for the MCP tool' },
        integrationInstructions: { type: 'string', description: 'Instructions for integrating the tool' },
        testCases: { type: 'array', description: 'Generated test cases for the tool' }
      },
      required: ['toolCode', 'integrationInstructions', 'testCases'] as string[]
    };
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { name, description, category, type, script, webAutomation } = args;

      if (!name || !description || !category || !type) {
        return this.createErrorResult('name, description, category, and type are required');
      }

      // Validate type-specific requirements
      if (type === 'script' && !script?.code) {
        return this.createErrorResult('script.code is required when type=script');
      }

      if (type === 'web_automation' && !webAutomation?.wapActions) {
        return this.createErrorResult('webAutomation.wapActions is required when type=web_automation');
      }

      this.logExecution('Generating MCP tool', {
        name,
        category,
        type,
        hasScript: !!script,
        hasWebAutomation: !!webAutomation,
        wapActionCount: webAutomation?.wapActions?.length || 0
      });

      // Generate TypeScript code for MCP tool based on type
      let toolCode = '';
      let integrationInstructions = '';
      let testCases: any[] = [];

      switch (type) {
        case 'script':
          toolCode = this.generateScriptTool(name, description, category, script);
          integrationInstructions = this.generateScriptIntegration(name, category);
          testCases = this.generateScriptTestCases(name, script);
          break;

        case 'web_automation':
          toolCode = this.generateWebAutomationTool(name, description, category, webAutomation);
          integrationInstructions = this.generateWebAutomationIntegration(name, category);
          testCases = this.generateWebAutomationTestCases(name, webAutomation);
          break;

        default:
          return this.createErrorResult(`Unsupported tool type: ${type}. Supported types: script, web_automation`);
      }

      const normalizedType = type === 'web_automation' ? 'browser' : 'code';

      const sanitizedScriptParameters = sanitizeSchema(script?.parameters);
      const sanitizedScriptOutputs = sanitizeSchema(script?.outputs);
      const sanitizedWebAutomationParameters = sanitizeSchema(webAutomation?.parameters);

      const result = {
        toolCode,
        integrationInstructions,
        testCases,
        metadata: {
          name,
          description,
          category,
          type: normalizedType,
          generatedAt: new Date().toISOString(),
          codeLength: toolCode.length,
          ...(type === 'script' && {
            language: script.language || 'javascript',
            hasParameters: !!sanitizedScriptParameters,
            hasOutputs: !!sanitizedScriptOutputs
          }),
          ...(type === 'web_automation' && {
            wapActionCount: webAutomation.wapActions?.length || 0,
            replayMode: webAutomation.replayMode || 'smart',
            hasParameters: !!sanitizedWebAutomationParameters,
            hasSelectors: !!webAutomation.selectors,
            baseUrl: webAutomation.baseUrl
          })
        }
      };

      this.logExecution('MCP tool generated successfully', {
        name,
        type,
        codeSize: toolCode.length,
        testCaseCount: testCases.length
      });

      // Save the custom tool to UserToolsService for the Tools page
      let customTool: any = null;
      if (this.userToolsService) {
        try {
      const persistencePayload = this.buildPersistencePayload({
        name,
        description,
        category,
        type,
        normalizedType,
        script: {
          ...script,
          parameters: sanitizedScriptParameters,
          outputs: sanitizedScriptOutputs
        },
        webAutomation: webAutomation ? {
          ...webAutomation,
          parameters: sanitizedWebAutomationParameters
        } : webAutomation,
        integrationInstructions,
        testCases
      });

          if (persistencePayload) {
            customTool = await this.userToolsService.saveCustomTool('system', persistencePayload);
            this.logExecution(
              `Custom tool saved to Tools page: ${customTool.tool.name} (${customTool.id})`,
            );
          } else {
            this.logExecution('Skipping user tool persistence - missing definition for generated tool');
          }
        } catch (error) {
          console.warn('⚠️ [AGENT-BUILDER] Failed to save custom tool to UserToolsService:', error);
        }
      }

      return this.createSuccessResult(
        result,
        `MCP tool generated successfully:\n\n${JSON.stringify(result, null, 2)}${customTool ? `\n\n✅ Tool saved to Tools page with ID: ${customTool.id}` : ''}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to create tool: ${error}`);
    }
  }

  // Helper methods for script and web automation tool generation

  private buildPersistencePayload(params: {
    name: string;
    description: string;
    category: string;
    type: string;
    normalizedType: string;
    script: any;
    webAutomation: any;
    integrationInstructions: string;
    testCases: any[];
  }): any | null {
    const {
      name,
      description,
      category,
      normalizedType,
      script,
      webAutomation,
      integrationInstructions,
      testCases
    } = params;

    if (normalizedType !== 'browser') {
      // Script-based tools require manual implementation files; skip persistence for now.
      return null;
    }

    if (!webAutomation?.wapActions || !Array.isArray(webAutomation.wapActions) || webAutomation.wapActions.length === 0) {
      return null;
    }

    const workflow = {
      actions: webAutomation.wapActions,
      replayMode: webAutomation.replayMode || 'smart',
      startUrl: webAutomation.baseUrl || undefined
    };

    return {
      tool: {
        name,
        description,
        category,
        type: 'browser',
        inputSchema: sanitizeSchema(webAutomation.parameters) || { type: 'object', properties: {} },
        outputSchema: sanitizeSchema(
          script?.outputs || { type: 'object', properties: { success: { type: 'boolean' }, result: { type: 'string' } } }
        ),
        body: {
          workflow,
          documentation: integrationInstructions,
          replayMode: workflow.replayMode,
          startUrl: workflow.startUrl
        }
      },
      testCases: Array.isArray(testCases) ? testCases : []
    };
  }

  // Script Tool Generator
  private generateScriptTool(name: string, description: string, category: string, script: any): string {
    const inputSchema = script.parameters || { type: 'object', properties: {} };
    const outputSchema = script.outputs || { type: 'object', properties: { result: { type: 'string' } } };
    const maxTimeout = script.maxTimeout || 30000; // Default to 30 seconds if not specified

    return `// Generated MCP Script Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../../tool-registry';
import { CallToolResult } from '@aglit-ai/types';
import { VM } from 'vm2';
import * as path from 'path';

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = false;

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description}',
      category: '${category}',
      inputSchema: ${JSON.stringify(inputSchema, null, 6)},
      outputSchema: ${JSON.stringify(outputSchema, null, 6)},
      maxTimeout: ${maxTimeout},
      defaultTimeout: ${maxTimeout}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log('🔧 [${name.toUpperCase()}] Executing JavaScript code');

      // Create secure VM sandbox
      const vm = new VM({
        timeout: ${maxTimeout}, // Configurable timeout
        sandbox: {
          // Provide safe globals and utilities
          console: {
            log: (...args: any[]) => console.log('[SCRIPT]', ...args),
            error: (...args: any[]) => console.error('[SCRIPT]', ...args),
            warn: (...args: any[]) => console.warn('[SCRIPT]', ...args)
          },
          // Make input parameters available to script
          params: args,
          // Utility functions
          JSON,
          Math,
          Date,
          String,
          Number,
          Array,
          Object
        }
      });

      // Execute the user script
      const userCode = \`
${script.code.split('\n').map((line: string) => `        ${line}`).join('\n')}
      \`;

      const result = vm.run(userCode);

      return {
        content: [{
          type: 'text',
          text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
        }],
        isError: false,
        _meta: {
          toolName: '${name}',
          executionTime: Date.now(),
          resultType: typeof result
        }
      };

    } catch (error) {
      console.error('🔧 [${name.toUpperCase()}] Script execution failed:', error);

      return {
        content: [{
          type: 'text',
          text: \`Script execution failed: \${error instanceof Error ? error.message : error}\`
        }],
        isError: true,
        _meta: {
          toolName: '${name}',
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }
}`;
  }

  // Web Automation Tool Generator
  private generateWebAutomationTool(name: string, description: string, category: string, webAutomation: any): string {
    const inputSchema = webAutomation.parameters || { type: 'object', properties: {} };
    const outputSchema = {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        result: { type: 'string' },
        screenshots: { type: 'array', items: { type: 'string' } }
      }
    };
    const maxTimeout = webAutomation.maxTimeout || 60000; // Default to 60 seconds if not specified

    return `// Generated MCP Web Automation Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../../tool-registry';
import { CallToolResult } from '@aglit-ai/types';
import { chromium, Browser, BrowserContext, Page } from 'playwright';

interface WAPAction {
  type: string;
  selector?: string;
  value?: string;
  url?: string;
  wait?: number;
  [key: string]: any;
}

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = false;
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description} (Web Agent Protocol based automation)',
      category: '${category}',
      inputSchema: ${JSON.stringify(inputSchema, null, 6)},
      outputSchema: ${JSON.stringify(outputSchema, null, 6)},
      maxTimeout: ${maxTimeout},
      defaultTimeout: ${maxTimeout}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log('🔧 [${name.toUpperCase()}] Starting web automation (${webAutomation.replayMode || 'smart'} mode)');

      // Initialize browser
      await this.initBrowser();

      // WAP Actions to replay
      const wapActions: WAPAction[] = ${JSON.stringify(webAutomation.wapActions, null, 6)};

      // Dynamic parameter substitution
      const processedActions = this.substituteParameters(wapActions, args);

      // Execute actions based on replay mode with timeout
      const result = await Promise.race([
        this.${webAutomation.replayMode === 'exact' ? 'executeExactReplay' : 'executeSmartReplay'}(processedActions, args),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(\`Web automation timeout after \${${maxTimeout}}ms\`)), ${maxTimeout})
        )
      ]);

      await this.cleanup();

      return {
        content: [{
          type: 'text',
          text: \`Web automation completed successfully: \${result.message}\`
        }],
        isError: false,
        _meta: {
          toolName: '${name}',
          actionsExecuted: processedActions.length,
          replayMode: '${webAutomation.replayMode || 'smart'}',
          result
        }
      };

    } catch (error) {
      console.error('🔧 [${name.toUpperCase()}] Web automation failed:', error);
      await this.cleanup();

      return {
        content: [{
          type: 'text',
          text: \`Web automation failed: \${error instanceof Error ? error.message : error}\`
        }],
        isError: true,
        _meta: {
          toolName: '${name}',
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  private async initBrowser(): Promise<void> {
    this.browser = await chromium.launch({
      headless: false
    });
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();
  }

  private substituteParameters(actions: WAPAction[], params: Record<string, any>): WAPAction[] {
    return actions.map(action => {
      const processedAction = { ...action };

      // Substitute parameter placeholders in action values
      if (processedAction.value) {
        processedAction.value = this.replacePlaceholders(processedAction.value, params);
      }
      if (processedAction.url) {
        processedAction.url = this.replacePlaceholders(processedAction.url, params);
      }

      return processedAction;
    });
  }

  private replacePlaceholders(text: string, params: Record<string, any>): string {
    return text.replace(/\\{\\{(\\w+)\\}\\}/g, (match, key) => {
      return params[key] !== undefined ? String(params[key]) : match;
    });
  }

  private async executeExactReplay(actions: WAPAction[], params: Record<string, any>): Promise<any> {
    console.log('🎯 Executing exact replay of', actions.length, 'actions');

    for (const [index, action] of actions.entries()) {
      console.log(\`Action \${index + 1}/\${actions.length}: \${action.type}\`);
      await this.executeWAPAction(action);
    }

    return { message: \`Executed \${actions.length} actions exactly\` };
  }

  private async executeSmartReplay(actions: WAPAction[], params: Record<string, any>): Promise<any> {
    console.log('🧠 Executing smart replay with goal-oriented optimization');

    // Group actions by intent and optimize
    const optimizedActions = this.optimizeActionSequence(actions);

    for (const [index, action] of optimizedActions.entries()) {
      console.log(\`Optimized action \${index + 1}/\${optimizedActions.length}: \${action.type}\`);
      await this.executeWAPAction(action);
    }

    return {
      message: \`Smart replay completed: \${actions.length} original actions optimized to \${optimizedActions.length}\`
    };
  }

  private optimizeActionSequence(actions: WAPAction[]): WAPAction[] {
    // Basic optimization: remove redundant actions, combine similar actions
    const optimized: WAPAction[] = [];
    let i = 0;

    while (i < actions.length) {
      const action = actions[i];

      // Skip redundant mouse movements and minor scrolls
      if (action.type === 'mousemove' || (action.type === 'scroll' && Math.abs(action.value || 0) < 100)) {
        i++;
        continue;
      }

      optimized.push(action);
      i++;
    }

    return optimized;
  }

  private async executeWAPAction(action: WAPAction): Promise<void> {
    if (!this.page) throw new Error('Browser page not initialized');

    switch (action.type) {
      case 'navigate':
        await this.page.goto(action.url || '${webAutomation.baseUrl || 'about:blank'}');
        break;

      case 'click':
        if (action.selector) {
          await this.page.click(action.selector);
        }
        break;

      case 'type':
        if (action.selector && action.value) {
          await this.page.fill(action.selector, action.value);
        }
        break;

      case 'scroll':
        await this.page.evaluate((value) => {
          window.scrollBy(0, value || 100);
        }, action.value);
        break;

      case 'wait':
        await this.page.waitForTimeout(action.wait || 1000);
        break;

      default:
        console.warn(\`Unknown WAP action type: \${action.type}\`);
    }

    // Small delay between actions for stability
    await this.page.waitForTimeout(100);
  }

  private async cleanup(): Promise<void> {
    try {
      if (this.context) await this.context.close();
      if (this.browser) await this.browser.close();
    } catch (error) {
      console.warn('Cleanup error:', error);
    }
  }
}`;
  }

  // Integration instructions generators
  private generateScriptIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name} (Script Tool):

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Install vm2 dependency: npm install vm2 @types/vm2
3. Register the provider in tool registry
4. Test with execute_tool meta functionality
5. Security: The script runs in a sandboxed VM with limited access

Usage:
- Pass parameters to your script via the 'params' object
- Return results directly from your JavaScript code
- Use console.log() for debugging output`;
  }

  private generateWebAutomationIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name} (Web Automation Tool):

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Ensure Playwright is installed: npm install playwright
3. Register the provider in tool registry
4. Test with execute_tool meta functionality

WAP Action Format:
- Record actions using Web Agent Protocol Chrome extension
- Export as JSON and paste into wapActions array
- Use {{paramName}} placeholders for dynamic values
- Supports: navigate, click, type, scroll, wait actions

Replay Modes:
- exact: Reproduces every recorded action precisely
- smart: Optimizes actions for goal-oriented execution`;
  }

  // Test case generators
  private generateScriptTestCases(name: string, script: any): any[] {
    return [
      {
        description: `Test ${name} with valid parameters`,
        parameters: script.parameters?.properties ?
          Object.keys(script.parameters.properties).reduce((acc: any, key) => {
            acc[key] = 'test_value';
            return acc;
          }, {}) : {},
        expectedOutcome: 'JavaScript code executes successfully'
      },
      {
        description: `Test ${name} error handling`,
        parameters: { invalid: 'data' },
        expectedOutcome: 'Graceful error handling with timeout protection'
      }
    ];
  }

  private generateWebAutomationTestCases(name: string, webAutomation: any): any[] {
    return [
      {
        description: `Test ${name} web automation replay`,
        parameters: webAutomation.parameters?.properties ?
          Object.keys(webAutomation.parameters.properties).reduce((acc: any, key) => {
            acc[key] = 'test_value';
            return acc;
          }, {}) : {},
        expectedOutcome: `${webAutomation.replayMode || 'smart'} replay completes successfully`
      },
      {
        description: `Test ${name} with browser automation`,
        parameters: {},
        expectedOutcome: 'WAP actions execute in browser context'
      }
    ];
  }
}
function sanitizeSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  if (Array.isArray(schema)) {
    return schema.map(sanitizeSchema);
  }

  const {
    anyOf,
    allOf,
    oneOf,
    properties,
    items,
    additionalProperties,
    ...rest
  } = schema;

  const result: any = { ...rest };

  if (properties && typeof properties === 'object') {
    result.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [key, sanitizeSchema(value)])
    );
  }

  if (typeof items !== 'undefined') {
    result.items = sanitizeSchema(items);
  }

  if (typeof additionalProperties === 'object') {
    result.additionalProperties = sanitizeSchema(additionalProperties);
  }

  return result;
}
