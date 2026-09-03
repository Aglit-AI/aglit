export type ConnectionStateListener<TState extends string> = (
  sessionId: string,
  state: TState
) => void;

export const hasConnectionStateChanged = <TState extends string>(
  previousState: TState | null | undefined,
  nextState: TState
): boolean => previousState !== nextState;

export const snapshotConnectionStateListeners = <TState extends string>(
  listeners: ReadonlySet<ConnectionStateListener<TState>>
): Array<ConnectionStateListener<TState>> => Array.from(listeners);
