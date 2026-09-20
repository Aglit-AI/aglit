import { extractSessionIdFromSessionAssetPath } from '../utils/sessionAssetPath';

describe('runtime session asset path identity', () => {
  it.each([
    ['/session-assets/sessions/session-legacy/proof.png', 'session-legacy'],
    ['/session-assets/aglit-agle-agent/session-agent/proof.png', 'session-agent'],
    [
      '/remote-access/api/session-assets/aglit-agle-agent/session-remote/proof.png',
      'session-remote',
    ],
    [
      '/remote-access/workspace/api/session-assets/aglit-agle-agent/session-workspace/proof.png',
      'session-workspace',
    ],
  ])('extracts the session from %s', (path, expected) => {
    expect(extractSessionIdFromSessionAssetPath(path)).toBe(expected);
  });
});
