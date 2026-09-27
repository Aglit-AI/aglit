type UpgradePeer = NodeJS.ReadWriteStream & { destroy?: () => void; destroyed?: boolean };

/** Own disconnects before the first async routing lookup, not only after upgrade. */
export function protectUpgradeSocket(socket: UpgradePeer) {
  const peers = new Set<{ destroy: () => void }>();
  let closed = socket.destroyed === true;
  const close = (): void => {
    if (closed) return;
    closed = true;
    socket.destroy?.();
    for (const peer of peers) peer.destroy();
    peers.clear();
  };
  socket.on('error', close);
  socket.once('close', close);
  return {
    get closed() {
      return closed;
    },
    close,
    add(peer: { destroy: () => void }): void {
      if (closed) peer.destroy();
      else peers.add(peer);
    },
  };
}
