import {
  normalizeRemoteDesktopViewerEmail,
  uniqueRemoteDesktopViewerEmails,
} from './remoteDesktopConnectedAccounts';

export type RemoteDesktopInputControlUiState = {
  connectedEmails: string[];
  connectedViewerCount?: number;
  distinctViewerCount?: number;
  hasControl: boolean;
  ownerEmail: string | null;
  ownerViewerSessionId?: string | null;
  viewerEmail?: string | null;
  viewerSessionId?: string | null;
};

export const canDispatchRemoteDesktopInput = (input: {
  streamType: string;
  control: Pick<RemoteDesktopInputControlUiState, 'hasControl'>;
  isRegisteredPeripheral?: boolean;
}): boolean =>
  input.isRegisteredPeripheral === true ||
  input.streamType !== 'desktop' ||
  input.control.hasControl === true;

const MOBILE_REMOTE_DESKTOP_CONTROL_LEASE_TTL_MS = 10 * 60_000;
const MOBILE_REMOTE_DESKTOP_CONTROL_LEASE_PREFIX = 'aglit-mobile-desktop-control';

type RemoteDesktopControlLeaseStorage = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>;

export const buildMobileRemoteDesktopControlLeaseKey = (input: {
  deviceId: string;
  streamId: string;
  viewerEmail?: string | null;
}): string | null => {
  const viewerEmail = normalizeRemoteDesktopViewerEmail(input.viewerEmail);
  const deviceId = input.deviceId.trim();
  const streamId = input.streamId.trim();
  if (!viewerEmail || !deviceId || !streamId) {
    return null;
  }
  return [
    MOBILE_REMOTE_DESKTOP_CONTROL_LEASE_PREFIX,
    encodeURIComponent(viewerEmail.toLowerCase()),
    encodeURIComponent(deviceId),
    encodeURIComponent(streamId),
  ].join(':');
};

export const rememberMobileRemoteDesktopControlLease = (input: {
  key: string | null;
  now?: number;
  storage?: RemoteDesktopControlLeaseStorage | null;
}): void => {
  if (!input.key || !input.storage) {
    return;
  }
  try {
    input.storage.setItem(
      input.key,
      JSON.stringify({
        expiresAt: (input.now ?? Date.now()) + MOBILE_REMOTE_DESKTOP_CONTROL_LEASE_TTL_MS,
      })
    );
  } catch {
    // Storage can be unavailable in hardened/private WebViews. Control still works manually.
  }
};

export const clearMobileRemoteDesktopControlLease = (input: {
  key: string | null;
  storage?: RemoteDesktopControlLeaseStorage | null;
}): void => {
  if (!input.key || !input.storage) {
    return;
  }
  try {
    input.storage.removeItem(input.key);
  } catch {
    // Ignore unavailable storage.
  }
};

export const shouldRestoreMobileRemoteDesktopControlLease = (input: {
  key: string | null;
  now?: number;
  storage?: RemoteDesktopControlLeaseStorage | null;
}): boolean => {
  if (!input.key || !input.storage) {
    return false;
  }
  try {
    const raw = input.storage.getItem(input.key);
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw) as { expiresAt?: unknown };
    const expiresAt = typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0;
    if (expiresAt <= (input.now ?? Date.now())) {
      input.storage.removeItem(input.key);
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

export const shouldShowRemoteDesktopControlBanner = (input: {
  warning: string | null;
  demoWarning?: string | null;
  mobileClient: boolean;
  isFullscreenLike: boolean;
}): boolean =>
  Boolean(input.demoWarning) ||
  (Boolean(input.warning) && (!input.mobileClient || input.isFullscreenLike));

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
  connectedViewerCount?: number;
  ownerEmail: string | null;
  ownerViewerActive?: boolean;
  ownerViewerSessionId: string | null;
  resolvedViewerCount?: number;
  viewerEmail?: string | null;
  viewerSessionId: string;
}): boolean => {
  if (input.ownerViewerSessionId === input.viewerSessionId) {
    return true;
  }
  const viewerEmail = normalizeRemoteDesktopViewerEmail(input.viewerEmail);
  const ownerEmail = normalizeRemoteDesktopViewerEmail(input.ownerEmail);
  if (input.ownerViewerSessionId) {
    if (input.ownerViewerActive !== false) {
      // A viewer that is still producing input heartbeats owns the seat. This prevents a
      // background same-account tab from stealing control with a delayed hello.
      return false;
    }
    const connectedEmails = uniqueRemoteDesktopViewerEmails(input.connectedEmails ?? []);
    const connectedViewerCount = input.connectedViewerCount ?? connectedEmails.length;
    const resolvedViewerCount = input.resolvedViewerCount ?? connectedEmails.length;
    const everyConnectedViewerMatchesOwner =
      Boolean(ownerEmail) &&
      connectedViewerCount > 0 &&
      resolvedViewerCount === connectedViewerCount &&
      connectedEmails.length === 1 &&
      connectedEmails[0]?.toLowerCase() === ownerEmail?.toLowerCase();
    return Boolean(
      viewerEmail &&
      ownerEmail &&
      viewerEmail.toLowerCase() === ownerEmail.toLowerCase() &&
      everyConnectedViewerMatchesOwner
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

// compactWarning is the short line phones show under the Take control button.
export type RemoteDesktopControlBanner = {
  viewerCount: number;
  viewerEmails: string[];
  showTakeControl: boolean;
  warning: string | null;
  compactWarning: string | null;
};

const CONTROL_BANNER_OWNER_MAX_LENGTH = 26;

/** Long emails keep their start and end around an ellipsis so the banner stays short. */
const shortenControlBannerOwner = (owner: string): string => {
  if (owner.length <= CONTROL_BANNER_OWNER_MAX_LENGTH) return owner;
  const keep = CONTROL_BANNER_OWNER_MAX_LENGTH - 1;
  return `${owner.slice(0, Math.ceil(keep / 2))}…${owner.slice(-Math.floor(keep / 2))}`;
};

export const formatRemoteDesktopControlBanner = (
  state: RemoteDesktopInputControlUiState
): RemoteDesktopControlBanner => {
  const connectedEmails = uniqueRemoteDesktopViewerEmails(state.connectedEmails);
  // Older publishers send a session total and a deduplicated list of accounts.
  const viewerCount = state.distinctViewerCount ?? (connectedEmails.length || state.connectedViewerCount || 0);
  const owner = normalizeRemoteDesktopViewerEmail(state.ownerEmail);
  const connectedViewerCount = Math.max(
    state.connectedViewerCount ?? 0,
    connectedEmails.length,
    owner ? 1 : 0
  );
  const viewerOwnsControl = Boolean(
    state.hasControl ||
    (state.ownerViewerSessionId &&
      state.viewerSessionId &&
      state.ownerViewerSessionId === state.viewerSessionId)
  );
  if (!viewerOwnsControl) {
    // Another session of the viewer's own account holds control: its address says nothing new.
    const ownAccount = owner?.toLowerCase() === normalizeRemoteDesktopViewerEmail(state.viewerEmail)?.toLowerCase();
    if (owner && !ownAccount) {
      return {
        viewerCount,
        viewerEmails: connectedEmails,
        showTakeControl: true,
        warning: `${shortenControlBannerOwner(owner)} is in control`,
        compactWarning: `${shortenControlBannerOwner(owner)} is in control`,
      };
    }
    if (owner || connectedViewerCount > 1) {
      return {
        viewerCount,
        viewerEmails: connectedEmails,
        showTakeControl: true,
        warning: 'This desktop is being controlled from another session',
        compactWarning: 'Another session is in control',
      };
    }
    return {
      viewerCount,
      viewerEmails: connectedEmails,
      showTakeControl: true,
      warning: 'Take control to use this desktop',
      compactWarning: null,
    };
  }
  return {
    viewerCount,
    viewerEmails: connectedEmails,
    showTakeControl: false,
    warning: null,
    compactWarning: null,
  };
};

export const resolveRemoteDesktopControlBanner = (input: {
  canTakeControl: boolean;
  connected: boolean;
  state?: RemoteDesktopInputControlUiState;
}): RemoteDesktopControlBanner => {
  if (input.connected && input.state) {
    return formatRemoteDesktopControlBanner(input.state);
  }
  if (input.canTakeControl && input.connected) {
    return {
      viewerCount: 0,
      viewerEmails: [],
      showTakeControl: true,
      warning: 'Take control to use this desktop',
      compactWarning: null,
    };
  }
  return { viewerCount: 0, viewerEmails: [], showTakeControl: false, warning: null, compactWarning: null };
};

export const isDemoDesktopStreamDevice = (input: {
  deviceId: string | null | undefined;
  devices: readonly { deviceId: string; tags?: readonly string[]; isDemoComputer?: boolean }[];
  fallbackIsDemoComputer: boolean;
}): boolean => {
  const device = input.devices.find(candidate => candidate.deviceId === input.deviceId);
  if (!device) return input.fallbackIsDemoComputer;
  return (
    device.isDemoComputer === true ||
    device.tags?.some(tag => tag.trim().toLowerCase() === 'demo') === true
  );
};

export const DEMO_DEVICE_SENSITIVE_INFO_WARNING =
  "Don't enter sensitive information on this demo device.";
export const DEMO_DEVICE_HIRE_TEAM_CTA_LABEL = 'Ask Milly about hiring a team';
export type PrimaryDesktopStreamBanner = RemoteDesktopControlBanner & {
  demoWarning: string | null;
  showAskMillyCta: boolean;
};

export const resolvePrimaryDesktopStreamBanner = (input: {
  canTakeControl: boolean;
  connected: boolean;
  state?: RemoteDesktopInputControlUiState;
  isDemoComputer: boolean;
}): PrimaryDesktopStreamBanner => {
  const control = resolveRemoteDesktopControlBanner(input);
  return {
    ...control,
    demoWarning: input.isDemoComputer ? DEMO_DEVICE_SENSITIVE_INFO_WARNING : null,
    showAskMillyCta: input.isDemoComputer,
  };
};
