import { parsePersistentPublisherOrchestrationRequest } from './persistent-publisher-orchestrator';

const validRequest = {
  agentId: 'aglit-agle-agent',
  deviceId: 'device-1',
  streamId: 'display-1',
  streamType: 'desktop',
  sessionId: 'session-1',
  workspaceId: 'workspace-1',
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
  ])('rejects malformed or unknown input before side effects', input => {
    expect(parsePersistentPublisherOrchestrationRequest(input)).toBeNull();
  });
});
