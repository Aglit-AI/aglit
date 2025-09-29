import React from 'react';

import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState } from '../types';

interface InputSchemaEditorTabProps {
  formState: ToolFormState;
  onFormChange: (field: keyof ToolFormState, value: string) => void;
}

export function InputSchemaEditorTab({ formState, onFormChange }: InputSchemaEditorTabProps) {
  if (!formState) {
    return (
      <div className="flex-1 p-8">
        <div className="text-center py-12">
          <div className="text-neutral-500 dark:text-neutral-400 mb-2">
            Tool not selected for editing
          </div>
          <div className="text-sm text-neutral-400 dark:text-neutral-500">
            Please select or create a custom tool to edit its input schema.
          </div>
        </div>
      </div>
    );
  }

  return (
    <SchemaEditor
      value={formState.inputSchemaText}
      onChange={(value) => onFormChange('inputSchemaText', value)}
      title="Input Schema Editor"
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
    />
  );
}