import { useTypedTranslation } from '@/i18n';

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
  const { t } = useTypedTranslation();
  const isCustomTool = tool.isCustom && formState && onFormChange;
  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');

  const toggleGroup = (
    <div className="flex rounded-lg bg-slate-800 p-1">
      <button
        type="button"
        onClick={() => setViewMode('visual')}
        className={`px-3 py-1.5 text-xs font-medium transition-colors rounded-md ${
          viewMode === 'visual'
            ? 'bg-slate-700 shadow-sm text-slate-100'
            : 'text-slate-400 hover:bg-slate-700/50 hover:text-slate-200'
        }`}
      >
        {t('toolManagement.schema.visual')}
      </button>
      <button
        type="button"
        onClick={() => setViewMode('json')}
        className={`px-3 py-1.5 text-xs font-medium transition-colors rounded-md ${
          viewMode === 'json'
            ? 'bg-slate-700 shadow-sm text-slate-100'
            : 'text-slate-400 hover:bg-slate-700/50 hover:text-slate-200'
        }`}
      >
        {t('toolManagement.schema.json')}
      </button>
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('toolManagement.schema.outputTitle')}
        description={t('toolManagement.schema.outputDescription')}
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
