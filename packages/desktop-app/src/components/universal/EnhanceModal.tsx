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
      // Agent Builder UUID: af7b3c4d-2e15-4a8f-9b1c-8d4e5f6a7b8c
      // Tool Builder UUID: e1b7c8d9-6059-7ec2-df50-2b8c9d0e1f2a
      const agentId = itemType === 'agent'
        ? 'af7b3c4d-2e15-4a8f-9b1c-8d4e5f6a7b8c'
        : 'e1b7c8d9-6059-7ec2-df50-2b8c9d0e1f2a';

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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up">
      <div className="relative w-full max-w-2xl bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden">
        <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
          <div className="flex-1">
            <div className="flex items-center gap-3 mb-2">
              <Sparkles className="h-6 w-6 text-cyan-300" />
              <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
                Enhance {itemType === 'agent' ? 'Agent' : 'Tool'}
              </h2>
            </div>
            <p className="text-sm text-blue-100/70">
              {itemName}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300 disabled:opacity-50"
          >
            <X className="h-6 w-6 text-blue-300" />
          </button>
        </div>

        <div className="px-8 py-6">

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label htmlFor="enhancement-query" className="block text-sm font-semibold text-blue-200 mb-2">
              What would you like to enhance?
            </label>
            <textarea
              id="enhancement-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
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
              className="w-4 h-4 text-blue-600 bg-slate-800/50 border-blue-400/30 rounded focus:ring-blue-500 focus:ring-2"
            />
            <label htmlFor="one-shot" className="text-sm text-blue-100/80">
              <span className="font-medium">One-shot enhancement</span>
              <p className="text-xs text-blue-100/60 mt-1">
                Complete the enhancement in a single session without back-and-forth interaction
              </p>
            </label>
          </div>

          <div className="flex gap-3 justify-end pt-4 border-t border-blue-400/20">
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!query.trim() || isSubmitting}
              className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50"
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
    </div>
  );
}