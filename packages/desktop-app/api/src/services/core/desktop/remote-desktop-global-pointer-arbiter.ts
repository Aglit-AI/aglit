export type GlobalPointerTarget = {
  chatSessionId: string;
  streamId: string;
  webrtcSessionId: string;
};

export type GlobalPointerAction =
  | 'move'
  | 'mouseDown'
  | 'mouseDrag'
  | 'mouseUp'
  | 'click'
  | 'drag'
  | 'scroll'
  | 'gesture';

type PointerLease = {
  ownerKey: string;
  held: boolean;
  expiresAt: number;
};

const POINTER_LEASE_MS = 750;
const HELD_POINTER_LEASE_MS = 10_000;

let pointerLease: PointerLease | null = null;

const getOwnerKey = (target: GlobalPointerTarget): string => {
  const chatSessionId = target.chatSessionId?.trim();
  const streamId = target.streamId?.trim();
  const webrtcSessionId = target.webrtcSessionId?.trim();
  if (!chatSessionId || !streamId || !webrtcSessionId) {
    throw new Error(
      'Global pointer input requires explicit chatSessionId, streamId, and webrtcSessionId'
    );
  }
  return `${chatSessionId}\u0000${streamId}\u0000${webrtcSessionId}`;
};

export const withGlobalPointerLease = async <T>(
  target: GlobalPointerTarget,
  action: GlobalPointerAction,
  operation: () => Promise<T>,
  now: () => number = Date.now
): Promise<T> => {
  const ownerKey = getOwnerKey(target);
  const acquiredAt = now();
  if (
    pointerLease &&
    pointerLease.ownerKey !== ownerKey &&
    pointerLease.expiresAt > acquiredAt
  ) {
    throw new Error('Global pointer input is owned by another active stream session');
  }

  const held = action === 'mouseDown' || (pointerLease?.ownerKey === ownerKey && pointerLease.held);
  pointerLease = {
    ownerKey,
    held,
    expiresAt: acquiredAt + (held ? HELD_POINTER_LEASE_MS : POINTER_LEASE_MS),
  };

  try {
    return await operation();
  } finally {
    if (pointerLease?.ownerKey === ownerKey) {
      if (action === 'mouseUp') {
        pointerLease = null;
      } else {
        pointerLease = {
          ownerKey,
          held,
          expiresAt: now() + (held ? HELD_POINTER_LEASE_MS : POINTER_LEASE_MS),
        };
      }
    }
  }
};

export const releaseGlobalPointerLease = (target: GlobalPointerTarget): void => {
  const ownerKey = getOwnerKey(target);
  if (pointerLease?.ownerKey === ownerKey) {
    pointerLease = null;
  }
};

export const resetGlobalPointerLeaseForTests = (): void => {
  pointerLease = null;
};
