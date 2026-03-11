import { PhotosTool } from './photos';

const successResult = {
  content: [{ type: 'text', text: 'ok' }],
  isError: false,
} as any;

describe('PhotosTool', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('supports list action with sort=recent', async () => {
    const tool = new PhotosTool();
    jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {});
    const recentSpy = jest.spyOn(tool as any, 'getRecentPhotos').mockResolvedValue(successResult);

    const result = await tool.execute({
      action: 'list',
      sort: 'recent',
      limit: 5,
    } as any);

    expect(result.isError).toBe(false);
    expect(recentSpy).toHaveBeenCalledWith(5);
  });

  it('supports list action with sort=random and thumbnails=true', async () => {
    const tool = new PhotosTool();
    jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {});
    const randomSpy = jest.spyOn(tool as any, 'getRandomPhotos').mockResolvedValue(successResult);

    const result = await tool.execute({
      action: 'list',
      sort: 'random',
      thumbnails: true,
      limit: 7,
      include_asset_url: true,
      asset_mode: 'thumbnail',
      discovery_max_directories: 140,
      discovery_max_candidates: 80,
      thumbnail_max_size: 720,
      thumbnail_quality: 66,
    } as any);

    expect(result.isError).toBe(false);
    expect(randomSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 7,
        thumbnails: true,
        includeAssetUrl: true,
        assetMode: 'thumbnail',
        discoveryMaxDirectories: 140,
        discoveryMaxCandidates: 80,
        thumbnailMaxSize: 720,
        thumbnailQuality: 66,
      })
    );
  });

  it('supports search alias action', async () => {
    const tool = new PhotosTool();
    jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {});
    const searchSpy = jest.spyOn(tool as any, 'searchPhotos').mockResolvedValue(successResult);

    const result = await tool.execute({
      action: 'search',
      query: 'beach',
      date_range: 'all',
      limit: 9,
    } as any);

    expect(result.isError).toBe(false);
    expect(searchSpy).toHaveBeenCalledWith('beach', 'all', 9);
  });

  it('returns an error for unsupported list sort value', async () => {
    const tool = new PhotosTool();
    jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {});

    const result = await tool.execute({
      action: 'list',
      sort: 'alphabetical',
    } as any);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('Invalid sort value');
  });
});
