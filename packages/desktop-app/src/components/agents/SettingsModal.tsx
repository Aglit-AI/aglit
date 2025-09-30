import React from 'react';
import { Dialog } from '../universal/Dialog';
import { GradientButton } from '../universal/GradientButton';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingName: string;
  onNameChange: (name: string) => void;
  onSave: () => void;
  onDelete: () => void;
  canSave: boolean;
}

export function SettingsModal({
  isOpen,
  onClose,
  editingName,
  onNameChange,
  onSave,
  onDelete,
  canSave,
}: SettingsModalProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Agent Settings"
      maxWidth="sm"
    >
      {/* Content */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-blue-100/80 mb-2">
          Agent Name
        </label>
        <input
          type="text"
          value={editingName}
          onChange={e => onNameChange(e.target.value)}
          className="w-full px-3 py-2 border border-blue-400/30 rounded-lg focus:ring-2 focus:ring-cyan-400 focus:border-cyan-400 text-sm text-blue-100 bg-slate-900/50 placeholder:text-blue-200/30"
          placeholder="Enter agent name"
        />
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between pt-4 border-t border-blue-400/20">
        <button
          onClick={onDelete}
          className="px-4 py-2 bg-red-900/20 hover:bg-red-900/40 text-red-400 rounded-lg text-sm font-medium transition-colors border border-red-500/30"
        >
          Delete Agent
        </button>
        <GradientButton
          onClick={onSave}
          disabled={!canSave}
          variant="primary-light"
          className="px-4 py-2"
        >
          Save
        </GradientButton>
      </div>
    </Dialog>
  );
}