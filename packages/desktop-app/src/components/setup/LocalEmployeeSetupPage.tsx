import { useEffect, useState } from 'react';

import { PROVIDER_MODELS } from '@aglit-ai/types';

import { UnmanagedEmployeeSetup } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';
import { getApiBaseUrl } from '../../config/api';
import { readLocalHostShellMetadata } from './localHostShellMetadata';
import { readLocalModelAccountMetadata } from './localModelAccountMetadata';

export function LocalEmployeeSetupPage({ ownerEmail }: { ownerEmail: string }) {
  const [metadataAvailable, setMetadataAvailable] = useState(false);
  const [hardwareDisplayName, setHardwareDisplayName] = useState('This computer');

  useEffect(() => {
    let active = true;
    setMetadataAvailable(false);
    setHardwareDisplayName('This computer');
    void readLocalHostShellMetadata(getApiBaseUrl(), ownerEmail).then(result => {
      if (active && result) setHardwareDisplayName(result.host.hardwareDisplayName);
    });
    void readLocalModelAccountMetadata(getApiBaseUrl()).then(result => {
      if (active) setMetadataAvailable(result.status === 'available');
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
        onDeviceAvailable={false}
        onSubmit={async () => {
          throw new Error('Local setup is unavailable until owner-bound configuration is ready.');
        }}
      />
      <p role="status" className="mx-auto max-w-3xl px-4 pb-8 text-sm text-neutral-600">
        {metadataAvailable
          ? 'Local model metadata is available, but owner-vault binding and setup are not ready.'
          : 'Local model metadata and owner-vault binding are unavailable. Setup is disabled.'}
      </p>
    </>
  );
}
