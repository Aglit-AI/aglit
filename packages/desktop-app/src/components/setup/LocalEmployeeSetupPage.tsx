import { useEffect, useRef, useState } from 'react';

import { PROVIDER_MODELS } from '@aglit-ai/types';

import { UnmanagedEmployeeSetup } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';
import { getApiBaseUrl } from '../../config/api';
import { getCustomerSetupBridge, type CustomerSetupState } from './customerSetupBridge';
import { mapUnmanagedDraftToLocalGuestInput } from './local-guest-ui-contract';
import { CustomerVmSetup } from './CustomerVmSetup';
import { readLocalHostShellMetadata } from './localHostShellMetadata';

export function LocalEmployeeSetupPage({ ownerEmail }: { ownerEmail: string }) {
  const [state, setState] = useState<CustomerSetupState | null>(null);
  const [hardwareDisplayName, setHardwareDisplayName] = useState('This computer');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Loading your local setup…');
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setState(null);
    setHardwareDisplayName('This computer');
    setError(null);
    setStatus('Loading your local setup…');
    void readLocalHostShellMetadata(getApiBaseUrl(), ownerEmail).then(result => {
      if (generation.current === current && result) setHardwareDisplayName(result.host.hardwareDisplayName);
    });
    const bridge = getCustomerSetupBridge();
    if (!bridge) {
      setStatus('Local setup is unavailable in this window. Open setup in the installed app.');
    } else {
      void bridge.getState().then(result => {
        if (generation.current !== current) return;
        if (result.ownerEmail.toLowerCase() !== ownerEmail.toLowerCase()) {
          throw new Error('Sign in again to load your local setup.');
        }
        setState(result);
        setStatus(result.setup ? 'Configuration saved. VM setup and activation are separate steps.' : 'Connect your model account, then save your VM configuration.');
      }).catch(() => {
        if (generation.current === current) setError('Your local setup could not be loaded. Sign in again and reopen setup.');
      });
    }
    return () => { generation.current++; };
  }, [ownerEmail]);

  const bridge = getCustomerSetupBridge();
  const authorized = Boolean(state && state.ownerEmail.toLowerCase() === ownerEmail.toLowerCase());
  const configurationEditable = state?.vm.runtime?.state === 'stopped';
  async function openMyDevices() {
    if (!bridge || !authorized || busy || typeof bridge.openDevices !== 'function')
      throw new Error('Your devices are unavailable in this window.');
    const current = generation.current;
    setError(null);
    setBusy(true);
    try {
      await bridge.openDevices();
    } catch {
      throw new Error('Your devices could not be opened. Check your sign-in and try again.');
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }

  return (
    <>
      <div className="mx-auto max-w-3xl px-4 pt-8 text-sm">
        {([{ provider: 'codex', source: 'existing-login', label: 'Use existing Codex login' },
          { provider: 'codex', source: 'new-login', label: 'Sign in to Codex' },
          { provider: 'grok', source: 'existing-login', label: 'Use existing Grok login' },
          { provider: 'gemini', source: 'existing-login', label: 'Use existing Gemini CLI login' },
          { provider: 'claude', source: 'existing-login', label: 'Use existing Claude Code login' }] as const).map(({ provider, source, label }) => (
        <button key={provider + source} type="button" disabled={busy || !authorized || !bridge}
          className="mr-3 rounded-lg border border-neutral-300 px-4 py-2 disabled:opacity-50"
          onClick={async () => {
            if (!bridge || busy || !authorized) return;
            const current = generation.current;
            setBusy(true);
            setError(null);
            try {
              await bridge.connectProvider({ provider, source });
              const result = await bridge.getState();
              if (generation.current !== current) return;
              if (result.ownerEmail.toLowerCase() !== ownerEmail.toLowerCase()) throw new Error('Owner changed');
              setState(result);
              setStatus('Model account connected. Choose the account below and save your configuration.');
            } catch {
              if (generation.current === current) setError(source === 'existing-login' ? 'No reusable login was found in the supported local CLI credential file or macOS Keychain entry, or import was cancelled. Approve CLI Keychain access if prompted. Custom credential folders and desktop-app credential stores are not supported.' : 'The model account could not be connected. Complete sign-in and try again.');
            } finally {
              setBusy(false);
            }
          }}>
          {busy ? 'Please wait…' : label}
        </button>
        ))}
        <button type="button" disabled={busy || !authorized || typeof bridge?.openDevices !== 'function'}
          className="ml-3 rounded-lg border border-neutral-300 px-4 py-2 disabled:opacity-50"
          onClick={() => {
            const current = generation.current;
            void openMyDevices().catch(() => {
              if (generation.current === current) setError('Your devices could not be opened. Check your sign-in and try again.');
            });
          }}>
          Open my devices
        </button>
      </div>
      {authorized && state && !configurationEditable && <p role="status"
        className="mx-auto max-w-3xl px-4 pt-4 text-sm text-neutral-600">
        Stop the VM runtime before changing its employee configuration. You can still open your devices above.
      </p>}
      <fieldset disabled={busy || !configurationEditable} className="min-w-0">
      <UnmanagedEmployeeSetup
        key={ownerEmail}
        hardwareDisplayName={hardwareDisplayName}
        ownerEmail={ownerEmail}
        providerOptions={[
          { value: 'codex', label: 'Codex', models: PROVIDER_MODELS.codex.map(model => model.id) },
          { value: 'grok', label: 'Grok through Codex', models: PROVIDER_MODELS.grok.map(model => model.id) },
          { value: 'gemini', label: 'Gemini through Codex', models: PROVIDER_MODELS.gemini.map(model => model.id) },
          { value: 'claude', label: 'Claude Code', models: PROVIDER_MODELS.claude.map(model => model.id) },
        ]}
        configurationAvailable={authorized && Boolean(state?.configurationAvailable) && configurationEditable && !busy}
        availableProviderAccounts={authorized ? state?.accounts ?? [] : []}
        onDeviceAvailable={false}
        onConnectExistingDevices={authorized && typeof bridge?.openDevices === 'function' ? openMyDevices : undefined}
        configurationOnly
        maxProviderAccounts={1}
        skillImportAvailable={false}
        submitting={busy}
        onSubmit={async draft => {
          if (!configurationEditable) throw new Error('Stop the VM runtime before changing configuration.');
          if (!bridge || !authorized || !state?.configurationAvailable || busy) throw new Error('Local configuration is unavailable.');
          if (!['codex', 'grok', 'gemini', 'claude'].includes(draft.provider) || draft.providerAccountIds.length !== 1) throw new Error('Choose one connected account for this VM.');
          if (draft.executionTarget !== 'vm') throw new Error('This setup supports a virtual machine only.');
          const input = mapUnmanagedDraftToLocalGuestInput(draft);
          const current = generation.current;
          setBusy(true);
          setError(null);
          try {
            await bridge.saveConfiguration(input);
            const result = await bridge.getState();
            if (generation.current !== current) return;
            if (result.ownerEmail.toLowerCase() !== ownerEmail.toLowerCase()) throw new Error('Owner changed');
            setState(result);
            setStatus('Configuration saved. Your VM has not been created or activated by this action.');
          } catch {
            throw new Error('Configuration could not be saved. Check your signed-in account and try again.');
          } finally {
            setBusy(false);
          }
        }}
      />
      </fieldset>
      {authorized && state && bridge && (
        <CustomerVmSetup state={state} bridge={bridge} ownerEmail={ownerEmail}
          onState={setState} busy={busy} onBusy={setBusy} />
      )}
      <p role="status" className="mx-auto max-w-3xl px-4 pb-4 text-sm text-neutral-600">{status}</p>
      {error && <p role="alert" className="mx-auto max-w-3xl px-4 pb-8 text-sm text-red-700">{error}</p>}
    </>
  );
}
