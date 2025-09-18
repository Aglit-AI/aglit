"use strict";
/**
 * Media Compression Utilities
 * Handles image and video compression for GitHub uploads
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MediaCompressor = void 0;
const sharp_1 = __importDefault(require("sharp"));
const fs_1 = require("fs");
const child_process_1 = require("child_process");
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
class MediaCompressor {
    constructor(options) {
        this.options = {
            images: {
                maxSize: 1024 * 1024, // 1MB
                quality: 80,
                format: 'jpeg',
                ...options?.images
            },
            videos: {
                maxSize: 10 * 1024 * 1024, // 10MB
                quality: 'medium',
                format: 'mp4',
                ...options?.videos
            }
        };
        this.tempDir = path_1.default.join(os_1.default.tmpdir(), 'github-tool-compression');
        this.ensureTempDir();
    }
    async ensureTempDir() {
        try {
            await fs_1.promises.mkdir(this.tempDir, { recursive: true });
        }
        catch (error) {
            console.warn('Failed to create temp directory:', error);
        }
    }
    /**
     * Compress a single media file
     */
    async compressFile(mediaFile) {
        const { path: filePath, type } = mediaFile;
        try {
            // Check if file exists
            await fs_1.promises.access(filePath);
            const stats = await fs_1.promises.stat(filePath);
            const originalSize = stats.size;
            // Safety check: prevent extremely large files that could crash the system
            const maxFileSize = 100 * 1024 * 1024; // 100MB max
            if (originalSize > maxFileSize) {
                throw new Error(`File too large: ${this.formatBytes(originalSize)} (max ${this.formatBytes(maxFileSize)})`);
            }
            // Check for minimum file size
            if (originalSize < 100) {
                throw new Error(`File too small: ${this.formatBytes(originalSize)} (min 100 bytes)`);
            }
            console.log(`🗜️ Compressing ${type} file: ${filePath} (${this.formatBytes(originalSize)})`);
            if (type === 'image') {
                return await this.compressImage(filePath, originalSize);
            }
            else if (type === 'video') {
                return await this.compressVideo(filePath, originalSize);
            }
            else {
                throw new Error(`Unsupported media type: ${type}`);
            }
        }
        catch (error) {
            console.error(`❌ Failed to compress ${filePath}:`, error);
            return {
                originalPath: filePath,
                embedMarkdown: `*Failed to process media file: ${path_1.default.basename(filePath)}*`,
                finalSize: 0,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }
    /**
     * Compress multiple media files in parallel
     */
    async compressFiles(mediaFiles) {
        console.log(`🗜️ Compressing ${mediaFiles.length} media files...`);
        const compressionPromises = mediaFiles.map(file => this.compressFile(file));
        const results = await Promise.all(compressionPromises);
        const successful = results.filter((r) => !r.error).length;
        console.log(`✅ Compressed ${successful}/${mediaFiles.length} files successfully`);
        return results;
    }
    /**
     * Compress an image using Sharp
     */
    async compressImage(imagePath, originalSize) {
        const ext = path_1.default.extname(imagePath).toLowerCase();
        const baseName = path_1.default.basename(imagePath, ext);
        const outputPath = path_1.default.join(this.tempDir, `${baseName}_compressed.${this.options.images.format}`);
        try {
            // Read file as buffer first to avoid Sharp from crashing on corrupted/invalid files
            const imageBuffer = await fs_1.promises.readFile(imagePath);
            // Create Sharp instance from buffer with error handling
            let sharpInstance;
            try {
                sharpInstance = (0, sharp_1.default)(imageBuffer);
            }
            catch (sharpError) {
                throw new Error(`Invalid image format or corrupted file: ${sharpError}`);
            }
            // Get image metadata with timeout and validation
            const metadata = await Promise.race([
                sharpInstance.metadata(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Metadata extraction timeout')), 10000))
            ]);
            // Validate metadata
            if (!metadata || !metadata.width || !metadata.height) {
                throw new Error('Invalid image: Missing width/height metadata');
            }
            // Check for reasonable image dimensions
            if (metadata.width > 20000 || metadata.height > 20000) {
                throw new Error(`Image too large: ${metadata.width}x${metadata.height} (max 20000x20000)`);
            }
            console.log(`📸 Image metadata: ${metadata.width}x${metadata.height}, format: ${metadata.format}`);
            // Resize if image is too large (width > 1920px)
            if (metadata.width && metadata.width > 1920) {
                sharpInstance = sharpInstance.resize(1920, null, {
                    withoutEnlargement: true
                });
            }
            // Apply compression based on target format
            if (this.options.images.format === 'jpeg') {
                sharpInstance = sharpInstance.jpeg({ quality: this.options.images.quality });
            }
            else if (this.options.images.format === 'png') {
                sharpInstance = sharpInstance.png({
                    quality: this.options.images.quality,
                    compressionLevel: 9
                });
            }
            else if (this.options.images.format === 'webp') {
                sharpInstance = sharpInstance.webp({ quality: this.options.images.quality });
            }
            // Save compressed image with timeout
            await Promise.race([
                sharpInstance.toFile(outputPath),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Image compression timeout')), 30000))
            ]);
            const compressedStats = await fs_1.promises.stat(outputPath);
            const finalSize = compressedStats.size;
            const compressionRatio = ((originalSize - finalSize) / originalSize) * 100;
            console.log(`✅ Image compressed: ${this.formatBytes(originalSize)} → ${this.formatBytes(finalSize)} (${compressionRatio.toFixed(1)}% reduction)`);
            return {
                originalPath: imagePath,
                compressedPath: outputPath,
                embedMarkdown: `![${baseName}]({{UPLOAD_URL}})`,
                compressionRatio,
                finalSize
            };
        }
        catch (error) {
            console.error(`❌ Image compression failed:`, error);
            throw error;
        }
    }
    /**
     * Compress a video using FFmpeg
     */
    async compressVideo(videoPath, originalSize) {
        const ext = path_1.default.extname(videoPath).toLowerCase();
        const baseName = path_1.default.basename(videoPath, ext);
        const outputPath = path_1.default.join(this.tempDir, `${baseName}_compressed.${this.options.videos.format}`);
        // Check if FFmpeg is available
        const ffmpegAvailable = await this.checkFFmpegAvailability();
        if (!ffmpegAvailable) {
            console.warn('⚠️ FFmpeg not available, skipping video compression');
            return {
                originalPath: videoPath,
                embedMarkdown: `*Video file: ${baseName}${ext} (compression requires FFmpeg)*`,
                finalSize: originalSize,
                error: 'FFmpeg not available for video compression'
            };
        }
        return new Promise((resolve) => {
            // FFmpeg compression settings based on quality
            const qualitySettings = this.getFFmpegQualitySettings(this.options.videos.quality);
            const ffmpegArgs = [
                '-i', videoPath,
                '-c:v', 'libx264',
                '-preset', qualitySettings.preset,
                '-crf', qualitySettings.crf.toString(),
                '-c:a', 'aac',
                '-b:a', '128k',
                '-movflags', '+faststart',
                '-y', // Overwrite output file
                outputPath
            ];
            console.log(`🎬 Compressing video with FFmpeg: ${baseName}${ext}`);
            const ffmpeg = (0, child_process_1.spawn)('ffmpeg', ffmpegArgs);
            let stderr = '';
            ffmpeg.stderr.on('data', (data) => {
                stderr += data.toString();
            });
            ffmpeg.on('close', async (code) => {
                if (code === 0) {
                    try {
                        const compressedStats = await fs_1.promises.stat(outputPath);
                        const finalSize = compressedStats.size;
                        const compressionRatio = ((originalSize - finalSize) / originalSize) * 100;
                        console.log(`✅ Video compressed: ${this.formatBytes(originalSize)} → ${this.formatBytes(finalSize)} (${compressionRatio.toFixed(1)}% reduction)`);
                        resolve({
                            originalPath: videoPath,
                            compressedPath: outputPath,
                            embedMarkdown: `[${baseName}.${this.options.videos.format}]({{UPLOAD_URL}})`,
                            compressionRatio,
                            finalSize
                        });
                    }
                    catch (error) {
                        resolve({
                            originalPath: videoPath,
                            embedMarkdown: `*Failed to process video: ${baseName}${ext}*`,
                            finalSize: originalSize,
                            error: `Post-compression error: ${error}`
                        });
                    }
                }
                else {
                    console.error(`❌ FFmpeg failed with code ${code}:`, stderr);
                    resolve({
                        originalPath: videoPath,
                        embedMarkdown: `*Video compression failed: ${baseName}${ext}*`,
                        finalSize: originalSize,
                        error: `FFmpeg exit code ${code}`
                    });
                }
            });
        });
    }
    /**
     * Check if FFmpeg is available on the system
     */
    async checkFFmpegAvailability() {
        return new Promise((resolve) => {
            const ffmpeg = (0, child_process_1.spawn)('ffmpeg', ['-version']);
            ffmpeg.on('close', (code) => {
                resolve(code === 0);
            });
            ffmpeg.on('error', () => {
                resolve(false);
            });
        });
    }
    /**
     * Get FFmpeg quality settings based on quality level
     */
    getFFmpegQualitySettings(quality) {
        switch (quality) {
            case 'low':
                return { preset: 'fast', crf: 28 };
            case 'medium':
                return { preset: 'medium', crf: 23 };
            case 'high':
                return { preset: 'slow', crf: 18 };
            default:
                return { preset: 'medium', crf: 23 };
        }
    }
    /**
     * Format bytes into human-readable string
     */
    formatBytes(bytes) {
        if (bytes === 0)
            return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
    }
    /**
     * Clean up temporary files
     */
    async cleanup() {
        try {
            const files = await fs_1.promises.readdir(this.tempDir);
            for (const file of files) {
                await fs_1.promises.unlink(path_1.default.join(this.tempDir, file));
            }
            console.log(`🧹 Cleaned up ${files.length} temporary files`);
        }
        catch (error) {
            console.warn('Failed to cleanup temp files:', error);
        }
    }
}
exports.MediaCompressor = MediaCompressor;
