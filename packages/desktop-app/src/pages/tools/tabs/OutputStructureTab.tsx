import { useState } from 'react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolFormState, ToolListItem } from '../types';

interface OutputStructureTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function OutputStructureTab({ tool, formState, onFormChange }: OutputStructureTabProps) {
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
        title="Output Schema"
        description="Define the structure of data this tool returns."
        headerRight={toggleGroup}
      >
        <SchemaEditor
          value={
            isCustomTool
              ? formState.outputSchemaText
              : JSON.stringify(tool.outputSchema || {}, null, 2)
          }
          onChange={isCustomTool ? value => onFormChange('outputSchemaText', value) : () => {}}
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
          showHeader={false}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
        />
      </DetailSectionCard>
    </div>
  );
}
