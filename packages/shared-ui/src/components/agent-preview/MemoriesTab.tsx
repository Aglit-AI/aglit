/**
 * Memories tab component for displaying agent cross-session memories.
 */
import { Brain } from 'lucide-react';
import { sanitizeDisplayText } from '../../utils/sanitize';

export interface MemoriesTabProps {
  /** Cross-session memories for the agent */
  memories?: string;
  /** Additional CSS class names */
  className?: string;
}

export function MemoriesTab({ memories, className = '' }: MemoriesTabProps) {
  const safeMemories = sanitizeDisplayText(memories, 5120); // 5KB limit for memories

  return (
    <div className={className}>
      {safeMemories ? (
        <div className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
            <Brain className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-medium text-white">Agent Memories</h2>
          </div>
          <div className="p-4">
            <div className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
              {safeMemories}
            </div>
          </div>
        </div>
      ) : (
        <div className="text-center py-12">
          <Brain className="h-12 w-12 text-slate-600 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-white mb-2">No Memories</h3>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            This agent doesn't have any cross-session memories included. Memories help agents
            remember context and preferences across conversations.
          </p>
        </div>
      )}
    </div>
  );
}

export default MemoriesTab;
