import { type DependencySetupStatus, type ProviderSetupStatus } from '@/utils/setupChecks';
import { providerDisplayLabel } from '@/utils/provider';

import { Cpu, Loader2 } from 'lucide-react';

interface SetupStatusCardProps {
  providerStatus: ProviderSetupStatus | null;
  dependencyStatus: DependencySetupStatus | null;
  savedModel: string | null;
  isLoading: boolean;
  onOpenSetup: () => void;
  className?: string;
}

const StatusBadge = ({ ready, label }: { ready: boolean; label: string }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
      ready
        ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
        : 'border-amber-400/40 bg-amber-500/10 text-amber-100'
    }`}
  >
    <span
      className="h-2 w-2 rounded-full"
      style={{ backgroundColor: ready ? '#34d399' : '#fbbf24' }}
    ></span>
    {label}
  </span>
);

export function SetupStatusCard({
  providerStatus,
  dependencyStatus,
  savedModel,
  isLoading,
  onOpenSetup,
  className,
}: SetupStatusCardProps) {
  const providerReady = Boolean(
    providerStatus?.providerConfigured && providerStatus?.providerAuthenticated
  );
  const dependencyReady = Boolean(dependencyStatus?.summary?.allRequiredInstalled);
  const providerLabel = providerDisplayLabel(providerStatus?.provider ?? null);
  const summary = dependencyStatus?.summary;
  const requiredMissing =
    summary && summary.required > 0
      ? Math.max(summary.required - summary.requiredInstalled, 0)
      : 0;

  return (
    <section className={className}>
      <div className="flex items-center gap-2 mb-3">
        <Cpu size={16} className="text-blue-300" />
        <h4 className="text-md font-medium text-blue-100">Guided Setup</h4>
      </div>
      <div className="rounded-lg border border-blue-400/30 bg-slate-900/30 p-4 space-y-4 h-full flex flex-col">
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-sm font-medium text-blue-100">AI Provider</p>
            <p className="text-xs text-blue-100/70">
              {providerReady
                ? `${providerLabel} • CLI login complete`
                : 'Select a provider and finish the CLI login to continue.'}
            </p>
            {savedModel && (
              <p className="text-[11px] text-blue-100/50 mt-1">Default model: {savedModel}</p>
            )}
          </div>
          <StatusBadge ready={providerReady} label={providerReady ? 'Ready' : 'Needs attention'} />
        </div>

        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-sm font-medium text-blue-100">System Dependencies</p>
            <p className="text-xs text-blue-100/70">
              {dependencyReady
                ? 'All required tooling is installed.'
                : `${requiredMissing} required dependenc${requiredMissing === 1 ? 'y' : 'ies'} pending.`}
            </p>
            {summary && (
              <p className="text-[11px] text-blue-100/50 mt-1">
                Installed {summary.requiredInstalled}/{summary.required} required •{' '}
                {summary.installed}/{summary.total} total
              </p>
            )}
          </div>
          <StatusBadge ready={dependencyReady} label={dependencyReady ? 'Installed' : 'Pending'} />
        </div>

        <div className="text-xs text-blue-100/60">
          Use the guided setup to finish CLI authentication and install local tooling for livestreams,
          browsers, and remote access.
        </div>

        <button
          type="button"
          onClick={onOpenSetup}
          disabled={isLoading}
          className="mt-auto w-full inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-4 py-2 text-sm font-semibold text-cyan-100 transition hover:border-cyan-300 hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Open Guided Setup'}
        </button>
      </div>
    </section>
  );
}
