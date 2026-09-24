import {
  appendSessionAssetAgentQuery,
  shouldUseAuthenticatedSessionAssetFetch,
} from './secureMediaRouting';

describe('appendSessionAssetAgentQuery', () => {
  it('preserves the asset owner when the selected employee is on another device', () => {
    expect(
      appendSessionAssetAgentQuery(
        '/remote-access/api/session-assets/aglit-agle-agent/session-1/proof.png?deviceId=mike-device'
      )
    ).toBe(
      '/remote-access/api/session-assets/aglit-agle-agent/session-1/proof.png?deviceId=mike-device&agentId=aglit-agle-agent'
    );
  });

  it('does not overwrite explicit agent scope or invent one for canonical session paths', () => {
    expect(
      appendSessionAssetAgentQuery(
        '/remote-access/api/session-assets/aglit-agle-agent/session-1/proof.png?agentId=explicit-agent'
      )
    ).toContain('agentId=explicit-agent');
    expect(
      appendSessionAssetAgentQuery('/remote-access/api/session-assets/sessions/session-1/proof.png')
    ).toBe('/remote-access/api/session-assets/sessions/session-1/proof.png');
  });
});

describe('shouldUseAuthenticatedSessionAssetFetch', () => {
  it('keeps workspace proof frames off one-time browser URL signatures', () => {
    expect(
      shouldUseAuthenticatedSessionAssetFetch(
        '/remote-access/api/session-assets/sessions/session-1/browser/frame.png',
        true
      )
    ).toBe(true);
  });

  it('authenticates global session proof assets so cards survive reload', () => {
    expect(
      shouldUseAuthenticatedSessionAssetFetch('/session-assets/sessions/session-1/frame.png', false)
    ).toBe(true);
    expect(shouldUseAuthenticatedSessionAssetFetch('/remote-access/assets/logo.png', true)).toBe(
      false
    );
  });

  it('authenticates agent-scoped proof assets even outside workspace routing', () => {
    expect(
      shouldUseAuthenticatedSessionAssetFetch(
        '/session-assets/aglit-agle-agent/session-1/browsers/1/screenshots/view.png',
        false
      )
    ).toBe(true);
    expect(
      shouldUseAuthenticatedSessionAssetFetch(
        '/remote-access/api/session-assets/aglit-agle-agent/session-1/proof.png',
        false
      )
    ).toBe(true);
  });
});

import { appendSessionAssetDeviceScope, scopeSessionAssetCacheKey } from './secureMediaRouting';
it('pins proof media to its source scope across employee navigation', () => {
  const proof = '/session-assets/mike/shared-session/proof.png';
  const pinned = appendSessionAssetDeviceScope(proof, { deviceId: 'mike', workspaceId: 'work' });
  expect(pinned).toContain('deviceId=mike');
  expect(appendSessionAssetDeviceScope(pinned, { deviceId: 'agle', workspaceId: 'other' })).toBe(
    pinned
  );
  expect(scopeSessionAssetCacheKey('same-asset', proof, { deviceId: 'mike' })).not.toBe(
    scopeSessionAssetCacheKey('same-asset', proof, { deviceId: 'agle' })
  );
  expect(scopeSessionAssetCacheKey('same-asset', pinned, { deviceId: 'agle' })).toBe(
    scopeSessionAssetCacheKey('same-asset', pinned, { deviceId: 'mike' })
  );
});

import { sessionAssetSourceScope } from './secureMediaRouting';
describe('proof ownership across selected device changes', () => {
  const proof = '/session-assets/aglit-mike-agent/manager-session/transfers/iphone.png';
  const read = (id: string) =>
    id === 'manager-session'
      ? { agentId: 'aglit-mike-agent', sessionContext: { deviceId: 'mike', workspaceId: 'team' } }
      : null;
  it('loads Mike proof from Mike while the selected desktop is Agle', () => {
    const scope = sessionAssetSourceScope(proof, { deviceId: 'agle', workspaceId: 'team' }, read);
    expect(appendSessionAssetDeviceScope(proof, scope)).toContain('deviceId=mike');
  });
  it('handles historical canonical session paths using the same saved owner', () => {
    expect(
      sessionAssetSourceScope(
        '/session-assets/sessions/manager-session/frame.png',
        { deviceId: 'agle' },
        read
      ).deviceId
    ).toBe('mike');
  });
  it('preserves explicit asset scope and does not borrow another agent session', () => {
    expect(
      appendSessionAssetDeviceScope(
        proof + '?deviceId=explicit',
        sessionAssetSourceScope(proof, { deviceId: 'agle' }, read)
      )
    ).toContain('deviceId=explicit');
    expect(
      sessionAssetSourceScope(
        proof.replace('aglit-mike-agent', 'another-agent'),
        { deviceId: 'agle' },
        read
      ).deviceId
    ).toBe('agle');
  });
});
