import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AlertTriangle, Key } from 'lucide-react';

import { Dialog } from './Dialog';
import { getRemoteUserAuthHeaders } from '../config/api';

interface ApiKeyLoginDialogProps {
  isOpen: boolean;
  onSuccess: () => void;
}

const STORAGE_KEY = 'aglit.publicChat.apiKey';

export function ApiKeyLoginDialog({ isOpen, onSuccess }: ApiKeyLoginDialogProps) {
  const [apiKey, setApiKey] = useState('');
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasAttemptedStoredKeyRef = useRef(false);

  const remoteChatApiBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/remote-access/public/api';
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return '/remote-access/public/api';
  }, []);

  const submitApiKey = useCallback(
    async (rawKey: string, isAuto = false) => {
      const trimmedKey = rawKey.trim();
      if (!trimmedKey) {
        if (!isAuto) {
          setError('Please enter an API key');
        }
        return;
      }

      try {
        setValidating(true);
        setError(null);

        const response = await fetch(`${remoteChatApiBasePath}/sessions/auth`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getRemoteUserAuthHeaders(),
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
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.setItem(STORAGE_KEY, trimmedKey);
            }
          } catch (storageError) {
            console.warn('⚠️ Failed to persist API key to localStorage:', storageError);
          }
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
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.removeItem(STORAGE_KEY);
            }
          } catch {}
        } else if (response.status === 400) {
          setError(messageFromServer ?? 'Please provide a valid API key.');
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.removeItem(STORAGE_KEY);
            }
          } catch {}
        } else {
          setError(messageFromServer ?? 'Unable to create a session. Please try again.');
        }
      } catch (err) {
        console.error('API key validation error:', err);
        setError('Connection error. Please try again.');
      } finally {
        setValidating(false);
      }
    },
    [onSuccess, remoteChatApiBasePath]
  );

  useEffect(() => {
    if (!isOpen) {
      hasAttemptedStoredKeyRef.current = false;
      return;
    }

    if (hasAttemptedStoredKeyRef.current) {
      return;
    }

    try {
      if (typeof window === 'undefined') {
        return;
      }
      const storedKey = window.localStorage.getItem(STORAGE_KEY);
      if (storedKey && storedKey.trim()) {
        setApiKey(storedKey);
        setError(null);
        void submitApiKey(storedKey, true);
        hasAttemptedStoredKeyRef.current = true;
      } else {
        setApiKey('');
      }
    } catch (storageError) {
      console.warn('⚠️ Failed to access stored API key:', storageError);
    }
  }, [isOpen, submitApiKey]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    void submitApiKey(apiKey, false);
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
