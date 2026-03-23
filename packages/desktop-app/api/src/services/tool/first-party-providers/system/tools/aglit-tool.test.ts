import { AglitTool } from './aglit-tool';

describe('AglitTool', () => {
  const originalFetch = global.fetch;
  const originalServerPort = process.env.SERVER_PORT;
  const originalAglitApiUrl = process.env.AGLIT_API_URL;

  beforeEach(() => {
    process.env.SERVER_PORT = '49117';
    delete process.env.AGLIT_API_URL;
    jest.restoreAllMocks();
  });

  afterAll(() => {
    global.fetch = originalFetch;
    if (originalServerPort === undefined) {
      delete process.env.SERVER_PORT;
    } else {
      process.env.SERVER_PORT = originalServerPort;
    }
    if (originalAglitApiUrl === undefined) {
      delete process.env.AGLIT_API_URL;
    } else {
      process.env.AGLIT_API_URL = originalAglitApiUrl;
    }
  });

  it('returns validation error when action is missing', async () => {
    const tool = new AglitTool();
    const result = await tool.execute({});
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('action is required');
  });

  it('calls package-resources list endpoint for list_references', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'application/json' },
      json: async () => ({ success: true, references: [] }),
      text: async () => '',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const tool = new AglitTool();
    const result = await tool.execute({ action: 'list_references' });

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49117/system/package-resources/references',
      expect.objectContaining({
        method: 'GET',
      })
    );
  });

  it('returns source zip URL for get_source_zip_url without fetch', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const tool = new AglitTool();
    const result = await tool.execute({
      action: 'get_source_zip_url',
      workspaceId: 'ref-123',
    });

    expect(result.isError).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((result._meta as any)?.result?.sourceZipUrl).toBe(
      'http://127.0.0.1:49117/system/package-resources/references/ref-123/source-zip'
    );
  });

  it('calls diff endpoint for get_diff', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'application/json' },
      json: async () => ({ success: true, hasDiff: false, diffText: '' }),
      text: async () => '',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const tool = new AglitTool();
    const result = await tool.execute({ action: 'get_diff', workspaceId: 'ref-123' });

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49117/system/package-resources/references/ref-123/diff',
      expect.objectContaining({
        method: 'GET',
      })
    );
  });

  it('calls clone endpoint for clone_repo', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'application/json' },
      json: async () => ({ success: true, clonePath: '/tmp/example' }),
      text: async () => '',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const tool = new AglitTool();
    const result = await tool.execute({
      action: 'clone_repo',
      workspaceId: 'ref-123',
      clonePath: '/tmp/example',
    });

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49117/system/package-resources/references/ref-123/clone',
      expect.objectContaining({
        method: 'POST',
      })
    );
  });
});
