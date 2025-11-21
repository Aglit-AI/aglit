import { useState } from 'react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState, ToolListItem } from '../types';

interface InputParametersTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function InputParametersTab({ tool, formState, onFormChange }: InputParametersTabProps) {
  const isCustomTool = tool.isCustom && formState && onFormChange;
  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');

  const toggleGroup = (
    <div className="flex rounded-lg bg-neutral-200/60 dark:bg-neutral-700/60 p-1">
      <button
        type="button"
        onClick={() => setViewMode('visual')}
        className={`px-3 py-1.5 text-xs font-medium transition-colors rounded-md ${
          viewMode === 'visual'
            ? 'bg-white shadow-sm text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100'
            : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-300 dark:hover:bg-neutral-600'
        }`}
      >
        Visual
      </button>
      <button
        type="button"
        onClick={() => setViewMode('json')}
        className={`px-3 py-1.5 text-xs font-medium transition-colors rounded-md ${
          viewMode === 'json'
            ? 'bg-white shadow-sm text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100'
            : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-300 dark:hover:bg-neutral-600'
        }`}
      >
        JSON
      </button>
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Input Schema"
        description="Define the input parameters this tool accepts."
        headerRight={toggleGroup}
      >
        <SchemaEditor
          value={
            isCustomTool
              ? formState.inputSchemaText
              : JSON.stringify(tool.inputSchema || {}, null, 2)
          }
          onChange={isCustomTool ? value => onFormChange('inputSchemaText', value) : () => {}}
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
          showHeader={false}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
        />
      </DetailSectionCard>
    </div>
  );
}
