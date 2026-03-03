import { useTypedTranslation } from '@/i18n';

import { FormEvent, memo, useState } from 'react';

import { Key, ShieldCheck } from 'lucide-react';

import { typedApi } from '../api/desktop-api';
import { Dialog } from './Dialog';

type ResolvedReference = {
  id: string;
  slug: string;
  displayName?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  apiKeyId?: string;
  apiKeyName?: string;
};

interface AglitApiKeyAccessDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onResolved: (reference: ResolvedReference) => void;
}

export const AglitApiKeyAccessDialog = memo(function AglitApiKeyAccessDialog({
  isOpen,
  onClose,
  onResolved,
}: AglitApiKeyAccessDialogProps) {
  const { t } = useTypedTranslation();
  const [apiKey, setApiKey] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError(t('dialogs.apiKeyAccess.errors.required'));
      return;
    }

    try {
      setIsValidating(true);
      setError(null);
      const result = await typedApi.call<{
        success: boolean;
        error?: string;
        reference?: ResolvedReference;
      }>({
        method: 'POST',
        path: '/system/package-resources/resolve-api-key',
        body: { apiKey: trimmed },
      });
      if (!result?.success || !result.reference) {
        throw new Error(result?.error || t('dialogs.apiKeyAccess.errors.invalid'));
      }
      setApiKey('');
      onResolved(result.reference);
      onClose();
    } catch (resolveError) {
      setError(
        resolveError instanceof Error
          ? resolveError.message
          : t('dialogs.apiKeyAccess.errors.invalid')
      );
    } finally {
      setIsValidating(false);
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={t('dialogs.apiKeyAccess.title')} maxWidth="md">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-xs text-cyan-100">
          {t('dialogs.apiKeyAccess.description')}
        </div>

        {error ? (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-100">
            {error}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-300">
            {t('dialogs.apiKeyAccess.apiKeyLabel')}
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={event => setApiKey(event.target.value)}
            placeholder={t('dialogs.apiKeyAccess.apiKeyPlaceholder')}
            autoFocus
            disabled={isValidating}
            className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:border-slate-600"
          >
            {t('common.action.cancel')}
          </button>
          <button
            type="submit"
            disabled={!apiKey.trim() || isValidating}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-60"
          >
            {isValidating ? (
              <Key className="h-3.5 w-3.5 animate-pulse" />
            ) : (
              <ShieldCheck size={14} />
            )}
            {isValidating ? t('dialogs.apiKeyAccess.validating') : t('dialogs.apiKeyAccess.submit')}
          </button>
        </div>
      </form>
    </Dialog>
  );
});
