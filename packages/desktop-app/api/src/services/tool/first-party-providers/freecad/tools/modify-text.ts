import { CallToolResult } from '@aglit-ai/types';
import { BaseFreeCADTool } from '../base-freecad-tool';

/**
 * Modify text in a FreeCAD document
 * Searches for text objects and updates their content
 */
export class ModifyTextTool extends BaseFreeCADTool {
  get id(): string {
    return '1p_freecad_modify_text';
  }

  get name(): string {
    return '1p_freecad_modify_text';
  }

  get displayName(): string {
    return 'Modify CAD Text';
  }

  get description(): string {
    return 'Find and modify text in a FreeCAD document. Can search for specific text to replace, or modify text in a named object. Works with Draft Text, ShapeString, and other text-containing objects.';
  }

  get categories(): string[] {
    return ['FreeCAD', 'CAD', 'Text Editing'];
  }

  get requiredAppBundleId(): string | undefined {
    return 'org.freecadweb.FreeCAD';
  }

  get desktopAppBundleId(): string | undefined {
    // Stream FreeCAD window for visual confirmation
    return 'org.freecadweb.FreeCAD';
  }

  get autoExecute(): boolean {
    // Require user approval for write operations
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to the FreeCAD document (.FCStd file). If not provided, modifies the currently active document.'
        },
        search_text: {
          type: 'string',
          description: 'Text to search for in the document. If provided, replaces all occurrences with new_text.'
        },
        new_text: {
          type: 'string',
          description: 'The new text to set or replace with.'
        },
        object_name: {
          type: 'string',
          description: 'Name of a specific object to modify. If not provided, searches all text objects.'
        },
        save_after: {
          type: 'boolean',
          description: 'Whether to save the document after modifying (default: true)',
          default: true
        },
        case_sensitive: {
          type: 'boolean',
          description: 'Whether text search should be case-sensitive (default: false)',
          default: false
        }
      },
      required: ['new_text']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();
      this.validateArgs(args);

      const {
        file_path,
        search_text,
        new_text,
        object_name,
        save_after = true,
        case_sensitive = false
      } = args;

      // Validate file if provided
      if (file_path) {
        await this.validateFilePath(file_path);
      }

      console.log(`✏️ [${this.name}] Modifying text in CAD document`);

      // Ensure FreeCAD is running
      if (this.requiredAppBundleId) {
        await this.ensureAppIsRunning(this.requiredAppBundleId);
      }

      // Build Python script to modify text
      const script = `
import FreeCAD
import FreeCADGui

# Open or get active document
${file_path ? `
file_path = "${file_path.replace(/"/g, '\\"')}"
doc = FreeCAD.openDocument(file_path)
FreeCAD.setActiveDocument(doc.Name)
` : `
doc = FreeCAD.ActiveDocument
if not doc:
    print("Error: No active document")
    raise Exception("No active document. Please open a document first or provide file_path.")
`}

modified_objects = []
search_text = ${search_text ? `"${search_text.replace(/"/g, '\\"')}"` : 'None'}
new_text = "${new_text.replace(/"/g, '\\"')}"
object_name = ${object_name ? `"${object_name.replace(/"/g, '\\"')}"` : 'None'}
case_sensitive = ${case_sensitive}

print(f"Document: {doc.Name}")
print(f"Number of objects: {len(doc.Objects)}")

# If object_name is specified, modify only that object
if object_name:
    try:
        obj = doc.getObject(object_name)
        if not obj:
            print(f"Error: Object '{object_name}' not found")
            raise Exception(f"Object '{object_name}' not found in document")

        # Try different text properties
        modified = False
        if hasattr(obj, 'Text'):
            old_text = obj.Text
            obj.Text = new_text
            modified_objects.append((obj.Name, obj.Label, old_text, new_text))
            modified = True
            print(f"Modified Text property of {obj.Name}: '{old_text}' -> '{new_text}'")
        elif hasattr(obj, 'String'):
            old_text = obj.String
            obj.String = new_text
            modified_objects.append((obj.Name, obj.Label, old_text, new_text))
            modified = True
            print(f"Modified String property of {obj.Name}: '{old_text}' -> '{new_text}'")

        if not modified:
            print(f"Warning: Object '{object_name}' has no text property to modify")
    except Exception as e:
        print(f"Error modifying object: {str(e)}")
        raise
else:
    # Search all objects for text
    text_objects_found = 0

    for obj in doc.Objects:
        try:
            # Check for Draft Text objects
            if hasattr(obj, 'Text'):
                old_text = obj.Text
                text_objects_found += 1

                # If search_text is provided, only modify if it matches
                if search_text:
                    compare_old = old_text if case_sensitive else old_text.lower()
                    compare_search = search_text if case_sensitive else search_text.lower()

                    if compare_search in compare_old:
                        if case_sensitive:
                            obj.Text = old_text.replace(search_text, new_text)
                        else:
                            # Case-insensitive replace
                            import re
                            obj.Text = re.sub(re.escape(search_text), new_text, old_text, flags=re.IGNORECASE)
                        modified_objects.append((obj.Name, obj.Label, old_text, obj.Text))
                        print(f"Modified {obj.Name}: '{old_text}' -> '{obj.Text}'")
                else:
                    # No search text - replace entire text
                    obj.Text = new_text
                    modified_objects.append((obj.Name, obj.Label, old_text, new_text))
                    print(f"Modified {obj.Name}: '{old_text}' -> '{new_text}'")

            # Check for ShapeString objects
            elif hasattr(obj, 'String'):
                old_text = obj.String
                text_objects_found += 1

                if search_text:
                    compare_old = old_text if case_sensitive else old_text.lower()
                    compare_search = search_text if case_sensitive else search_text.lower()

                    if compare_search in compare_old:
                        if case_sensitive:
                            obj.String = old_text.replace(search_text, new_text)
                        else:
                            import re
                            obj.String = re.sub(re.escape(search_text), new_text, old_text, flags=re.IGNORECASE)
                        modified_objects.append((obj.Name, obj.Label, old_text, obj.String))
                        print(f"Modified {obj.Name}: '{old_text}' -> '{obj.String}'")
                else:
                    obj.String = new_text
                    modified_objects.append((obj.Name, obj.Label, old_text, new_text))
                    print(f"Modified {obj.Name}: '{old_text}' -> '{new_text}'")

        except Exception as e:
            print(f"Error processing object {obj.Name}: {str(e)}")

    print(f"\\nText objects found: {text_objects_found}")
    print(f"Objects modified: {len(modified_objects)}")

if len(modified_objects) == 0:
    print("\\nWarning: No text objects were modified")
${search_text ? `
    print(f"Search text '{search_text}' was not found in any text objects")
` : ''}

# Recompute document
doc.recompute()

# Save if requested
${save_after ? `
if len(modified_objects) > 0:
    doc.save()
    print(f"\\nDocument saved: {doc.FileName}")
` : ''}

# Refresh GUI
try:
    FreeCADGui.ActiveDocument.activeView().viewAxonometric()
    FreeCADGui.SendMsgToActiveView("ViewFit")
    FreeCADGui.updateGui()
except:
    pass

print(f"\\nModification complete: {len(modified_objects)} object(s) modified")
`.trim();

      // Execute the script
      const result = await this.executePythonScript(script, {
        useGUI: true,
        timeout: 30000
      });

      if (!result.success) {
        return this.formatErrorResult(
          result.error || 'Failed to modify text in CAD document',
          { file_path, search_text, new_text }
        );
      }

      // Check if any modifications were made
      const modifiedCount = (result.output.match(/Objects modified: (\d+)/)?.[1]) || '0';

      // Format success response
      const message = [
        modifiedCount === '0' ? '⚠️ **No Text Modified**' : '✅ **Text Modified Successfully**',
        '',
        file_path ? `**File:** \`${file_path}\`` : '**Document:** Active document',
        search_text ? `**Searched for:** "${search_text}"` : '',
        `**New text:** "${new_text}"`,
        '',
        '**Results:**',
        '```',
        result.output || 'No output',
        '```',
        '',
        save_after && modifiedCount !== '0' ? '💾 **Document saved**' : '',
        '🖥️ **Desktop streaming enabled** - You can see the changes in FreeCAD'
      ].filter(Boolean).join('\n');

      return this.formatSuccessResult(message, {
        file_path,
        search_text,
        new_text,
        object_name,
        modified_count: parseInt(modifiedCount),
        output: result.output
      });

    } catch (error: any) {
      console.error(`❌ [${this.name}] Error:`, error);
      return this.formatErrorResult(
        error.message || 'Unknown error modifying text',
        { file_path: args.file_path, new_text: args.new_text }
      );
    }
  }

  validateArgs(args: any): void {
    if (!args.new_text || typeof args.new_text !== 'string') {
      throw new Error('new_text parameter is required and must be a string');
    }

    if (args.search_text && typeof args.search_text !== 'string') {
      throw new Error('search_text parameter must be a string');
    }

    if (args.object_name && typeof args.object_name !== 'string') {
      throw new Error('object_name parameter must be a string');
    }

    if (!args.file_path && !args.object_name && !args.search_text) {
      console.warn('⚠️ No file_path, object_name, or search_text specified. Will modify all text in active document.');
    }
  }
}
