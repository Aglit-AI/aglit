/**
 * PDF Conversion Service
 * Converts PDF pages to images with caching support
 */

import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { injectable } from 'tsyringe';

const execAsync = promisify(require('child_process').exec);

export interface PdfPageConversionOptions {
  format?: 'png' | 'jpeg';
  quality?: number; // 1-100 for JPEG
  width?: number; // Target width in pixels
  dpi?: number; // DPI for rendering (default 150)
}

export interface PdfPageInfo {
  pageNumber: number;
  imagePath: string;
  width: number;
  height: number;
  cached: boolean;
}

@injectable()
export class PdfConversionService {
  private static readonly DEFAULT_DPI = 150;
  private static readonly DEFAULT_FORMAT = 'png';
  private static readonly DEFAULT_QUALITY = 90;

  /**
   * Convert a PDF page to an image
   * Uses imagemagick/convert command which is commonly available
   */
  async convertPageToImage(
    pdfPath: string,
    pageNumber: number,
    outputPath: string,
    options: PdfPageConversionOptions = {}
  ): Promise<PdfPageInfo> {
    const {
      format = PdfConversionService.DEFAULT_FORMAT,
      quality = PdfConversionService.DEFAULT_QUALITY,
      dpi = PdfConversionService.DEFAULT_DPI,
      width,
    } = options;

    // Check if output already exists (cached)
    if (fs.existsSync(outputPath)) {
      const stats = fs.statSync(outputPath);
      return {
        pageNumber,
        imagePath: outputPath,
        width: 0, // Would need to read image to get dimensions
        height: 0,
        cached: true,
      };
    }

    // Ensure output directory exists
    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    try {
      // Try using pdftoppm first (faster and more reliable)
      await this.convertWithPdftoppm(pdfPath, pageNumber, outputPath, dpi, format);
    } catch (pdfToPpmError) {
      console.warn(`⚠️ [PdfConversionService] pdftoppm failed, trying ImageMagick:`, pdfToPpmError);
      // Fall back to ImageMagick
      await this.convertWithImageMagick(pdfPath, pageNumber, outputPath, dpi, quality, format);
    }

    // Apply width constraint if specified
    if (width && fs.existsSync(outputPath)) {
      await this.resizeImage(outputPath, width);
    }

    return {
      pageNumber,
      imagePath: outputPath,
      width: 0,
      height: 0,
      cached: false,
    };
  }

  /**
   * Convert PDF page using pdftoppm (faster, part of poppler-utils)
   */
  private async convertWithPdftoppm(
    pdfPath: string,
    pageNumber: number,
    outputPath: string,
    dpi: number,
    format: string
  ): Promise<void> {
    const outputDir = path.dirname(outputPath);
    const outputBase = path.basename(outputPath, path.extname(outputPath));

    // pdftoppm uses 1-based page numbers
    const formatFlag = format === 'png' ? '-png' : '-jpeg';

    const command = `pdftoppm ${formatFlag} -f ${pageNumber} -l ${pageNumber} -r ${dpi} -singlefile "${pdfPath}" "${path.join(outputDir, outputBase)}"`;

    await execAsync(command);

    // pdftoppm doesn't add extension, rename if needed
    const generatedPath = path.join(outputDir, `${outputBase}.${format}`);
    if (generatedPath !== outputPath && fs.existsSync(generatedPath)) {
      fs.renameSync(generatedPath, outputPath);
    }
  }

  /**
   * Convert PDF page using ImageMagick (fallback)
   */
  private async convertWithImageMagick(
    pdfPath: string,
    pageNumber: number,
    outputPath: string,
    dpi: number,
    quality: number,
    format: string
  ): Promise<void> {
    // ImageMagick uses 0-based page numbers
    const pageIndex = pageNumber - 1;

    const qualityArg = format === 'jpeg' ? `-quality ${quality}` : '';
    const command = `convert -density ${dpi} "${pdfPath}[${pageIndex}]" ${qualityArg} "${outputPath}"`;

    await execAsync(command);
  }

  /**
   * Resize image to target width while maintaining aspect ratio
   */
  private async resizeImage(imagePath: string, targetWidth: number): Promise<void> {
    try {
      // Try using sharp if available (faster)
      const sharp = require('sharp');
      await sharp(imagePath)
        .resize(targetWidth, null, { fit: 'inside' })
        .toFile(`${imagePath}.tmp`);

      fs.renameSync(`${imagePath}.tmp`, imagePath);
    } catch (sharpError) {
      // Fall back to ImageMagick
      const command = `convert "${imagePath}" -resize ${targetWidth}x "${imagePath}.tmp" && mv "${imagePath}.tmp" "${imagePath}"`;
      await execAsync(command);
    }
  }

  /**
   * Get or create cached page images for a PDF
   */
  async getOrCreatePageCache(
    pdfPath: string,
    pageNumber: number,
    cacheDir: string,
    options: PdfPageConversionOptions = {}
  ): Promise<PdfPageInfo> {
    const format = options.format || PdfConversionService.DEFAULT_FORMAT;
    const cacheFileName = `page_${String(pageNumber).padStart(3, '0')}.${format}`;
    const cachedImagePath = path.join(cacheDir, cacheFileName);

    // Ensure cache directory exists
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }

    return await this.convertPageToImage(pdfPath, pageNumber, cachedImagePath, options);
  }

  /**
   * Get the total number of pages in a PDF
   */
  async getPdfPageCount(pdfPath: string): Promise<number> {
    try {
      // Try using pdfinfo (fastest)
      const { stdout } = await execAsync(`pdfinfo "${pdfPath}" | grep Pages | awk '{print $2}'`);
      const pageCount = parseInt(stdout.trim(), 10);
      if (!isNaN(pageCount) && pageCount > 0) {
        return pageCount;
      }
    } catch (pdfinfoError) {
      // Fall back to ImageMagick identify
      try {
        const { stdout } = await execAsync(`identify -format "%n\\n" "${pdfPath}" | head -1`);
        const pageCount = parseInt(stdout.trim(), 10);
        if (!isNaN(pageCount) && pageCount > 0) {
          return pageCount;
        }
      } catch (identifyError) {
        console.warn('⚠️ [PdfConversionService] Failed to get page count:', identifyError);
      }
    }

    // Default fallback
    return 1;
  }

  /**
   * Pre-generate all pages of a PDF
   */
  async pregeneratePdfPages(
    pdfPath: string,
    cacheDir: string,
    options: PdfPageConversionOptions = {}
  ): Promise<PdfPageInfo[]> {
    const pageCount = await this.getPdfPageCount(pdfPath);
    const results: PdfPageInfo[] = [];

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const pageInfo = await this.getOrCreatePageCache(pdfPath, pageNum, cacheDir, options);
      results.push(pageInfo);
    }

    return results;
  }

  /**
   * Clear page cache for a PDF
   */
  clearCache(cacheDir: string): void {
    if (fs.existsSync(cacheDir)) {
      const files = fs.readdirSync(cacheDir);
      for (const file of files) {
        if (
          file.startsWith('page_') &&
          (file.endsWith('.png') || file.endsWith('.jpeg') || file.endsWith('.jpg'))
        ) {
          fs.unlinkSync(path.join(cacheDir, file));
        }
      }
    }
  }
}
