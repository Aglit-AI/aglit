import { buildPersistentPublisherSupervisorUrl } from './persistent-publisher-supervisor';

describe('buildPersistentPublisherSupervisorUrl', () => {
  it('targets the default loopback supervisor without corrupting interpolation', () => {
    expect(buildPersistentPublisherSupervisorUrl(undefined, 49118)).toBe(
      'http://127.0.0.1:49118/__aglit/deploy/publisher/orchestrate'
    );
  });

  it('uses the configured supervisor host', () => {
    expect(buildPersistentPublisherSupervisorUrl('runtime-supervisor.internal', 49218)).toBe(
      'http://runtime-supervisor.internal:49218/__aglit/deploy/publisher/orchestrate'
    );
  });
});
