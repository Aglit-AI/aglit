import { WindowsPhotosTool } from './photos';

const successResult = {
  content: [{ type: 'text', text: 'ok' }],
  isError: false,
} as any;

const withPlatform = async (platform: NodeJS.Platform, fn: () => Promise<void>): Promise<void> => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    await fn();
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(process, 'platform', originalDescriptor);
    }
  }
};

describe('WindowsPhotosTool', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('supports list action with sort=recent', async () => {
    await withPlatform('win32', async () => {
      const tool = new WindowsPhotosTool();
      const recentSpy = jest.spyOn(tool as any, 'getRecentPhotos').mockResolvedValue(successResult);

      const result = await tool.execute({ action: 'list', sort: 'recent', limit: 4 } as any);

      expect(result.isError).toBe(false);
      expect(recentSpy).toHaveBeenCalledWith(4);
    });
  });

  it('supports list action with sort=random and thumbnails=true', async () => {
    await withPlatform('win32', async () => {
      const tool = new WindowsPhotosTool();
      const randomSpy = jest.spyOn(tool as any, 'getRandomPhotos').mockResolvedValue(successResult);

      const result = await tool.execute({
        action: 'list',
        sort: 'random',
        limit: 6,
        thumbnails: true,
        thumbnail_max_size: 640,
        thumbnail_quality: 70,
      } as any);

      expect(result.isError).toBe(false);
      expect(randomSpy).toHaveBeenCalledWith(6, true, 640, 70);
    });
  });

  it('supports search alias action', async () => {
    await withPlatform('win32', async () => {
      const tool = new WindowsPhotosTool();
      const searchSpy = jest.spyOn(tool as any, 'searchPhotos').mockResolvedValue(successResult);

      const result = await tool.execute({
        action: 'search',
        query: 'beach',
        date_range: 'all',
        limit: 8,
      } as any);

      expect(result.isError).toBe(false);
      expect(searchSpy).toHaveBeenCalledWith('beach', 'all', 8);
    });
  });

  it('returns an error for unsupported list sort value', async () => {
    await withPlatform('win32', async () => {
      const tool = new WindowsPhotosTool();

      const result = await tool.execute({
        action: 'list',
        sort: 'alphabetical',
      } as any);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('Invalid sort value');
    });
  });
});
