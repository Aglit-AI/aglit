import { useCallback, useEffect, useMemo, useState } from 'react';

import { AlertCircle, Clock, Pencil, Plus, Trash2 } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import api from '../../../../hooks/api';
import { useToast } from '../../../../hooks/useToast';

interface BrowserCredentialSummary {
  id: string;
  profileId: string;
  label: string;
  siteUrl?: string;
  usernameIdentifier: string;
  passwordIdentifier: string;
  username: string;
  hasPassword: boolean;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

interface PasswordsTabProps {
  profileId: string;
  profileName: string;
  disabled?: boolean;
}

interface CredentialFormState {
  label: string;
  siteUrl: string;
  username: string;
  password: string;
  usernameIdentifier: string;
  passwordIdentifier: string;
}

const emptyFormState: CredentialFormState = {
  label: '',
  siteUrl: '',
  username: '',
  password: '',
  usernameIdentifier: '',
  passwordIdentifier: '',
};

const formatDateTime = (value?: string) => {
  if (!value) {
    return 'Never used';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Never used';
  }
  return date.toLocaleString();
};

export function PasswordsTab({ profileId, profileName, disabled = false }: PasswordsTabProps) {
  const toast = useToast();
  const [credentials, setCredentials] = useState<BrowserCredentialSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createForm, setCreateForm] = useState<CredentialFormState>(emptyFormState);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await api.call<{ credentials: BrowserCredentialSummary[] }>({
          method: 'GET',
          path: '/browser-profiles/:profileId/credentials',
          params: { profileId },
        });
        if (!cancelled) {
          setCredentials((response.credentials || []).sort((a, b) => a.label.localeCompare(b.label)));
        }
      } catch (err) {
        console.error('Failed to load browser credentials', err);
        if (!cancelled) {
          setError('Failed to load saved credentials.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [profileId, refreshToken]);

  useEffect(() => {
    setShowCreateForm(false);
    setCreateForm(emptyFormState);
    setEditingId(null);
  }, [profileId]);

  const sortedCredentials = useMemo(
    () =>
      credentials.slice().sort((a, b) => {
        const lastUsedA = a.lastUsedAt ? new Date(a.lastUsedAt).getTime() : 0;
        const lastUsedB = b.lastUsedAt ? new Date(b.lastUsedAt).getTime() : 0;
        return lastUsedB - lastUsedA || a.label.localeCompare(b.label);
      }),
    [credentials]
  );

  const refresh = useCallback(() => {
    setRefreshToken(prev => prev + 1);
  }, []);

  const handleCreateCredential = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (disabled || createSubmitting) {
        return;
      }

      const trimmedLabel = createForm.label.trim();
      const trimmedUsername = createForm.username.trim();
      const trimmedPassword = createForm.password;
      const trimmedUsernameIdentifier = createForm.usernameIdentifier.trim();
      const trimmedPasswordIdentifier = createForm.passwordIdentifier.trim();

      if (!trimmedLabel || !trimmedUsername || !trimmedPassword || !trimmedUsernameIdentifier || !trimmedPasswordIdentifier) {
        toast.error('Label, username, password, and identifiers are required.');
        return;
      }

      setCreateSubmitting(true);
      try {
        await api.call<{ credential: BrowserCredentialSummary }>({
          method: 'POST',
          path: '/browser-profiles/:profileId/credentials',
          params: { profileId },
          body: {
            label: trimmedLabel,
            siteUrl: createForm.siteUrl.trim() || undefined,
            username: trimmedUsername,
            password: trimmedPassword,
            usernameIdentifier: trimmedUsernameIdentifier,
            passwordIdentifier: trimmedPasswordIdentifier,
          },
        });
        toast.success('Credential saved.');
        setCreateForm(emptyFormState);
        setShowCreateForm(false);
        refresh();
      } catch (err) {
        console.error('Failed to create credential', err);
        toast.error('Failed to save credential.');
      } finally {
        setCreateSubmitting(false);
      }
    },
    [createForm, createSubmitting, disabled, profileId, refresh, toast]
  );

  const handleDeleteCredential = useCallback(
    async (credential: BrowserCredentialSummary) => {
      if (disabled) {
        return;
      }
      const confirmed = confirm(
        `Delete credential "${credential.label}"? This will remove stored access for ${profileName}.`
      );
      if (!confirmed) {
        return;
      }

      try {
        await api.call({
          method: 'DELETE',
          path: '/browser-profiles/:profileId/credentials/:credentialId',
          params: { profileId, credentialId: credential.id },
        });
        toast.success('Credential deleted.');
        refresh();
      } catch (err) {
        console.error('Failed to delete credential', err);
        toast.error('Failed to delete credential.');
      }
    },
    [disabled, profileId, profileName, refresh, toast]
  );

  const handleEditSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>, credential: BrowserCredentialSummary) => {
      event.preventDefault();
      if (disabled || editSubmitting) {
        return;
      }

      const formData = new FormData(event.currentTarget);
      const label = (formData.get('label') as string).trim();
      const siteUrl = (formData.get('siteUrl') as string).trim();
      const username = (formData.get('username') as string).trim();
      const password = (formData.get('password') as string).trim();
      const usernameIdentifier = (formData.get('usernameIdentifier') as string).trim();
      const passwordIdentifier = (formData.get('passwordIdentifier') as string).trim();

      if (!label || !username || !usernameIdentifier || !passwordIdentifier) {
        toast.error('Label, username, and identifiers cannot be empty.');
        return;
      }

      const payload: Record<string, unknown> = {
        label,
        siteUrl: siteUrl || null,
        usernameIdentifier,
        passwordIdentifier,
        username,
      };

      if (password) {
        payload.password = password;
      }

      setEditSubmitting(true);
      try {
        await api.call<{ credential: BrowserCredentialSummary }>({
          method: 'PUT',
          path: '/browser-profiles/:profileId/credentials/:credentialId',
          params: { profileId, credentialId: credential.id },
          body: payload,
        });
        toast.success('Credential updated.');
        setEditingId(null);
        refresh();
      } catch (err) {
        console.error('Failed to update credential', err);
        toast.error('Failed to update credential.');
      } finally {
        setEditSubmitting(false);
      }
    },
    [disabled, editSubmitting, profileId, refresh, toast]
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Stored credentials"
        description="Securely save login usernames and passwords for this browser profile. Values are encrypted and never shared with the assistant."
      >
        {disabled && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/50 dark:text-amber-300">
            <AlertCircle className="h-4 w-4" />
            <span>Credentials cannot be edited for the default browser profile.</span>
          </div>
        )}

        {!disabled && (
          <button
            type="button"
            onClick={() => setShowCreateForm(prev => !prev)}
            className="flex items-center gap-2 rounded-lg border border-dashed border-neutral-300 px-3 py-2 text-sm font-medium text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-100 dark:hover:border-neutral-600 dark:hover:bg-neutral-900"
          >
            <Plus className="h-4 w-4" />
            {showCreateForm ? 'Hide form' : 'Add credential'}
          </button>
        )}

        {showCreateForm && (
          <form
            onSubmit={handleCreateCredential}
            className="mt-4 grid gap-4 rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-950"
          >
            <div className="grid gap-2 md:grid-cols-2">
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Label
                </label>
                <input
                  value={createForm.label}
                  onChange={event => setCreateForm(prev => ({ ...prev, label: event.target.value }))}
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  placeholder="Acme Portal"
                  disabled={createSubmitting}
                />
              </div>
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Site URL (optional)
                </label>
                <input
                  value={createForm.siteUrl}
                  onChange={event => setCreateForm(prev => ({ ...prev, siteUrl: event.target.value }))}
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  placeholder="https://app.acme.com/login"
                  disabled={createSubmitting}
                />
              </div>
            </div>

            <div className="grid gap-2 md:grid-cols-2">
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Username
                </label>
                <input
                  value={createForm.username}
                  onChange={event => setCreateForm(prev => ({ ...prev, username: event.target.value }))}
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  placeholder="allen@aglit.ai"
                  disabled={createSubmitting}
                />
              </div>
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Password
                </label>
                <input
                  type="password"
                  value={createForm.password}
                  onChange={event => setCreateForm(prev => ({ ...prev, password: event.target.value }))}
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  placeholder="••••••••"
                  disabled={createSubmitting}
                />
              </div>
            </div>

            <div className="grid gap-2 md:grid-cols-2">
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Username identifier
                </label>
                <input
                  value={createForm.usernameIdentifier}
                  onChange={event =>
                    setCreateForm(prev => ({ ...prev, usernameIdentifier: event.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  placeholder="acme-prod-user"
                  disabled={createSubmitting}
                />
              </div>
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Password identifier
                </label>
                <input
                  value={createForm.passwordIdentifier}
                  onChange={event =>
                    setCreateForm(prev => ({ ...prev, passwordIdentifier: event.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  placeholder="acme-prod-password"
                  disabled={createSubmitting}
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCreateForm(false);
                  setCreateForm(emptyFormState);
                }}
                className="rounded-lg px-3 py-2 text-sm font-medium text-neutral-600 transition hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
                disabled={createSubmitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-sky-700 disabled:opacity-60"
                disabled={createSubmitting}
              >
                {createSubmitting ? 'Saving…' : 'Save credential'}
              </button>
            </div>
          </form>
        )}

        <div className="mt-6 space-y-4">
          {loading && <div className="text-sm text-neutral-500">Loading credentials…</div>}
          {!loading && error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}
          {!loading && !error && sortedCredentials.length === 0 && (
            <div className="text-sm text-neutral-500">
              No credentials stored yet. Add one to let the assistant log in without seeing your secrets.
            </div>
          )}
          {!loading &&
            !error &&
            sortedCredentials.map(credential => {
              const isEditing = editingId === credential.id;
              return (
                <div
                  key={credential.id}
                  className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-950"
                >
                  {!isEditing && (
                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="space-y-2">
                        <div className="text-sm font-medium text-neutral-800 dark:text-neutral-100">
                          {credential.label}
                        </div>
                        {credential.siteUrl && (
                          <a
                            href={credential.siteUrl}
                            className="block text-xs text-sky-600 hover:underline dark:text-sky-400"
                            target="_blank"
                            rel="noreferrer"
                          >
                            {credential.siteUrl}
                          </a>
                        )}
                        <div className="text-xs text-neutral-500 dark:text-neutral-400">
                          Username: {credential.username}
                        </div>
                        <div className="text-xs text-neutral-500 dark:text-neutral-400">
                          Username identifier: <code>{credential.usernameIdentifier}</code>
                        </div>
                        <div className="text-xs text-neutral-500 dark:text-neutral-400">
                          Password identifier: <code>{credential.passwordIdentifier}</code>
                        </div>
                        <div className="flex items-center gap-1 text-xs text-neutral-400 dark:text-neutral-500">
                          <Clock className="h-3 w-3" />
                          <span>Last used: {formatDateTime(credential.lastUsedAt)}</span>
                        </div>
                      </div>
                      {!disabled && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(credential.id);
                            }}
                            className="flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-900"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCredential(credential)}
                            className="flex items-center gap-1 rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-900/50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {isEditing && (
                    <form
                      onSubmit={event => handleEditSubmit(event, credential)}
                      className="grid gap-4 md:grid-cols-2"
                    >
                      <div className="md:col-span-2">
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          Label
                        </label>
                        <input
                          name="label"
                          defaultValue={credential.label}
                          className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                          disabled={editSubmitting}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          Site URL
                        </label>
                        <input
                          name="siteUrl"
                          defaultValue={credential.siteUrl || ''}
                          className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                          disabled={editSubmitting}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          Username
                        </label>
                        <input
                          name="username"
                          defaultValue={credential.username}
                          className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                          disabled={editSubmitting}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          New password (leave blank to keep current)
                        </label>
                        <input
                          name="password"
                          type="password"
                          placeholder="••••••••"
                          className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                          disabled={editSubmitting}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          Username identifier
                        </label>
                        <input
                          name="usernameIdentifier"
                          defaultValue={credential.usernameIdentifier}
                          className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                          disabled={editSubmitting}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          Password identifier
                        </label>
                        <input
                          name="passwordIdentifier"
                          defaultValue={credential.passwordIdentifier}
                          className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                          disabled={editSubmitting}
                        />
                      </div>
                      <div className="md:col-span-2 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-lg px-3 py-2 text-sm font-medium text-neutral-600 transition hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
                          disabled={editSubmitting}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-sky-700 disabled:opacity-60"
                          disabled={editSubmitting}
                        >
                          {editSubmitting ? 'Saving…' : 'Save changes'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
        </div>
      </DetailSectionCard>
    </div>
  );
}
