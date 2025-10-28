import { useCallback, useEffect, useRef, useState } from 'react';

import { AlertCircle, Code, Eye, Plus } from 'lucide-react';

import { SchemaField, SchemaFieldEditor } from './SchemaFieldEditor';

interface SchemaEditorProps {
  value: string; // JSON string representation of schema
  onChange: (value: string) => void;
  placeholder?: string;
  title?: string;
  description?: string;
  readOnly?: boolean;
  showHeader?: boolean;
  viewMode?: 'visual' | 'json';
  onViewModeChange?: (mode: 'visual' | 'json') => void;
}

interface JSONSchema {
  type: 'object';
  properties: Record<string, any>;
  required: string[];
  description?: string;
}

export function SchemaEditor({
  value,
  onChange,
  placeholder = '{}',
  title,
  description,
  readOnly = false,
  showHeader = true,
  viewMode: controlledViewMode,
  onViewModeChange,
}: SchemaEditorProps) {
  const [fields, setFields] = useState<Record<string, SchemaField>>({});
  const [requiredFields, setRequiredFields] = useState<string[]>([]);
  const [internalViewMode, setInternalViewMode] = useState<'visual' | 'json'>('visual');
  const [jsonInput, setJsonInput] = useState(value);
  const [validationError, setValidationError] = useState<string>('');
  const isInternalUpdate = useRef(false);

  const effectiveViewMode = controlledViewMode ?? internalViewMode;

  const handleViewModeChange = (mode: 'visual' | 'json') => {
    if (controlledViewMode === undefined) {
      setInternalViewMode(mode);
    }
    onViewModeChange?.(mode);
  };

  // Convert JSON schema to internal field format
  const jsonSchemaToFields = useCallback((schema: any): Record<string, SchemaField> => {
    if (!schema || typeof schema !== 'object' || !schema.properties) {
      return {};
    }

    const convertProperty = (name: string, prop: any): SchemaField => {
      const field: SchemaField = {
        name,
        type: prop.type || 'string',
        description: prop.description,
        required: schema.required?.includes(name) || false,
        default: prop.default,
        enum: prop.enum,
        format: prop.format,
        example: prop.example,
      };

      // Handle array items
      if (prop.type === 'array' && prop.items) {
        field.items = convertProperty('item', prop.items);
      }

      // Handle object properties
      if (prop.type === 'object' && prop.properties) {
        field.properties = {};
        Object.entries(prop.properties).forEach(([nestedName, nestedProp]) => {
          field.properties![nestedName] = convertProperty(nestedName, nestedProp);
        });
      }

      return field;
    };

    const result: Record<string, SchemaField> = {};
    Object.entries(schema.properties).forEach(([name, prop]) => {
      result[name] = convertProperty(name, prop);
    });

    return result;
  }, []);

  // Convert internal field format to JSON schema
  const fieldsToJsonSchema = useCallback((fields: Record<string, SchemaField>): JSONSchema => {
    const convertField = (field: SchemaField): any => {
      const prop: any = {
        type: field.type,
        description: field.description,
      };

      if (field.default !== undefined) {
        prop.default = field.default;
      }
      if (field.enum && field.enum.length > 0) {
        prop.enum = field.enum;
      }
      if (field.format) {
        prop.format = field.format;
      }
      if (field.example !== undefined) {
        prop.example = field.example;
      }

      // Handle array items
      if (field.type === 'array' && field.items) {
        prop.items = convertField(field.items);
      }

      // Handle object properties
      if (field.type === 'object' && field.properties) {
        prop.properties = {};
        Object.entries(field.properties).forEach(([name, nestedField]) => {
          prop.properties[name] = convertField(nestedField);
        });

        // Add required fields for nested objects
        const nestedRequired = Object.values(field.properties)
          .filter(f => f.required)
          .map(f => f.name);
        if (nestedRequired.length > 0) {
          prop.required = nestedRequired;
        }
      }

      return prop;
    };

    const properties: Record<string, any> = {};
    Object.entries(fields).forEach(([name, field]) => {
      properties[name] = convertField(field);
    });

    const required = Object.values(fields)
      .filter(field => field.required)
      .map(field => field.name);

    const schema: JSONSchema = {
      type: 'object',
      properties,
      required,
    };

    return schema;
  }, []);

  // Initialize fields from JSON value
  useEffect(() => {
    // Skip if this change came from our own onChange call
    if (isInternalUpdate.current) {
      isInternalUpdate.current = false;
      return;
    }

    if (value && value.trim()) {
      try {
        const parsedSchema = JSON.parse(value);
        const newFields = jsonSchemaToFields(parsedSchema);
        setFields(newFields);
        setRequiredFields(parsedSchema.required || []);
        setJsonInput(value);
        setValidationError('');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setValidationError(`Invalid JSON: ${message}`);
        setJsonInput(value);
      }
    } else {
      setFields({});
      setRequiredFields([]);
      setJsonInput('');
      setValidationError('');
    }
  }, [value, jsonSchemaToFields]);

  // Update JSON when fields change (visual mode)
  const updateJsonFromFields = useCallback(() => {
    if (Object.keys(fields).length === 0) {
      isInternalUpdate.current = true;
      onChange('');
      setJsonInput('');
    } else {
      const schema = fieldsToJsonSchema(fields);
      const jsonString = JSON.stringify(schema, null, 2);
      isInternalUpdate.current = true;
      onChange(jsonString);
      setJsonInput(jsonString);
    }
  }, [fields, fieldsToJsonSchema, onChange]);

  // Update fields when JSON changes (JSON mode)
  const handleJsonChange = (newJsonInput: string) => {
    if (readOnly) return;
    setJsonInput(newJsonInput);

    if (!newJsonInput.trim()) {
      setFields({});
      setRequiredFields([]);
      setValidationError('');
      isInternalUpdate.current = true;
      onChange('');
      return;
    }

    try {
      const parsedSchema = JSON.parse(newJsonInput);
      const newFields = jsonSchemaToFields(parsedSchema);
      setFields(newFields);
      setRequiredFields(parsedSchema.required || []);
      setValidationError('');
      isInternalUpdate.current = true;
      onChange(newJsonInput);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(`Invalid JSON: ${message}`);
    }
  };

  const addField = () => {
    if (readOnly) return;
    const fieldCount = Object.keys(fields).length;
    const newFieldName = `field${fieldCount + 1}`;

    const newField: SchemaField = {
      name: newFieldName,
      type: 'string',
      description: '',
      required: false,
    };

    const updatedFields = {
      ...fields,
      [newFieldName]: newField,
    };

    setFields(updatedFields);

    // Trigger JSON update
    setTimeout(updateJsonFromFields, 0);
  };

  const updateField = (oldName: string, updatedField: SchemaField) => {
    if (readOnly) return;
    const updatedFields = { ...fields };

    // Handle field name changes
    if (updatedField.name !== oldName) {
      delete updatedFields[oldName];
      updatedFields[updatedField.name] = updatedField;
    } else {
      updatedFields[oldName] = updatedField;
    }

    setFields(updatedFields);

    // Trigger JSON update
    setTimeout(updateJsonFromFields, 0);
  };

  const deleteField = (fieldName: string) => {
    if (readOnly) return;
    const updatedFields = { ...fields };
    delete updatedFields[fieldName];
    setFields(updatedFields);

    // Trigger JSON update
    setTimeout(updateJsonFromFields, 0);
  };

  const headerTitle = title ?? (showHeader ? 'Schema' : undefined);

  return (
    <div className="flex-1 space-y-6">
      <div className="max-w-4xl space-y-6">
        {/* Header */}
        {showHeader && (
          <div className="flex items-center justify-between">
            <div>
              {headerTitle ? (
                <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                  {headerTitle}
                </h3>
              ) : null}
              {description && (
                <p className="text-sm text-neutral-600 dark:text-neutral-400">{description}</p>
              )}
            </div>

            {/* View Mode Toggle */}
            <div className="flex rounded-lg bg-neutral-100 dark:bg-neutral-700 p-1">
              <button
                onClick={() => handleViewModeChange('visual')}
                className={`flex items-center gap-2 px-3 py-2 text-sm rounded-md transition-colors ${
                  effectiveViewMode === 'visual'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                <Eye size={16} />
                Visual
              </button>
              <button
                onClick={() => handleViewModeChange('json')}
                className={`flex items-center gap-2 px-3 py-2 text-sm rounded-md transition-colors ${
                  effectiveViewMode === 'json'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                <Code size={16} />
                JSON
              </button>
            </div>
          </div>
        )}

        {!showHeader && (headerTitle || description) && (
          <div className="flex flex-col gap-1">
            {headerTitle ? (
              <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                {headerTitle}
              </h3>
            ) : null}
            {description && (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">{description}</p>
            )}
          </div>
        )}

        {/* Validation Error */}
        {validationError && (
          <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400">
            <AlertCircle size={16} />
            <span className="text-sm">{validationError}</span>
          </div>
        )}

        {effectiveViewMode === 'visual' ? (
          <div className="space-y-4">
            {/* Field List */}
            {Object.keys(fields).length > 0 ? (
              <div className="space-y-4">
                {Object.entries(fields).map(([fieldName, field]) => (
                  <SchemaFieldEditor
                    key={fieldName}
                    field={field}
                    onFieldChange={updatedField => updateField(fieldName, updatedField)}
                    onDelete={() => deleteField(fieldName)}
                    canDelete={Object.keys(fields).length > 1}
                    readOnly={readOnly}
                  />
                ))}
              </div>
            ) : (
              <div className="text-center py-12 border-2 border-dashed border-neutral-300 dark:border-neutral-600 rounded-lg">
                <div className="text-neutral-500 dark:text-neutral-400 mb-2">No fields defined</div>
                <div className="text-sm text-neutral-400 dark:text-neutral-500 mb-4">
                  Add fields to define the schema structure
                </div>
              </div>
            )}

            {/* Add Field Button */}
            {!readOnly && (
              <button
                onClick={addField}
                className="flex items-center gap-2 px-4 py-2 text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-900/20 border-2 border-dashed border-sky-300 dark:border-sky-700 rounded-lg transition-colors w-full justify-center"
              >
                <Plus size={16} />
                Add Field
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                JSON Schema
              </label>
              <textarea
                className="w-full px-3 py-3 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none disabled:opacity-50 disabled:cursor-not-allowed"
                rows={20}
                value={jsonInput}
                onChange={e => handleJsonChange(e.target.value)}
                placeholder={placeholder}
                disabled={readOnly}
              />
            </div>

            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
              <h5 className="text-sm font-medium text-blue-800 dark:text-blue-200 mb-2">
                JSON Schema Format
              </h5>
              <p className="text-sm text-blue-700 dark:text-blue-300">
                Use standard JSON Schema format. The schema should have{' '}
                <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">type: "object"</code>,
                <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">properties</code>, and
                optionally{' '}
                <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">required</code> arrays.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
