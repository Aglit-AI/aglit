import { callLocalSdkIpc } from '@aglit-ai/sdk';

import { AglitTool } from './aglit-tool';

jest.mock('@aglit-ai/sdk', () => ({
  callLocalSdkIpc: jest.fn(),
}));

describe('AglitTool', () => {
  const callLocalSdkIpcMock = jest.mocked(callLocalSdkIpc);

  beforeEach(() => {
    jest.restoreAllMocks();
    callLocalSdkIpcMock.mockReset();
  });

  it('returns validation error when action is missing', async () => {
    const tool = new AglitTool();
    const result = await tool.execute({});
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('action is required');
  });

  it('calls package-resources list endpoint for list_references', async () => {
    callLocalSdkIpcMock.mockResolvedValue({ success: true, references: [] });

    const tool = new AglitTool();
    const result = await tool.execute({ action: 'list_references' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledTimes(1);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/system/package-resources/references',
      body: undefined,
      headers: undefined,
    });
  });

  it('returns source zip URL for get_source_zip_url without IPC request', async () => {
    const tool = new AglitTool();
    const result = await tool.execute({
      action: 'get_source_zip_url',
      workspaceId: 'ref-123',
    });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).not.toHaveBeenCalled();
    expect((result._meta as any)?.result?.sourceZipUrl).toBe(
      '/system/package-resources/references/ref-123/source-zip'
    );
  });

  it('calls diff endpoint for get_diff', async () => {
    callLocalSdkIpcMock.mockResolvedValue({
      success: true,
      hasDiff: false,
      diffText: '',
    });

    const tool = new AglitTool();
    const result = await tool.execute({ action: 'get_diff', workspaceId: 'ref-123' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/system/package-resources/references/ref-123/diff',
      body: undefined,
      headers: undefined,
    });
  });

  it('calls clone endpoint for clone_repo', async () => {
    callLocalSdkIpcMock.mockResolvedValue({
      success: true,
      clonePath: '/tmp/example',
    });

    const tool = new AglitTool();
    const result = await tool.execute({
      action: 'clone_repo',
      workspaceId: 'ref-123',
      clonePath: '/tmp/example',
    });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/system/package-resources/references/ref-123/clone',
      body: {
        clonePath: '/tmp/example',
      },
      headers: {
        'content-type': 'application/json',
      },
    });
  });
});
