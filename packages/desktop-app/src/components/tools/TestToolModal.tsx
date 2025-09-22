import React, { useState } from 'react';
import { X, Play, Loader2 } from 'lucide-react';
import api from '../../hooks/api';
import { ToolListItem } from './types';

interface TestToolModalProps {
  tool: ToolListItem;
  isOpen: boolean;
  onClose: () => void;
}

export function TestToolModal({ tool, isOpen, onClose }: TestToolModalProps) {
  const [inputs, setInputs] = useState<Record<string, any>>({});
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const inputSchema = tool.inputSchema;
  const properties = inputSchema?.properties || {};
  const required = inputSchema?.required || [];

  const handleInputChange = (key: string, value: any) => {
    setInputs(prev => ({ ...prev, [key]: value }));
    if (error) setError(null);
  };

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    setError(null);

    try {
      // Use root-agent to execute the tool
      const response = await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: tool.id,
            arguments: inputs
          }
        }
      });

      if (response.isError) {
        setError(response.content || 'Tool execution failed');
      } else {
        setTestResult(JSON.stringify(response, null, 2));
      }
    } catch (err) {
      console.error('Tool test failed:', err);
      setError(err instanceof Error ? err.message : 'Unknown error occurred');
    } finally {
      setIsTesting(false);
    }
  };

  const renderInput = (key: string, schema: any) => {
    const isRequired = required.includes(key);
    const value = inputs[key] || '';

    switch (schema.type) {
      case 'string':
        if (schema.enum) {
          return (
            <select
              value={value}
              onChange={e => handleInputChange(key, e.target.value)}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            >
              <option value="">Select {key}</option>
              {schema.enum.map((option: string) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          );
        }
        return (
          <input
            type="text"
            value={value}
            onChange={e => handleInputChange(key, e.target.value)}
            placeholder={schema.description || `Enter ${key}`}
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        );

      case 'number':
      case 'integer':
        return (
          <input
            type="number"
            value={value}
            onChange={e => handleInputChange(key, parseFloat(e.target.value) || 0)}
            placeholder={schema.description || `Enter ${key}`}
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        );

      case 'boolean':
        return (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!value}
              onChange={e => handleInputChange(key, e.target.checked)}
              className="rounded"
            />
            <span className="text-sm text-neutral-700 dark:text-neutral-300">
              {schema.description || `Enable ${key}`}
            </span>
          </label>
        );

      case 'array':
        return (
          <textarea
            value={Array.isArray(value) ? value.join('\n') : value}
            onChange={e => handleInputChange(key, e.target.value.split('\n').filter(line => line.trim()))}
            placeholder={`${schema.description || `Enter ${key}`} (one per line)`}
            rows={3}
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        );

      default:
        return (
          <textarea
            value={typeof value === 'object' ? JSON.stringify(value, null, 2) : value}
            onChange={e => {
              try {
                const parsed = JSON.parse(e.target.value);
                handleInputChange(key, parsed);
              } catch {
                handleInputChange(key, e.target.value);
              }
            }}
            placeholder={schema.description || `Enter ${key} (JSON format)`}
            rows={3}
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        );
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-neutral-800 rounded-lg w-full max-w-2xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-700 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              Test Tool: {tool.name}
            </h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
              {tool.description}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded-lg transition-colors"
          >
            <X size={20} className="text-neutral-500 dark:text-neutral-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {Object.keys(properties).length === 0 ? (
            <div className="text-center text-neutral-500 dark:text-neutral-400 py-8">
              This tool has no input parameters.
            </div>
          ) : (
            <div className="space-y-4">
              <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-4">
                Input Parameters
              </h3>
              {Object.entries(properties).map(([key, schema]: [string, any]) => (
                <div key={key} className="space-y-2">
                  <label className="flex items-center gap-2 text-sm font-medium text-neutral-700 dark:text-neutral-300">
                    {key}
                    {required.includes(key) && (
                      <span className="text-red-500 text-xs">*</span>
                    )}
                  </label>
                  {schema.description && (
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      {schema.description}
                    </p>
                  )}
                  {renderInput(key, schema)}
                </div>
              ))}
            </div>
          )}

          {/* Test Result */}
          {(testResult || error) && (
            <div className="mt-6 space-y-2">
              <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                Test Result
              </h3>
              <div className={`p-4 rounded-lg text-sm font-mono whitespace-pre-wrap max-h-60 overflow-y-auto ${
                error
                  ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800'
                  : 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-800'
              }`}>
                {error || testResult}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-700 flex items-center justify-end gap-3">
          <button
            onClick={onClose}
            className="px-4 py-2 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded-lg transition-colors"
          >
            Close
          </button>
          <button
            onClick={handleTest}
            disabled={isTesting}
            className="px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-neutral-300 disabled:text-neutral-500 text-white rounded-lg transition-colors flex items-center gap-2"
          >
            {isTesting ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Testing...
              </>
            ) : (
              <>
                <Play size={16} />
                Test
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}