import { useEffect, useState } from 'react';

import { PROVIDER_MODELS } from '@aglit-ai/types';

import { UnmanagedEmployeeSetup, type UnmanagedProviderAccount } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';
import { getApiBaseUrl } from '../../config/api';
import { readLocalHostShellMetadata } from './localHostShellMetadata';
import { readLocalModelAccountMetadata } from './localModelAccountMetadata';

export function LocalEmployeeSetupPage({ ownerEmail }: { ownerEmail: string }) {
  const [metadataAvailable, setMetadataAvailable] = useState(false);
  const [hardwareDisplayName, setHardwareDisplayName] = useState('This computer');
  const [accounts, setAccounts] = useState<UnmanagedProviderAccount[]>([]);

  useEffect(() => {
    let active = true;
    setMetadataAvailable(false);
    setAccounts([]);
    setHardwareDisplayName('This computer');
    void readLocalHostShellMetadata(getApiBaseUrl(), ownerEmail).then(result => {
      if (active && result) setHardwareDisplayName(result.host.hardwareDisplayName);
    });
    void readLocalModelAccountMetadata(getApiBaseUrl(), ownerEmail).then(result => {
      if (active) {
        setMetadataAvailable(result.status === 'available');
        setAccounts(result.status === 'available'
          ? result.accounts.map(account => ({ ...account, ownerEmail: result.owner.email })) : []);
      }
    });
    return () => {
      active = false;
    };
  }, [ownerEmail]);

  return (
    <>
      <UnmanagedEmployeeSetup
        hardwareDisplayName={hardwareDisplayName}
        ownerEmail={ownerEmail}
        providerOptions={[
          { value: 'codex', label: 'Codex', models: PROVIDER_MODELS.codex.map(model => model.id) },
          { value: 'grok', label: 'Grok', models: PROVIDER_MODELS.grok.map(model => model.id) },
        ]}
        configurationAvailable={false}
        availableProviderAccounts={accounts}
        onDeviceAvailable={false}
        onSubmit={async () => {
          throw new Error('Local setup is unavailable until owner-bound configuration is ready.');
        }}
      />
      <p role="status" className="mx-auto max-w-3xl px-4 pb-8 text-sm text-neutral-600">
        {metadataAvailable
          ? 'Your protected account references are available. Employee setup is not ready yet.'
          : 'Protected account references are unavailable. Setup is disabled.'}
      </p>
    </>
  );
}
