import React, { useState } from 'react';

import { Activity, Eye, X } from 'lucide-react';

import { useBackgroundToolMonitoring } from '../../hooks/useToolExecution';
import BackgroundTaskMonitor from './BackgroundTaskMonitor';

interface BackgroundTaskStatusBarProps {
  agentId: string;
}

export const BackgroundTaskStatusBar: React.FC<BackgroundTaskStatusBarProps> = ({ agentId }) => {
  const [showMonitor, setShowMonitor] = useState(false);
  const { getActiveBackgroundExecutions } = useBackgroundToolMonitoring();

  const activeExecutions = getActiveBackgroundExecutions();
  const activeCount = activeExecutions.length;

  if (activeCount === 0) {
    return null; // Don't show status bar when no active tasks
  }

  return (
    <>
      {/* Status Bar */}
      <div className="fixed bottom-4 right-4 z-40">
        <div className="bg-blue-600 text-white rounded-lg shadow-lg border border-blue-700">
          <button
            onClick={() => setShowMonitor(true)}
            className="flex items-center space-x-2 px-4 py-2 hover:bg-blue-700 rounded-lg transition-colors"
          >
            <Activity className="w-4 h-4 animate-pulse" />
            <span className="text-sm font-medium">
              {activeCount} background task{activeCount > 1 ? 's' : ''} running
            </span>
            <Eye className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Modal Monitor */}
      {showMonitor && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between p-4 border-b border-gray-200">
              <h2 className="text-xl font-semibold text-gray-900">Background Tasks Monitor</h2>
              <button
                onClick={() => setShowMonitor(false)}
                className="text-gray-400 hover:text-gray-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto max-h-[calc(90vh-4rem)]">
              <BackgroundTaskMonitor agentId={agentId} />
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default BackgroundTaskStatusBar;
