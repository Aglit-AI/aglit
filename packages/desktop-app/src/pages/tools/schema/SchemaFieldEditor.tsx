import { useTypedTranslation } from '@/i18n';

import { useEffect, useState } from 'react';

import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';

export interface SchemaField {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description?: string;
  required?: boolean;
  default?: any;
  enum?: string[];
  format?: string;
  example?: any;
  items?: SchemaField; // For array type
  properties?: Record<string, SchemaField>; // For object type
}

interface SchemaFieldEditorProps {
  field: SchemaField;
  onFieldChange: (field: SchemaField) => void;
  onDelete: () => void;
  canDelete?: boolean;
  depth?: number;
  readOnly?: boolean;
}

const FIELD_TYPES: ReadonlyArray<SchemaField['type']> = [
  'string',
  'number',
  'boolean',
  'array',
  'object',
] as const;

export function SchemaFieldEditor({
  field,
  onFieldChange,
  onDelete,
  canDelete = true,
  depth = 0,
  readOnly = false,
}: SchemaFieldEditorProps) {
  const { t } = useTypedTranslation();
  const [isExpanded, setIsExpanded] = useState(depth < 2); // Auto-expand first 2 levels
  const [enumInput, setEnumInput] = useState(field.enum?.join(', ') || '');
  const [defaultInput, setDefaultInput] = useState(
    field.default ? JSON.stringify(field.default) : ''
  );
  const [exampleInput, setExampleInput] = useState(
    field.example ? JSON.stringify(field.example) : ''
  );

  // Sync local state when field prop changes (important for nested fields)
  useEffect(() => {
    setEnumInput(field.enum?.join(', ') || '');
  }, [field.enum]);

  useEffect(() => {
    setDefaultInput(field.default ? JSON.stringify(field.default) : '');
  }, [field.default]);

  useEffect(() => {
    setExampleInput(field.example ? JSON.stringify(field.example) : '');
  }, [field.example]);

  const updateField = (updates: Partial<SchemaField>) => {
    if (readOnly) return;
    onFieldChange({ ...field, ...updates });
  };

  const handleEnumChange = (value: string) => {
    if (readOnly) return;
    setEnumInput(value);
    if (value.trim()) {
      const enumValues = value
        .split(',')
        .map(v => v.trim())
        .filter(v => v);
      updateField({ enum: enumValues.length > 0 ? enumValues : undefined });
    } else {
      updateField({ enum: undefined });
    }
  };

  const handleDefaultChange = (value: string) => {
    if (readOnly) return;
    setDefaultInput(value);
    try {
      const trimmed = value.trim();
      updateField({ default: trimmed ? JSON.parse(trimmed) : undefined });
    } catch {
      // Keep the input value but don't update the field until valid JSON
    }
  };

  const handleExampleChange = (value: string) => {
    if (readOnly) return;
    setExampleInput(value);
    try {
      const trimmed = value.trim();
      updateField({ example: trimmed ? JSON.parse(trimmed) : undefined });
    } catch {
      // Keep the input value but don't update the field until valid JSON
    }
  };

  const addNestedField = () => {
    if (readOnly) return;
    if (field.type === 'object') {
      const newFieldName = `field${Object.keys(field.properties || {}).length + 1}`;
      updateField({
        properties: {
          ...field.properties,
          [newFieldName]: {
            name: newFieldName,
            type: 'string',
            description: '',
          },
        },
      });
    }
  };

  const updateNestedField = (fieldName: string, updatedField: SchemaField) => {
    if (readOnly) return;
    if (field.type === 'object' && field.properties) {
      const newProperties = { ...field.properties };

      // Handle field name changes
      if (updatedField.name !== fieldName) {
        delete newProperties[fieldName];
        newProperties[updatedField.name] = updatedField;
      } else {
        newProperties[fieldName] = updatedField;
      }

      updateField({ properties: newProperties });
    }
  };

  const deleteNestedField = (fieldName: string) => {
    if (readOnly) return;
    if (field.type === 'object' && field.properties) {
      const newProperties = { ...field.properties };
      delete newProperties[fieldName];
      updateField({ properties: newProperties });
    }
  };

  const updateArrayItems = (updatedField: SchemaField) => {
    if (readOnly) return;
    updateField({ items: updatedField });
  };

  const getFieldTypeLabel = (type: SchemaField['type']): string => {
    switch (type) {
      case 'string':
        return t('toolManagement.schema.field.types.string');
      case 'number':
        return t('toolManagement.schema.field.types.number');
      case 'boolean':
        return t('toolManagement.schema.field.types.boolean');
      case 'array':
        return t('toolManagement.schema.field.types.array');
      case 'object':
        return t('toolManagement.schema.field.types.object');
      default:
        return type;
    }
  };

  return (
    <div
      className={`border border-slate-800 rounded-lg bg-slate-950/60 ${depth > 0 ? 'mt-2' : ''}`}
    >
      {/* Field Header */}
      <div className="p-4 border-b border-slate-800">
        <div className="flex items-center gap-3">
          {field.type === 'object' &&
            field.properties &&
            Object.keys(field.properties).length > 0 && (
              <button
                onClick={() => setIsExpanded(!isExpanded)}
                className="p-1 hover:bg-slate-800 rounded transition-colors"
              >
                {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
            )}

          <div className="flex-1 grid grid-cols-12 gap-3 items-center">
            {/* Field Name */}
            <div className="col-span-3">
              <input
                type="text"
                value={field.name}
                onChange={e => updateField({ name: e.target.value })}
                className="w-full px-2 py-1 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 placeholder-slate-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                disabled={readOnly}
                placeholder={t('toolManagement.schema.field.namePlaceholder')}
              />
            </div>

            {/* Field Type */}
            <div className="col-span-2">
              <select
                value={field.type}
                onChange={e => updateField({ type: e.target.value as SchemaField['type'] })}
                className="w-full px-2 py-1 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                disabled={readOnly}
              >
                {FIELD_TYPES.map(type => (
                  <option key={type} value={type}>
                    {getFieldTypeLabel(type)}
                  </option>
                ))}
              </select>
            </div>

            {/* Required Checkbox */}
            <div className="col-span-2 flex items-center gap-2">
              <input
                type="checkbox"
                id={`required-${field.name}-${depth}`}
                checked={field.required || false}
                onChange={e => updateField({ required: e.target.checked })}
                className="w-4 h-4 text-sky-500 bg-slate-900 border-slate-700 rounded focus:ring-sky-500 focus:ring-offset-0 focus:ring-2 disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={readOnly}
              />
              <label htmlFor={`required-${field.name}-${depth}`} className="text-xs text-slate-400">
                {t('toolManagement.schema.field.required')}
              </label>
            </div>

            {/* Format (for strings) */}
            {field.type === 'string' && (
              <div className="col-span-2">
                <input
                  type="text"
                  value={field.format || ''}
                  onChange={e => updateField({ format: e.target.value || undefined })}
                  className="w-full px-2 py-1 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 placeholder-slate-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                  disabled={readOnly}
                  placeholder={t('toolManagement.schema.field.formatPlaceholder')}
                />
              </div>
            )}

            {/* Actions */}
            <div className="col-span-3 flex justify-end gap-2">
              {field.type === 'object' && (
                <button
                  onClick={addNestedField}
                  className="p-1 text-sky-300 hover:bg-sky-900/30 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={readOnly}
                  title={t('toolManagement.schema.field.addNestedField')}
                >
                  <Plus size={16} />
                </button>
              )}
              {canDelete && (
                <button
                  onClick={() => {
                    if (!readOnly) {
                      onDelete();
                    }
                  }}
                  className="p-1 text-red-400 hover:bg-red-900/20 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={readOnly}
                  title={t('toolManagement.schema.field.deleteField')}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Field Details */}
      <div className="p-4 space-y-3">
        {/* Description */}
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1">
            {t('toolManagement.schema.field.descriptionLabel')}
          </label>
          <input
            type="text"
            value={field.description || ''}
            onChange={e => updateField({ description: e.target.value })}
            className="w-full px-3 py-2 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 placeholder-slate-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
            disabled={readOnly}
            placeholder={t('toolManagement.schema.field.descriptionPlaceholder')}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          {/* Default Value */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              {t('toolManagement.schema.field.defaultValueLabel')}
            </label>
            <input
              type="text"
              value={defaultInput}
              onChange={e => handleDefaultChange(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 placeholder-slate-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              disabled={readOnly}
              placeholder={
                field.type === 'string'
                  ? t('toolManagement.schema.field.defaultStringPlaceholder')
                  : t('toolManagement.schema.field.jsonNullPlaceholder')
              }
            />
          </div>

          {/* Example Value */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              {t('toolManagement.schema.field.exampleValueLabel')}
            </label>
            <input
              type="text"
              value={exampleInput}
              onChange={e => handleExampleChange(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 placeholder-slate-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              disabled={readOnly}
              placeholder={
                field.type === 'string'
                  ? t('toolManagement.schema.field.exampleStringPlaceholder')
                  : t('toolManagement.schema.field.jsonNullPlaceholder')
              }
            />
          </div>
        </div>

        {/* Enum Values (for string type) */}
        {field.type === 'string' && (
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              {t('toolManagement.schema.field.allowedValuesLabel')}
            </label>
            <input
              type="text"
              value={enumInput}
              onChange={e => handleEnumChange(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-700 rounded focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-slate-900 text-slate-100 placeholder-slate-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              disabled={readOnly}
              placeholder={t('toolManagement.schema.field.allowedValuesPlaceholder')}
            />
          </div>
        )}
      </div>

      {/* Array Items */}
      {field.type === 'array' && (
        <div className="px-4 pb-4">
          <label className="block text-xs font-medium text-slate-300 mb-2">
            {t('toolManagement.schema.field.arrayItemTypeLabel')}
          </label>
          {field.items ? (
            <SchemaFieldEditor
              field={field.items}
              onFieldChange={updateArrayItems}
              onDelete={() => updateField({ items: undefined })}
              canDelete={true}
              depth={depth + 1}
              readOnly={readOnly}
            />
          ) : (
            <button
              onClick={() =>
                updateField({
                  items: {
                    name: 'item',
                    type: 'string',
                    description: '',
                  },
                })
              }
              className="flex items-center gap-2 px-3 py-2 text-sm text-sky-300 hover:bg-sky-900/20 border border-dashed border-sky-700 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              disabled={readOnly}
            >
              <Plus size={16} />
              {t('toolManagement.schema.field.defineArrayItemType')}
            </button>
          )}
        </div>
      )}

      {/* Nested Object Properties */}
      {field.type === 'object' && isExpanded && field.properties && (
        <div className="px-4 pb-4 border-t border-slate-800">
          <div className="pt-4 space-y-2">
            <label className="block text-xs font-medium text-slate-300 mb-2">
              {t('toolManagement.schema.field.objectPropertiesLabel')}
            </label>
            {Object.entries(field.properties).map(([fieldName, nestedField]) => (
              <SchemaFieldEditor
                key={fieldName}
                field={nestedField}
                onFieldChange={updatedField => updateNestedField(fieldName, updatedField)}
                onDelete={() => deleteNestedField(fieldName)}
                canDelete={true}
                depth={depth + 1}
                readOnly={readOnly}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
