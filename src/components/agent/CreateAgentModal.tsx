import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { X } from 'lucide-react';

import { ToolName } from '../../../shared/types/agent-types';
import { useAllTools } from '../../hooks/useUser';
import { useAgentStore } from '../../stores/agentStore';
import { useToolVisibilityStore } from '../../stores/toolVisibilityStore';
import { MCPTool } from '../../types/toolTypes';
import { getFriendlyName } from '../../utils/toolsDisplay';

interface CreateAgentModalProps {
  open: boolean;
  onClose: () => void;
}

export function CreateAgentModal({ open, onClose }: CreateAgentModalProps) {
  const { hiddenCompanies, hiddenTools } = useToolVisibilityStore();
  const { createAgent, setAgentTools, setAgentToolContext, setCurrentAgent } = useAgentStore();
  const { getAllTools, loading } = useAllTools();

  const [agentName, setAgentName] = useState('New Agent');
  const [previewTools, setPreviewTools] = useState<MCPTool[]>([]);
  const [contextualizers, setContextualizers] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const all = await getAllTools();
        const visible = all.filter(
          t => !hiddenCompanies.has(t.providerId) && !hiddenTools.has(t.name) && t.name !== 'setup'
        );
        setPreviewTools(visible);
        const defaults: Record<string, string> = {};
        visible.forEach(t => {
          defaults[t.name] = t.description || '';
        });
        setContextualizers(defaults);
        // initialize selection with all visible tools checked
        const sel: Record<string, boolean> = {};
        visible.forEach(t => {
          sel[t.name] = true;
        });
        setSelected(sel);
        setAgentName('New Agent');
      } catch (e) {
        void e;
      }
    })();
  }, [open, hiddenCompanies, hiddenTools, getAllTools]);

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const names = previewTools.filter(t => selected[t.name]).map(t => t.name);
      const agent = createAgent(agentName.trim() || 'New Agent');
      const contextsToSave = Object.fromEntries(
        Object.entries(contextualizers).filter(([k]) => names.includes(k))
      );
      setAgentTools(agent.id, names as ToolName[]);
      // Set tool contexts using the new consolidated structure
      Object.entries(contextsToSave).forEach(([toolId, context]) => {
        setAgentToolContext(agent.id, toolId as ToolName, { customDescription: context });
      });
      try {
        // Note: setAgentTools is now handled by the agent store
        // The MCP server will be updated when the agent is used
      } catch {
        /* non-fatal */
      }
      setCurrentAgent(agent.id);
      onClose();
    } finally {
      setCreating(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50">
      <div className="fixed inset-0 bg-black/80" onClick={() => !creating && onClose()} />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <div className="w-full max-w-lg rounded-2xl border border-warm-300 bg-white shadow-2xl dark:bg-dark-surface-200 dark:border-dark-surface-400">
          <div className="px-5 py-4 border-b border-warm-200 dark:border-dark-surface-300 flex items-center justify-between">
            <div className="text-base font-semibold text-warm-900 dark:text-dark-bg-800">
              Create Agent
            </div>
            <button
              onClick={onClose}
              className="p-1 rounded hover:bg-warm-200/60 dark:hover:bg-dark-surface-300/60"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
          <div className="p-5 space-y-4 max-h-[70vh] overflow-auto">
            <div>
              <label className="block text-sm text-warm-700 dark:text-dark-surface-600 mb-1">
                Agent name
              </label>
              <input
                value={agentName}
                onChange={e => setAgentName(e.target.value)}
                className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-dark-surface-100 border-warm-300 dark:border-dark-surface-400 text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                placeholder="e.g., Sales Ops Assistant"
              />
            </div>
            <div>
              <label className="block text-sm text-warm-700 dark:text-dark-surface-600 mb-1">
                Model
              </label>
              <select
                className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-dark-surface-100 border-warm-300 dark:border-dark-surface-400 text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                defaultValue="qwen2.5:7b-instruct"
              >
                <option value="qwen2.5:7b-instruct">Qwen 2.5 7B Instruct (Default)</option>
                <option value="llama3.1:8b">LLaMA 3.1 8B</option>
                <option value="llama3.1:8b-instruct-q5_0">LLaMA 3.1 8B Q5 (Balanced)</option>
                <option value="llama3.1:8b-instruct-q4_0">LLaMA 3.1 8B Q4 (Fastest)</option>
              </select>
            </div>

            <div>
              <div className="text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-2">
                Included tools
              </div>
              {loading ? (
                <div className="text-sm text-warm-600">Loading tools…</div>
              ) : previewTools.length === 0 ? (
                <div className="text-sm text-warm-600 dark:text-dark-surface-600">
                  No tools selected based on current visibility.
                </div>
              ) : (
                <div className="space-y-2">
                  {previewTools.map(t => (
                    <div
                      key={t.name}
                      className={`px-3 py-3 rounded-lg border border-warm-200 dark:border-dark-surface-300 ${selected[t.name] ? 'bg-cream-50 dark:bg-dark-surface-100' : 'bg-white/60 dark:bg-dark-surface-100/60 opacity-90'}`}
                    >
                      <div className="flex items-start gap-2 mb-2">
                        <input
                          type="checkbox"
                          checked={!!selected[t.name]}
                          onChange={() =>
                            setSelected(prev => ({ ...prev, [t.name]: !prev[t.name] }))
                          }
                          className="mt-0.5"
                          aria-label={`Include ${getFriendlyName(t.name)}`}
                        />
                        <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800">
                          {getFriendlyName(t.name)}
                        </div>
                      </div>
                      <label className="block text-xs text-warm-700 dark:text-dark-surface-600 mb-1">
                        Context
                      </label>
                      <input
                        value={contextualizers[t.name] ?? ''}
                        onChange={e =>
                          setContextualizers(prev => ({ ...prev, [t.name]: e.target.value }))
                        }
                        disabled={!selected[t.name]}
                        className="w-full px-2 py-1.5 border rounded bg-white dark:bg-dark-surface-100 border-warm-300 dark:border-dark-surface-400 text-sm disabled:opacity-60"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="px-5 py-4 border-t border-warm-200 dark:border-dark-surface-300 flex items-center justify-end gap-2">
            <button
              onClick={onClose}
              disabled={creating}
              className="px-3 py-1.5 rounded-lg text-sm border border-warm-300 dark:border-dark-surface-400 hover:bg-warm-200/60 dark:hover:bg-dark-surface-300/60"
            >
              Cancel
            </button>
            <button
              onClick={handleCreate}
              disabled={creating || loading || previewTools.length === 0}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-yellow-200 hover:bg-yellow-100 text-warm-900 border border-yellow-300 shadow disabled:opacity-60"
            >
              {creating ? 'Creating…' : 'Create Agent'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
