import { PhotosTool } from './photos';
import { sampleRandomPhotos } from '../../shared/random-photo-sampler';

jest.mock('../../shared/random-photo-sampler', () => ({
  sampleRandomPhotos: jest.fn(),
}));

const successResult = {
  content: [{ type: 'text', text: 'ok' }],
  isError: false,
} as any;

describe('PhotosTool', () => {
  const mockedSampleRandomPhotos = sampleRandomPhotos as jest.MockedFunction<
    typeof sampleRandomPhotos
  >;

  afterEach(() => {
    jest.restoreAllMocks();
    mockedSampleRandomPhotos.mockReset();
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

  it('builds native search terms as phrase plus OR tokens', () => {
    const tool = new PhotosTool();
    const terms = (tool as any).buildNativeSearchTerms(
      'portrait selfie outdoors landscape travel city nature'
    );
    expect(terms).toEqual([
      'portrait selfie outdoors landscape travel city nature',
      'portrait',
      'selfie',
      'outdoors',
      'landscape',
      'travel',
      'city',
      'nature',
    ]);
  });

  it('search script avoids full-library fallback scan', async () => {
    const tool = new PhotosTool();
    jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {});
    const execSpy = jest
      .spyOn(tool as any, 'executeAppleScriptWithTimeoutRetry')
      .mockResolvedValue({
        success: true,
        output: 'No photos found matching: portrait',
      });

    const result = await tool.execute({
      action: 'search',
      query: 'portrait selfie outdoors landscape travel city nature',
      date_range: 'all',
      limit: 20,
    } as any);

    expect(result.isError).toBe(false);
    const context = execSpy.mock.calls[0]?.[0];
    const script = String(context?.script ?? '');
    expect(script).toContain('set searchTerms to');
    expect(script).toContain('"portrait"');
    expect(script).toContain('"selfie"');
    expect(script).not.toContain('repeat with currentPhoto in allPhotos');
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

  it('returns structured recent photos with file paths for get_recent_photos', async () => {
    const tool = new PhotosTool();
    jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {});
    mockedSampleRandomPhotos.mockResolvedValue([
      {
        filePath: '/Users/allen/Pictures/photo-a.jpg',
        location: '/Users/allen/Pictures',
        locationLabel: 'Pictures',
        caption: 'photo-a',
        modifiedAt: '2026-03-12T10:00:00.000Z',
      },
    ] as any);

    const result = await tool.execute({
      action: 'get_recent_photos',
      limit: 2,
    } as any);

    expect(result.isError).toBe(false);
    expect(mockedSampleRandomPhotos).toHaveBeenCalledWith(
      expect.objectContaining({
        count: 2,
        includeAssetUrl: false,
        preferRecent: true,
      })
    );
    const metaResult = (result as any)._meta?.result;
    expect(Array.isArray(metaResult?.photos)).toBe(true);
    expect(metaResult.photos[0]?.filePath).toBe('/Users/allen/Pictures/photo-a.jpg');
  });
});
