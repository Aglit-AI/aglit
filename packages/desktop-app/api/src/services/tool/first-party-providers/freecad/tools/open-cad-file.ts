import { CallToolResult } from '@aglit-ai/types';
import { BaseFreeCADTool } from '../base-freecad-tool';

/**
 * Open a CAD file in FreeCAD
 * Supports .FCStd (FreeCAD native), STEP, IGES, STL, and other formats
 */
export class OpenCADFileTool extends BaseFreeCADTool {
  get id(): string {
    return '1p_freecad_open_file';
  }

  get name(): string {
    return '1p_freecad_open_file';
  }

  get displayName(): string {
    return 'Open CAD File';
  }

  get description(): string {
    return 'Open a CAD file in FreeCAD. Supports FreeCAD native files (.FCStd), STEP (.step, .stp), IGES (.iges, .igs), STL (.stl), and other CAD formats. Opens the file and displays it in FreeCAD with desktop streaming enabled.';
  }

  get categories(): string[] {
    return ['FreeCAD', 'CAD', 'Files'];
  }

  get requiredAppBundleId(): string | undefined {
    return 'org.freecadweb.FreeCAD';
  }

  get desktopAppBundleId(): string | undefined {
    // Always stream the FreeCAD window when opening files
    return 'org.freecadweb.FreeCAD';
  }

  get autoExecute(): boolean {
    // Auto-execute for opening files (read operation)
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description: 'Absolute path to the CAD file to open. Supports .FCStd, .step, .stp, .iges, .igs, .stl, and other CAD formats.'
        },
        list_objects: {
          type: 'boolean',
          description: 'Whether to list all objects in the document after opening (default: true)',
          default: true
        }
      },
      required: ['file_path']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();
      this.validateArgs(args);

      const { file_path, list_objects = true } = args;

      // Validate file exists
      await this.validateFilePath(file_path);

      console.log(`📂 [${this.name}] Opening CAD file: ${file_path}`);

      // Ensure FreeCAD is running (enables desktop streaming)
      if (this.requiredAppBundleId) {
        await this.ensureAppIsRunning(this.requiredAppBundleId);
      }

      // Build Python script to open the file and optionally list objects
      const script = `
import FreeCAD
import os

file_path = "${file_path.replace(/"/g, '\\"')}"

# Open the document
try:
    doc = FreeCAD.openDocument(file_path)
    print(f"Opened document: {doc.Name}")
    print(f"File path: {file_path}")
    print(f"Number of objects: {len(doc.Objects)}")

    ${list_objects ? `
    # List all objects
    if len(doc.Objects) > 0:
        print("\\nObjects in document:")
        for obj in doc.Objects:
            obj_type = obj.TypeId
            obj_label = obj.Label if hasattr(obj, 'Label') else obj.Name
            print(f"  - {obj.Name} ({obj_label}): {obj_type}")

            # Special handling for text objects
            if hasattr(obj, 'Text'):
                print(f"    Text content: {obj.Text}")
            elif hasattr(obj, 'String'):
                print(f"    String content: {obj.String}")
    ` : ''}

    # Set as active document
    FreeCAD.setActiveDocument(doc.Name)

    # Refresh GUI if available
    try:
        import FreeCADGui
        FreeCADGui.ActiveDocument.activeView().viewAxonometric()
        FreeCADGui.SendMsgToActiveView("ViewFit")
    except:
        pass

except Exception as e:
    print(f"Error opening document: {str(e)}")
    raise
`.trim();

      // Execute the script
      const result = await this.executePythonScript(script, {
        useGUI: true,
        timeout: 30000
      });

      if (!result.success) {
        return this.formatErrorResult(
          result.error || 'Failed to open CAD file',
          { file_path }
        );
      }

      // Format success response
      const message = [
        '✅ **CAD File Opened Successfully**',
        '',
        `**File:** \`${file_path}\``,
        '',
        result.output ? '**Document Information:**' : '',
        result.output ? '```' : '',
        result.output || '',
        result.output ? '```' : '',
        '',
        '🖥️ **Desktop streaming enabled** - You can see the FreeCAD window'
      ].filter(Boolean).join('\n');

      return this.formatSuccessResult(message, {
        file_path,
        output: result.output
      });

    } catch (error: any) {
      console.error(`❌ [${this.name}] Error:`, error);
      return this.formatErrorResult(
        error.message || 'Unknown error opening CAD file',
        { file_path: args.file_path }
      );
    }
  }

  validateArgs(args: any): void {
    if (!args.file_path || typeof args.file_path !== 'string') {
      throw new Error('file_path parameter is required and must be a string');
    }

    if (args.file_path.trim().length === 0) {
      throw new Error('file_path parameter cannot be empty');
    }

    // Validate file extension
    const supportedExtensions = ['.fcstd', '.step', '.stp', '.iges', '.igs', '.stl', '.obj', '.dae', '.svg'];
    const extension = args.file_path.toLowerCase().split('.').pop();

    if (!supportedExtensions.some(ext => ext === `.${extension}`)) {
      console.warn(`⚠️ [${this.name}] Potentially unsupported file extension: .${extension}`);
    }
  }
}
