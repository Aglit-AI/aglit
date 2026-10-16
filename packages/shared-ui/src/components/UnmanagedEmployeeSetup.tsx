import { type FormEvent, useState } from 'react';

import { DEFAULT_AGLIT_MODEL, PROVIDER_MODELS, type Provider } from '@aglit-ai/types';

export type UnmanagedProviderAccount = {
  id: string;
  provider: 'codex' | 'grok' | 'gemini' | 'claude';
  models: string[];
  label: string;
  ownerEmail: string;
};

export type UnmanagedEmployeeSetupDraft = {
  executionTarget: 'vm' | 'host';
  employeeDisplayName: string;
  ownerEmail: string;
  invitedEmails: string[];
  provider: Provider;
  model: string;
  providerAccountIds: string[];
  systemPrompt: string;
  skillFiles: File[];
  sharedFolders: string[];
};

export type UnmanagedEmployeeDeviceChoice = UnmanagedEmployeeSetupDraft['executionTarget'] | 'none';

export type UnmanagedEmployeeSetupProps = {
  hardwareDisplayName: string;
  ownerEmail: string;
  initialExecutionTarget?: UnmanagedEmployeeDeviceChoice;
  onDeviceAvailable?: boolean;
  providerOptions: { value: Provider; label: string; models?: string[] }[];
  availableProviderAccounts?: UnmanagedProviderAccount[];
  initialProviderAccountIds?: string[];
  configurationAvailable?: boolean;
  onSubmit: (draft: UnmanagedEmployeeSetupDraft) => Promise<void>;
  onConnectExistingDevices?: () => Promise<void>;
  onChooseSharedFolders?: () => Promise<string[]>;
  submitting?: boolean;
  configurationOnly?: boolean;
  maxProviderAccounts?: number;
  skillImportAvailable?: boolean;
};

export function UnmanagedEmployeeSetup({
  hardwareDisplayName,
  ownerEmail,
  initialExecutionTarget = 'vm',
  onDeviceAvailable = false,
  providerOptions,
  availableProviderAccounts = [],
  initialProviderAccountIds = [],
  configurationAvailable = false,
  onSubmit,
  onConnectExistingDevices,
  onChooseSharedFolders,
  submitting = false,
  configurationOnly = false,
  maxProviderAccounts = Number.POSITIVE_INFINITY,
  skillImportAvailable = true,
}: UnmanagedEmployeeSetupProps) {
  const [executionTarget, setExecutionTarget] =
    useState<UnmanagedEmployeeDeviceChoice>(initialExecutionTarget);
  const [employeeDisplayName, setEmployeeDisplayName] = useState('');
  const [invitedEmails, setInvitedEmails] = useState('');
  const [providerAccountIds, setProviderAccountIds] = useState<string[]>(initialProviderAccountIds);
  const [accountToAdd, setAccountToAdd] = useState('');
  const [modelOverride, setModelOverride] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [skillFiles, setSkillFiles] = useState<File[]>([]);
  const [sharedFolders, setSharedFolders] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const supportedProviders = providerOptions.filter(
    option => option.value === 'codex' || option.value === 'grok'
  );
  const ownerAccounts = availableProviderAccounts.filter(
    account =>
      account.ownerEmail.toLowerCase() === ownerEmail.toLowerCase() &&
      supportedProviders.some(option => option.value === account.provider)
  );
  const selectedAccounts = ownerAccounts.filter(account => providerAccountIds.includes(account.id));
  const registeredProviders = supportedProviders.filter(option =>
    selectedAccounts.some(account => account.provider === option.value)
  );
  const modelOptions = registeredProviders.flatMap(option => {
    const registeredModels = new Set(
      selectedAccounts
        .filter(account => account.provider === option.value)
        .flatMap(account => account.models)
    );
    const offeredModels = new Set(option.models ?? []);
    return PROVIDER_MODELS[option.value]
      .filter(model => registeredModels.has(model.id) && offeredModels.has(model.id) &&
        selectedAccounts.filter(account => account.provider === option.value)
          .every(account => account.models.includes(model.id)))
      .map(model => ({ provider: option.value, model: model.id, label: option.label }));
  });
  const defaultModel =
    modelOptions.find(
      option => option.provider === 'codex' && option.model === DEFAULT_AGLIT_MODEL
    ) ??
    modelOptions.find(option => option.provider === 'codex') ??
    modelOptions.find(option => option.provider === 'grok' && option.model === 'grok-4.6') ??
    modelOptions[0];
  const chosenModel =
    modelOptions.find(option => `${option.provider}:${option.model}` === modelOverride) ??
    defaultModel;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (executionTarget === 'none') return;
    if (executionTarget === 'host' && !onDeviceAvailable) {
      setError('On Device requires a verified local runtime with Anywhere Access off.');
      return;
    }
    if (!configurationAvailable || !selectedAccounts.length || !chosenModel) {
      setError('Owner-bound provider accounts and local configuration must be ready before setup.');
      return;
    }
    if (selectedAccounts.length > maxProviderAccounts) {
      setError(`Select no more than ${maxProviderAccounts} model account(s) for this setup.`);
      return;
    }
    if (skillFiles.length && !skillImportAvailable) {
      setError('Skill import is not supported during configuration. Remove the files to continue.');
      return;
    }
    const emails = invitedEmails
      .split(/[\s,;]+/)
      .map(email => email.trim())
      .filter(Boolean);
    if (emails.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      setError('Enter valid email addresses, separated by commas.');
      return;
    }
    const trimmedEmployeeName = employeeDisplayName.trim();
    if (!trimmedEmployeeName) {
      setError('Employee display name is required.');
      return;
    }
    if (trimmedEmployeeName.toLowerCase() === hardwareDisplayName.trim().toLowerCase()) {
      setError('Employee display name must be different from the computer name.');
      return;
    }
    try {
      await onSubmit({
        executionTarget,
        employeeDisplayName: trimmedEmployeeName,
        ownerEmail,
        invitedEmails: [...new Set(emails.map(email => email.toLowerCase()))],
        provider: chosenModel.provider,
        model: chosenModel.model,
        providerAccountIds: selectedAccounts.map(account => account.id),
        systemPrompt: systemPrompt.trim(),
        skillFiles,
        sharedFolders: onChooseSharedFolders ? sharedFolders : [],
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Setup could not be saved. Try again.');
    }
  }

  async function handleConnectExistingDevices() {
    if (!onConnectExistingDevices) return;
    setError(null);
    try {
      await onConnectExistingDevices();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not connect devices. Try again.');
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 text-neutral-900 sm:px-8 sm:py-12">
      <div className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm sm:p-8">
        <header className="mb-8">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-neutral-700">
              Device setup
            </p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              Set up your employee
            </h1>
            <p className="mt-2 text-sm text-neutral-600">
              Choose a device, then configure your virtual employee.
            </p>
            <p
              role="status"
              className="mt-3 inline-flex rounded-full border border-neutral-300 bg-neutral-50 px-3 py-1 text-xs font-medium text-neutral-800"
            >
              Local only · Anywhere Access off
            </p>
          </div>
        </header>
        <form onSubmit={handleSubmit} className="space-y-6">
          <fieldset className="space-y-3">
            <legend className="mb-3 font-semibold">
              What device would you like your virtual employee to control?
            </legend>
            <label
              className={`flex cursor-pointer gap-3 rounded-xl border p-4 transition ${executionTarget === 'vm' ? 'border-black bg-neutral-50' : 'border-black/15 bg-white hover:border-black/35'}`}
            >
              <input
                type="radio"
                name="executionTarget"
                value="vm"
                checked={executionTarget === 'vm'}
                onChange={() => setExecutionTarget('vm')}
                className="mt-1 accent-black"
              />
              <span>
                <span className="block text-sm font-semibold">
                  Virtual Machine{' '}
                  <span className="font-normal text-neutral-500">(recommended)</span>
                </span>
                <span className="mt-1 block text-xs text-neutral-600">
                  Run on a separate, same-OS local guest. This is the default; Anywhere Access stays
                  off.
                </span>
              </span>
            </label>
            <label
              className={`flex cursor-pointer gap-3 rounded-xl border p-4 transition ${executionTarget === 'host' ? 'border-black bg-neutral-50' : 'border-black/15 bg-white hover:border-black/35'}`}
            >
              <input
                type="radio"
                name="executionTarget"
                value="host"
                disabled={!onDeviceAvailable}
                checked={executionTarget === 'host'}
                onChange={() => setExecutionTarget('host')}
                className="mt-1 accent-black"
              />
              <span>
                <span className="block text-sm font-semibold">
                  On Device <span className="font-normal text-neutral-500">(not isolated)</span>
                </span>
                <span className="mt-1 block text-xs text-neutral-600">
                  Run the same employee configuration with the existing agent on this computer. This
                  does not provide guest isolation.
                </span>
              </span>
            </label>
            <label
              className={`flex cursor-pointer gap-3 rounded-xl border p-4 transition ${executionTarget === 'none' ? 'border-black bg-neutral-50' : 'border-black/15 bg-white hover:border-black/35'}`}
            >
              <input
                type="radio"
                name="executionTarget"
                value="none"
                checked={executionTarget === 'none'}
                onChange={() => setExecutionTarget('none')}
                className="mt-1 accent-black"
              />
              <span>
                <span className="block text-sm font-semibold">None</span>
                <span className="mt-1 block text-xs text-neutral-600">
                  Sign in and connect to your other devices. Do not start a local employee.
                </span>
              </span>
            </label>
            {executionTarget === 'host' && (
              <p
                role="status"
                className="rounded-lg border border-black/20 bg-neutral-100 px-4 py-3 text-xs font-medium text-black"
              >
                On Device is not isolated. Only choose this when you intend to run the agent on this
                computer; setup never falls back to it automatically. The host's existing Anywhere
                Access setting is not changed.
              </p>
            )}
            {executionTarget === 'host' && !onDeviceAvailable && (
              <p className="text-xs font-medium text-neutral-700">
                On Device setup is unavailable until the host confirms its local runtime is ready
                and Anywhere Access is off.
              </p>
            )}
          </fieldset>
          {executionTarget === 'none' ? (
            <section className="space-y-4 border-t border-neutral-200 pt-6">
              <h2 className="text-lg font-semibold">Connect your existing devices</h2>
              <p className="text-sm text-neutral-600">
                Sign in with your Aglit account to use devices you already own. This choice does not
                create or start a local guest, change this computer's agent, or enable Anywhere
                Access.
              </p>
              <button
                type="button"
                disabled={!onConnectExistingDevices || submitting}
                onClick={() => void handleConnectExistingDevices()}
                className="rounded-lg bg-neutral-950 px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950 disabled:opacity-50"
              >
                Sign in to connect devices
              </button>
              {!onConnectExistingDevices && (
                <p className="text-xs text-neutral-600">Sign-in is unavailable in this host.</p>
              )}
              {error && (
                <p role="alert" className="text-sm text-red-700">
                  {error}
                </p>
              )}
            </section>
          ) : (
            <>
              <section className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-medium">
                  Employee name
                  <input
                    required
                    value={employeeDisplayName}
                    onChange={event => setEmployeeDisplayName(event.target.value)}
                    placeholder="e.g. Research assistant"
                    className="mt-2 w-full rounded-lg border border-black/15 focus:border-black/35 focus:outline-none focus:ring-2 focus:ring-black/10 px-3 py-2.5 text-sm"
                  />
                </label>
                <div className="text-sm font-medium">
                  Computer name
                  <div className="mt-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2.5 font-normal text-neutral-600">
                    {hardwareDisplayName}
                  </div>
                  <p className="mt-1 text-xs font-normal text-neutral-500">
                    The device name remains separate from the employee name.
                  </p>
                </div>
              </section>
              <section className="space-y-4 border-t border-neutral-200 pt-6">
                <h2 className="font-semibold">People</h2>
                <label className="block text-sm font-medium">
                  Owner / requester email
                  <input
                    readOnly
                    value={ownerEmail}
                    className="mt-2 w-full rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2.5 text-sm text-neutral-600"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Additional email addresses{' '}
                  <span className="font-normal text-neutral-500">(optional)</span>
                  <textarea
                    value={invitedEmails}
                    onChange={event => setInvitedEmails(event.target.value)}
                    rows={2}
                    placeholder="person@example.com, teammate@example.com"
                    className="mt-2 w-full rounded-lg border border-black/15 focus:border-black/35 focus:outline-none focus:ring-2 focus:ring-black/10 px-3 py-2.5 text-sm"
                  />
                </label>
                <p className="text-xs text-neutral-600">
                  These addresses are setup intent only. Adding them does not grant access or send
                  invitations.
                </p>
              </section>
              <section className="space-y-4 border-t border-neutral-200 pt-6">
                <h2 className="font-semibold">Agent configuration</h2>
                <div className="space-y-3 rounded-xl border border-neutral-200 p-4">
                  <h3 className="text-sm font-semibold">Owner-bound provider accounts</h3>
                  <p className="text-xs text-neutral-600">
                    Select protected vault entries for this setup. Credentials never enter this
                    form. Codex uses the authenticated Aglit local gateway; direct provider sign-in
                    is not used.
                  </p>
                  {selectedAccounts.map(account => (
                    <div
                      key={account.id}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      <span>
                        {account.provider === 'codex' ? 'Codex' : 'Grok'} · {account.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setProviderAccountIds(ids => ids.filter(id => id !== account.id));
                          setModelOverride('');
                        }}
                        className="rounded-lg border border-neutral-300 px-3 py-1.5 hover:bg-neutral-50"
                        aria-label={`Remove ${account.label} from setup`}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <select
                      aria-label="Owner vault account"
                      disabled={selectedAccounts.length >= maxProviderAccounts}
                      value={accountToAdd}
                      onChange={event => setAccountToAdd(event.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">Choose an existing vault account</option>
                      {ownerAccounts
                        .filter(account => !providerAccountIds.includes(account.id))
                        .map(account => (
                          <option key={account.id} value={account.id}>
                            {account.provider === 'codex' ? 'Codex' : 'Grok'} · {account.label}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!accountToAdd || !configurationAvailable || selectedAccounts.length >= maxProviderAccounts}
                      onClick={() => {
                        if (selectedAccounts.length < maxProviderAccounts && ownerAccounts.some(account => account.id === accountToAdd)) {
                          setProviderAccountIds(ids => [...ids, accountToAdd]);
                          setAccountToAdd('');
                          setModelOverride('');
                        }
                      }}
                      className="rounded-lg border border-neutral-300 px-3 py-2 text-sm font-medium disabled:opacity-50"
                    >
                      Add account
                    </button>
                  </div>
                  {!configurationAvailable && (
                    <p role="status" className="text-xs text-amber-800">
                      Protected owner vault binding and local configuration are not available yet.
                      Setup is disabled.
                    </p>
                  )}
                </div>
                <label className="block text-sm font-medium">
                  Model
                  <select
                    value={
                      modelOverride &&
                      chosenModel &&
                      `${chosenModel.provider}:${chosenModel.model}` === modelOverride
                        ? modelOverride
                        : ''
                    }
                    onChange={event => setModelOverride(event.target.value)}
                    disabled={!modelOptions.length}
                    className="mt-2 w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 text-sm disabled:opacity-50"
                  >
                    <option value="">
                      {defaultModel
                        ? `Default · ${defaultModel.model}`
                        : 'Add a registered provider account'}
                    </option>
                    {modelOptions.map(option => (
                      <option
                        key={`${option.provider}:${option.model}`}
                        value={`${option.provider}:${option.model}`}
                      >
                        {option.label} · {option.model}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  Agent system prompt{' '}
                  <span className="font-normal text-neutral-500">(optional)</span>
                  <textarea
                    value={systemPrompt}
                    onChange={event => setSystemPrompt(event.target.value)}
                    rows={5}
                    placeholder="Describe what this employee should do…"
                    className="mt-2 w-full rounded-lg border border-black/15 focus:border-black/35 focus:outline-none focus:ring-2 focus:ring-black/10 px-3 py-2.5 text-sm"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Import skills <span className="font-normal text-neutral-500">(optional)</span>
                  <input
                    type="file"
                    disabled={!skillImportAvailable}
                    multiple
                    accept=".md,.zip"
                    onChange={event => setSkillFiles(Array.from(event.target.files ?? []))}
                    className="mt-2 block w-full rounded-lg border border-black/15 focus:border-black/35 focus:outline-none focus:ring-2 focus:ring-black/10 px-3 py-2.5 text-sm file:mr-3 file:border-0 file:bg-transparent file:font-medium"
                  />
                  <span className="mt-1 block text-xs font-normal text-neutral-500">
                    {skillImportAvailable ? 'Choose skill files to import during local setup.' : 'Skill import is unavailable during configuration.'}
                  </span>
                </label>
                <fieldset
                  disabled
                  className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-600"
                >
                  <legend className="px-1 font-medium text-neutral-800">
                    Existing credentials
                  </legend>
                  <p>
                    Credential sharing is unavailable until the host supports an authenticated,
                    per-entry vault grant. No passwords are copied or granted during setup.
                  </p>
                </fieldset>
                {onChooseSharedFolders && (
                  <div className="space-y-2 text-sm">
                    <p className="font-medium">
                      Shared folders{' '}
                      <span className="font-normal text-neutral-500">(optional)</span>
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        void onChooseSharedFolders()
                          .then(setSharedFolders)
                          .catch(cause =>
                            setError(
                              cause instanceof Error ? cause.message : 'Could not choose folders.'
                            )
                          )
                      }
                      className="rounded-lg border border-black/15 focus:border-black/35 focus:outline-none focus:ring-2 focus:ring-black/10 bg-white px-3 py-2.5 font-medium hover:bg-neutral-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
                    >
                      Choose folders
                    </button>
                    <p className="text-neutral-600">
                      {sharedFolders.length
                        ? `${sharedFolders.length} folder(s) selected`
                        : 'No folders selected'}
                    </p>
                  </div>
                )}
              </section>
              <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-neutral-200 pt-6">
                <div className="max-w-md space-y-1">
                  <p role="status" className="text-xs font-medium text-neutral-800">
                    Local only · Anywhere Access off · Not published
                  </p>
                  <p className="text-xs text-neutral-600">
                    {configurationOnly
                      ? 'Saving configuration does not create or start a VM. VM setup and activation are separate steps.'
                      : 'This creates a local employee only. Remote access and publishing require a separate, explicit action.'}
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    !configurationAvailable ||
                    !selectedAccounts.length ||
                    !chosenModel ||
                    (executionTarget === 'host' && !onDeviceAvailable)
                  }
                  className="rounded-lg bg-neutral-950 px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950 disabled:opacity-50"
                >
                  {submitting ? (configurationOnly ? 'Saving…' : 'Setting up…') : (configurationOnly ? 'Save configuration' : 'Set up locally')}
                </button>
              </footer>
              {error && (
                <p role="alert" className="text-sm text-red-700">
                  {error}
                </p>
              )}
            </>
          )}
        </form>
      </div>
    </main>
  );
}
