import type { UnmanagedEmployeeSetupDraft } from '@aglit-ai/shared-ui';

import type { components } from '@aglit-ai/types';

type LocalGuestSetupInput = components['schemas']['LocalGuestSetupInput'];

export type LocalGuestLifecycleBridge = {
  getStatus: () => Promise<unknown>;
  switchMode: (args: unknown) => Promise<unknown>;
};

export const LOCAL_GUEST_SETUP_PATH = '/user/settings/local-guest';

export const mapUnmanagedDraftToLocalGuestInput = (
  draft: UnmanagedEmployeeSetupDraft,
  options: { vmId?: string } = {}
): LocalGuestSetupInput => {
  if (draft.skillFiles.length) {
    throw new Error('Skill import is unavailable during local configuration.');
  }
  const executionTarget = draft.executionTarget;
  if (draft.provider !== 'codex' && draft.provider !== 'grok' && draft.provider !== 'gemini' && draft.provider !== 'claude') {
    throw new Error('Unsupported local provider');
  }
  if (executionTarget !== 'vm') {
    throw new Error('Local setup requires a virtual machine');
  }
  return {
    executionTarget,
    ...(executionTarget === 'vm' && options.vmId ? { vmId: options.vmId } : {}),
    employeeName: draft.employeeDisplayName,
    ownerEmail: draft.ownerEmail,
    invitedEmails: draft.invitedEmails,
    provider: draft.provider,
    providerAccountIds: [...draft.providerAccountIds],
    model: draft.model,
    systemPrompt: draft.systemPrompt,
    requestedSharedFolders: draft.sharedFolders,
  };
};

export const persistLocalGuestSetupIntent = async (
  draft: UnmanagedEmployeeSetupDraft,
  options: {
    vmId?: string;
    accessToken: string;
    fetchImpl?: typeof fetch;
    lifecycle?: LocalGuestLifecycleBridge;
  }
): Promise<LocalGuestSetupInput> => {
  const body = mapUnmanagedDraftToLocalGuestInput(draft, { vmId: options.vmId });
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(LOCAL_GUEST_SETUP_PATH, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${options.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error('Setup could not be saved');
  }
  void options.lifecycle;
  return body;
};
