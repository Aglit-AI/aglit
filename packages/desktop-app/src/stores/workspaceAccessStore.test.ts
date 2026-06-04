/** @jest-environment jsdom */
/// <reference types="jest" />

import { useSelectedWorkspaceStore } from './selectedWorkspaceStore';
import { applyWorkspaceAccessPayload, useWorkspaceAccessStore } from './workspaceAccessStore';

describe('workspaceAccessStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceAccessStore.setState({ activeAccess: null });
    useSelectedWorkspaceStore.setState({
      selectedWorkspaceId: 'default',
      hasPersistedSelectedWorkspaceId: false,
      selectionMode: 'auto',
      sourceMode: 'live',
    });
  });

  it('does not update access state again when the payload is unchanged', () => {
    const payload = {
      workspaceId: 'workspace-1',
      slug: 'workspace-one',
      displayName: 'Workspace One',
      primaryAssistantAgentId: 'agent-1',
      primaryAssistantName: 'Agle',
    };

    const firstAccess = applyWorkspaceAccessPayload(payload);
    expect(firstAccess?.workspaceId).toBe('workspace-1');

    let accessNotifications = 0;
    let selectionNotifications = 0;
    const unsubscribeAccess = useWorkspaceAccessStore.subscribe(() => {
      accessNotifications += 1;
    });
    const unsubscribeSelection = useSelectedWorkspaceStore.subscribe(() => {
      selectionNotifications += 1;
    });

    const secondAccess = applyWorkspaceAccessPayload({ ...payload });

    unsubscribeAccess();
    unsubscribeSelection();

    expect(secondAccess).toEqual(firstAccess);
    expect(accessNotifications).toBe(0);
    expect(selectionNotifications).toBe(0);
  });
});
