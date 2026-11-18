import { useContext, type ReactNode } from 'react';
import { NativeRuntimeAgentContext } from './CustomerHostAgentContext';
import { useNativeWorkspaceStore } from '../../stores/nativeWorkspaceStore';

/** Recreate mounted presentation on a device switch. Native owner and transport
 * remain with the original app; selected identity comes from its authenticated peer. */
export function NativeWorkspaceBoundary({ children }: { children: ReactNode }) {
  const original = useContext(NativeRuntimeAgentContext);
  const peer = useNativeWorkspaceStore(state => state.selected);
  return <NativeRuntimeAgentContext.Provider key={peer?.deviceId ?? 'original-native-device'} value={peer?.agent ?? original}>
    {children}
  </NativeRuntimeAgentContext.Provider>;
}
