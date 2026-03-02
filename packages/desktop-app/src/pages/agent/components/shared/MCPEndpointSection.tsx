import { useTypedTranslation } from '@/i18n';

import { UpgradePlanDialog } from '../../../../components/UpgradePlanDialog';
import { ApiKeyGenerator } from './ApiKeyGenerator';

interface MCPEndpointSectionProps {
  displayUrl: string;
  agentId: string;
  subscription: { tier: string };
  copyToClipboard: (text: string) => void;
  truncateUrl?: (url: string, length: number) => string; // Deprecated, no longer used
  variant?: 'anthropic' | 'openai';
  isLoadingSubscription?: boolean;
}

export function MCPEndpointSection({
  displayUrl,
  agentId,
  subscription,
  copyToClipboard,
  truncateUrl: _truncateUrl, // Deprecated, no longer used
  variant = 'anthropic',
  isLoadingSubscription = false,
}: MCPEndpointSectionProps) {
  const { t } = useTypedTranslation();
  // Don't show upgrade button while loading or if user has paid tier
  const showUpgradeButton =
    !isLoadingSubscription && (!subscription.tier || subscription.tier === 'free');

  if (variant === 'openai') {
    return (
      <div className="mb-4">
        <div className="flex items-center gap-2 mb-2 text-xs text-neutral-600 dark:text-slate-300">
          <span className="font-medium text-neutral-700 dark:text-slate-200">
            {t('agents.docs.apis.remoteMcpTitle')}
          </span>
          {showUpgradeButton && (
            <UpgradePlanDialog
              currentTier={subscription.tier as any}
              size="sm"
              variant="primary-light"
              className="text-xs shine-button"
            >
              {t('common.plans.upgrade')}
            </UpgradePlanDialog>
          )}
        </div>
        <div
          className="text-xs font-mono break-all bg-white border border-neutral-200 rounded px-2 py-1.5 cursor-pointer hover:bg-neutral-50 transition-colors select-none text-neutral-700 dark:text-slate-200 dark:bg-slate-950/70 dark:border-slate-700 dark:hover:bg-slate-900/60"
          onClick={() => copyToClipboard(displayUrl)}
          title={t('common.publish.clickToCopy', { url: displayUrl })}
        >
          {displayUrl}
        </div>
        <div className="flex items-center gap-2 mt-2">
          <button
            onClick={() => copyToClipboard(displayUrl)}
            className="px-2 py-0.5 text-[10px] bg-neutral-100 text-neutral-600 rounded hover:bg-neutral-200 transition-colors dark:bg-slate-800/60 dark:text-slate-300 dark:hover:bg-slate-700/70"
          >
            {t('common.publish.copyUrl')}
          </button>
          <ApiKeyGenerator
            agentId={agentId}
            variant="compact"
            defaultKeyName={`${t('agents.docs.apis.remoteMcpTitle')} - ${new Date().toLocaleString()}`}
            showFullForm={false}
          />
        </div>
      </div>
    );
  }

  // Default Anthropic variant
  return (
    <div className="mb-4">
      <div className="flex items-center gap-2 mb-2 text-xs text-neutral-600 dark:text-slate-300">
        <span className="font-medium text-neutral-700 dark:text-slate-200">
          {t('agents.docs.apis.remoteMcpTitle')}
        </span>
        {showUpgradeButton && (
          <UpgradePlanDialog
            currentTier={subscription.tier as any}
            size="sm"
            variant="primary-light"
            className="text-xs shine-button"
          >
            {t('common.plans.upgrade')}
          </UpgradePlanDialog>
        )}
      </div>
      <div
        className="text-xs font-mono break-all bg-white border border-neutral-200 rounded px-2 py-1.5 cursor-pointer hover:bg-neutral-50 transition-colors select-none text-neutral-700 dark:text-slate-200 dark:bg-slate-950/70 dark:border-slate-700 dark:hover:bg-slate-900/60"
        onClick={() => copyToClipboard(displayUrl)}
        title={t('common.publish.clickToCopy', { url: displayUrl })}
      >
        {displayUrl}
      </div>
      <div className="flex items-center gap-2 mt-2">
        <button
          onClick={() => copyToClipboard(displayUrl)}
          className="px-2 py-0.5 text-[10px] bg-neutral-100 text-neutral-600 rounded hover:bg-neutral-200 transition-colors dark:bg-slate-800/60 dark:text-slate-300 dark:hover:bg-slate-700/70"
        >
          {t('common.publish.copyUrl')}
        </button>
        <ApiKeyGenerator
          agentId={agentId}
          variant="compact"
          defaultKeyName={`${t('agents.docs.apis.remoteMcpTitle')} - ${new Date().toLocaleString()}`}
          showFullForm={false}
        />
      </div>
    </div>
  );
}
