import {
  CallToolResult,
  ManualSetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
} from '@aglit-ai/types';
import { injectable } from 'tsyringe';
import { ProviderTool, ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { FreeCADTool } from './types';
import * as logger from '../../../../utils/mcp-logger';

// Import FreeCAD tools
import {
  ExecuteFreeCADPythonTool,
  OpenCADFileTool,
  ModifyTextTool,
  ExportCADFileTool,
} from './tools';

@injectable()
export class FreeCADProvider {
  name = 'freecad';
  requiresAuth = false;
  private tools: Map<string, FreeCADTool> = new Map();

  constructor() {
    // Register all FreeCAD tools dynamically
    this.registerTools([
      ExecuteFreeCADPythonTool,
      OpenCADFileTool,
      ModifyTextTool,
      ExportCADFileTool,
    ]);

    logger.log(`🔧 [FreeCADProvider] Initialized with ${this.tools.size} FreeCAD tools`);
  }

  /**
   * Register FreeCAD tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        logger.log(
          `🔧 [FreeCADProvider] Attempting to register tool class:`,
          ToolClass?.name || 'undefined'
        );
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }
        const tool = new ToolClass();

        // Validate that tool implements the FreeCADTool interface properly
        if (
          !tool.id ||
          !tool.name ||
          !tool.description ||
          !tool.inputSchema ||
          typeof tool.execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement FreeCADTool interface properly. Missing: ${[
              !tool.id && 'id',
              !tool.name && 'name',
              !tool.description && 'description',
              !tool.inputSchema && 'inputSchema',
              typeof tool.execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        this.tools.set(tool.id, tool);
        logger.log(`✅ [FreeCADProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(`❌ [FreeCADProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Check macOS compatibility at the provider level
      if (process.platform !== 'darwin') {
        return {
          content: [
            {
              type: 'text',
              text: '❌ **Error**: FreeCAD tools are currently optimized for macOS systems. For other platforms, please use terminal tools directly with FreeCAD commands.',
            },
          ],
          isError: true,
        };
      }

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown FreeCAD tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(args);

      logger.log(`🔧 [FreeCADProvider] Executing tool: ${tool.name}`);

      // Automatically ensure required app is running before executing tool
      if (tool.requiredAppBundleId && tool.ensureAppIsRunning) {
        await tool.ensureAppIsRunning(tool.requiredAppBundleId);
      }

      // Execute the tool
      const result = await tool.execute(args);

      // Add desktopAppBundleId to result metadata if the tool defines it
      if (tool.desktopAppBundleId) {
        return {
          ...result,
          _meta: {
            ...result._meta,
            desktopAppleBundleId: tool.desktopAppBundleId,
          },
        };
      }

      return result;
    } catch (error) {
      console.error(`❌ [FreeCADProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `❌ **Error executing ${toolName}**: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    // FreeCAD tools are currently optimized for macOS
    // They can work on other platforms but with limited desktop streaming support
    // For now, only show on macOS to match the callTool behavior
    if (process.platform !== 'darwin') {
      logger.log(
        `ℹ️  [FreeCADProvider] FreeCAD tools optimized for macOS, hidden on platform: ${process.platform}`
      );
      return [];
    }

    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const providerId = `${providerType}_${providerName}`;

      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          tool.description.length > 100
            ? `${tool.description.substring(0, 97)}...`
            : tool.description,
        categories: tool.categories || ['FreeCAD'],
        providerId,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: tool.inputSchema as any,
        desktopAppleBundleId: tool.desktopAppBundleId,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  // Setup system implementation
  getSetupConfig(): ManualSetupConfig {
    return {
      type: 'manual',
      name: 'FreeCAD Integration',
      description: 'FreeCAD tools for CAD design, 3D modeling, and parametric design',
      guide: `FreeCAD integration provides powerful CAD and 3D modeling capabilities with Python API access!

**What's included:**
- **Execute Python Scripts**: Run Python code in FreeCAD's environment with full API access
- **Open CAD Files**: Open FreeCAD native files (.FCStd) and import STEP, IGES, STL, and other formats
- **Modify Text**: Find and update text in CAD documents (stamps, labels, annotations)
- **Export Models**: Export to STL (3D printing), STEP, IGES, OBJ, and other formats
- **Desktop Streaming**: See FreeCAD operations in real-time with visual feedback

**FreeCAD Features:**
- Parametric 3D modeling
- Architecture and BIM tools
- Mechanical engineering design
- CAD file format support (STEP, IGES, STL, DXF, SVG, etc.)
- Python API for automation
- Mesh design and 3D printing support

**Installation:**
1. Download FreeCAD from https://www.freecad.org/downloads.php
2. Install FreeCAD on macOS
3. Verify installation by running FreeCAD manually

**Integration Features:**
- Python script execution via FreeCAD's embedded interpreter
- Desktop window streaming for visual feedback
- Support for both GUI and headless operations
- Automatic application lifecycle management

**Security:**
- Script validation prevents dangerous operations
- User approval required for write operations
- Input sanitization for all parameters
- Execution timeouts and error handling

**Compatibility:**
- macOS (primary support with desktop streaming)
- FreeCAD 0.20 or later recommended
- Python 3.x (bundled with FreeCAD)`,
      steps: [
        {
          title: 'Install FreeCAD',
          description: 'Download and install FreeCAD from https://www.freecad.org/downloads.php',
          optional: false,
        },
        {
          title: 'Verify Installation',
          description: 'Open FreeCAD manually to ensure it launches correctly',
          optional: false,
        },
        {
          title: 'Check Python API',
          description: "Test that FreeCAD's Python console works (optional but recommended)",
          optional: true,
        },
        {
          title: 'Grant macOS Permissions',
          description: 'Allow automation permissions if prompted by macOS',
          optional: false,
        },
      ],
      verificationSteps: [
        'Verify FreeCAD is installed at /Applications/FreeCAD.app',
        'Test FreeCAD can be launched programmatically',
        'Check Python API is accessible',
        'Validate desktop streaming capability',
      ],
      troubleshootingSteps: [
        'Check if FreeCAD is installed in /Applications',
        'Verify FreeCAD version is 0.20 or later',
        'Try running FreeCAD manually first',
        'Check macOS automation permissions in System Settings',
        'For command-line issues, verify freecadcmd is in PATH',
        'Check Console app for FreeCAD errors',
      ],
    };
  }

  async checkSetupStatus(context?: SetupContext): Promise<SetupStatus> {
    try {
      // Check if running on macOS
      const isMacOS = process.platform === 'darwin';
      if (!isMacOS) {
        return {
          isConfigured: false,
          isAuthenticated: false,
          lastChecked: new Date(),
          errors: [
            'FreeCAD tools are optimized for macOS. Use terminal tools for other platforms.',
          ],
        };
      }

      // Try to detect FreeCAD installation
      const { exec } = require('child_process');
      const { promisify } = require('util');
      const execAsync = promisify(exec);

      let freecadInstalled = false;
      try {
        await execAsync('test -d /Applications/FreeCAD.app');
        freecadInstalled = true;
      } catch {
        try {
          await execAsync('command -v freecadcmd');
          freecadInstalled = true;
        } catch {
          freecadInstalled = false;
        }
      }

      const capabilities = [
        'Python Script Execution',
        'CAD File Opening (FCStd, STEP, IGES, STL)',
        'Text Modification in CAD Documents',
        'CAD Export (STL, STEP, IGES, OBJ)',
        'Desktop Window Streaming',
        'FreeCAD Python API Access',
      ];

      return {
        isConfigured: freecadInstalled,
        isAuthenticated: true, // No external authentication required
        lastChecked: new Date(),
        capabilities: freecadInstalled ? capabilities : [],
        connectionInfo: {
          platform: process.platform,
          freecadInstalled,
          availableTools: this.tools.size,
          desktopStreaming: true,
        },
        errors: freecadInstalled
          ? []
          : ['FreeCAD is not installed. Please install from https://www.freecad.org/downloads.php'],
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown FreeCAD setup error'],
      };
    }
  }

  async initiateSetup(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message:
            'FreeCAD is not installed. Please install from https://www.freecad.org/downloads.php',
          errors: status.errors,
          status,
        };
      }

      return {
        success: true,
        message: 'FreeCAD is installed and ready to use!',
        nextSteps: [
          'Try opening a CAD file with the open_cad_file tool',
          'Execute Python scripts with the execute_freecad_python tool',
          'Modify text in CAD documents with the modify_text tool',
          'Export models with the export_cad_file tool',
        ],
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to verify FreeCAD setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async completeSetup(params: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    const status = await this.checkSetupStatus(context);

    if (status.isConfigured) {
      return {
        success: true,
        message: 'FreeCAD integration is ready to use!',
        status,
      };
    } else {
      return {
        success: false,
        message: 'FreeCAD is not installed. Please install it first.',
        errors: status.errors,
        status,
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'FreeCAD tools have been reset. All tools are ready for use.',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset FreeCAD setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }
}
