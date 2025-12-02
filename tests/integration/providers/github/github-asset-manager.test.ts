/**
 * GitHub Asset Manager Unit Tests
 * Tests the GitHub release asset upload functionality
 */

import { GitHubAssetManager } from '../../../../packages/desktop-app/api/src/services/tool/first-party-providers/github/utils/github-asset-manager';
import { GitHubCLIWrapper } from '../../../../packages/desktop-app/api/src/services/tool/first-party-providers/github/utils/gh-cli-wrapper';
import { CompressedMedia } from '../../../../packages/desktop-app/api/src/services/tool/first-party-providers/github/types';

jest.mock('fs', () => ({
  promises: {
    access: jest.fn()
  }
}));

const mockedFs = jest.requireMock('fs') as { promises: { access: jest.Mock } };

describe('GitHubAssetManager', () => {
  let assetManager: GitHubAssetManager;
  let mockGhCli: jest.Mocked<GitHubCLIWrapper>;

  beforeEach(() => {
    // Clear all mocks
    jest.clearAllMocks();
    mockedFs.promises.access.mockResolvedValue(undefined);

    // Create mock instance
    mockGhCli = {
      checkAvailability: jest.fn(),
      getRepoInfo: jest.fn(),
      parseJsonOutput: jest.fn(),
      checkReleaseExists: jest.fn(),
      createRelease: jest.fn(),
      uploadReleaseAsset: jest.fn(),
      generateAssetUrl: jest.fn(),
    } as any;

    assetManager = new GitHubAssetManager();
    (assetManager as any).ghCli = mockGhCli;

    // Setup default mocks
    mockGhCli.checkAvailability.mockResolvedValue({
      available: true,
      authenticated: true
    });

    mockGhCli.getRepoInfo.mockResolvedValue({
      success: true,
      stdout: JSON.stringify({
        url: 'https://github.com/test/repo',
        owner: { login: 'test' },
        name: 'repo'
      }),
      stderr: '',
      exitCode: 0,
      command: 'gh repo view'
    });
    mockGhCli.parseJsonOutput.mockImplementation((stdout: string) => JSON.parse(stdout));

    mockGhCli.checkReleaseExists.mockResolvedValue({
      exists: false
    });

    mockGhCli.createRelease.mockResolvedValue({
      success: true,
      stdout: 'Release created',
      stderr: '',
      exitCode: 0,
      command: 'gh release create'
    });

    mockGhCli.uploadReleaseAsset.mockResolvedValue({
      success: true,
      stdout: 'Asset uploaded',
      stderr: '',
      exitCode: 0,
      command: 'gh release upload'
    });

    mockGhCli.generateAssetUrl.mockReturnValue(
      'https://github.com/test/repo/releases/download/tag/file.jpg'
    );
  });

  describe('Availability Testing', () => {
    test('should check GitHub CLI availability', async () => {
      const result = await assetManager.testAvailability();

      expect(result.available).toBe(true);
      expect(result.error).toBeUndefined();
      expect(mockGhCli.checkAvailability).toHaveBeenCalled();
    });

    test('should handle GitHub CLI not available', async () => {
      mockGhCli.checkAvailability.mockResolvedValue({
        available: false,
        authenticated: false,
        error: 'GitHub CLI not found'
      });

      const result = await assetManager.testAvailability();

      expect(result.available).toBe(false);
      expect(result.error).toContain('GitHub CLI is not installed');
    });

    test('should handle GitHub CLI not authenticated', async () => {
      mockGhCli.checkAvailability.mockResolvedValue({
        available: true,
        authenticated: false,
        error: 'Not authenticated'
      });

      const result = await assetManager.testAvailability();

      expect(result.available).toBe(false);
      expect(result.error).toContain('GitHub CLI is not authenticated');
    });
  });

  describe('Repository Information', () => {
    test('should get repository information successfully', async () => {
      const compressedMedia: CompressedMedia[] = [];

      await assetManager.uploadFiles(compressedMedia);

      expect(mockGhCli.getRepoInfo).toHaveBeenCalled();
    });

    test('should handle repository info failure', async () => {
      mockGhCli.getRepoInfo.mockResolvedValue({
        success: false,
        stdout: '',
        stderr: 'Not a git repository',
        exitCode: 1,
        command: 'gh repo view'
      });

      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/file.jpg',
          compressedPath: '/tmp/compressed.jpg',
          embedMarkdown: '![test]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results).toHaveLength(1);
      expect(results[0].error).toContain('Could not get repository information');
    });
  });

  describe('Release Management', () => {
    test('should create new release when none exists', async () => {
      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/file.jpg',
          compressedPath: '/tmp/compressed.jpg',
          embedMarkdown: '![test]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      await assetManager.uploadFiles(compressedMedia);

      expect(mockGhCli.checkReleaseExists).toHaveBeenCalled();
      expect(mockGhCli.createRelease).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining('Media Assets'),
          notes: expect.stringContaining('Automated release'),
          prerelease: true
        })
      );
    });

    test('should use existing release when available', async () => {
      mockGhCli.checkReleaseExists.mockResolvedValue({
        exists: true,
        url: 'https://github.com/test/repo/releases/tag/media-assets-2025-09-16'
      });

      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/file.jpg',
          compressedPath: '/tmp/compressed.jpg',
          embedMarkdown: '![test]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      await assetManager.uploadFiles(compressedMedia);

      expect(mockGhCli.checkReleaseExists).toHaveBeenCalled();
      expect(mockGhCli.createRelease).not.toHaveBeenCalled();
    });

    test('should handle release creation failure', async () => {
      mockGhCli.createRelease.mockResolvedValue({
        success: false,
        stdout: '',
        stderr: 'Permission denied',
        exitCode: 1,
        command: 'gh release create'
      });

      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/file.jpg',
          compressedPath: '/tmp/compressed.jpg',
          embedMarkdown: '![test]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results).toHaveLength(1);
      expect(results[0].error).toContain('Failed to create/access release');
    });
  });

  describe('Asset Upload', () => {
    test('should upload assets successfully', async () => {
      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/original.jpg',
          compressedPath: '/tmp/compressed.jpg',
          embedMarkdown: '![test]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results).toHaveLength(1);
      expect(results[0].error).toBeUndefined();
      expect(results[0].uploadUrl).toBe('https://github.com/test/repo/releases/download/tag/file.jpg');
      expect(results[0].embedMarkdown).toContain('https://github.com/test/repo');
      expect(mockGhCli.uploadReleaseAsset).toHaveBeenCalled();
    });

    test('should handle upload failures', async () => {
      mockGhCli.uploadReleaseAsset.mockResolvedValue({
        success: false,
        stdout: '',
        stderr: 'File not found',
        exitCode: 1,
        command: 'gh release upload'
      });

      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/file.jpg',
          compressedPath: '/tmp/compressed.jpg',
          embedMarkdown: '![test]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results).toHaveLength(1);
      expect(results[0].error).toContain('GitHub upload failed');
      expect(results[0].embedMarkdown).toContain('#upload-failed');
    });

    test('should skip files with compression errors', async () => {
      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/good.jpg',
          compressedPath: '/tmp/good.jpg',
          embedMarkdown: '![good]({{UPLOAD_URL}})',
          finalSize: 1000
        },
        {
          originalPath: '/test/bad.jpg',
          embedMarkdown: '![bad]({{UPLOAD_URL}})',
          finalSize: 0,
          error: 'Compression failed'
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results).toHaveLength(2);
      expect(results[0].error).toBeUndefined();
      expect(results[1].error).toBe('Compression failed');
      expect(mockGhCli.uploadReleaseAsset).toHaveBeenCalledTimes(1);
    });

    test('should use compressed path when available, otherwise original', async () => {
      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/original1.jpg',
          compressedPath: '/tmp/compressed1.jpg',
          embedMarkdown: '![test1]({{UPLOAD_URL}})',
          finalSize: 1000
        },
        {
          originalPath: '/test/original2.jpg',
          // No compressedPath
          embedMarkdown: '![test2]({{UPLOAD_URL}})',
          finalSize: 2000
        }
      ];

      await assetManager.uploadFiles(compressedMedia);

      expect(mockGhCli.uploadReleaseAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          files: ['/tmp/compressed1.jpg']
        })
      );

      expect(mockGhCli.uploadReleaseAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          files: ['/test/original2.jpg']
        })
      );
    });
  });

  describe('URL Generation', () => {
    test('should replace placeholder URLs in markdown', async () => {
      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/image.jpg',
          compressedPath: '/tmp/image_compressed.jpg',
          embedMarkdown: '![My Image]({{UPLOAD_URL}})',
          finalSize: 1000
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results[0].embedMarkdown).not.toContain('{{UPLOAD_URL}}');
      expect(results[0].embedMarkdown).toContain('https://github.com/test/repo');
    });
  });

  describe('Batch Upload', () => {
    test('should process multiple files', async () => {
      const compressedMedia: CompressedMedia[] = [
        {
          originalPath: '/test/file1.jpg',
          compressedPath: '/tmp/file1.jpg',
          embedMarkdown: '![file1]({{UPLOAD_URL}})',
          finalSize: 1000
        },
        {
          originalPath: '/test/file2.png',
          compressedPath: '/tmp/file2.png',
          embedMarkdown: '![file2]({{UPLOAD_URL}})',
          finalSize: 2000
        }
      ];

      const results = await assetManager.uploadFiles(compressedMedia);

      expect(results).toHaveLength(2);
      expect(mockGhCli.uploadReleaseAsset).toHaveBeenCalledTimes(2);
    });

    test('should handle empty media array', async () => {
      const results = await assetManager.uploadFiles([]);

      expect(results).toHaveLength(0);
      expect(mockGhCli.uploadReleaseAsset).not.toHaveBeenCalled();
    });
  });

  describe('Release Tag Generation', () => {
    test('should generate date-based release tags', () => {
      const today = new Date();
      const year = today.getFullYear();
      const month = String(today.getMonth() + 1).padStart(2, '0');
      const day = String(today.getDate()).padStart(2, '0');
      const expectedTag = `media-assets-${year}-${month}-${day}`;

      // Access private method for testing
      const generateReleaseTag = (assetManager as any).generateReleaseTag.bind(assetManager);
      const actualTag = generateReleaseTag();

      expect(actualTag).toBe(expectedTag);
    });
  });
});
