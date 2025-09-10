import React from 'react';

interface ToolParamsProps {
  arguments: Record<string, unknown>;
  className?: string;
}

export const ToolParams: React.FC<ToolParamsProps> = ({ arguments: toolArgs, className = '' }) => {
  if (!toolArgs || Object.keys(toolArgs).length === 0) {
    return null;
  }

  const renderValue = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.join(', ');
    if (typeof value === 'object' && value !== null) return JSON.stringify(value, null, 2);
    return String(value);
  };

  return (
    <div className={`bg-gray-50 p-3 rounded border ${className}`}>
      <div className="text-xs text-gray-600 mb-2 font-medium">Parameters:</div>
      <div className="space-y-1">
        {Object.entries(toolArgs).map(([key, value]) => (
          <div key={key} className="flex flex-col">
            <span className="text-xs font-medium text-gray-700 capitalize">
              {key.replace(/_/g, ' ')}:
            </span>
            <span className="text-sm text-gray-900 ml-2 break-words">
              {renderValue(value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};