import { CallToolResult } from '@aglit-ai/types';
import { BaseFreeCADTool } from '../base-freecad-tool';

/**
 * Execute arbitrary Python code in FreeCAD's Python environment
 * Provides direct access to FreeCAD's Python API
 */
export class ExecuteFreeCADPythonTool extends BaseFreeCADTool {
  get id(): string {
    return '1p_freecad_execute_python';
  }

  get name(): string {
    return '1p_freecad_execute_python';
  }

  get displayName(): string {
    return 'Execute FreeCAD Python';
  }

  get description(): string {
    return 'Execute Python code in FreeCAD\'s Python environment. Use this to interact with FreeCAD\'s API, manipulate documents, objects, and perform CAD operations programmatically.';
  }

  get categories(): string[] {
    return ['FreeCAD', 'CAD', 'Python'];
  }

  get requiredAppBundleId(): string | undefined {
    // Try to find FreeCAD - may vary based on installation
    return 'org.freecadweb.FreeCAD';
  }

  get desktopAppBundleId(): string | undefined {
    // Enable desktop streaming for visual feedback
    return 'org.freecadweb.FreeCAD';
  }

  get autoExecute(): boolean {
    // Require user approval for Python execution (security)
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        script: {
          type: 'string',
          description: 'Python code to execute in FreeCAD. Has access to FreeCAD, App, Gui, and other FreeCAD modules. Use print() statements to capture output.'
        },
        use_gui: {
          type: 'boolean',
          description: 'Whether to run with FreeCAD GUI visible (default: false for headless execution)',
          default: false
        },
        timeout: {
          type: 'number',
          description: 'Timeout in milliseconds (default: 30000)',
          default: 30000,
          minimum: 1000,
          maximum: 300000
        }
      },
      required: ['script']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();
      this.validateArgs(args);

      const { script, use_gui = false, timeout = 30000 } = args;

      console.log(`🐍 [${this.name}] Executing FreeCAD Python script (GUI: ${use_gui})`);

      // Execute the Python script
      const result = await this.executePythonScript(script, {
        useGUI: use_gui,
        timeout
      });

      if (!result.success) {
        return this.formatErrorResult(
          result.error || 'Failed to execute Python script',
          { script: script.substring(0, 500) }
        );
      }

      // Format success response
      const message = [
        '✅ **FreeCAD Python Script Executed**',
        '',
        result.output ? '**Output:**' : '**Execution completed (no output)**',
        result.output ? '```' : '',
        result.output || '',
        result.output ? '```' : ''
      ].filter(Boolean).join('\n');

      return this.formatSuccessResult(message, {
        output: result.output,
        scriptLength: script.length,
        useGUI: use_gui
      });

    } catch (error: any) {
      console.error(`❌ [${this.name}] Error:`, error);
      return this.formatErrorResult(
        error.message || 'Unknown error executing FreeCAD Python',
        { error: error.toString() }
      );
    }
  }

  validateArgs(args: any): void {
    if (!args.script || typeof args.script !== 'string') {
      throw new Error('script parameter is required and must be a string');
    }

    if (args.script.trim().length === 0) {
      throw new Error('script parameter cannot be empty');
    }

    // Basic security validation
    const dangerousPatterns = [
      /import\s+os\s*;\s*os\.system/i,
      /subprocess\./i,
      /__import__\s*\(\s*['"]os['"]/i,
      /exec\s*\(/i,
      /eval\s*\(/i
    ];

    for (const pattern of dangerousPatterns) {
      if (pattern.test(args.script)) {
        throw new Error('Script contains potentially dangerous operations. Please use FreeCAD API only.');
      }
    }
  }
}
