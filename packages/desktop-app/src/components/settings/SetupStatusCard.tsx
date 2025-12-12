import { getAssetPath } from '@/utils/assets';
import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  type SetupStepKey,
} from '@/utils/setupChecks';

import { getProviderLogoFile, providerDisplayLabel } from '@aglit-ai/types';
import { Cpu, Loader2, Wrench } from 'lucide-react';

import { SettingsCard, settingsCardButtonClass } from './SettingsCard';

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
  const chatProvider = providerStatus?.providerSettings?.chatProvider ?? null;
  const chatModel = providerStatus?.providerSettings?.chatModel ?? null;
  const providerLabel = providerDisplayLabel(chatProvider);
  const providerImage = getAssetPath(getProviderLogoFile(chatProvider));
  const displayModel = chatModel ?? savedModel ?? null;

  return (
    <SettingsCard
      className={className}
      icon={<Cpu size={16} className="text-blue-300" />}
      title="Chat AI Provider"
      statusSlot={
        <div className="ml-auto">
          <StatusBadge ready={providerReady} label={providerReady ? 'Ready' : 'Needs attention'} />
        </div>
      }
      bodyClassName="space-y-2 text-xs"
      footer={
        <button
          type="button"
          onClick={() => onOpenStep('provider')}
          disabled={isLoading}
          className={`${settingsCardButtonClass} border-cyan-400/40 bg-cyan-400/10 text-cyan-100 hover:border-cyan-300 hover:bg-cyan-400/20`}
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Review Provider Setup'}
        </button>
      }
    >
      <div className="flex items-center gap-3">
        <div className="h-12 w-12 rounded-lg border border-white/10 bg-white/90 p-1 flex items-center justify-center">
          <img
            src={providerImage}
            alt={providerLabel}
            className="h-full w-full object-contain rounded-md"
          />
        </div>
        <div className="flex-1">
          <p className="text-sm font-semibold text-blue-100">
            {providerReady ? providerLabel : 'Provider not connected'}
          </p>
          <p className="text-xs text-blue-100/70">
            {providerReady
              ? `${providerLabel} CLI login complete.`
              : 'Select your provider and finish the CLI login to continue.'}
          </p>
          <p className="mt-1 text-[11px] text-blue-100/60">
            Model: {displayModel || 'Default (CLI)'}
          </p>
        </div>
      </div>
    </SettingsCard>
  );
}

export function VisionProviderSetupCard({
  providerStatus,
  savedModel,
  isLoading,
  onOpenStep,
  className,
}: ProviderSetupCardProps) {
  const providerReady = Boolean(
    providerStatus?.visionProviderConfigured && providerStatus?.visionProviderAuthenticated
  );
  const visionProvider = providerStatus?.providerSettings?.visionProvider ?? null;
  const visionModel = providerStatus?.providerSettings?.visionModel ?? null;
  const providerLabel = providerDisplayLabel(visionProvider);
  const providerImage = getAssetPath(getProviderLogoFile(visionProvider));
  const displayModel = visionModel ?? savedModel ?? null;

  return (
    <SettingsCard
      className={className}
      icon={<Cpu size={16} className="text-blue-300" />}
      title="Vision AI Provider"
      statusSlot={
        <div className="ml-auto">
          <StatusBadge ready={providerReady} label={providerReady ? 'Ready' : 'Needs attention'} />
        </div>
      }
      bodyClassName="space-y-2 text-xs"
      footer={
        <button
          type="button"
          onClick={() => onOpenStep('vision-provider')}
          disabled={isLoading}
          className={`${settingsCardButtonClass} border-cyan-400/40 bg-cyan-400/10 text-cyan-100 hover:border-cyan-300 hover:bg-cyan-400/20`}
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Review Vision Setup'}
        </button>
      }
    >
      <div className="flex items-center gap-3">
        <div className="h-12 w-12 rounded-lg border border-white/10 bg-white/90 p-1 flex items-center justify-center">
          <img
            src={providerImage}
            alt={providerLabel}
            className="h-full w-full object-contain rounded-md"
          />
        </div>
        <div className="flex-1">
          <p className="text-sm font-semibold text-blue-100">
            {providerReady ? providerLabel : 'Vision provider not connected'}
          </p>
          <p className="text-xs text-blue-100/70">
            {providerReady
              ? `${providerLabel} CLI login complete.`
              : 'Select your vision provider and finish the CLI login to continue.'}
          </p>
          <p className="mt-1 text-[11px] text-blue-100/60">
            Model: {displayModel || 'Default (CLI)'}
          </p>
        </div>
      </div>
    </SettingsCard>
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
    <SettingsCard
      className={className}
      icon={<Wrench size={16} className="text-blue-300" />}
      title="System Dependencies"
      statusSlot={
        <div className="ml-auto">
          <StatusBadge ready={dependencyReady} label={dependencyReady ? 'Installed' : 'Pending'} />
        </div>
      }
      bodyClassName="space-y-2 text-xs"
      footer={
        <button
          type="button"
          onClick={() => onOpenStep('dependencies')}
          disabled={isLoading}
          className={`${settingsCardButtonClass} border-cyan-400/40 bg-cyan-400/10 text-cyan-100 hover:border-cyan-300 hover:bg-cyan-400/20`}
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Open Dependency Checklist'}
        </button>
      }
    >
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
        </div>
      </div>
    </SettingsCard>
  );
}
