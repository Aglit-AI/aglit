/**
 * GitHub Provider Types
 * TypeScript interfaces for GitHub tool operations and media handling
 */

export interface GitHubPROptions {
  title: string;
  body?: string;
  base?: string;
  head?: string;
  draft?: boolean;
  assignees?: string[];
  labels?: string[];
  reviewers?: string[];
  mediaFiles?: MediaFile[];
}

export interface GitHubIssueOptions {
  title: string;
  body?: string;
  assignees?: string[];
  labels?: string[];
  mediaFiles?: MediaFile[];
}

export interface MediaFile {
  path: string;
  type: 'image' | 'video';
  originalSize: number;
  maxSize?: number;
  quality?: number;
}

export interface CompressedMedia {
  originalPath: string;
  compressedPath?: string;
  uploadUrl?: string;
  embedMarkdown: string;
  compressionRatio?: number;
  finalSize: number;
  error?: string;
}

export interface UploadServiceConfig {
  name: string;
  endpoint: string;
  maxFileSize: number;
  supportedTypes: string[];
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface GitHubCommandResult {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  command: string;
  prUrl?: string;
  issueUrl?: string;
  mediaResults?: CompressedMedia[];
}

export interface CompressionOptions {
  images: {
    maxSize: number; // bytes
    quality: number; // 0-100
    format: 'jpeg' | 'png' | 'webp';
  };
  videos: {
    maxSize: number; // bytes
    quality: 'low' | 'medium' | 'high';
    format: 'mp4';
  };
}

export interface GitHubProviderConfig {
  defaultBase: string;
  uploadService: UploadServiceConfig;
  compression: CompressionOptions;
  ghCliPath?: string;
}