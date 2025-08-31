import React from 'react';
import { Loader2, CheckCircle, XCircle } from 'lucide-react';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';

export interface ToolExecutionData {
  id: string;
  name: string;
  arguments: Record<string, any>;
  status: 'pending' | 'executing' | 'completed' | 'failed' | 'requires_auth';
  result?: any;
  error?: string;
  startTime?: Date;
  endTime?: Date;
}

interface ToolExecutionProps {
  execution: ToolExecutionData;
  className?: string;
}

export function ToolExecution({ execution, className = '' }: ToolExecutionProps) {
  const getStatusIcon = () => {
    switch (execution.status) {
      case 'pending':
      case 'executing':
        return <Loader2 className="animate-spin text-accent-yellow" size={16} />;
      case 'requires_auth':
        return <Loader2 className="animate-spin text-accent-yellow" size={16} />;
      case 'completed':
        return <CheckCircle className="text-green-600 dark:text-green-400" size={16} />;
      case 'failed':
        return <XCircle className="text-red-600 dark:text-red-400" size={16} />;
    }
  };

  const getStatusText = () => {
    switch (execution.status) {
      case 'pending':
        return 'Preparing to execute...';
      case 'executing':
        return 'Executing tool...';
      case 'requires_auth':
        return 'Awaiting authentication...';
      case 'completed':
        return 'Completed';
      case 'failed':
        return 'Failed';
    }
  };

  const formatToolName = (name: string) => {
    return name.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  };

  const formatArguments = (args: Record<string, any>) => {
    return Object.entries(args)
      .slice(0, 3) // Show only first 3 arguments
      .map(([key, value]) => {
        const displayValue = typeof value === 'string' && value.length > 30 
          ? value.substring(0, 30) + '...'
          : String(value);
        return `${key}: ${displayValue}`;
      })
      .join(', ');
  };

  const getDuration = () => {
    if (!execution.startTime) return null;
    const end = execution.endTime || new Date();
    const duration = end.getTime() - execution.startTime.getTime();
    return duration < 1000 ? `${duration}ms` : `${(duration / 1000).toFixed(1)}s`;
  };

  return (
    <div className={`
      border border-warm-200 dark:border-dark-surface-300 
      bg-warm-50 dark:bg-dark-surface-100 
      rounded-lg p-3 space-y-2 text-sm
      ${className}
    `}>
      {/* Tool Header */}
      <div className="flex items-center gap-2">
        {(() => { const Icon = getToolIcon(execution.name); return <Icon size={14} className="text-warm-600 dark:text-dark-surface-600" />; })()}
        <span className="font-medium text-warm-900 dark:text-dark-bg-800">
          {getFriendlyName(execution.name)}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {getStatusIcon()}
          <span className="text-xs text-warm-600 dark:text-dark-surface-600">
            {getStatusText()}
          </span>
          {getDuration() && (
            <span className="text-xs text-warm-500 dark:text-dark-surface-500">
              ({getDuration()})
            </span>
          )}
        </div>
      </div>

      {/* Arguments */}
      {Object.keys(execution.arguments).length > 0 && (
        <div className="text-xs text-warm-600 dark:text-dark-surface-600">
          <span className="font-medium">Parameters: </span>
          {formatArguments(execution.arguments)}
        </div>
      )}

      {/* Result */}
      {execution.status === 'completed' && execution.result && (
        <div className="mt-2 p-2 bg-green-50 dark:bg-green-900/20 rounded border border-green-200 dark:border-green-800">
          <div className="text-xs font-medium text-green-800 dark:text-green-300 mb-1">
            Result:
          </div>
          <div className="text-xs text-green-700 dark:text-green-400 font-mono max-h-32 overflow-y-auto">
            {typeof execution.result === 'string' 
              ? execution.result 
              : JSON.stringify(execution.result, null, 2)
            }
          </div>
        </div>
      )}

      {/* Error */}
      {execution.status === 'failed' && execution.error && (
        <div className="mt-2 p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
          <div className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">
            Error:
          </div>
          <div className="text-xs text-red-700 dark:text-red-400">
            {execution.error}
          </div>
        </div>
      )}
    </div>
  );
}

// Component for showing multiple tool executions
interface ToolExecutionListProps {
  executions: ToolExecutionData[];
  className?: string;
}

export function ToolExecutionList({ executions, className = '' }: ToolExecutionListProps) {
  if (executions.length === 0) return null;

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-2">
        Tool Executions:
      </div>
      {executions.map((execution) => (
        <ToolExecution key={execution.id} execution={execution} />
      ))}
    </div>
  );
}
