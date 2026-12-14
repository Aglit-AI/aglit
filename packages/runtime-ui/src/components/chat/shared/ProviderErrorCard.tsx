import { memo, useState, type ReactNode } from 'react';

import { getProviderLogoFile, normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import { AlertTriangle, ChevronDown, Gauge, KeyRound } from 'lucide-react';

import { getAssetPath } from '../../../utils/assets';
import { aglitRefusalCode, reportsServerFault } from './providerErrorText';

export type ProviderErrorKind = 'error' | 'quota' | 'account';

const PROVIDER_ERROR_EVENT_TYPES = new Set(['provider_error', 'provider_quota_exceeded']);
const AUTH_HINT = /\b(401|403|unauthori[sz]ed|unauthenticated|invalid api key|token expired|verif(y|ication)|sign in again)\b/i;

/** Assistant rows written for a failed model turn (live event or persisted timeline entry). */
export const getProviderErrorMetadata = (
  metadata: Record<string, unknown> | null | undefined
): { eventType: string; provider: string | null; model: string | null } | null => {
  const eventType = typeof metadata?.providerEventType === 'string' ? metadata.providerEventType : null;
  if (!eventType || !PROVIDER_ERROR_EVENT_TYPES.has(eventType)) return null;
  return {
    eventType,
    provider: typeof metadata?.provider === 'string' ? metadata.provider : null,
    model: typeof metadata?.model === 'string' ? metadata.model : null,
  };
};

export const resolveProviderErrorKind = (eventType: string, message: string): ProviderErrorKind =>
  AUTH_HINT.test(message) && !reportsServerFault(message) && !aglitRefusalCode(message) ? 'account' : eventType === 'provider_quota_exceeded' ? 'quota' : 'error';

const KIND_ICON = { error: AlertTriangle, quota: Gauge, account: KeyRound } as const;

const titleFor = (kind: ProviderErrorKind, label: string) =>
  kind === 'quota'
    ? `${label} usage limit reached`
    : kind === 'account'
      ? `${label} account needs attention`
      : `${label} couldn't respond`;

/** Drops the "Codex error:" style prefix the backend adds, so the detail reads on its own. */
const stripProviderPrefix = (message: string) =>
  message.trim().replace(/^[\w .-]{1,32} error:\s*/i, '').replace(/\n{2,}/g, '\n');

export const ProviderErrorCard = memo(function ProviderErrorCard({
  provider,
  model,
  kind,
  message,
  actions,
  className = '',
}: {
  provider: string | null;
  model?: string | null;
  kind: ProviderErrorKind;
  message: string;
  actions?: ReactNode;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const normalized = normalizeProviderInput(provider ?? undefined) ?? null;
  const label = (normalized ? providerDisplayLabel(normalized) : provider?.trim()) || 'The model';
  const [logoFailed, setLogoFailed] = useState(false);
  const logo = normalized && !logoFailed ? getAssetPath(getProviderLogoFile(normalized)) : null;
  const Icon = KIND_ICON[kind];
  const detail = stripProviderPrefix(message);
  const long = detail.length > 180 || detail.includes('\n');
  const accent =
    kind === 'error'
      ? 'text-destructive bg-destructive/10 ring-destructive/20'
      : 'text-warning bg-warning/10 ring-warning/25';

  return (
    <div
      role="alert"
      className={`w-full max-w-xl overflow-hidden rounded-xl border border-border/80 bg-card text-card-foreground shadow-sm ${className}`}
    >
      <div className="flex items-start gap-3 px-3.5 py-3">
        <span className="relative mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40">
          {logo ? (
            <img src={logo} alt="" className="h-[18px] w-[18px] object-contain" onError={() => setLogoFailed(true)} />
          ) : (
            <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
          )}
          <span
            className={`absolute -bottom-1 -right-1 inline-flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-card ${accent}`}
          >
            <Icon className="h-2.5 w-2.5" aria-hidden />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <p className="text-sm font-medium text-foreground">{titleFor(kind, label)}</p>
            {model ? <span className="truncate text-[11px] text-muted-foreground">{model}</span> : null}
          </div>
          {detail ? (
            <p
              className={`mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground ${
                long && !expanded ? 'line-clamp-2' : ''
              }`}
            >
              {detail}
            </p>
          ) : null}
          {long ? (
            <button
              type="button"
              onClick={() => setExpanded(value => !value)}
              className="mt-1 inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-medium text-muted-foreground transition hover:text-foreground"
            >
              {expanded ? 'Show less' : 'Show details'}
              <ChevronDown className={`h-3 w-3 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            </button>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="flex flex-wrap justify-end gap-2 border-t border-border/60 bg-muted/20 px-3.5 py-2">
          {actions}
        </div>
      ) : null}
    </div>
  );
});

export const providerErrorActionClass = (primary = false) =>
  primary
    ? 'inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-foreground px-2.5 py-1.5 text-xs font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'
    : 'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50';
