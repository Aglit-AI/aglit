/** @jest-environment jsdom */
/// <reference types="jest" />

import { useSelectedWorkspaceStore } from './selectedWorkspaceStore';

describe('selectedWorkspaceStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useSelectedWorkspaceStore.setState({
      selectedWorkspaceId: 'default',
      hasPersistedSelectedWorkspaceId: false,
      selectionMode: 'auto',
      sourceMode: 'live',
    });
  });

  it('does not notify subscribers when selecting the same persisted workspace and mode', () => {
    useSelectedWorkspaceStore.getState().setSelectedWorkspaceId('workspace-1', {
      selectionMode: 'manual',
    });

    let notifications = 0;
    const unsubscribe = useSelectedWorkspaceStore.subscribe(() => {
      notifications += 1;
    });

    useSelectedWorkspaceStore.getState().setSelectedWorkspaceId('workspace-1', {
      selectionMode: 'manual',
    });
    useSelectedWorkspaceStore.getState().setSourceMode('live');

    unsubscribe();

    expect(notifications).toBe(0);
  });
});
