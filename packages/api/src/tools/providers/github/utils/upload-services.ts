/**
 * Upload Service Integrations
 * Handles uploading compressed media to external services
 */

import { promises as fs } from 'fs';
// Dynamic import for node-fetch (ES module)
async function getFetch() {
  const fetch = (await import('node-fetch')).default;
  return fetch;
}
// Use Node.js built-in FormData (available in Node 18+)
import { CompressedMedia, UploadServiceConfig } from '../types';

export class UploadServiceManager {
  private services: Map<string, UploadServiceConfig> = new Map();

  constructor() {
    this.initializeDefaultServices();
  }

  /**
   * Initialize default upload services
   */
  private initializeDefaultServices(): void {
    // file.io - Anonymous temporary file hosting
    this.services.set('file.io', {
      name: 'file.io',
      endpoint: 'https://file.io',
      maxFileSize: 100 * 1024 * 1024, // 100MB
      supportedTypes: ['image/*', 'video/*'],
      headers: {}
    });

    // 0x0.st - Anonymous temporary file hosting
    this.services.set('0x0.st', {
      name: '0x0.st',
      endpoint: 'https://0x0.st',
      maxFileSize: 512 * 1024 * 1024, // 512MB
      supportedTypes: ['image/*', 'video/*'],
      headers: {}
    });

    // transfer.sh - Anonymous temporary file hosting
    this.services.set('transfer.sh', {
      name: 'transfer.sh',
      endpoint: 'https://transfer.sh',
      maxFileSize: 10 * 1024 * 1024 * 1024, // 10GB
      supportedTypes: ['image/*', 'video/*'],
      headers: {}
    });
  }

  /**
   * Add a custom upload service
   */
  addService(id: string, config: UploadServiceConfig): void {
    this.services.set(id, config);
    console.log(`📤 Added upload service: ${config.name}`);
  }

  /**
   * Upload compressed media files to the preferred service
   */
  async uploadFiles(compressedMedia: CompressedMedia[], preferredService = 'file.io'): Promise<CompressedMedia[]> {
    console.log(`📤 Uploading ${compressedMedia.length} files to ${preferredService}...`);

    const uploadPromises = compressedMedia.map(media => this.uploadFile(media, preferredService));
    const results = await Promise.all(uploadPromises);

    const successful = results.filter(r => r.uploadUrl).length;
    console.log(`✅ Uploaded ${successful}/${compressedMedia.length} files successfully`);

    return results;
  }

  /**
   * Upload a single compressed media file
   */
  private async uploadFile(media: CompressedMedia, serviceName: string): Promise<CompressedMedia> {
    if (media.error) {
      return media; // Skip files that failed compression
    }

    const service = this.services.get(serviceName);
    if (!service) {
      return {
        ...media,
        error: `Upload service '${serviceName}' not found`
      };
    }

    const filePath = media.compressedPath || media.originalPath;

    try {
      console.log(`📤 Uploading ${filePath} to ${service.name}...`);

      // Check file size against service limits
      const stats = await fs.stat(filePath);
      if (stats.size > service.maxFileSize) {
        throw new Error(`File size (${this.formatBytes(stats.size)}) exceeds service limit (${this.formatBytes(service.maxFileSize)})`);
      }

      let uploadUrl: string;

      switch (serviceName) {
        case 'file.io':
          uploadUrl = await this.uploadToFileIO(filePath, service);
          break;
        case '0x0.st':
          uploadUrl = await this.uploadTo0x0(filePath, service);
          break;
        case 'transfer.sh':
          uploadUrl = await this.uploadToTransferSh(filePath, service);
          break;
        default:
          uploadUrl = await this.uploadToGenericService(filePath, service);
      }

      // Update the markdown with the actual URL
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
   * Upload to file.io service
   */
  private async uploadToFileIO(filePath: string, service: UploadServiceConfig): Promise<string> {
    // Safety check: limit buffer size to prevent memory issues
    const stats = await fs.stat(filePath);
    const maxBufferSize = 100 * 1024 * 1024; // 100MB max buffer

    if (stats.size > maxBufferSize) {
      throw new Error(`File too large for buffer: ${this.formatBytes(stats.size)} (max ${this.formatBytes(maxBufferSize)})`);
    }

    const fileBuffer = await fs.readFile(filePath);
    const fileName = filePath.split('/').pop() || 'file';

    const formData = new FormData();
    // Convert Buffer to Blob for Node.js FormData compatibility
    const fileBlob = new Blob([new Uint8Array(fileBuffer)]);
    formData.append('file', fileBlob, fileName);

    const fetch = await getFetch();
    const response = await fetch(service.endpoint, {
      method: 'POST',
      body: formData as any,
      headers: service.headers
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json() as any;

    if (!result.success || !result.link) {
      throw new Error(`Upload failed: ${result.message || 'Unknown error'}`);
    }

    return result.link;
  }

  /**
   * Upload to 0x0.st service
   */
  private async uploadTo0x0(filePath: string, service: UploadServiceConfig): Promise<string> {
    // Safety check: limit buffer size to prevent memory issues
    const stats = await fs.stat(filePath);
    const maxBufferSize = 100 * 1024 * 1024; // 100MB max buffer

    if (stats.size > maxBufferSize) {
      throw new Error(`File too large for buffer: ${this.formatBytes(stats.size)} (max ${this.formatBytes(maxBufferSize)})`);
    }

    const fileBuffer = await fs.readFile(filePath);
    const fileName = filePath.split('/').pop() || 'file';

    const formData = new FormData();
    // Convert Buffer to Blob for Node.js FormData compatibility
    const fileBlob = new Blob([new Uint8Array(fileBuffer)]);
    formData.append('file', fileBlob, fileName);

    const fetch = await getFetch();
    const response = await fetch(service.endpoint, {
      method: 'POST',
      body: formData as any,
      headers: service.headers
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const uploadUrl = await response.text();
    return uploadUrl.trim();
  }

  /**
   * Upload to transfer.sh service
   */
  private async uploadToTransferSh(filePath: string, service: UploadServiceConfig): Promise<string> {
    const fileBuffer = await fs.readFile(filePath);
    const fileName = filePath.split('/').pop() || 'file';

    const fetch = await getFetch();
    const response = await fetch(`${service.endpoint}/${fileName}`, {
      method: 'PUT',
      body: fileBuffer,
      headers: {
        ...service.headers,
        'Content-Type': 'application/octet-stream'
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const uploadUrl = await response.text();
    return uploadUrl.trim();
  }

  /**
   * Upload to a generic service (for custom integrations)
   */
  private async uploadToGenericService(filePath: string, service: UploadServiceConfig): Promise<string> {
    const fileBuffer = await fs.readFile(filePath);
    const fileName = filePath.split('/').pop() || 'file';

    const formData = new FormData();
    // Convert Buffer to Blob for Node.js FormData compatibility
    const fileBlob = new Blob([new Uint8Array(fileBuffer)]);
    formData.append('file', fileBlob, fileName);

    const fetch = await getFetch();
    const response = await fetch(service.endpoint, {
      method: 'POST',
      body: formData as any,
      headers: {
        ...service.headers,
        ...(service.apiKey ? { 'Authorization': `Bearer ${service.apiKey}` } : {})
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json() as any;

    // Try common response formats
    if (result.url) return result.url;
    if (result.link) return result.link;
    if (result.data?.url) return result.data.url;
    if (result.data?.link) return result.data.link;

    throw new Error('Upload successful but no URL found in response');
  }

  /**
   * Get available upload services
   */
  getAvailableServices(): UploadServiceConfig[] {
    return Array.from(this.services.values());
  }

  /**
   * Test upload service availability
   */
  async testService(serviceName: string): Promise<{ available: boolean; error?: string }> {
    const service = this.services.get(serviceName);
    if (!service) {
      return { available: false, error: 'Service not found' };
    }

    try {
      const fetch = await getFetch();
      const response = await fetch(service.endpoint, {
        method: 'HEAD'
      });

      return { available: response.ok };
    } catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Format bytes into human-readable string
   */
  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
  }
}