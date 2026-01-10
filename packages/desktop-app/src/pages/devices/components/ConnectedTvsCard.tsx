import { useCallback, useEffect, useMemo, useState } from 'react';

import { Monitor, RefreshCcw } from 'lucide-react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { executeTool } from '../../../hooks/useToolsAPI';

type TvInfo = {
  id: string;
  platform?: 'androidtv' | 'roku';
  status: string;
  adbEnabled?: boolean;
  name?: string;
  ip?: string;
  port?: number;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
  appsInstalled?: string[];
  hasCrunchyroll?: boolean;
};

const resolveTvLabel = (tv: TvInfo): string => {
  return tv.name || tv.model || tv.product || tv.device || tv.id;
};

const formatLastUpdated = (value: Date | null): string => {
  if (!value) {
    return '—';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(value);
  } catch {
    return value.toLocaleTimeString();
  }
};

const formatConnectionLabel = (tv: TvInfo): string => {
  if (tv.ip) {
    return tv.port ? `${tv.ip}:${tv.port}` : tv.ip;
  }
  return tv.id;
};

export function ConnectedTvsCard() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tvs, setTvs] = useState<TvInfo[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const loadTvs = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const result = await executeTool({
        toolName: 'p1_tv',
        args: {
          action: 'list_tvs',
          includeOffline: true,
          includePackages: false,
        },
        x_aglit_tool_reason: 'UI: List connected TVs',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Unable to load TVs.');
      }

      const payload = result.data as { tvs?: TvInfo[] };
      setTvs(Array.isArray(payload.tvs) ? payload.tvs : []);
      setLastUpdated(new Date());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTvs();
  }, [loadTvs]);

  const emptyState = useMemo(() => {
    if (loading) {
      return 'Scanning for connected TVs…';
    }
    if (error) {
      return 'Unable to load TVs.';
    }
    return 'No connected TVs detected.';
  }, [error, loading]);

  return (
    <DetailSectionCard
      title="Connected TVs"
      description="Android TV (ADB) and Roku (ECP) devices on your network."
      headerRight={
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>Updated: {formatLastUpdated(lastUpdated)}</span>
          <button
            type="button"
            onClick={() => void loadTvs()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-full border border-slate-700/60 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500/70 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      }
    >
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {tvs.length === 0 ? (
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Monitor className="h-4 w-4" />
          <span>{emptyState}</span>
        </div>
      ) : (
        <div className="grid gap-3">
          {tvs.map(tv => (
            <div
              key={tv.id}
              className="flex flex-col gap-2 rounded-2xl border border-slate-800/60 bg-slate-950/50 px-4 py-3 text-sm text-slate-200 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p className="font-medium text-slate-100">{resolveTvLabel(tv)}</p>
                <p className="text-xs text-slate-500">{formatConnectionLabel(tv)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {tv.platform && (
                  <span className="rounded-full border border-slate-700/60 px-2 py-0.5 text-slate-300">
                    {tv.platform === 'androidtv' ? 'Android TV' : 'Roku'}
                  </span>
                )}
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    tv.status === 'device' || tv.status === 'online'
                      ? 'border-emerald-400/40 text-emerald-200'
                      : 'border-slate-600/60 text-slate-300'
                  }`}
                >
                  {tv.status}
                </span>
                {tv.platform === 'androidtv' && (
                  <span
                    className={`rounded-full border px-2 py-0.5 ${
                      tv.adbEnabled
                        ? 'border-sky-400/40 text-sky-200'
                        : 'border-amber-400/40 text-amber-200'
                    }`}
                  >
                    {tv.adbEnabled ? 'ADB on' : 'ADB off'}
                  </span>
                )}
                {typeof tv.hasCrunchyroll === 'boolean' && (
                  <span
                    className={`rounded-full border px-2 py-0.5 ${
                      tv.hasCrunchyroll
                        ? 'border-fuchsia-400/40 text-fuchsia-200'
                        : 'border-slate-700/60 text-slate-400'
                    }`}
                  >
                    Crunchyroll {tv.hasCrunchyroll ? 'installed' : 'missing'}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </DetailSectionCard>
  );
}
