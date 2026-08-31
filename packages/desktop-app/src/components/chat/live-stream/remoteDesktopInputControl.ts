import {
  normalizeRemoteDesktopViewerEmail,
  uniqueRemoteDesktopViewerEmails,
} from './remoteDesktopConnectedAccounts';

export type RemoteDesktopInputControlUiState = {
  connectedEmails: string[];
  connectedViewerCount?: number;
  hasControl: boolean;
  ownerEmail: string | null;
  ownerViewerSessionId?: string | null;
  viewerEmail?: string | null;
  viewerSessionId?: string | null;
};

export const viewerHasRemoteDesktopControl = (input: {
  ownerEmail: string | null;
  ownerViewerSessionId: string | null;
  viewerEmail?: string | null;
  viewerSessionId: string;
  liveViewerCount?: number;
}): boolean => {
  if (input.ownerViewerSessionId && input.ownerViewerSessionId === input.viewerSessionId) {
    return true;
  }
  const viewerEmail = normalizeRemoteDesktopViewerEmail(input.viewerEmail);
  const ownerEmail = normalizeRemoteDesktopViewerEmail(input.ownerEmail);
  const liveViewerCount = input.liveViewerCount ?? 1;
  if (ownerEmail && viewerEmail && ownerEmail.toLowerCase() === viewerEmail.toLowerCase()) {
    return liveViewerCount <= 1;
  }
  if (input.ownerViewerSessionId) {
    return false;
  }
  return !ownerEmail && liveViewerCount === 1;
};

export const nextRemoteDesktopControlOwner = (input: {
  previousOwnerEmail: string | null;
  previousOwnerViewerSessionId: string | null;
  remainingViewerSessionIds: readonly string[];
  viewerEmails: ReadonlyMap<string, string>;
}): { ownerEmail: string | null; ownerViewerSessionId: string | null } => {
  const remaining = input.remainingViewerSessionIds.filter(id => id.length > 0);
  if (remaining.length === 0) {
    return { ownerEmail: null, ownerViewerSessionId: null };
  }
  const previousOwnerEmail = normalizeRemoteDesktopViewerEmail(input.previousOwnerEmail);
  if (previousOwnerEmail) {
    const sameAccount = remaining.find(viewerSessionId => {
      const email = normalizeRemoteDesktopViewerEmail(input.viewerEmails.get(viewerSessionId));
      return email?.toLowerCase() === previousOwnerEmail.toLowerCase();
    });
    if (sameAccount) {
      return { ownerEmail: previousOwnerEmail, ownerViewerSessionId: sameAccount };
    }
  }
  if (
    input.previousOwnerViewerSessionId &&
    remaining.includes(input.previousOwnerViewerSessionId)
  ) {
    return {
      ownerEmail:
        normalizeRemoteDesktopViewerEmail(
          input.viewerEmails.get(input.previousOwnerViewerSessionId)
        ) ?? previousOwnerEmail,
      ownerViewerSessionId: input.previousOwnerViewerSessionId,
    };
  }
  if (!previousOwnerEmail) {
    const ownerViewerSessionId = remaining[0] ?? null;
    return {
      ownerEmail: ownerViewerSessionId
        ? (normalizeRemoteDesktopViewerEmail(input.viewerEmails.get(ownerViewerSessionId)) ?? null)
        : null,
      ownerViewerSessionId,
    };
  }
  // Keep the owner account reserved across a remount. Handing remaining[0] to a
  // different employee made the original viewer's mouse die until Take control.
  return {
    ownerEmail: previousOwnerEmail,
    ownerViewerSessionId: null,
  };
};

export const viewerReclaimsRemoteDesktopControlOnHello = (input: {
  connectedEmails?: readonly string[];
  ownerEmail: string | null;
  ownerViewerSessionId: string | null;
  viewerEmail?: string | null;
  viewerSessionId: string;
}): boolean => {
  if (input.ownerViewerSessionId === input.viewerSessionId) {
    return true;
  }
  const viewerEmail = normalizeRemoteDesktopViewerEmail(input.viewerEmail);
  const ownerEmail = normalizeRemoteDesktopViewerEmail(input.ownerEmail);
  if (input.ownerViewerSessionId) {
    const connectedEmails = uniqueRemoteDesktopViewerEmails(input.connectedEmails ?? []);
    return Boolean(
      ownerEmail &&
      viewerEmail &&
      ownerEmail.toLowerCase() === viewerEmail.toLowerCase() &&
      connectedEmails.length === 1 &&
      connectedEmails[0]?.toLowerCase() === ownerEmail.toLowerCase()
    );
  }
  return (
    !ownerEmail || Boolean(viewerEmail && ownerEmail.toLowerCase() === viewerEmail.toLowerCase())
  );
};

export const REMOTE_DESKTOP_TAKE_CONTROL_GRACE_MS = 2_000;

export const nextRemoteDesktopInputControlUiState = (input: {
  incoming: RemoteDesktopInputControlUiState;
  takeControlRequestedAt: number | null;
  now?: number;
  graceMs?: number;
}): {
  state: RemoteDesktopInputControlUiState;
  takeControlRequestedAt: number | null;
} => {
  const now = input.now ?? Date.now();
  const graceMs = input.graceMs ?? REMOTE_DESKTOP_TAKE_CONTROL_GRACE_MS;
  const pending =
    input.takeControlRequestedAt != null && now - input.takeControlRequestedAt < graceMs;
  if (input.incoming.hasControl) {
    return { state: input.incoming, takeControlRequestedAt: null };
  }
  if (pending) {
    return {
      state: { ...input.incoming, hasControl: true },
      takeControlRequestedAt: input.takeControlRequestedAt,
    };
  }
  return { state: input.incoming, takeControlRequestedAt: null };
};

export const formatRemoteDesktopControlBanner = (
  state: RemoteDesktopInputControlUiState
): { showTakeControl: boolean; warning: string | null } => {
  const connectedEmails = uniqueRemoteDesktopViewerEmails(state.connectedEmails);
  const owner = normalizeRemoteDesktopViewerEmail(state.ownerEmail);
  const viewer = normalizeRemoteDesktopViewerEmail(state.viewerEmail);
  const connectedViewerCount = Math.max(
    state.connectedViewerCount ?? 0,
    connectedEmails.length,
    owner ? 1 : 0
  );
  const sameAccountController = Boolean(
    owner && viewer && owner.toLowerCase() === viewer.toLowerCase()
  );
  const viewerOwnsControl = Boolean(
    state.hasControl ||
    (state.ownerViewerSessionId &&
      state.viewerSessionId &&
      state.ownerViewerSessionId === state.viewerSessionId)
  );
  if (!viewerOwnsControl) {
    if (owner) {
      return {
        showTakeControl: true,
        warning: `${owner} is controlling this desktop`,
      };
    }
    if (sameAccountController || connectedViewerCount > 1) {
      return {
        showTakeControl: true,
        warning: 'This desktop is being controlled from another session',
      };
    }
  }
  if (viewerOwnsControl && connectedEmails.length >= 2) {
    return {
      showTakeControl: false,
      warning: `Multiple accounts are connected: ${connectedEmails.join(', ')}`,
    };
  }
  if (viewerOwnsControl && connectedViewerCount > 1 && connectedEmails.length <= 1) {
    return {
      showTakeControl: false,
      warning: 'This desktop is also open in another tab',
    };
  }
  return { showTakeControl: false, warning: null };
};
