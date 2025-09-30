import { ApiKeyGenerator } from '../../../../../components/agents/ApiKeyGenerator';
import { UpgradePlanDialog } from '../../../../../components/universal/UpgradePlanDialog';

interface MCPEndpointSectionProps {
  displayUrl: string;
  agentId: string;
  subscription: { tier: string };
  copyToClipboard: (text: string) => void;
  truncateUrl: (url: string, length: number) => string;
  variant?: 'anthropic' | 'openai';
  isLoadingSubscription?: boolean;
}

export function MCPEndpointSection({
  displayUrl,
  agentId,
  subscription,
  copyToClipboard,
  truncateUrl,
  variant = 'anthropic',
  isLoadingSubscription = false
}: MCPEndpointSectionProps) {
  // Don't show upgrade button while loading or if user has paid tier
  const showUpgradeButton = !isLoadingSubscription && (!subscription.tier || subscription.tier === 'free');

  if (variant === 'openai') {
    return (
      <div className="mb-4">
        <div className="flex items-center gap-2 mb-2 text-xs text-neutral-600 dark:text-slate-300">
          <span className="font-medium text-neutral-700 dark:text-slate-200">MCP Endpoint</span>
          {showUpgradeButton && (
            <UpgradePlanDialog
              currentTier={subscription.tier}
              size="sm"
              variant="primary-light"
              className="text-xs shine-button"
            >
              Upgrade your plan for a permanent endpoint
            </UpgradePlanDialog>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <div
            className="text-xs font-mono break-all flex-1 bg-white border border-neutral-200 rounded px-2 py-1 cursor-pointer hover:bg-neutral-50 transition-colors select-none text-neutral-700 dark:text-slate-200 dark:bg-slate-950/70 dark:border-slate-700 dark:hover:bg-slate-900/60"
            onClick={() => copyToClipboard(displayUrl)}
            title={`Click to copy: ${displayUrl}`}
          >
            {truncateUrl(displayUrl, 50)}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              onClick={() => copyToClipboard(displayUrl)}
              className="px-2 py-1 text-xs bg-neutral-100 text-neutral-700 rounded hover:bg-neutral-200 transition-colors dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-800/70"
            >
              Copy
            </button>
            <ApiKeyGenerator
              agentId={agentId}
              variant="compact"
              defaultKeyName={`MCP Endpoint Key - ${new Date().toLocaleString()}`}
              showFullForm={false}
            />
          </div>
        </div>
        {showUpgradeButton && (
          <p className="text-xs text-neutral-500 mt-2">
            Upgrade to Pro for permanent endpoints and enhanced features.
          </p>
        )}
      </div>
    );
  }

  // Default Anthropic variant
  return (
    <div className="mb-4">
      <div className="flex items-center gap-2 mb-2 text-xs text-neutral-600 dark:text-slate-300">
        <span className="font-medium text-neutral-700 dark:text-slate-200">MCP Endpoint</span>
        {showUpgradeButton && (
          <UpgradePlanDialog
            currentTier={subscription.tier}
            size="sm"
            variant="primary-light"
            className="text-xs shine-button"
          >
            Upgrade your plan for a permanent endpoint
          </UpgradePlanDialog>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <div
          className="text-xs font-mono break-all flex-1 bg-white border border-neutral-200 rounded px-2 py-1 cursor-pointer hover:bg-neutral-50 transition-colors select-none text-neutral-700 dark:text-slate-200 dark:bg-slate-950/70 dark:border-slate-700 dark:hover:bg-slate-900/60"
          onClick={() => copyToClipboard(displayUrl)}
          title={`Click to copy: ${displayUrl}`}
        >
          {truncateUrl(displayUrl, 50)}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={() => copyToClipboard(displayUrl)}
            className="px-2 py-1 text-xs bg-neutral-100 text-neutral-700 rounded hover:bg-neutral-200 transition-colors dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-800/70"
          >
            Copy
          </button>
          <ApiKeyGenerator
            agentId={agentId}
            variant="compact"
            defaultKeyName={`MCP Endpoint Key - ${new Date().toLocaleString()}`}
            showFullForm={false}
          />
        </div>
      </div>
    </div>
  );
}
