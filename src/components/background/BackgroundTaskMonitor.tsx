import React, { useEffect, useState } from 'react';

import { AlertTriangle, CheckCircle, Clock, Eye, Play, X, XCircle } from 'lucide-react';

import { useBackgroundToolMonitoring } from '../../hooks/useToolExecution';

interface BackgroundTaskMonitorProps {
  executionId?: string;
  agentId: string;
  onComplete?: (result: any) => void;
  onError?: (error: string) => void;
  showInline?: boolean; // Whether to show as inline component or modal
}

export const BackgroundTaskMonitor: React.FC<BackgroundTaskMonitorProps> = ({
  executionId,
  agentId,
  onComplete,
  onError,
  showInline = false,
}) => {
  const {
    backgroundExecutions,
    monitorBackgroundExecution,
    cancelBackgroundExecution,
    getBackgroundExecution,
    getActiveBackgroundExecutions,
  } = useBackgroundToolMonitoring();

  const [selectedExecution, setSelectedExecution] = useState<string | null>(null);
  const [isMonitoring, setIsMonitoring] = useState(false);

  // Auto-start monitoring if executionId is provided
  useEffect(() => {
    if (executionId && agentId && !isMonitoring) {
      setIsMonitoring(true);
      monitorBackgroundExecution(executionId, agentId, execution => {
        if (execution.status === 'completed' && onComplete) {
          onComplete(execution.result);
        } else if (['failed', 'cancelled', 'timeout'].includes(execution.status) && onError) {
          onError(execution.error || `Execution ${execution.status}`);
        }
      });
    }
  }, [executionId, agentId, isMonitoring, monitorBackgroundExecution, onComplete, onError]);

  const handleCancelExecution = async (execId: string) => {
    await cancelBackgroundExecution(execId, agentId);
  };

  const handleViewDetails = (execId: string) => {
    setSelectedExecution(execId);
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'running':
        return <Play className="w-4 h-4 text-blue-500 animate-pulse" />;
      case 'completed':
        return <CheckCircle className="w-4 h-4 text-green-500" />;
      case 'failed':
        return <XCircle className="w-4 h-4 text-red-500" />;
      case 'cancelled':
        return <X className="w-4 h-4 text-gray-500" />;
      case 'timeout':
        return <AlertTriangle className="w-4 h-4 text-yellow-500" />;
      default:
        return <Clock className="w-4 h-4 text-gray-400" />;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'running':
        return 'text-blue-600 bg-blue-50';
      case 'completed':
        return 'text-green-600 bg-green-50';
      case 'failed':
        return 'text-red-600 bg-red-50';
      case 'cancelled':
        return 'text-gray-600 bg-gray-50';
      case 'timeout':
        return 'text-yellow-600 bg-yellow-50';
      default:
        return 'text-gray-600 bg-gray-50';
    }
  };

  const formatDuration = (startTime: string, endTime?: string) => {
    const start = new Date(startTime);
    const end = endTime ? new Date(endTime) : new Date();
    const duration = Math.round((end.getTime() - start.getTime()) / 1000);

    if (duration < 60) return `${duration}s`;
    if (duration < 3600) return `${Math.floor(duration / 60)}m ${duration % 60}s`;
    return `${Math.floor(duration / 3600)}h ${Math.floor((duration % 3600) / 60)}m`;
  };

  // If showing specific execution inline
  if (showInline && executionId) {
    const execution = getBackgroundExecution(executionId);
    if (!execution) return null;

    return (
      <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 my-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            {getStatusIcon(execution.status)}
            <span className="font-medium">{execution.toolName}</span>
            <span
              className={`px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(execution.status)}`}
            >
              {execution.status}
            </span>
          </div>
          <div className="flex items-center space-x-2">
            <span className="text-sm text-gray-500">
              {formatDuration(execution.startTime, execution.endTime)}
            </span>
            {execution.status === 'running' && (
              <button
                onClick={() => handleCancelExecution(executionId)}
                className="text-red-600 hover:text-red-700 p-1"
                title="Cancel execution"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {execution.status === 'running' && (
          <div className="mt-2">
            <div className="bg-gray-200 rounded-full h-2">
              <div
                className="bg-blue-500 h-2 rounded-full animate-pulse"
                style={{ width: '60%' }}
              ></div>
            </div>
            <p className="text-sm text-gray-600 mt-1">Processing in background...</p>
          </div>
        )}

        {execution.output && execution.output.length > 0 && (
          <div className="mt-3">
            <details className="text-sm">
              <summary className="cursor-pointer text-gray-600 hover:text-gray-800">
                View Output ({execution.output.length} entries)
              </summary>
              <div className="mt-2 max-h-32 overflow-y-auto bg-white border rounded p-2">
                {execution.output.slice(-5).map((output: any, idx: number) => (
                  <div key={idx} className="text-xs text-gray-700 mb-1">
                    <span className="text-gray-500">
                      [{new Date(output.timestamp).toLocaleTimeString()}]
                    </span>{' '}
                    {output.content}
                  </div>
                ))}
              </div>
            </details>
          </div>
        )}
      </div>
    );
  }

  // Full background tasks monitor
  const activeExecutions = getActiveBackgroundExecutions();
  const allExecutions = Object.values(backgroundExecutions);

  return (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200">
      <div className="px-4 py-3 border-b border-gray-200">
        <h3 className="text-lg font-semibold text-gray-900">Background Tasks</h3>
        <p className="text-sm text-gray-600">
          {activeExecutions.length} running, {allExecutions.length} total
        </p>
      </div>

      <div className="max-h-96 overflow-y-auto">
        {allExecutions.length === 0 ? (
          <div className="p-6 text-center text-gray-500">
            <Clock className="w-8 h-8 mx-auto mb-2" />
            <p>No background tasks</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {allExecutions
              .sort(
                (a: any, b: any) =>
                  new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
              )
              .map((execution: any) => (
                <div key={execution.id} className="p-4 hover:bg-gray-50">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      {getStatusIcon(execution.status)}
                      <div>
                        <div className="font-medium text-gray-900">{execution.toolName}</div>
                        <div className="text-sm text-gray-500">
                          Started {formatDuration(execution.startTime, execution.endTime)} ago
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center space-x-2">
                      <span
                        className={`px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(execution.status)}`}
                      >
                        {execution.status}
                      </span>

                      <button
                        onClick={() => handleViewDetails(execution.id)}
                        className="text-gray-600 hover:text-gray-800 p-1"
                        title="View details"
                      >
                        <Eye className="w-4 h-4" />
                      </button>

                      {execution.status === 'running' && (
                        <button
                          onClick={() => handleCancelExecution(execution.id)}
                          className="text-red-600 hover:text-red-700 p-1"
                          title="Cancel execution"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {execution.error && (
                    <div className="mt-2 text-sm text-red-600 bg-red-50 p-2 rounded">
                      {execution.error}
                    </div>
                  )}
                </div>
              ))}
          </div>
        )}
      </div>

      {/* Details Modal */}
      {selectedExecution && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-2xl w-full max-h-[80vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold">Execution Details</h3>
                <button
                  onClick={() => setSelectedExecution(null)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6">
              {(() => {
                const execution = getBackgroundExecution(selectedExecution);
                if (!execution) return null;

                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-sm font-medium text-gray-700">Tool</label>
                        <p className="text-sm text-gray-900">{execution.toolName}</p>
                      </div>
                      <div>
                        <label className="text-sm font-medium text-gray-700">Status</label>
                        <div className="flex items-center space-x-2">
                          {getStatusIcon(execution.status)}
                          <span
                            className={`px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(execution.status)}`}
                          >
                            {execution.status}
                          </span>
                        </div>
                      </div>
                      <div>
                        <label className="text-sm font-medium text-gray-700">Duration</label>
                        <p className="text-sm text-gray-900">
                          {formatDuration(execution.startTime, execution.endTime)}
                        </p>
                      </div>
                      <div>
                        <label className="text-sm font-medium text-gray-700">Execution ID</label>
                        <p className="text-sm text-gray-900 font-mono">{execution.id}</p>
                      </div>
                    </div>

                    {execution.arguments && (
                      <div>
                        <label className="text-sm font-medium text-gray-700">Arguments</label>
                        <pre className="mt-1 text-xs bg-gray-100 p-3 rounded overflow-x-auto">
                          {JSON.stringify(execution.arguments, null, 2)}
                        </pre>
                      </div>
                    )}

                    {execution.output && execution.output.length > 0 && (
                      <div>
                        <label className="text-sm font-medium text-gray-700">
                          Output ({execution.output.length} entries)
                        </label>
                        <div className="mt-1 bg-gray-900 text-green-400 p-3 rounded max-h-64 overflow-y-auto text-xs font-mono">
                          {execution.output.map((output: any, idx: number) => (
                            <div key={idx} className="mb-1">
                              <span className="text-gray-500">
                                [{new Date(output.timestamp).toLocaleTimeString()}]
                              </span>{' '}
                              {output.content}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {execution.result && (
                      <div>
                        <label className="text-sm font-medium text-gray-700">Result</label>
                        <pre className="mt-1 text-xs bg-gray-100 p-3 rounded overflow-x-auto max-h-32">
                          {JSON.stringify(execution.result, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BackgroundTaskMonitor;
