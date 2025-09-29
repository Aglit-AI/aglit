import React from 'react';

import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState } from '../types';

interface OutputSchemaEditorTabProps {
  formState: ToolFormState;
  onFormChange: (field: keyof ToolFormState, value: string) => void;
}

export function OutputSchemaEditorTab({ formState, onFormChange }: OutputSchemaEditorTabProps) {
  if (!formState) {
    return (
      <div className="flex-1 p-8">
        <div className="text-center py-12">
          <div className="text-neutral-500 dark:text-neutral-400 mb-2">
            Tool not selected for editing
          </div>
          <div className="text-sm text-neutral-400 dark:text-neutral-500">
            Please select or create a custom tool to edit its output schema.
          </div>
        </div>
      </div>
    );
  }

  return (
    <SchemaEditor
      value={formState.outputSchemaText}
      onChange={(value) => onFormChange('outputSchemaText', value)}
      title="Output Schema Editor"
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
    />
  );
}