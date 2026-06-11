import { resolveWebRtcRequestAgentId } from './remote-desktop-webrtc-subrouter';

const request = (input: {
  bodyAgentId?: string;
  queryAgentId?: string;
  resolvedAgentId?: string;
}) =>
  ({
    body: input.bodyAgentId ? { agentId: input.bodyAgentId } : {},
    query: input.queryAgentId ? { agentId: input.queryAgentId } : {},
    resolvedAgent: input.resolvedAgentId
      ? {
          agentId: input.resolvedAgentId,
          subdomainHash: input.resolvedAgentId,
          isVerified: true,
        }
      : undefined,
  }) as any;

describe('resolveWebRtcRequestAgentId', () => {
  it('uses the scoped resolved agent when a stale root-agent body is submitted', () => {
    expect(
      resolveWebRtcRequestAgentId(
        request({
          bodyAgentId: 'root-agent',
          queryAgentId: 'aglit-agle-agent',
          resolvedAgentId: 'aglit-agle-agent',
        })
      )
    ).toBe('aglit-agle-agent');
  });

  it('preserves an explicit non-root body agent', () => {
    expect(
      resolveWebRtcRequestAgentId(
        request({
          bodyAgentId: 'custom-agent',
          queryAgentId: 'aglit-agle-agent',
          resolvedAgentId: 'aglit-agle-agent',
        })
      )
    ).toBe('custom-agent');
  });
});
