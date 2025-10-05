import { Sparkles, X } from 'lucide-react';
import React, { useState } from 'react';
import ReactDOM from 'react-dom';

import { GradientButton } from '../../../../components/GradientButton';

interface AgentCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateAgent: (data: { name: string; description: string }) => void;
  isCreating?: boolean;
}

export function AgentCreateModal({
  isOpen,
  onClose,
  onCreateAgent,
  isCreating = false,
}: AgentCreateModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim() && description.trim()) {
      onCreateAgent({ name: name.trim(), description: description.trim() });
    }
  };

  const handleClose = () => {
    setName('');
    setDescription('');
    onClose();
  };

  const canSave = name.trim().length > 0 && description.trim().length > 0;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
      onClick={handleClose}
    >
      <div
        className="relative w-[480px] max-w-[95vw] bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <Sparkles className="h-6 w-6 text-cyan-300" />
            <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
              Create New Agent
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
            aria-label="Close"
          >
            <X className="h-6 w-6 text-blue-300" />
          </button>
        </div>

        {/* Modal Content */}
        <form onSubmit={handleSubmit} className="px-8 py-6 space-y-6">
          <div>
            <label
              htmlFor="agent-name"
              className="block text-sm font-semibold text-blue-200 mb-2"
            >
              Agent Name
            </label>
            <input
              id="agent-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter agent name..."
              className="w-full px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20"
              autoFocus
            />
          </div>

          <div>
            <label
              htmlFor="agent-description"
              className="block text-sm font-semibold text-blue-200 mb-2"
            >
              Description
            </label>
            <textarea
              id="agent-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what this agent does..."
              rows={3}
              className="w-full px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
            />
          </div>

          {/* Modal Footer */}
          <div className="flex justify-end gap-3 pt-4 border-t border-blue-400/20">
            <button
              type="button"
              onClick={handleClose}
              className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
              disabled={isCreating}
            >
              Cancel
            </button>
            <GradientButton
              type="submit"
              disabled={!canSave || isCreating}
              variant="primary"
            >
              {isCreating ? 'Creating...' : 'Create Agent'}
            </GradientButton>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
