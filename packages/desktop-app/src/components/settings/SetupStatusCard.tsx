import { providerDisplayLabel } from '@/utils/provider';
import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  type SetupStepKey,
} from '@/utils/setupChecks';

import { Cpu, Loader2, Wrench } from 'lucide-react';

interface BaseCardProps {
  isLoading: boolean;
  onOpenStep: (step: SetupStepKey) => void;
  className?: string;
}

interface ProviderSetupCardProps extends BaseCardProps {
  providerStatus: ProviderSetupStatus | null;
  savedModel: string | null;
}

interface DependencySetupCardProps extends BaseCardProps {
  dependencyStatus: DependencySetupStatus | null;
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

export function ProviderSetupCard({
  providerStatus,
  savedModel,
  isLoading,
  onOpenStep,
  className,
}: ProviderSetupCardProps) {
  const providerReady = Boolean(
    providerStatus?.providerConfigured && providerStatus?.providerAuthenticated
  );
  const providerLabel = providerDisplayLabel(providerStatus?.provider ?? null);

  return (
    <section className={className}>
      <div className="rounded-lg border border-blue-400/30 bg-slate-900/30 p-3 flex flex-col">
        <div className="flex items-center gap-2 text-sm">
          <Cpu size={16} className="text-blue-300" />
          <h4 className="text-md font-medium text-blue-100">AI Provider</h4>
          <StatusBadge
              ready={providerReady}
              label={providerReady ? 'Ready' : 'Needs attention'}
            />
        </div>

        <div className="mt-2 space-y-2 text-xs">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-sm font-medium text-blue-100">
                {providerReady ? providerLabel : 'Provider not connected'}
              </p>
              <p className="text-xs text-blue-100/70">
                {providerReady
                  ? `${providerLabel} CLI login complete.`
                  : 'Select your provider and finish the CLI login to continue.'}
              </p>
              {savedModel && (
                <p className="mt-1 text-[11px] text-blue-100/50">Default model: {savedModel}</p>
              )}
            </div>

          </div>
        </div>
        <br/>

        <button
          type="button"
          onClick={() => onOpenStep('provider')}
          disabled={isLoading}
          className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-3 py-1.5 text-sm font-semibold text-cyan-100 transition hover:border-cyan-300 hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Review Provider Setup'}
        </button>
      </div>
    </section>
  );
}

export function DependencySetupCard({
  dependencyStatus,
  isLoading,
  onOpenStep,
  className,
}: DependencySetupCardProps) {
  const summary = dependencyStatus?.summary;
  const dependencyReady = Boolean(summary?.allRequiredInstalled);
  const requiredMissing =
    summary && summary.required > 0 ? Math.max(summary.required - summary.requiredInstalled, 0) : 0;

  return (
    <section className={className}>
      <div className="rounded-lg border border-blue-400/30 bg-slate-900/30 p-3 flex flex-col">
        <div className="flex items-center gap-2 text-sm">
          <Wrench size={16} className="text-blue-300" />
          <h4 className="text-md font-medium text-blue-100">System Dependencies</h4>
          <StatusBadge
              ready={dependencyReady}
              label={dependencyReady ? 'Installed' : 'Pending'}
            />
        </div>

        <div className="mt-2 space-y-2 text-xs">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-sm font-medium text-blue-100">
                {dependencyReady ? 'Dependencies up to date' : 'Setup items remaining'}
              </p>
              <p className="text-xs text-blue-100/70">
                {dependencyReady
                  ? 'Livestream, browser capture, and remote access tools are ready.'
                  : `${requiredMissing} required dependenc${requiredMissing === 1 ? 'y' : 'ies'} pending.`}
              </p>
              {summary && (
                <p className="mt-1 text-[11px] text-blue-100/50">
                  Installed {summary.requiredInstalled}/{summary.required} required •{' '}
                  {summary.installed}/{summary.total} total
                </p>
              )}
            </div>

          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpenStep('dependencies')}
          disabled={isLoading}
          className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-3 py-1.5 text-sm font-semibold text-cyan-100 transition hover:border-cyan-300 hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Open Dependency Checklist'}
        </button>
      </div>
    </section>
  );
}
