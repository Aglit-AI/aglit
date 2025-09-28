import React from 'react';
import ReactDOM from 'react-dom';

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
  if (!isOpen) return null;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[480px] max-w-[95vw] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="relative p-6 border-b border-neutral-200 dark:border-neutral-700">
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            Agent Settings
          </h2>
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            aria-label="Close"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M12 4L4 12M4 4l8 8"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          <div>
            <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
              Agent Name
            </label>
            <input
              type="text"
              value={editingName}
              onChange={e => onNameChange(e.target.value)}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
              placeholder="Enter agent name"
            />
          </div>
        </div>

        <div className="border-t border-neutral-200 dark:border-neutral-700 px-6 py-4">
          <div className="flex items-center justify-between">
            <button
              onClick={onDelete}
              className="px-4 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/40 text-red-700 dark:text-red-400 rounded-lg text-sm font-medium transition-colors"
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
        </div>
      </div>
    </div>,
    document.body
  );
}