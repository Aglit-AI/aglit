/**
 * Image Annotation Utility
 * Draws bounding boxes and labels on images
 */

import * as fs from 'fs';
import * as path from 'path';

export interface BoundingBox {
  x: number; // X coordinate (0-1 normalized or absolute pixels)
  y: number; // Y coordinate (0-1 normalized or absolute pixels)
  width: number; // Width (0-1 normalized or absolute pixels)
  height: number; // Height (0-1 normalized or absolute pixels)
  label?: string; // Optional label text
  color?: string; // Optional color (hex or named color)
  normalized?: boolean; // Whether coordinates are normalized (0-1) or absolute pixels
}

export interface AnnotationOptions {
  outputPath?: string; // If not provided, creates temp file
  boxColor?: string; // Default box color
  boxThickness?: number; // Line thickness in pixels
  labelFontSize?: number; // Font size for labels
  labelBackgroundOpacity?: number; // 0-1
}

export class ImageAnnotator {
  private static readonly DEFAULT_BOX_COLOR = '#FF0000';
  private static readonly DEFAULT_BOX_THICKNESS = 3;
  private static readonly DEFAULT_LABEL_FONT_SIZE = 16;
  private static readonly DEFAULT_LABEL_BG_OPACITY = 0.7;

  /**
   * Annotate an image with bounding boxes
   * Returns path to the annotated image
   */
  async annotateImage(
    imagePath: string,
    boundingBoxes: BoundingBox[],
    options: AnnotationOptions = {}
  ): Promise<string> {
    const {
      outputPath = this.generateTempPath(imagePath),
      boxColor = ImageAnnotator.DEFAULT_BOX_COLOR,
      boxThickness = ImageAnnotator.DEFAULT_BOX_THICKNESS,
      labelFontSize = ImageAnnotator.DEFAULT_LABEL_FONT_SIZE,
      labelBackgroundOpacity = ImageAnnotator.DEFAULT_LABEL_BG_OPACITY,
    } = options;

    try {
      // Try using sharp (Node.js image library)
      return await this.annotateWithSharp(
        imagePath,
        boundingBoxes,
        outputPath,
        boxColor,
        boxThickness,
        labelFontSize,
        labelBackgroundOpacity
      );
    } catch (sharpError) {
      console.warn('⚠️ [ImageAnnotator] Sharp not available, using ImageMagick:', sharpError);
      // Fall back to ImageMagick
      return await this.annotateWithImageMagick(
        imagePath,
        boundingBoxes,
        outputPath,
        boxColor,
        boxThickness,
        labelFontSize
      );
    }
  }

  /**
   * Annotate using Sharp library (faster, native)
   */
  private async annotateWithSharp(
    imagePath: string,
    boundingBoxes: BoundingBox[],
    outputPath: string,
    defaultColor: string,
    thickness: number,
    fontSize: number,
    bgOpacity: number
  ): Promise<string> {
    const sharp = require('sharp');

    // Load the image to get dimensions
    const image = sharp(imagePath);
    const metadata = await image.metadata();
    const { width: imgWidth = 0, height: imgHeight = 0 } = metadata;

    // Create SVG overlay with bounding boxes
    const svgElements: string[] = [];

    for (const box of boundingBoxes) {
      const { x, y, width, height, label, color, normalized = true } = box;

      // Convert normalized coordinates to pixels if needed
      const pixelX = normalized ? x * imgWidth : x;
      const pixelY = normalized ? y * imgHeight : y;
      const pixelWidth = normalized ? width * imgWidth : width;
      const pixelHeight = normalized ? height * imgHeight : height;

      const boxColor = color || defaultColor;

      // Add rectangle
      svgElements.push(`
        <rect
          x="${pixelX}"
          y="${pixelY}"
          width="${pixelWidth}"
          height="${pixelHeight}"
          fill="none"
          stroke="${boxColor}"
          stroke-width="${thickness}"
        />
      `);

      // Add label if provided
      if (label) {
        const labelX = pixelX;
        const labelY = pixelY - 5; // Position above the box
        const padding = 4;
        const labelBgHeight = fontSize + padding * 2;

        // Estimate text width (rough approximation)
        const labelBgWidth = label.length * (fontSize * 0.6) + padding * 2;

        svgElements.push(`
          <rect
            x="${labelX}"
            y="${labelY - labelBgHeight}"
            width="${labelBgWidth}"
            height="${labelBgHeight}"
            fill="${boxColor}"
            fill-opacity="${bgOpacity}"
          />
          <text
            x="${labelX + padding}"
            y="${labelY - padding}"
            font-family="Arial, sans-serif"
            font-size="${fontSize}"
            fill="white"
            font-weight="bold"
          >${this.escapeXml(label)}</text>
        `);
      }
    }

    const svgOverlay = `
      <svg width="${imgWidth}" height="${imgHeight}">
        ${svgElements.join('\n')}
      </svg>
    `;

    // Composite the SVG overlay onto the image
    await image
      .composite([
        {
          input: Buffer.from(svgOverlay),
          top: 0,
          left: 0,
        },
      ])
      .toFile(outputPath);

    return outputPath;
  }

  /**
   * Annotate using ImageMagick (fallback)
   */
  private async annotateWithImageMagick(
    imagePath: string,
    boundingBoxes: BoundingBox[],
    outputPath: string,
    defaultColor: string,
    thickness: number,
    fontSize: number
  ): Promise<string> {
    const { promisify } = require('util');
    const { exec } = require('child_process');
    const execAsync = promisify(exec);

    // Get image dimensions
    const { stdout: dimensionsOutput } = await execAsync(`identify -format "%w %h" "${imagePath}"`);
    const [imgWidth, imgHeight] = dimensionsOutput.trim().split(' ').map(Number);

    // Build ImageMagick draw commands
    const drawCommands: string[] = [];

    for (const box of boundingBoxes) {
      const { x, y, width, height, label, color, normalized = true } = box;

      // Convert normalized coordinates to pixels if needed
      const pixelX = normalized ? x * imgWidth : x;
      const pixelY = normalized ? y * imgHeight : y;
      const pixelWidth = normalized ? width * imgWidth : width;
      const pixelHeight = normalized ? height * imgHeight : height;

      const boxColor = color || defaultColor;

      // Draw rectangle
      const x1 = Math.round(pixelX);
      const y1 = Math.round(pixelY);
      const x2 = Math.round(pixelX + pixelWidth);
      const y2 = Math.round(pixelY + pixelHeight);

      drawCommands.push(`-stroke "${boxColor}" -strokewidth ${thickness} -fill none`);
      drawCommands.push(`-draw "rectangle ${x1},${y1} ${x2},${y2}"`);

      // Draw label if provided
      if (label) {
        const labelX = x1;
        const labelY = y1 - 10;
        drawCommands.push(`-fill "${boxColor}" -pointsize ${fontSize} -font Arial-Bold`);
        drawCommands.push(`-draw "text ${labelX},${labelY} '${this.escapeShell(label)}'"`);
      }
    }

    const command = `convert "${imagePath}" ${drawCommands.join(' ')} "${outputPath}"`;
    await execAsync(command);

    return outputPath;
  }

  /**
   * Convert annotated image to base64 data URL
   */
  async imageToBase64DataUrl(imagePath: string): Promise<string> {
    const imageBuffer = fs.readFileSync(imagePath);
    const ext = path.extname(imagePath).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';
    const base64 = imageBuffer.toString('base64');
    return `data:${mimeType};base64,${base64}`;
  }

  /**
   * Generate a temporary file path for the annotated image
   */
  private generateTempPath(originalPath: string): string {
    const dir = path.dirname(originalPath);
    const ext = path.extname(originalPath);
    const basename = path.basename(originalPath, ext);
    return path.join(dir, `${basename}_annotated${ext}`);
  }

  /**
   * Escape XML special characters
   */
  private escapeXml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Escape shell special characters
   */
  private escapeShell(text: string): string {
    return text.replace(/'/g, "'\\''");
  }
}
