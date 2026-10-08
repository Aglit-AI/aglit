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
  const pinned = appendSessionAssetDeviceScope(proof, { deviceId: 'mike',  });
  expect(pinned).toContain('deviceId=mike');
  expect(appendSessionAssetDeviceScope(pinned, { deviceId: 'agle',  })).toBe(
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
      ? { agentId: 'aglit-mike-agent', sessionContext: { deviceId: 'mike',  } }
      : null;
  it('loads Mike proof from Mike while the selected desktop is Agle', () => {
    const scope = sessionAssetSourceScope(proof, { deviceId: 'agle',  }, read);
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

import { privateAssetRequest } from "@aglit-ai/types";
it("retains the saved agent on legacy thumbnail reads after encrypted POST conversion", () => {
  const reference =
    "/session-assets/sessions/manager-session/browser/frame.png";
  const scope = sessionAssetSourceScope(
    reference,
    { deviceId: "agle" },
    () => ({
      agentId: "aglit-mike-agent",
      sessionContext: { deviceId: "mike" },
    }),
  );
  const request = privateAssetRequest(
    "GET",
    appendSessionAssetDeviceScope(reference, scope),
  );
  expect(request.method).toBe("POST");
  expect(request.path).toBe("/assets/read?deviceId=mike");
  expect(request.body).toMatchObject({
    agentId: "aglit-mike-agent",
    sessionId: "manager-session",
  });
});

it("does not borrow the saved agent for an explicitly different device or replace an explicit agent", () => {
  const reference = "/session-assets/sessions/chat-1/frame.png";
  expect(
    appendSessionAssetDeviceScope(reference + "?deviceId=other", {
      deviceId: "mike",
      agentId: "aglit-mike-agent",
    }),
  ).not.toContain("agentId=");
  expect(
    appendSessionAssetDeviceScope(reference + "?agentId=explicit", {
      deviceId: "mike",
      agentId: "aglit-mike-agent",
    }),
  ).toContain("agentId=explicit");
  expect(
    appendSessionAssetDeviceScope(reference, { deviceId: "mike" }),
  ).not.toContain("agentId=");
});


it('uses an unopened stream conversation only for its exact session', () => {
  const reference = '/session-assets/sessions/history-chat/browser/frame.png';
  const context = { agentId: 'aglit-agle-agent', sessionId: 'history-chat' };
  const scope = sessionAssetSourceScope(reference, { deviceId: 'agle' }, () => null, context);
  expect(privateAssetRequest('GET', appendSessionAssetDeviceScope(reference, scope)).body)
    .toMatchObject({ agentId: 'aglit-agle-agent', sessionId: 'history-chat' });
  expect(sessionAssetSourceScope(reference, { deviceId: 'agle' }, () => null,
    { ...context, sessionId: 'other-chat' })).not.toHaveProperty('agentId');
  expect(sessionAssetSourceScope(reference.replace('/sessions/', '/other-agent/'),
    { deviceId: 'agle' }, () => null, context)).not.toHaveProperty('agentId');
});

it('keeps the saved conversation authoritative over stream context', () => {
  expect(sessionAssetSourceScope('/session-assets/sessions/history-chat/frame.png',
    { deviceId: 'agle' }, () => ({ agentId: 'saved-agent', sessionContext: { deviceId: 'saved-device' } }),
    { agentId: 'stream-agent', sessionId: 'history-chat' }))
    .toEqual({ agentId: 'saved-agent', deviceId: 'saved-device' });
});

it('fills a device-only dock binding from the exact stream conversation', () => {
  const reference = '/session-assets/sessions/history-chat/browser/frame.png';
  const read = () => ({ sessionContext: { deviceId: 'agle' } });
  const scope = sessionAssetSourceScope(reference, { deviceId: 'other' }, read,
    { agentId: 'aglit-agle-agent', sessionId: 'history-chat' });
  expect(privateAssetRequest('GET', appendSessionAssetDeviceScope(reference, scope)).body)
    .toMatchObject({ agentId: 'aglit-agle-agent', sessionId: 'history-chat' });
  expect(sessionAssetSourceScope(reference, { deviceId: 'other' }, read,
    { agentId: 'another', sessionId: 'different' })).not.toHaveProperty('agentId');
});

it('routes an unhydrated recent preview to its recorded employee rather than the selected employee', () => {
  const reference = '/session-assets/sessions/mike-chat/browser/frame.png';
  const scope = sessionAssetSourceScope(reference, { deviceId: 'agle' }, () => null,
    { agentId: 'mike-agent', sessionId: 'mike-chat', deviceId: 'mike' });
  expect(scope).toEqual({ deviceId: 'mike', agentId: 'mike-agent' });
  const request = privateAssetRequest('GET', appendSessionAssetDeviceScope(reference, scope));
  expect(request.method).toBe('POST');
  expect(request.path).toContain('deviceId=mike');
  expect(request.body).toMatchObject({ agentId: 'mike-agent', sessionId: 'mike-chat' });
});

it('does not apply a recent row scope to another session or owner and preserves explicit device scope', () => {
  const context = { agentId: 'mike-agent', sessionId: 'mike-chat', deviceId: 'mike' };
  expect(sessionAssetSourceScope('/session-assets/sessions/another-chat/frame.png',
    { deviceId: 'agle' }, () => null, context)).toEqual({ deviceId: 'agle' });
  expect(sessionAssetSourceScope('/session-assets/another-agent/mike-chat/frame.png',
    { deviceId: 'agle' }, () => null, context)).toEqual({ deviceId: 'agle' });
  expect(appendSessionAssetDeviceScope('/session-assets/sessions/mike-chat/frame.png?deviceId=explicit', context))
    .toContain('deviceId=explicit');
});
