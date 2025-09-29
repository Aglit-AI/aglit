
import { Edit, Eye } from 'lucide-react';
import { useState } from 'react';

import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState, ToolListItem } from '../types';

interface InputParametersTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

interface SchemaPropertyProps {
  name: string;
  schema: any;
  required: boolean;
  depth?: number;
}

function SchemaProperty({ name, schema, required, depth = 0 }: SchemaPropertyProps) {
  const hasNestedProperties = schema.type === 'object' && schema.properties && Object.keys(schema.properties).length > 0;

  return (
    <div className="space-y-2">
      <div
        style={{ marginLeft: depth * 16 }}
        className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-800/50"
      >
        <div className="flex items-start justify-between mb-2">
          <div className="flex items-center gap-2">
            <code className="text-sm font-mono bg-neutral-100 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 px-2 py-1 rounded">
              {name}
            </code>
            {required && (
              <span className="text-xs px-2 py-1 bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded">
                Required
              </span>
            )}
          </div>
          {schema.type && (
            <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
              {schema.type}
            </span>
          )}
        </div>
        {schema.description && (
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-2">
            {schema.description}
          </p>
        )}
        {schema.enum && (
          <div className="text-xs text-neutral-500 dark:text-neutral-400">
            <span className="font-medium">Allowed values:</span>{' '}
            {schema.enum.join(', ')}
          </div>
        )}
        {schema.default !== undefined && (
          <div className="text-xs text-neutral-500 dark:text-neutral-400">
            <span className="font-medium">Default:</span>{' '}
            {JSON.stringify(schema.default)}
          </div>
        )}
      </div>

      {/* Recursively render nested object properties */}
      {hasNestedProperties && (
        <div style={{ marginLeft: depth * 16 + 16 }} className="space-y-2 border-l-2 border-neutral-300 dark:border-neutral-600 pl-3">
          {Object.entries(schema.properties).map(([key, value]: [string, any]) => (
            <SchemaProperty
              key={`${name}.${key}`}
              name={key}
              schema={value}
              required={schema.required?.includes(key) || false}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function InputParametersTab({ tool, formState, onFormChange }: InputParametersTabProps) {
  const [viewMode, setViewMode] = useState<'view' | 'edit'>('view');
  const isCustomTool = tool.isCustom && formState && onFormChange;

  // Common view rendering
  const renderView = () => (
    tool.inputSchema?.properties && Object.keys(tool.inputSchema.properties).length > 0 ? (
      <div className="space-y-3">
        {Object.entries(tool.inputSchema.properties).map(
          ([key, value]: [string, any]) => (
            <SchemaProperty
              key={`input-param-${key}`}
              name={key}
              schema={value}
              required={tool.inputSchema.required?.includes(key) || false}
            />
          )
        )}
      </div>
    ) : (
      <div className="text-center py-12">
        <div className="text-neutral-500 dark:text-neutral-400">
          This tool does not take any arguments
        </div>
      </div>
    )
  );

  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-4xl mx-auto py-8 px-8 space-y-6">
        {/* View/Edit Toggle - only for custom tools */}
        {isCustomTool && (
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                Input Schema
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                {viewMode === 'view' ? 'View input parameters structure' : 'Edit input schema JSON'}
              </p>
            </div>
            <div className="flex bg-neutral-200 dark:bg-neutral-700 rounded-lg p-1">
              <button
                onClick={() => setViewMode('view')}
                className={`px-3 py-1 text-sm rounded-md transition-colors flex items-center gap-2 ${
                  viewMode === 'view'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                <Eye size={14} />
                View
              </button>
              <button
                onClick={() => setViewMode('edit')}
                className={`px-3 py-1 text-sm rounded-md transition-colors flex items-center gap-2 ${
                  viewMode === 'edit'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                <Edit size={14} />
                Edit
              </button>
            </div>
          </div>
        )}

        {/* Content */}
        {isCustomTool && viewMode === 'edit' ? (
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
        ) : (
          renderView()
        )}
      </div>
    </div>
  );
}
