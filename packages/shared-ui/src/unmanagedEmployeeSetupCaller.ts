import type { UnmanagedEmployeeSetupDraft } from './components/UnmanagedEmployeeSetup';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Host-facing persist intent for unmanaged local setup.
 * This is configuration only: it does not start a guest, publish a device,
 * create invitations, grant access, or enable Anywhere Access.
 * The host should pass this object to an existing generated OpenAPI client
 * when Agle's authenticated route exists; this module does not invent endpoints.
 */
export type UnmanagedEmployeeSetupPersistIntent = {
  executionTarget: 'vm' | 'host';
  employeeDisplayName: string;
  ownerEmail: string;
  invitedEmails: string[];
  provider: UnmanagedEmployeeSetupDraft['provider'];
  model: string;
  providerAccountIds: string[];
  systemPrompt: string;
  skillFileNames: string[];
  sharedFolders: string[];
  anywhereAccessEnabled: false;
  published: false;
  grantsAccess: false;
};

export function toUnmanagedEmployeeSetupPersistIntent(
  draft: UnmanagedEmployeeSetupDraft,
  hardwareDisplayName?: string
): UnmanagedEmployeeSetupPersistIntent {
  const employeeDisplayName = draft.employeeDisplayName.trim();
  if (!employeeDisplayName) {
    throw new Error('Employee display name is required.');
  }
  const hardwareName = hardwareDisplayName?.trim() ?? '';
  if (hardwareName && employeeDisplayName.toLowerCase() === hardwareName.toLowerCase()) {
    throw new Error('Employee display name must be different from the computer name.');
  }
  const ownerEmail = draft.ownerEmail.trim().toLowerCase();
  if (!EMAIL.test(ownerEmail)) {
    throw new Error('Owner email is required.');
  }
  const invitedEmails = [
    ...new Set(
      draft.invitedEmails.map(email => email.trim().toLowerCase()).filter(Boolean)
    ),
  ];
  if (invitedEmails.some(email => !EMAIL.test(email))) {
    throw new Error('Invited emails must be valid addresses.');
  }
  if (draft.executionTarget !== 'vm' && draft.executionTarget !== 'host') {
    throw new Error('A local execution target is required.');
  }
  if (!draft.providerAccountIds.length || !draft.provider || !draft.model.trim()) {
    throw new Error('Owner-bound provider accounts and a model are required.');
  }
  return {
    executionTarget: draft.executionTarget,
    employeeDisplayName,
    ownerEmail,
    invitedEmails,
    provider: draft.provider,
    model: draft.model.trim(),
    providerAccountIds: [...draft.providerAccountIds],
    systemPrompt: draft.systemPrompt.trim(),
    skillFileNames: draft.skillFiles.map(file => file.name),
    sharedFolders: [...draft.sharedFolders],
    anywhereAccessEnabled: false,
    published: false,
    grantsAccess: false,
  };
}

export async function submitUnmanagedEmployeeSetupDraft(
  persist: (intent: UnmanagedEmployeeSetupPersistIntent) => Promise<void>,
  draft: UnmanagedEmployeeSetupDraft,
  hardwareDisplayName?: string
): Promise<UnmanagedEmployeeSetupPersistIntent> {
  const intent = toUnmanagedEmployeeSetupPersistIntent(draft, hardwareDisplayName);
  await persist(intent);
  return intent;
}
