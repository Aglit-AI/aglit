import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AlertCircle, Loader2 } from 'lucide-react';
import { readStoredAccessToken } from '../hooks/useAuth';

const API_BASE = 'https://api.aglit.ai';

const buildQueryString = (params: Record<string, string | undefined>) => {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      searchParams.set(key, value);
    }
  });
  return searchParams.toString();
};

const RemoteChatPage = () => {
  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const agentId = searchParams.get('agentId');
  const domain = searchParams.get('domain') || undefined;
  const sessionId = searchParams.get('sessionId') || undefined;

  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (!agentId) {
      setError('Agent ID is required to load the chat interface.');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const token = readStoredAccessToken() || '';
    const query = buildQueryString({
      agentId,
      domain,
      sessionId,
    });

    const fetchChat = async () => {
      try {
        setLoading(true);
        setError(null);

        const response = await fetch(`${API_BASE}/chat?${query}`, {
          method: 'GET',
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          credentials: 'include',
          signal: controller.signal,
        });

        if (!response.ok) {
          const reason = await response.text().catch(() => '');
          throw new Error(
            reason || `Unable to load remote chat (${response.status} ${response.statusText})`
          );
        }

        const html = await response.text();
        setHtmlContent(html);
      } catch (err: any) {
        if (controller.signal.aborted) {
          return;
        }
        console.error('Failed to load remote chat:', err);
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load remote chat. Please verify remote access is enabled.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    fetchChat();

    return () => {
      controller.abort();
    };
  }, [agentId, domain, sessionId]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-950 via-slate-950/95 to-slate-950 text-blue-100 flex flex-col">
      <header className="flex items-center justify-between px-6 py-4 border-b border-blue-500/20 bg-slate-950/80 backdrop-blur">
        <div className="flex flex-col">
          <h1 className="text-lg font-semibold text-blue-100">Remote Chat</h1>
          <p className="text-xs text-blue-300/70">
            {agentId ? `Agent: ${agentId}` : 'No agent selected'}
          </p>
        </div>
        <button
          onClick={() => window.close()}
          className="rounded-full border border-blue-500/40 px-3 py-1 text-xs font-medium text-blue-200/90 hover:bg-blue-500/10 transition"
        >
          Close
        </button>
      </header>

      <main className="flex-1 relative">
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-blue-200/80">
            <Loader2 className="h-10 w-10 animate-spin text-blue-300" />
            <span className="text-sm">Connecting to remote chat…</span>
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-center px-6">
            <AlertCircle className="h-10 w-10 text-amber-400" />
            <div>
              <p className="text-sm font-semibold text-blue-100 mb-1">
                Unable to load remote chat
              </p>
              <p className="text-xs text-blue-200/70 max-w-md">{error}</p>
            </div>
            <button
              onClick={() => window.location.reload()}
              className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 hover:bg-blue-500/10 transition"
            >
              Retry
            </button>
          </div>
        ) : htmlContent ? (
          <iframe
            title="Remote Agent Chat"
            srcDoc={htmlContent}
            className="h-full w-full border-0"
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-blue-200/70">
            Chat content unavailable.
          </div>
        )}
      </main>
    </div>
  );
};

export default RemoteChatPage;
