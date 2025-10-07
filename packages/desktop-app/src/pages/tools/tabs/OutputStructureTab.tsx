import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState, ToolListItem } from '../types';

interface OutputStructureTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function OutputStructureTab({ tool, formState, onFormChange }: OutputStructureTabProps) {
  const isCustomTool = tool.isCustom && formState && onFormChange;

  return (
    <SchemaEditor
      value={
        isCustomTool ? formState.outputSchemaText : JSON.stringify(tool.outputSchema || {}, null, 2)
      }
      onChange={isCustomTool ? value => onFormChange('outputSchemaText', value) : () => {}}
      title="Output Schema"
      description="Define the structure of data that this tool returns. This helps agents understand what to expect from tool execution results."
      placeholder={`{
  "type": "object",
  "properties": {
    "success": {
      "type": "boolean",
      "description": "Whether the operation was successful"
    },
    "data": {
      "type": "object",
      "properties": {
        "results": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "count": {
          "type": "number",
          "description": "Number of results returned"
        }
      }
    },
    "error": {
      "type": "string",
      "description": "Error message if operation failed"
    }
  },
  "required": ["success"]
}`}
      readOnly={!isCustomTool}
    />
  );
}
