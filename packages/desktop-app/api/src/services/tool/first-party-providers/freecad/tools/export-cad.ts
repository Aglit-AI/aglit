import { CallToolResult } from '@aglit-ai/types';
import { BaseFreeCADTool } from '../base-freecad-tool';

/**
 * Export FreeCAD document to various CAD formats
 * Supports STL, STEP, IGES, OBJ, and more
 */
export class ExportCADFileTool extends BaseFreeCADTool {
  get id(): string {
    return '1p_freecad_export_file';
  }

  get name(): string {
    return '1p_freecad_export_file';
  }

  get displayName(): string {
    return 'Export CAD File';
  }

  get description(): string {
    return 'Export the active FreeCAD document or specific objects to various CAD formats. Supports STL (for 3D printing), STEP, IGES, OBJ, SVG, and more.';
  }

  get categories(): string[] {
    return ['FreeCAD', 'CAD', 'Export'];
  }

  get requiredAppBundleId(): string | undefined {
    return 'org.freecadweb.FreeCAD';
  }

  get desktopAppBundleId(): string | undefined {
    return 'org.freecadweb.FreeCAD';
  }

  get autoExecute(): boolean {
    // Require approval for export operations
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        output_path: {
          type: 'string',
          description: 'Path where the exported file should be saved. File extension determines format (.stl, .step, .iges, .obj, .svg, etc.)'
        },
        source_file: {
          type: 'string',
          description: 'Path to the source FreeCAD document to export. If not provided, exports the currently active document.'
        },
        object_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional array of object names to export. If not provided, exports all objects in the document.'
        },
        format_options: {
          type: 'object',
          description: 'Format-specific export options',
          properties: {
            mesh_deviation: {
              type: 'number',
              description: 'For STL/mesh export: maximum deviation (default: 0.1)',
              default: 0.1
            },
            linear_deflection: {
              type: 'number',
              description: 'For STEP export: linear deflection (default: 0.1)',
              default: 0.1
            },
            angular_deflection: {
              type: 'number',
              description: 'For STEP export: angular deflection in degrees (default: 28.5)',
              default: 28.5
            }
          }
        }
      },
      required: ['output_path']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();
      this.validateArgs(args);

      const {
        output_path,
        source_file,
        object_names,
        format_options = {}
      } = args;

      // Validate source file if provided
      if (source_file) {
        await this.validateFilePath(source_file);
      }

      console.log(`📤 [${this.name}] Exporting CAD document to: ${output_path}`);

      // Determine export format from file extension
      const extension = output_path.toLowerCase().split('.').pop();
      const supportedFormats = ['stl', 'step', 'stp', 'iges', 'igs', 'obj', 'svg', 'dae', 'dxf'];

      if (!supportedFormats.includes(extension || '')) {
        throw new Error(`Unsupported export format: .${extension}. Supported formats: ${supportedFormats.join(', ')}`);
      }

      // Ensure FreeCAD is running
      if (this.requiredAppBundleId) {
        await this.ensureAppIsRunning(this.requiredAppBundleId);
      }

      // Build Python script for export
      const script = `
import FreeCAD
import Mesh
import Import
import importSTEP
import importIGES
import os

# Open or get active document
${source_file ? `
source_file = "${source_file.replace(/"/g, '\\"')}"
doc = FreeCAD.openDocument(source_file)
FreeCAD.setActiveDocument(doc.Name)
` : `
doc = FreeCAD.ActiveDocument
if not doc:
    print("Error: No active document")
    raise Exception("No active document. Please open a document first or provide source_file.")
`}

output_path = "${output_path.replace(/"/g, '\\"')}"
export_format = "${extension}"

print(f"Document: {doc.Name}")
print(f"Export format: {export_format}")
print(f"Output path: {output_path}")

# Get objects to export
${object_names ? `
object_names = ${JSON.stringify(object_names)}
objects_to_export = []
for name in object_names:
    obj = doc.getObject(name)
    if obj:
        objects_to_export.append(obj)
        print(f"Will export object: {name}")
    else:
        print(f"Warning: Object '{name}' not found")

if len(objects_to_export) == 0:
    print("Error: No valid objects found to export")
    raise Exception("No valid objects found to export")
` : `
objects_to_export = doc.Objects
print(f"Exporting all objects ({len(objects_to_export)} total)")
`}

# Ensure output directory exists
output_dir = os.path.dirname(output_path)
if output_dir and not os.path.exists(output_dir):
    os.makedirs(output_dir)
    print(f"Created output directory: {output_dir}")

# Export based on format
try:
    if export_format in ['stl']:
        # Export as STL (for 3D printing)
        mesh_deviation = ${format_options.mesh_deviation || 0.1}

        # Create mesh from objects
        meshes = []
        for obj in objects_to_export:
            if hasattr(obj, 'Shape'):
                mesh = Mesh.Mesh()
                mesh.addFacets(obj.Shape.tessellate(mesh_deviation)[0])
                meshes.append(mesh)

        # Combine meshes
        if len(meshes) > 0:
            combined_mesh = meshes[0]
            for mesh in meshes[1:]:
                combined_mesh.addMesh(mesh)

            combined_mesh.write(output_path)
            print(f"Exported {len(meshes)} object(s) as STL")
        else:
            print("Error: No objects with Shape found for STL export")
            raise Exception("No valid shapes for STL export")

    elif export_format in ['step', 'stp']:
        # Export as STEP
        Import.export(objects_to_export, output_path)
        print(f"Exported {len(objects_to_export)} object(s) as STEP")

    elif export_format in ['iges', 'igs']:
        # Export as IGES
        Import.export(objects_to_export, output_path)
        print(f"Exported {len(objects_to_export)} object(s) as IGES")

    elif export_format in ['obj']:
        # Export as Wavefront OBJ
        Import.export(objects_to_export, output_path)
        print(f"Exported {len(objects_to_export)} object(s) as OBJ")

    elif export_format in ['svg']:
        # Export as SVG
        Import.export(objects_to_export, output_path)
        print(f"Exported {len(objects_to_export)} object(s) as SVG")

    elif export_format in ['dae']:
        # Export as COLLADA
        Import.export(objects_to_export, output_path)
        print(f"Exported {len(objects_to_export)} object(s) as COLLADA")

    elif export_format in ['dxf']:
        # Export as DXF
        Import.export(objects_to_export, output_path)
        print(f"Exported {len(objects_to_export)} object(s) as DXF")

    else:
        print(f"Error: Unsupported format '{export_format}'")
        raise Exception(f"Unsupported export format: {export_format}")

    # Verify file was created
    if os.path.exists(output_path):
        file_size = os.path.getsize(output_path)
        print(f"\\nExport successful!")
        print(f"File created: {output_path}")
        print(f"File size: {file_size / 1024:.2f} KB")
    else:
        print("Error: Export completed but file was not created")
        raise Exception("Export failed - output file not created")

except Exception as e:
    print(f"Export error: {str(e)}")
    raise

`.trim();

      // Execute the script
      const result = await this.executePythonScript(script, {
        useGUI: true,
        timeout: 60000 // Longer timeout for exports
      });

      if (!result.success) {
        return this.formatErrorResult(
          result.error || 'Failed to export CAD file',
          { output_path, source_file }
        );
      }

      // Extract file size from output
      const fileSizeMatch = result.output.match(/File size: ([\d.]+) KB/);
      const fileSize = fileSizeMatch ? fileSizeMatch[1] : 'unknown';

      // Format success response
      const message = [
        '✅ **CAD File Exported Successfully**',
        '',
        `**Output:** \`${output_path}\``,
        `**Format:** ${extension?.toUpperCase()}`,
        fileSize !== 'unknown' ? `**Size:** ${fileSize} KB` : '',
        source_file ? `**Source:** \`${source_file}\`` : '',
        object_names ? `**Objects:** ${object_names.join(', ')}` : '',
        '',
        '**Export Details:**',
        '```',
        result.output || 'Export completed',
        '```'
      ].filter(Boolean).join('\n');

      return this.formatSuccessResult(message, {
        output_path,
        source_file,
        format: extension,
        file_size: fileSize,
        output: result.output
      });

    } catch (error: any) {
      console.error(`❌ [${this.name}] Error:`, error);
      return this.formatErrorResult(
        error.message || 'Unknown error exporting CAD file',
        { output_path: args.output_path }
      );
    }
  }

  validateArgs(args: any): void {
    if (!args.output_path || typeof args.output_path !== 'string') {
      throw new Error('output_path parameter is required and must be a string');
    }

    if (args.output_path.trim().length === 0) {
      throw new Error('output_path parameter cannot be empty');
    }

    if (args.source_file && typeof args.source_file !== 'string') {
      throw new Error('source_file parameter must be a string');
    }

    if (args.object_names && !Array.isArray(args.object_names)) {
      throw new Error('object_names parameter must be an array');
    }
  }
}
