import { useState } from 'react';

import { AlertTriangle, Key } from 'lucide-react';

import { Dialog } from './Dialog';

interface ApiKeyLoginDialogProps {
  isOpen: boolean;
  onSuccess: () => void;
}

export function ApiKeyLoginDialog({ isOpen, onSuccess }: ApiKeyLoginDialogProps) {
  const [apiKey, setApiKey] = useState('');
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      setError('Please enter an API key');
      return;
    }

    try {
      setValidating(true);
      setError(null);

      const response = await fetch('/chat/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ apiKey: trimmedKey }),
      });

      let responseBody: any = null;
      try {
        responseBody = await response.json();
      } catch {
        responseBody = null;
      }

      if (response.ok) {
        setApiKey('');
        onSuccess();
        return;
      }

      const messageFromServer =
        responseBody && typeof responseBody.message === 'string'
          ? responseBody.message
          : null;

      if (response.status === 401) {
        setError(messageFromServer ?? 'Invalid API key. Please check and try again.');
      } else if (response.status === 400) {
        setError(messageFromServer ?? 'Please provide a valid API key.');
      } else {
        setError(messageFromServer ?? 'Unable to create a session. Please try again.');
      }
    } catch (err) {
      console.error('API key validation error:', err);
      setError('Connection error. Please try again.');
    } finally {
      setValidating(false);
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={() => {}} title="API Key Required" showCloseButton={false}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-blue-100/80 leading-relaxed">
          This chat requires an API key to access. Please enter your API key below.
        </p>

        {error && (
          <div className="bg-red-900/30 border border-red-700/50 rounded-lg p-3">
            <div className="flex items-center gap-2 text-red-300">
              <AlertTriangle size={16} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <label className="block text-sm font-medium text-blue-200">API Key</label>
          <input
            type="password"
            placeholder="Enter your API key"
            value={apiKey}
            onChange={e => setApiKey(e.target.value)}
            className="w-full px-3 py-2 bg-slate-800/50 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 font-mono text-sm"
            autoFocus
            disabled={validating}
          />
        </div>

        <div className="flex justify-end pt-4 border-t border-blue-400/20">
          <button
            type="submit"
            disabled={!apiKey.trim() || validating}
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          >
            <Key className="h-4 w-4" />
            <span>{validating ? 'Validating...' : 'Access Chat'}</span>
          </button>
        </div>
      </form>
    </Dialog>
  );
}
