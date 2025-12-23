/**
 * GitHub Tools Integration Tests
 * Tests the complete GitHub tools workflow including image upload to releases
 */

import { promises as fs } from 'fs';
import path from 'path';
import { GitHubOperationsTool } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/github/tools/github-operations';
import { GitHubAssetManager } from '../../packages/desktop-app/electron/tools/providers/github/utils/github-asset-manager';
import { MediaCompressor } from '../../packages/desktop-app/electron/tools/providers/github/utils/compression';
import { GitHubCLIWrapper } from '../../packages/desktop-app/electron/tools/providers/github/utils/gh-cli-wrapper';

const getFirstText = (result: { content: Array<{ type: string; text?: string }> }): string => {
  const entry = result.content[0];
  if (entry?.type === 'text' && typeof entry.text === 'string') {
    return entry.text;
  }
  return '';
};

describe('GitHub Tools Integration', () => {
  let githubTool: GitHubOperationsTool;
  let assetManager: GitHubAssetManager;
  let compressor: MediaCompressor;
  let ghCli: GitHubCLIWrapper;
  let testImagePath: string;
  let testReleaseTag: string;

  beforeAll(async () => {
    githubTool = new GitHubOperationsTool();
    assetManager = new GitHubAssetManager();
    compressor = new MediaCompressor();
    ghCli = new GitHubCLIWrapper();

    // Create a test image for upload testing
    testImagePath = path.join(__dirname, '../fixtures/test-image.png');
    testReleaseTag = `test-assets-${Date.now()}`;

    // Create test image directory
    await fs.mkdir(path.dirname(testImagePath), { recursive: true });

    // Copy a system image for testing
    const systemImagePath = '/System/Library/Assistant/FlowDelegatePlugins/SocialConversationFlowDelegatePlugin.bundle/Contents/Resources/paper.png';
    try {
      await fs.copyFile(systemImagePath, testImagePath);
    } catch {
      // Fallback: create a simple PNG header for testing
      const pngHeader = Buffer.from([
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
        0x00, 0x00, 0x00, 0x0D, // IHDR chunk length
        0x49, 0x48, 0x44, 0x52, // IHDR
        0x00, 0x00, 0x00, 0x10, // Width: 16
        0x00, 0x00, 0x00, 0x10, // Height: 16
        0x08, 0x06, 0x00, 0x00, 0x00, // Bit depth, color type, compression, filter, interlace
        0x1F, 0xF3, 0xFF, 0x61, // CRC
        0x00, 0x00, 0x00, 0x00, // IEND chunk length
        0x49, 0x45, 0x4E, 0x44, // IEND
        0xAE, 0x42, 0x60, 0x82  // CRC
      ]);
      await fs.writeFile(testImagePath, pngHeader);
    }
  });

  afterAll(async () => {
    // Cleanup test files
    try {
      await fs.unlink(testImagePath);
    } catch {
      // Ignore cleanup errors
    }

    // Cleanup test release if it was created
    try {
      await ghCli.executeCommand(['release', 'delete', testReleaseTag, '--yes']);
    } catch {
      // Ignore cleanup errors
    }
  });

  describe('GitHub CLI Availability', () => {
    test('should detect GitHub CLI availability and authentication', async () => {
      const availability = await ghCli.checkAvailability();

      expect(availability.available).toBe(true);
      expect(availability.authenticated).toBe(true);
      expect(availability.error).toBeUndefined();
    });

    test('should execute basic GitHub CLI commands', async () => {
      const result = await ghCli.executeCommand(['--version']);

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('gh version');
      expect(result.exitCode).toBe(0);
    });
  });

  describe('Media Compression', () => {
    test('should compress valid images successfully', async () => {
      const mediaFile = {
        path: testImagePath,
        type: 'image' as const,
        originalSize: 0
      };

      const result = await compressor.compressFile(mediaFile);

      expect(result.error).toBeUndefined();
      expect(result.originalPath).toBe(testImagePath);
      expect(result.compressedPath).toBeDefined();
      expect(result.finalSize).toBeGreaterThan(0);
      expect(result.embedMarkdown).toContain('![');
    });

    test('should handle invalid image files gracefully', async () => {
      const invalidImagePath = path.join(__dirname, '../fixtures/invalid-image.png');
      await fs.writeFile(invalidImagePath, 'This is not an image');

      const mediaFile = {
        path: invalidImagePath,
        type: 'image' as const,
        originalSize: 0
      };

      const result = await compressor.compressFile(mediaFile);

      expect(result.error).toBeDefined();
      expect(result.error).toContain('File too small');

      // Cleanup
      await fs.unlink(invalidImagePath);
    });

    test('should reject nonexistent files', async () => {
      const mediaFile = {
        path: '/path/to/nonexistent/file.png',
        type: 'image' as const,
        originalSize: 0
      };

      const result = await compressor.compressFile(mediaFile);

      expect(result.error).toBeDefined();
      expect(result.error).toContain('ENOENT');
    });

    test('should apply file size limits', async () => {
      const largePath = path.join(__dirname, '../fixtures/large-file.png');
      const largeBuffer = Buffer.alloc(150 * 1024 * 1024); // 150MB
      await fs.writeFile(largePath, largeBuffer);

      const mediaFile = {
        path: largePath,
        type: 'image' as const,
        originalSize: 0
      };

      const result = await compressor.compressFile(mediaFile);

      expect(result.error).toBeDefined();
      expect(result.error).toContain('File too large');

      // Cleanup
      await fs.unlink(largePath);
    });
  });

  describe('GitHub Release Asset Management', () => {
    test('should test asset manager availability', async () => {
      const availability = await assetManager.testAvailability();

      expect(availability.available).toBe(true);
      expect(availability.error).toBeUndefined();
    });

    test('should create GitHub releases for media assets', async () => {
      const releaseTag = `test-release-${Date.now()}`;

      const result = await ghCli.createRelease({
        tag: releaseTag,
        title: `Test Release ${releaseTag}`,
        notes: 'Test release for integration testing',
        prerelease: true
      });

      expect(result.success).toBe(true);
      expect(result.exitCode).toBe(0);

      // Verify release exists
      const exists = await ghCli.checkReleaseExists(releaseTag);
      expect(exists.exists).toBe(true);

      // Cleanup
      await ghCli.executeCommand(['release', 'delete', releaseTag, '--yes']);
    });

    test('should generate correct asset URLs', async () => {
      const repoUrl = 'https://github.com/allenywang/aglit-ai';
      const tag = 'test-tag';
      const filename = 'test-file.jpg';

      const url = ghCli.generateAssetUrl(repoUrl, tag, filename);

      expect(url).toBe('https://github.com/allenywang/aglit-ai/releases/download/test-tag/test-file.jpg');
    });
  });

  describe('Complete GitHub Tool Workflow', () => {
    test('should execute GitHub operations tool without media files', async () => {
      const result = await githubTool.execute({
        operation: 'check_auth'
      });

      expect(result.isError).toBe(false);
      expect(result.content).toHaveLength(1);
      expect(getFirstText(result)).toContain('GitHub CLI Status');
      expect(result._meta?.toolName).toContain('github_operations');
      expect(result._meta?.operation).toBe('check_auth');
    });

    test('should handle GitHub operations with valid media files', async () => {
      const result = await githubTool.execute({
        operation: 'check_auth',
        mediaFiles: [
          {
            path: testImagePath,
            type: 'image'
          }
        ]
      });

      expect(result.isError).toBe(false);
      expect(getFirstText(result)).toContain('GitHub CLI Status');
      expect(result._meta?.operation).toBe('check_auth');
    });

    test('should handle invalid media files gracefully', async () => {
      const result = await githubTool.execute({
        operation: 'check_auth',
        mediaFiles: [
          {
            path: '/nonexistent/file.png',
            type: 'image'
          }
        ]
      });

      expect(result.isError).toBe(false);
      expect(getFirstText(result)).toContain('GitHub CLI Status');
      // Tool should continue working even with failed media processing
    });

    test('should validate tool definition schema', () => {
      const definition = githubTool.getToolDefinition();

      expect(definition.id).toContain('github_operations');
      expect(definition.name).toBe('GitHub Operations');
      expect(definition.description).toContain('GitHub release asset upload');
      expect(definition.inputSchema.properties.mediaFiles).toBeDefined();
      expect(definition.inputSchema.properties.releaseTag).toBeDefined();
      const schemaProperties = definition.inputSchema.properties as Record<string, unknown>;
      expect(schemaProperties['uploadService']).toBeUndefined(); // Should be removed
    });

    test('should handle repository operations', async () => {
      const result = await githubTool.execute({
        operation: 'repo_info'
      });

      expect(result.isError).toBe(false);
      expect(getFirstText(result)).toContain('Repo Info');
      expect(result._meta?.success).toBe(true);
    });

    test('should handle invalid operations gracefully', async () => {
      const result = await githubTool.execute({
        operation: 'invalid_operation'
      });

      expect(result.isError).toBe(true);
      expect(getFirstText(result)).toContain('Unsupported operation');
    });
  });

  describe('Error Handling and Edge Cases', () => {
    test('should handle GitHub CLI not authenticated', async () => {
      // Mock unavailable GitHub CLI for this test
      const mockGhCli = new GitHubCLIWrapper('nonexistent-gh-command');
      const mockTool = new GitHubOperationsTool();
      (mockTool as any).ghCli = mockGhCli;

      const result = await mockTool.execute({
        operation: 'repo_info'
      });

      expect(result.isError).toBe(true);
      expect(getFirstText(result)).toContain('GitHub CLI Setup Required');
    });

    test('should handle network timeouts gracefully', async () => {
      const result = await ghCli.executeCommand(['--help'], { timeout: 1 }); // Very short timeout

      // Should either succeed quickly or timeout gracefully
      expect([true, false]).toContain(result.success);
      if (!result.success) {
        expect(result.stderr).toContain('timed out');
      }
    });

    test('should cleanup temporary files', async () => {
      const compressor = new MediaCompressor();
      const tempDirPath = (compressor as any).tempDir;

      // Create some temporary files
      await fs.mkdir(tempDirPath, { recursive: true });
      await fs.writeFile(path.join(tempDirPath, 'temp1.jpg'), 'test');
      await fs.writeFile(path.join(tempDirPath, 'temp2.jpg'), 'test');

      await compressor.cleanup();

      const files = await fs.readdir(tempDirPath);
      expect(files).toHaveLength(0);
    });
  });
});
