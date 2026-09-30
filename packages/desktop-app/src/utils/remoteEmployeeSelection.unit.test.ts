import { describe, expect, it } from '@jest/globals';

import {
  buildRemoteEmployeeSelectionScopeKey,
  persistRemoteEmployeeSelection,
  readRemoteEmployeeSelection,
  resolveOpenChatStashAgentId,
  resolveRemoteEmployeeSelection,
} from './remoteEmployeeSelection';

const createStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
};

describe('remote employee selection', () => {
  it('keeps selections isolated by concrete device and workspace scope', () => {
    const storage = createStorage();
    const agleScope = buildRemoteEmployeeSelectionScopeKey({
      deviceId: 'device-1',
      workspaceId: 'agle-workspace',
    });
    const myraScope = buildRemoteEmployeeSelectionScopeKey({
      deviceId: 'device-1',
      workspaceId: 'myra-workspace',
    });

    persistRemoteEmployeeSelection(agleScope, 'aglit-agle-agent', storage);
    persistRemoteEmployeeSelection(myraScope, 'aglit-myra-agent', storage);

    expect(readRemoteEmployeeSelection(agleScope, storage)).toBe('aglit-agle-agent');
    expect(readRemoteEmployeeSelection(myraScope, storage)).toBe('aglit-myra-agent');
  });

  it('prefers an explicit route agent over persisted and primary assistants', () => {
    expect(
      resolveRemoteEmployeeSelection({
        explicitAgentId: 'aglit-agle-agent',
        persistedAgentId: 'aglit-myra-agent',
        primaryAssistantId: 'root-agent',
        rootAgentId: 'root-agent',
      })
    ).toBe('aglit-agle-agent');
  });

  it('restores the persisted employee without consulting the first available agent', () => {
    expect(
      resolveRemoteEmployeeSelection({
        persistedAgentId: 'aglit-agle-agent',
        primaryAssistantId: 'root-agent',
        rootAgentId: 'root-agent',
      })
    ).toBe('aglit-agle-agent');
  });

  it('keeps an open chat when its transcript has been evicted', () => {
    expect(
      resolveOpenChatStashAgentId({
        createdSessionAgentId: 'aglit-mike-agent',
        explicitRouteAgentId: 'aglit-agle-agent',
      })
    ).toBe('aglit-mike-agent');
    expect(resolveOpenChatStashAgentId({ explicitRouteAgentId: 'aglit-mike-agent' })).toBe(
      'aglit-mike-agent'
    );
    expect(resolveOpenChatStashAgentId({})).toBeNull();
  });
});
