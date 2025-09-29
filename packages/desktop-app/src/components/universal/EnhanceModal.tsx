import React, { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import api from '../../hooks/api';

interface EnhanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemType: 'agent' | 'tool';
  itemId: string;
  itemName: string;
}

export function EnhanceModal({ isOpen, onClose, itemType, itemId, itemName }: EnhanceModalProps) {
  const [query, setQuery] = useState('');
  const [isOneShot, setIsOneShot] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;

    setIsSubmitting(true);
    try {
      // Determine which agent to use based on item type
      const agentId = itemType === 'agent' ? 'agent-builder' : 'tool-builder';

      // Build the enhancement query
      const enhancementQuery = `Enhance the ${itemType} "${itemName}" (ID: ${itemId}): ${query}`;

      // Create a new terminal session with the enhancement query
      await api.call({
        method: 'POST',
        path: '/terminal/sessions',
        body: {
          name: `Enhance ${itemName}`,
          command: 'aglit',
          args: [
            '-a', agentId,
            '--app', 'claude-cli',
            ...(isOneShot ? ['--one-shot'] : []),
            enhancementQuery
          ],
          cwd: process.cwd(),
          oneShot: isOneShot
        }
      });

      // Close modal and reset form
      onClose();
      setQuery('');
      setIsOneShot(false);
    } catch (error) {
      console.error('Failed to start enhancement session:', error);
      // You might want to show an error message to the user here
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    if (!isSubmitting) {
      onClose();
      setQuery('');
      setIsOneShot(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 max-w-2xl w-full mx-4">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-gradient-to-r from-purple-500 to-pink-500 rounded-lg">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                Enhance {itemType === 'agent' ? 'Agent' : 'Tool'}
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                {itemName}
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            disabled={isSubmitting}
            className="p-1 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 transition-colors disabled:opacity-50"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label htmlFor="enhancement-query" className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
              What would you like to enhance?
            </label>
            <textarea
              id="enhancement-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-700 resize-none"
              rows={4}
              placeholder={`Describe what you'd like to improve about this ${itemType}...`}
              disabled={isSubmitting}
              required
            />
          </div>

          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="one-shot"
              checked={isOneShot}
              onChange={(e) => setIsOneShot(e.target.checked)}
              disabled={isSubmitting}
              className="w-4 h-4 text-purple-600 bg-gray-100 border-gray-300 rounded focus:ring-purple-500 dark:focus:ring-purple-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
            />
            <label htmlFor="one-shot" className="text-sm text-neutral-700 dark:text-neutral-300">
              <span className="font-medium">One-shot enhancement</span>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                Complete the enhancement in a single session without back-and-forth interaction
              </p>
            </label>
          </div>

          <div className="flex gap-3 justify-end">
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!query.trim() || isSubmitting}
              className="px-6 py-2 text-sm font-medium text-white bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-700 hover:to-pink-700 rounded-lg transition-colors disabled:opacity-50 flex items-center gap-2"
            >
              {isSubmitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Starting...
                </>
              ) : (
                <>
                  <Sparkles size={16} />
                  Enhance
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}