import { PlugZap } from 'lucide-react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { ConnectedSmartHomeCard } from './ConnectedSmartHomeCard';

const SetupRow = ({ title, steps }: { title: string; steps: string[] }) => (
  <div className="rounded-2xl border border-slate-800/60 bg-slate-950/50 p-4 text-sm text-slate-200">
    <p className="text-sm font-semibold text-slate-100">{title}</p>
    <ul className="mt-2 space-y-1 text-xs text-slate-400">
      {steps.map(step => (
        <li key={step}>{step}</li>
      ))}
    </ul>
  </div>
);

export function DevicesSmartHomePanel() {
  return (
    <div className="space-y-6">
      <DetailSectionCard
        title="Home Assistant setup"
        description="Home Assistant runs locally and uses your long-lived access token."
        headerRight={
          <div className="inline-flex items-center gap-2 text-xs text-slate-400">
            <PlugZap className="h-3.5 w-3.5" />
            <span>Required for discovery + control</span>
          </div>
        }
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <SetupRow
            title="Connect integrations"
            steps={[
              'Open Home Assistant and add your device integrations',
              'Complete login or pairing for each device vendor',
              'Wait for entities to appear in the device list',
            ]}
          />
          <SetupRow
            title="Authorize the API"
            steps={[
              'Create a long-lived access token in Home Assistant',
              'Store it in the Smart Home tool configuration',
              'Use the tool to list devices and call services',
            ]}
          />
        </div>
      </DetailSectionCard>

      <ConnectedSmartHomeCard />
    </div>
  );
}
