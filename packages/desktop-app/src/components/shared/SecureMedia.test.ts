import { absoluteSessionPathToSessionAssets } from './SecureMedia';

describe('absoluteSessionPathToSessionAssets', () => {
  it('preserves the query and hash outside the encoded session asset pathname', () => {
    const result = absoluteSessionPathToSessionAssets(
      '/Users/test/Library/Application Support/Aglit AI/sessions/session-test/desktop/display-1/frame.png?deviceId=device-test&workspaceId=workspace-test#frame'
    );

    expect(result).toBe(
      '/session-assets/sessions/session-test/desktop/display-1/frame.png?deviceId=device-test&workspaceId=workspace-test#frame'
    );
    expect(result).not.toContain('%3FdeviceId%3D');
  });
});
