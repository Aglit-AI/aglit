import {
  normalizePersistentPublisherOrchestrationRequest,
  parsePersistentPublisherOrchestrationRequest,
} from './persistent-publisher-orchestrator';

const validRequest = {
  agentId: 'aglit-agle-agent',
  deviceId: 'device-1',
  streamId: 'display-1',
  streamType: 'desktop',
  sessionId: 'session-1',
} as const;

describe('parsePersistentPublisherOrchestrationRequest', () => {
  it('accepts the generated publisher contract', () => {
    expect(parsePersistentPublisherOrchestrationRequest(validRequest)).toEqual(validRequest);
  });

  it.each([
    {},
    { ...validRequest, deviceId: '' },
    { ...validRequest, streamType: 'screen' },
    { ...validRequest, displayId: 1.5 },
    { ...validRequest, forceRestart: 'true' },
    { ...validRequest, unknownScope: 'device-2' },
    { ...validRequest, workspaceId: 'workspace-1' },
  ])('rejects malformed or unknown input before side effects', input => {
    expect(parsePersistentPublisherOrchestrationRequest(input)).toBeNull();
  });

  it('canonicalizes the legacy primary-display alias before orchestration', () => {
    expect(
      parsePersistentPublisherOrchestrationRequest({ ...validRequest, streamId: 'desktop' })
    ).toEqual({ ...validRequest, streamId: 'display-1', displayId: 1 });
  });
});

describe('normalizePersistentPublisherOrchestrationRequest', () => {
  it('does not rewrite non-desktop streams or an explicitly different display', () => {
    expect(
      normalizePersistentPublisherOrchestrationRequest({
        ...validRequest,
        streamId: 'desktop',
        streamType: 'browser',
      })
    ).toEqual({ ...validRequest, streamId: 'desktop', streamType: 'browser' });
    expect(
      normalizePersistentPublisherOrchestrationRequest({
        ...validRequest,
        streamId: 'desktop',
        displayId: 2,
      })
    ).toEqual({ ...validRequest, streamId: 'desktop', displayId: 2 });
  });
});
