/**
 * GitHub Release Asset Manager
 * Handles uploading compressed media to GitHub releases
 */

import { promises as fs } from 'fs';
import path from 'path';
import { CompressedMedia } from '../types.js';
import { GitHubCLIWrapper } from './gh-cli-wrapper.js';

export class GitHubAssetManager {
  private ghCli: GitHubCLIWrapper;

  constructor() {
    this.ghCli = new GitHubCLIWrapper();
  }

  /**
   * Upload compressed media files to GitHub release
   */
  async uploadFiles(compressedMedia: CompressedMedia[], workingDirectory?: string): Promise<CompressedMedia[]> {
    console.log(`📤 Uploading ${compressedMedia.length} files to GitHub release...`);

    // Get repository information
    const repoInfo = await this.getRepositoryInfo(workingDirectory);
    if (!repoInfo) {
      return compressedMedia.map(media => ({
        ...media,
        error: 'Could not get repository information'
      }));
    }

    // Generate release tag for media assets
    const releaseTag = this.generateReleaseTag();

    // Ensure release exists
    const releaseResult = await this.ensureReleaseExists(releaseTag, workingDirectory);
    if (!releaseResult.success) {
      return compressedMedia.map(media => ({
        ...media,
        error: `Failed to create/access release: ${releaseResult.error}`
      }));
    }

    // Upload files to the release
    const uploadPromises = compressedMedia.map(media =>
      this.uploadFile(media, releaseTag, repoInfo.url, workingDirectory)
    );
    const results = await Promise.all(uploadPromises);

    const successful = results.filter(r => r.uploadUrl).length;
    console.log(`✅ Uploaded ${successful}/${compressedMedia.length} files successfully to GitHub release`);

    return results;
  }

  /**
   * Upload a single compressed media file to GitHub release
   */
  private async uploadFile(
    media: CompressedMedia,
    releaseTag: string,
    repoUrl: string,
    workingDirectory?: string
  ): Promise<CompressedMedia> {
    if (media.error) {
      return media; // Skip files that failed compression
    }

    const filePath = media.compressedPath || media.originalPath;

    try {
      console.log(`📤 Uploading ${filePath} to GitHub release ${releaseTag}...`);

      // Check file exists
      await fs.access(filePath);
      const fileName = path.basename(filePath);

      // Upload to GitHub release
      const uploadResult = await this.ghCli.uploadReleaseAsset({
        tag: releaseTag,
        files: [filePath],
        clobber: true, // Overwrite if exists
        workingDirectory
      });

      if (!uploadResult.success) {
        throw new Error(`GitHub upload failed: ${uploadResult.stderr}`);
      }

      // Generate GitHub asset URL
      const uploadUrl = this.ghCli.generateAssetUrl(repoUrl, releaseTag, fileName);

      // Update the markdown with the actual GitHub URL
      const updatedMarkdown = media.embedMarkdown.replace('{{UPLOAD_URL}}', uploadUrl);

      console.log(`✅ Upload successful: ${uploadUrl}`);

      return {
        ...media,
        uploadUrl,
        embedMarkdown: updatedMarkdown
      };
    } catch (error) {
      console.error(`❌ Upload failed for ${filePath}:`, error);
      return {
        ...media,
        error: error instanceof Error ? error.message : String(error),
        embedMarkdown: media.embedMarkdown.replace('{{UPLOAD_URL}}', '#upload-failed')
      };
    }
  }

  /**
   * Get repository information
   */
  private async getRepositoryInfo(workingDirectory?: string): Promise<{ url: string; owner: string; name: string } | null> {
    try {
      const result = await this.ghCli.getRepoInfo(workingDirectory);
      if (!result.success) {
        console.error('Failed to get repository info:', result.stderr);
        return null;
      }

      const repoData = this.ghCli.parseJsonOutput(result.stdout);
      if (!repoData?.url || !repoData?.owner?.login || !repoData?.name) {
        console.error('Invalid repository data:', repoData);
        return null;
      }

      return {
        url: repoData.url,
        owner: repoData.owner.login,
        name: repoData.name
      };
    } catch (error) {
      console.error('Error getting repository info:', error);
      return null;
    }
  }

  /**
   * Ensure a release exists for media assets
   */
  private async ensureReleaseExists(
    releaseTag: string,
    workingDirectory?: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      // Check if release already exists
      const existsResult = await this.ghCli.checkReleaseExists(releaseTag, workingDirectory);

      if (existsResult.exists) {
        console.log(`📦 Using existing release: ${releaseTag}`);
        return { success: true };
      }

      // Create new release
      console.log(`📦 Creating new release: ${releaseTag}`);
      const createResult = await this.ghCli.createRelease({
        tag: releaseTag,
        title: `Media Assets ${releaseTag}`,
        notes: 'Automated release for media assets uploaded via GitHub operations tool',
        draft: false,
        prerelease: true, // Mark as prerelease since it's for assets
        workingDirectory
      });

      if (!createResult.success) {
        throw new Error(`Failed to create release: ${createResult.stderr}`);
      }

      console.log(`✅ Created release: ${releaseTag}`);
      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ Failed to ensure release exists:`, errorMessage);
      return {
        success: false,
        error: errorMessage
      };
    }
  }

  /**
   * Generate a release tag for media assets
   */
  private generateReleaseTag(): string {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `media-assets-${year}-${month}-${day}`;
  }

  /**
   * Test GitHub CLI availability for asset uploads
   */
  async testAvailability(): Promise<{ available: boolean; error?: string }> {
    try {
      const availability = await this.ghCli.checkAvailability();

      if (!availability.available) {
        return {
          available: false,
          error: 'GitHub CLI is not installed or not in PATH'
        };
      }

      if (!availability.authenticated) {
        return {
          available: false,
          error: 'GitHub CLI is not authenticated. Run `gh auth login` first.'
        };
      }

      return { available: true };
    } catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
}