import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFField,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  StandardFonts,
  PDFTextField,
  rgb,
} from 'pdf-lib';
import sharp from 'sharp';

import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type CanonicalPdfAction = 'inspect' | 'render_page' | 'match_coordinates' | 'fill';

type PdfRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type PdfFieldInfo = {
  name: string;
  type: string;
  page: number | null;
  rect: PdfRect | null;
  maxLength?: number;
  isReadOnly?: boolean;
  options?: string[];
  value?: unknown;
};

type MatchCandidate = PdfFieldInfo & {
  score: number;
  reason: string;
};

const execFileAsync = promisify(execFile);

function assertNever(value: never): never {
  throw new Error(`Unexpected PDF action: ${value}`);
}

function getRefKey(ref: any): string | null {
  if (!ref) {
    return null;
  }
  if (typeof ref === 'string') {
    return ref;
  }
  if (typeof ref.tag === 'string') {
    return ref.tag;
  }
  if (typeof ref.objectNumber === 'number') {
    return `${ref.objectNumber}:${ref.generationNumber ?? 0}`;
  }
  return String(ref);
}

function normalizeRect(rect: PdfRect | null | undefined): PdfRect | null {
  if (!rect) {
    return null;
  }
  return {
    x: Number(rect.x),
    y: Number(rect.y),
    width: Number(rect.width),
    height: Number(rect.height),
  };
}

function pointInRect(x: number, y: number, rect: PdfRect): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

function rectIntersection(a: PdfRect, b: PdfRect): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const width = Math.max(0, x2 - x1);
  const height = Math.max(0, y2 - y1);
  return width * height;
}

function rectArea(rect: PdfRect): number {
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

function rectIou(a: PdfRect, b: PdfRect): number {
  const intersection = rectIntersection(a, b);
  if (intersection <= 0) {
    return 0;
  }
  const union = rectArea(a) + rectArea(b) - intersection;
  return union > 0 ? intersection / union : 0;
}

function rectOverlapRatio(a: PdfRect, b: PdfRect): number {
  const intersection = rectIntersection(a, b);
  if (intersection <= 0) {
    return 0;
  }
  const minArea = Math.min(rectArea(a), rectArea(b));
  return minArea > 0 ? intersection / minArea : 0;
}

function classifyField(field: PDFField): string {
  if (field instanceof PDFTextField) return 'text';
  if (field instanceof PDFCheckBox) return 'checkbox';
  if (field instanceof PDFRadioGroup) return 'radio';
  if (field instanceof PDFDropdown) return 'dropdown';
  if (field instanceof PDFOptionList) return 'option_list';
  if (field instanceof PDFSignature) return 'signature';
  return (
    field.constructor?.name
      ?.replace(/^PDF/, '')
      .replace(/Field$/, '')
      .toLowerCase() || 'field'
  );
}

function getFieldValue(field: PDFField): unknown {
  if (field instanceof PDFTextField) {
    return field.getText() ?? '';
  }
  if (field instanceof PDFCheckBox) {
    return field.isChecked();
  }
  if (field instanceof PDFRadioGroup) {
    return field.getSelected();
  }
  if (field instanceof PDFDropdown) {
    return field.getSelected();
  }
  if (field instanceof PDFOptionList) {
    return field.getSelected();
  }
  return undefined;
}

async function ensureDirForFile(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

async function makeDefaultOutputPath(prefix: string, extension: string): Promise<string> {
  const baseDir = path.join(os.tmpdir(), 'aglit-pdf');
  await fs.mkdir(baseDir, { recursive: true });
  const name = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
  return path.join(baseDir, name);
}

function toAbsolutePath(filePath: string): string {
  return path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
}

function inferWarnings(xfaDetected: boolean): string[] {
  return xfaDetected
    ? [
        'XFA data detected. pdf-lib can fill AcroForm widgets, but XFA-specific behavior may be lost.',
      ]
    : [];
}

function detectXfaFromBytes(bytes: Uint8Array): boolean {
  return Buffer.from(bytes).includes(Buffer.from('/XFA'));
}

function detectXfa(pdfDoc: PDFDocument, bytes: Uint8Array): boolean {
  const rawForm = (pdfDoc as any)?.formCache?.access?.();
  if (rawForm && typeof rawForm.hasXFA === 'function') {
    try {
      return Boolean(rawForm.hasXFA());
    } catch {
      return detectXfaFromBytes(bytes);
    }
  }
  return detectXfaFromBytes(bytes);
}

async function loadPdf(pdfPath: string): Promise<{
  absolutePath: string;
  pdfDoc: PDFDocument;
  fieldInfos: PdfFieldInfo[];
  pages: Array<{ page: number; width: number; height: number }>;
  xfaDetected: boolean;
}> {
  const absolutePath = toAbsolutePath(pdfPath);
  const bytes = await fs.readFile(absolutePath);
  const pdfDoc = await PDFDocument.load(bytes);
  const xfaDetected = detectXfa(pdfDoc, bytes);
  const pages = pdfDoc.getPages().map((page, index) => {
    const size = page.getSize();
    return { page: index + 1, width: size.width, height: size.height };
  });
  const pageRefs = new Map<string, number>();
  pdfDoc.getPages().forEach((page, index) => {
    const key = getRefKey((page as any).ref);
    if (key) {
      pageRefs.set(key, index + 1);
    }
  });

  const form = pdfDoc.getForm();
  const fields = form.getFields();
  const fieldInfos = fields.map(field => {
    const widgets =
      typeof (field as any).acroField?.getWidgets === 'function'
        ? (field as any).acroField.getWidgets()
        : [];
    const widget = widgets[0];
    const rect = normalizeRect(widget?.getRectangle?.());
    const pageRefKey = getRefKey(widget?.P?.());
    const pageNumber = pageRefKey ? (pageRefs.get(pageRefKey) ?? null) : null;
    const info: PdfFieldInfo = {
      name: field.getName(),
      type: classifyField(field),
      page: pageNumber,
      rect,
      value: getFieldValue(field),
    };
    if (field instanceof PDFTextField) {
      info.maxLength = field.getMaxLength() ?? undefined;
      info.isReadOnly = field.isReadOnly();
    } else if (field instanceof PDFCheckBox) {
      info.isReadOnly = field.isReadOnly();
    } else if (field instanceof PDFRadioGroup) {
      info.options = field.getOptions();
      info.isReadOnly = field.isReadOnly();
    } else if (field instanceof PDFDropdown) {
      info.options = field.getOptions();
      info.isReadOnly = field.isReadOnly();
    } else if (field instanceof PDFOptionList) {
      info.options = field.getOptions();
      info.isReadOnly = field.isReadOnly();
    }
    return info;
  });

  return {
    absolutePath,
    pdfDoc,
    fieldInfos,
    pages,
    xfaDetected,
  };
}

async function renderPdfPage(
  pdfPath: string,
  pageNumber: number,
  dpi: number,
  outputPath?: string
): Promise<{
  imagePath: string;
  imageWidth: number;
  imageHeight: number;
}> {
  const absolutePdfPath = toAbsolutePath(pdfPath);
  const absoluteOutputPath = outputPath
    ? toAbsolutePath(outputPath)
    : await makeDefaultOutputPath(`pdf-page-${pageNumber}`, 'png');
  await ensureDirForFile(absoluteOutputPath);

  const gsArgs = [
    '-dSAFER',
    '-dBATCH',
    '-dNOPAUSE',
    '-sDEVICE=pngalpha',
    `-r${dpi}`,
    `-dFirstPage=${pageNumber}`,
    `-dLastPage=${pageNumber}`,
    `-sOutputFile=${absoluteOutputPath}`,
    absolutePdfPath,
  ];

  try {
    await execFileAsync('gs', gsArgs);
  } catch (error) {
    throw new Error(
      'Failed to rasterize PDF page. Install Ghostscript (gs) or provide another rendering path.'
    );
  }

  const metadata = await sharp(absoluteOutputPath).metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error('Rendered PDF page image is missing width/height metadata.');
  }

  return {
    imagePath: absoluteOutputPath,
    imageWidth: metadata.width,
    imageHeight: metadata.height,
  };
}

function imagePointToPdfPoint(params: {
  imageX: number;
  imageY: number;
  imageWidth: number;
  imageHeight: number;
  pdfWidth: number;
  pdfHeight: number;
}) {
  const scaleX = params.pdfWidth / params.imageWidth;
  const scaleY = params.pdfHeight / params.imageHeight;
  return {
    x: params.imageX * scaleX,
    y: params.pdfHeight - params.imageY * scaleY,
  };
}

function imageBoxToPdfBox(params: {
  imageX: number;
  imageY: number;
  imageWidth: number;
  imageHeight: number;
  boxWidth: number;
  boxHeight: number;
  pdfWidth: number;
  pdfHeight: number;
}): PdfRect {
  const scaleX = params.pdfWidth / params.imageWidth;
  const scaleY = params.pdfHeight / params.imageHeight;
  return {
    x: params.imageX * scaleX,
    y: params.pdfHeight - (params.imageY + params.boxHeight) * scaleY,
    width: params.boxWidth * scaleX,
    height: params.boxHeight * scaleY,
  };
}

function matchWidgets(args: {
  fields: PdfFieldInfo[];
  page: number;
  pdfPoint: { x: number; y: number };
  pdfBox?: PdfRect;
  fieldType?: string;
  maxMatches: number;
}): MatchCandidate[] {
  const normalizedFieldType = args.fieldType?.trim().toLowerCase();
  const candidates = args.fields
    .filter(field => field.page === args.page && field.rect)
    .filter(field => !normalizedFieldType || field.type === normalizedFieldType)
    .map(field => {
      const rect = field.rect as PdfRect;
      const containsPoint = pointInRect(args.pdfPoint.x, args.pdfPoint.y, rect);
      let score = containsPoint ? 0.9 : 0;
      let reason = containsPoint ? 'point_in_rect' : 'nearest_rect';

      if (args.pdfBox) {
        const iou = rectIou(rect, args.pdfBox);
        const overlap = rectOverlapRatio(rect, args.pdfBox);
        const boxScore = Math.max(iou, overlap);
        if (boxScore > score) {
          score = boxScore;
          reason = iou >= overlap ? 'box_iou' : 'box_overlap';
        } else if (containsPoint && boxScore > 0) {
          score = Math.max(score, 0.7 + boxScore * 0.3);
          reason = 'point_and_box';
        }
      }

      if (!containsPoint && score === 0) {
        const centerX = rect.x + rect.width / 2;
        const centerY = rect.y + rect.height / 2;
        const distance = Math.hypot(centerX - args.pdfPoint.x, centerY - args.pdfPoint.y);
        const threshold = Math.max(rect.width, rect.height, 72);
        score = Math.max(0, 0.4 - distance / Math.max(threshold, 1));
      }

      return {
        ...field,
        score: Number(score.toFixed(4)),
        reason,
      };
    })
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, args.maxMatches);

  return candidates;
}

function normalizeBooleanLike(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return ['true', '1', 'yes', 'y', 'checked', 'on'].includes(normalized);
}

function defaultFilledOutputPath(pdfPath: string): string {
  const parsed = path.parse(toAbsolutePath(pdfPath));
  return path.join(parsed.dir, `${parsed.name}.filled${parsed.ext || '.pdf'}`);
}

function wrapOverlayText(args: {
  text: string;
  maxWidth?: number;
  font: any;
  fontSize: number;
}): string[] {
  const normalized = String(args.text ?? '').replace(/\r\n/g, '\n');
  const paragraphs = normalized.split('\n');
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const trimmedParagraph = paragraph.trim();
    if (!args.maxWidth || trimmedParagraph.length === 0) {
      lines.push(trimmedParagraph);
      continue;
    }

    const words = trimmedParagraph.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      const candidateWidth = args.font.widthOfTextAtSize(candidate, args.fontSize);
      if (candidateWidth <= args.maxWidth || currentLine.length === 0) {
        currentLine = candidate;
        continue;
      }
      lines.push(currentLine);
      currentLine = word;
    }

    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
  }

  return lines;
}

export class PdfTool extends BaseTool {
  get id(): string {
    return 'p1_pdf';
  }

  get name(): string {
    return 'p1_pdf';
  }

  get displayName(): string {
    return 'PDF';
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext) {
    const action = this.resolveAction(args.action);
    if (!action) {
      return this.createErrorResult('action is required', { action: 'error' });
    }

    try {
      switch (action) {
        case 'inspect':
          return await this.inspect(args);
        case 'render_page':
          return await this.renderPage(args);
        case 'match_coordinates':
          return await this.matchCoordinates(args);
        case 'fill':
          return await this.fill(args);
        default:
          return assertNever(action);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(message, { action });
    }
  }

  private resolveAction(action: unknown): CanonicalPdfAction | undefined {
    if (typeof action !== 'string') {
      return undefined;
    }
    const normalized = action.trim().toLowerCase() as CanonicalPdfAction;
    return ['inspect', 'render_page', 'match_coordinates', 'fill'].includes(normalized)
      ? normalized
      : undefined;
  }

  private async inspect(args: Record<string, any>) {
    const pdfPath = String(args.pdfPath || '');
    if (!pdfPath) {
      throw new Error('pdfPath is required');
    }
    const includeFields = args.includeFields !== false;
    const fieldLimit = Number.isInteger(args.fieldLimit) ? Number(args.fieldLimit) : undefined;
    const { absolutePath, fieldInfos, pages, xfaDetected } = await loadPdf(pdfPath);
    const data = {
      action: 'inspect',
      success: true,
      pdfPath: absolutePath,
      pageCount: pages.length,
      xfaDetected,
      warnings: inferWarnings(xfaDetected),
      pages,
      ...(includeFields
        ? {
            fields: fieldLimit ? fieldInfos.slice(0, fieldLimit) : fieldInfos,
          }
        : {}),
    };
    return this.createSuccessResult(data);
  }

  private async renderPage(args: Record<string, any>) {
    const pdfPath = String(args.pdfPath || '');
    const page = Number(args.page);
    if (!pdfPath) throw new Error('pdfPath is required');
    if (!Number.isInteger(page) || page < 1) throw new Error('page must be a positive integer');
    const dpi = Number.isInteger(args.dpi) ? Number(args.dpi) : 144;
    const { absolutePath, pages } = await loadPdf(pdfPath);
    const pageInfo = pages.find(entry => entry.page === page);
    if (!pageInfo) {
      throw new Error(`page ${page} does not exist in ${absolutePath}`);
    }
    const rendered = await renderPdfPage(absolutePath, page, dpi, args.outputPath);
    return this.createSuccessResult({
      action: 'render_page',
      success: true,
      pdfPath: absolutePath,
      page,
      dpi,
      imagePath: rendered.imagePath,
      imageWidth: rendered.imageWidth,
      imageHeight: rendered.imageHeight,
      pdfWidth: pageInfo.width,
      pdfHeight: pageInfo.height,
    });
  }

  private async matchCoordinates(args: Record<string, any>) {
    const pdfPath = String(args.pdfPath || '');
    const page = Number(args.page);
    const imageWidth = Number(args.imageWidth);
    const imageHeight = Number(args.imageHeight);
    const x = Number(args.x);
    const y = Number(args.y);
    if (!pdfPath) throw new Error('pdfPath is required');
    if (!Number.isInteger(page) || page < 1) throw new Error('page must be a positive integer');
    if (!Number.isFinite(imageWidth) || imageWidth <= 0) throw new Error('imageWidth is required');
    if (!Number.isFinite(imageHeight) || imageHeight <= 0)
      throw new Error('imageHeight is required');
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('x and y are required');

    const width = Number.isFinite(Number(args.width)) ? Number(args.width) : undefined;
    const height = Number.isFinite(Number(args.height)) ? Number(args.height) : undefined;
    const maxMatches = Number.isInteger(args.maxMatches) ? Number(args.maxMatches) : 5;

    const { absolutePath, fieldInfos, pages } = await loadPdf(pdfPath);
    const pageInfo = pages.find(entry => entry.page === page);
    if (!pageInfo) {
      throw new Error(`page ${page} does not exist in ${absolutePath}`);
    }

    const pdfPoint = imagePointToPdfPoint({
      imageX: x,
      imageY: y,
      imageWidth,
      imageHeight,
      pdfWidth: pageInfo.width,
      pdfHeight: pageInfo.height,
    });
    const pdfBox =
      width !== undefined && height !== undefined
        ? imageBoxToPdfBox({
            imageX: x,
            imageY: y,
            imageWidth,
            imageHeight,
            boxWidth: width,
            boxHeight: height,
            pdfWidth: pageInfo.width,
            pdfHeight: pageInfo.height,
          })
        : undefined;

    const matches = matchWidgets({
      fields: fieldInfos,
      page,
      pdfPoint,
      pdfBox,
      fieldType: args.fieldType,
      maxMatches,
    });

    return this.createSuccessResult({
      action: 'match_coordinates',
      success: true,
      pdfPath: absolutePath,
      page,
      imagePoint: { x, y },
      ...(width !== undefined && height !== undefined ? { imageBox: { x, y, width, height } } : {}),
      pdfPoint,
      ...(pdfBox ? { pdfBox } : {}),
      matches,
    });
  }

  private async fill(args: Record<string, any>) {
    const pdfPath = String(args.pdfPath || '');
    if (!pdfPath) throw new Error('pdfPath is required');
    const updates = Array.isArray(args.updates) ? args.updates : [];
    if (updates.length === 0) throw new Error('updates must contain at least one item');

    const { absolutePath, pdfDoc, xfaDetected } = await loadPdf(pdfPath);
    const form = pdfDoc.getForm();
    const applied: Array<Record<string, unknown>> = [];
    const overlayUpdates = updates.filter(
      update =>
        typeof update?.mode === 'string' && update.mode.trim().toLowerCase() === 'overlay_text'
    );
    const overlayFont =
      overlayUpdates.length > 0 ? await pdfDoc.embedFont(StandardFonts.Helvetica) : null;

    for (const update of updates) {
      const mode = typeof update?.mode === 'string' ? update.mode.trim().toLowerCase() : 'auto';
      const value = update?.value;

      if (mode === 'overlay_text') {
        const pageNumber = Number(update?.page);
        const x = Number(update?.x);
        const y = Number(update?.y);
        if (!Number.isInteger(pageNumber) || pageNumber < 1) {
          throw new Error('overlay_text updates require a positive integer page');
        }
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error('overlay_text updates require x and y');
        }
        if (!overlayFont) {
          throw new Error('overlay_text font initialization failed');
        }
        const page = pdfDoc.getPage(pageNumber - 1);
        if (!page) {
          throw new Error(`overlay_text page ${pageNumber} does not exist`);
        }

        const fontSize = Number.isFinite(Number(update?.fontSize)) ? Number(update.fontSize) : 9;
        const lineHeight = Number.isFinite(Number(update?.lineHeight))
          ? Number(update.lineHeight)
          : Number((fontSize * 1.2).toFixed(2));
        const width =
          Number.isFinite(Number(update?.width)) && Number(update.width) > 0
            ? Number(update.width)
            : undefined;
        const height =
          Number.isFinite(Number(update?.height)) && Number(update.height) > 0
            ? Number(update.height)
            : undefined;

        const lines = wrapOverlayText({
          text: value == null ? '' : String(value),
          maxWidth: width,
          font: overlayFont,
          fontSize,
        });
        const maxLines = height ? Math.max(1, Math.floor(height / lineHeight)) : lines.length;
        const drawnLines = lines.slice(0, maxLines);

        drawnLines.forEach((line, index) => {
          const lineY = (height ? y + height - fontSize : y) - index * lineHeight;
          page.drawText(line, {
            x,
            y: lineY,
            size: fontSize,
            font: overlayFont,
            color: rgb(0, 0, 0),
            lineHeight,
          });
        });

        applied.push({
          mode,
          page: pageNumber,
          x,
          y,
          width,
          height,
          value,
          fontSize,
          lineHeight,
        });
        continue;
      }

      const fieldName = String(update?.fieldName || '');
      if (!fieldName) {
        throw new Error('Each non-overlay update must include fieldName');
      }
      const field = form.getField(fieldName);
      const type = classifyField(field);

      if (field instanceof PDFTextField) {
        field.setText(value == null ? '' : String(value));
      } else if (field instanceof PDFCheckBox) {
        const shouldCheck =
          mode === 'uncheck' ? false : mode === 'check' ? true : normalizeBooleanLike(value);
        if (shouldCheck) {
          field.check();
        } else {
          field.uncheck();
        }
      } else if (field instanceof PDFRadioGroup) {
        if (value == null || value === '') {
          throw new Error(`Radio field ${fieldName} requires a selected value`);
        }
        field.select(String(value));
      } else if (field instanceof PDFDropdown) {
        if (value == null || value === '') {
          throw new Error(`Dropdown field ${fieldName} requires a selected value`);
        }
        field.select(String(value));
      } else if (field instanceof PDFOptionList) {
        if (Array.isArray(value)) {
          field.select(value.map(entry => String(entry)));
        } else if (value != null && value !== '') {
          field.select(String(value));
        } else {
          throw new Error(`Option list field ${fieldName} requires a selected value`);
        }
      } else {
        throw new Error(`Unsupported or non-writable PDF field type for ${fieldName}: ${type}`);
      }

      applied.push({
        fieldName,
        type,
        mode,
        value,
      });
    }

    form.updateFieldAppearances();
    const flatten = args.flatten === true;
    if (flatten) {
      form.flatten();
    }

    const outputPath = args.outputPath
      ? toAbsolutePath(String(args.outputPath))
      : defaultFilledOutputPath(absolutePath);
    await ensureDirForFile(outputPath);
    const bytes = await pdfDoc.save();
    await fs.writeFile(outputPath, bytes);

    return this.createSuccessResult({
      action: 'fill',
      success: true,
      pdfPath: absolutePath,
      outputPath,
      flatten,
      xfaDetected,
      warnings: inferWarnings(xfaDetected),
      applied,
    });
  }
}

export const __private__ = {
  imagePointToPdfPoint,
  imageBoxToPdfBox,
  matchWidgets,
  wrapOverlayText,
};
