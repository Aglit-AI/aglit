import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState, ToolListItem } from '../types';

interface InputParametersTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function InputParametersTab({ tool, formState, onFormChange }: InputParametersTabProps) {
  const isCustomTool = tool.isCustom && formState && onFormChange;

  return (
    <SchemaEditor
      value={
        isCustomTool ? formState.inputSchemaText : JSON.stringify(tool.inputSchema || {}, null, 2)
      }
      onChange={isCustomTool ? value => onFormChange('inputSchemaText', value) : () => {}}
      title="Input Schema"
      description="Define the input parameters that this tool accepts. Users will provide these parameters when executing the tool."
      placeholder={`{
  "type": "object",
  "properties": {
    "url": {
      "type": "string",
      "description": "The URL to process",
      "format": "uri"
    },
    "options": {
      "type": "object",
      "properties": {
        "timeout": {
          "type": "number",
          "description": "Request timeout in seconds",
          "default": 30
        }
      }
    }
  },
  "required": ["url"]
}`}
      readOnly={!isCustomTool}
    />
  );
}
