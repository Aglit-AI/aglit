import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import * as ExcelJS from 'exceljs';
import sharp from 'sharp';
import { withWindowsHideSpawn } from '../../../../../utils/subprocess';

type WaterfallDatum = {
  label: string;
  value: number;
  isTotal?: boolean;
};

type WorkbookState = {
  workbook: ExcelJS.Workbook;
};

type CellAddress = {
  row: number;
  col: number;
};

const DEFAULT_SHEET_NAME = 'Sheet1';
const DEFAULT_CHART_WIDTH = 800;
const DEFAULT_CHART_HEIGHT = 420;

const COLORS = {
  positive: '#2E7D32',
  negative: '#C62828',
  total: '#1565C0',
  grid: '#E0E0E0',
  axis: '#424242',
  text: '#1A1A1A',
  background: '#FFFFFF',
};

export class SpreadsheetsTool extends BaseTool {
  private static workbooks = new Map<string, WorkbookState>();

  get id(): string {
    return 'p1_spreadsheets';
  }

  get name(): string {
    return 'p1_spreadsheets';
  }

  get displayName(): string {
    return 'Create Spreadsheets';
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const action = args.action as string;
      switch (action) {
        case 'create':
          return this.handleCreate(args);
        case 'add_sheet':
          return this.handleAddSheet(args);
        case 'write_cells':
          return this.handleWriteCells(args);
        case 'add_waterfall_chart':
          return this.handleAddWaterfallChart(args);
        case 'save':
          return this.handleSave(args);
        case 'open':
          return this.handleOpen(args);
        case 'close':
          return this.handleClose(args);
        default:
          return this.createErrorResult(`Unknown action: ${action}`);
      }
    } catch (error) {
      return this.createErrorResult(error as Error);
    }
  }

  private handleCreate(args: Record<string, any>): CallToolResult {
    const workbook = new ExcelJS.Workbook();
    const sheetName = (args.sheet_name as string) || DEFAULT_SHEET_NAME;
    workbook.creator = (args.creator as string) || 'Aglit AI';
    workbook.created = new Date();
    if (args.title) {
      (workbook as any).title = args.title as string;
    }
    workbook.addWorksheet(sheetName);

    const workbookId = randomUUID();
    SpreadsheetsTool.workbooks.set(workbookId, { workbook });

    return this.createSuccessResult({
      success: true,
      workbook_id: workbookId,
      sheet_name: sheetName,
      message: 'Workbook created.',
    });
  }

  private handleAddSheet(args: Record<string, any>): CallToolResult {
    const workbookId = this.requireString(args.workbook_id, 'workbook_id');
    const sheetName = this.requireString(args.sheet_name, 'sheet_name');
    const workbook = this.getWorkbook(workbookId);

    if (workbook.getWorksheet(sheetName)) {
      return this.createErrorResult(`Worksheet "${sheetName}" already exists.`);
    }

    workbook.addWorksheet(sheetName);

    return this.createSuccessResult({
      success: true,
      workbook_id: workbookId,
      sheet_name: sheetName,
      message: 'Worksheet added.',
    });
  }

  private handleWriteCells(args: Record<string, any>): CallToolResult {
    const workbookId = this.requireString(args.workbook_id, 'workbook_id');
    const sheetName = (args.sheet_name as string) || DEFAULT_SHEET_NAME;
    const values = args.values as Array<Array<unknown>>;
    const startCell = (args.start_cell as string) || 'A1';
    const numberFormat = args.number_format as string | undefined;
    const headerBold = Boolean(args.header_bold);

    if (!Array.isArray(values) || values.length === 0) {
      return this.createErrorResult('values must be a non-empty 2D array.');
    }

    const workbook = this.getWorkbook(workbookId);
    const worksheet = this.getOrCreateWorksheet(workbook, sheetName);
    const { row: startRow, col: startCol } = parseCellAddress(startCell);

    for (let r = 0; r < values.length; r++) {
      const rowValues = values[r];
      if (!Array.isArray(rowValues)) {
        return this.createErrorResult('Each row in values must be an array.');
      }
      for (let c = 0; c < rowValues.length; c++) {
        const cell = worksheet.getCell(startRow + r, startCol + c);
        cell.value = rowValues[c] as any;
        if (typeof rowValues[c] === 'number' && numberFormat) {
          cell.numFmt = numberFormat;
        }
        if (headerBold && r === 0) {
          cell.font = { ...(cell.font || {}), bold: true };
        }
      }
    }

    return this.createSuccessResult({
      success: true,
      workbook_id: workbookId,
      sheet_name: sheetName,
      message: 'Cells written.',
    });
  }

  private async handleAddWaterfallChart(args: Record<string, any>): Promise<CallToolResult> {
    const workbookId = this.requireString(args.workbook_id, 'workbook_id');
    const sheetName = (args.sheet_name as string) || 'Waterfall';
    const chartTitle = (args.chart_title as string) || 'Finance Waterfall';
    const chartCell = (args.chart_cell as string) || 'E2';
    const chartWidth = clampNumber(args.chart_width, DEFAULT_CHART_WIDTH, 300, 1600);
    const chartHeight = clampNumber(args.chart_height, DEFAULT_CHART_HEIGHT, 200, 1200);
    const writeDataTable = args.write_data_table !== false;
    const dataStartCell = (args.data_start_cell as string) || 'A1';
    const data = (args.data as WaterfallDatum[]) || [];

    if (!Array.isArray(data) || data.length === 0) {
      return this.createErrorResult('data must be a non-empty array of waterfall entries.');
    }

    const workbook = this.getWorkbook(workbookId);
    const worksheet = this.getOrCreateWorksheet(workbook, sheetName);

    if (writeDataTable) {
      const tableValues: Array<Array<unknown>> = [
        ['Label', 'Value', 'Is Total'],
        ...data.map(item => [item.label, item.value, Boolean(item.isTotal)]),
      ];
      this.writeRange(worksheet, dataStartCell, tableValues, '$#,##0', true);
    }

    const svg = buildWaterfallSvg({
      title: chartTitle,
      data,
      width: chartWidth,
      height: chartHeight,
    });

    const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
    const imageId = (workbook as any).addImage({
      base64: pngBuffer.toString('base64'),
      extension: 'png',
    });
    const anchor = parseCellAddress(chartCell);
    worksheet.addImage(imageId, {
      tl: { col: anchor.col - 1, row: anchor.row - 1 },
      ext: { width: chartWidth, height: chartHeight },
    });

    return this.createSuccessResult({
      success: true,
      workbook_id: workbookId,
      sheet_name: sheetName,
      chart_cell: chartCell,
      message: 'Waterfall chart embedded.',
    });
  }

  private async handleSave(args: Record<string, any>): Promise<CallToolResult> {
    const workbookId = this.requireString(args.workbook_id, 'workbook_id');
    const outputPath = this.requireString(args.output_path, 'output_path');
    const workbook = this.getWorkbook(workbookId);
    await workbook.xlsx.writeFile(outputPath);

    return this.createSuccessResult({
      success: true,
      workbook_id: workbookId,
      path: outputPath,
      message: 'Workbook saved.',
    });
  }

  private async handleOpen(args: Record<string, any>): Promise<CallToolResult> {
    const filePath = this.requireString(args.file_path, 'file_path');
    const result = await runCommand('open', [filePath], 10000);
    if (!result.success) {
      return this.createErrorResult(`Failed to open spreadsheet: ${result.stderr}`);
    }
    return this.createSuccessResult({
      success: true,
      path: filePath,
      message: 'Opened spreadsheet.',
    });
  }

  private handleClose(args: Record<string, any>): CallToolResult {
    const workbookId = this.requireString(args.workbook_id, 'workbook_id');
    const deleted = SpreadsheetsTool.workbooks.delete(workbookId);
    return this.createSuccessResult({
      success: deleted,
      workbook_id: workbookId,
      message: deleted ? 'Workbook released.' : 'Workbook not found.',
    });
  }

  private getWorkbook(workbookId: string): ExcelJS.Workbook {
    const state = SpreadsheetsTool.workbooks.get(workbookId);
    if (!state) {
      throw new Error(`Workbook not found: ${workbookId}`);
    }
    return state.workbook;
  }

  private getOrCreateWorksheet(workbook: ExcelJS.Workbook, sheetName: string): ExcelJS.Worksheet {
    return workbook.getWorksheet(sheetName) ?? workbook.addWorksheet(sheetName);
  }

  private writeRange(
    worksheet: ExcelJS.Worksheet,
    startCell: string,
    values: Array<Array<unknown>>,
    numberFormat?: string,
    headerBold?: boolean
  ): void {
    const { row: startRow, col: startCol } = parseCellAddress(startCell);
    for (let r = 0; r < values.length; r++) {
      const rowValues = values[r];
      for (let c = 0; c < rowValues.length; c++) {
        const cell = worksheet.getCell(startRow + r, startCol + c);
        cell.value = rowValues[c] as any;
        if (typeof rowValues[c] === 'number' && numberFormat) {
          cell.numFmt = numberFormat;
        }
        if (headerBold && r === 0) {
          cell.font = { ...(cell.font || {}), bold: true };
        }
      }
    }
  }

  private requireString(value: unknown, fieldName: string): string {
    if (!value || typeof value !== 'string') {
      throw new Error(`${fieldName} is required and must be a string.`);
    }
    return value;
  }
}

function parseCellAddress(address: string): CellAddress {
  const match = /^([A-Za-z]+)(\d+)$/.exec(address);
  if (!match) {
    throw new Error(`Invalid cell address: ${address}`);
  }
  const colLetters = match[1].toUpperCase();
  const row = Number.parseInt(match[2], 10);
  if (!Number.isFinite(row) || row <= 0) {
    throw new Error(`Invalid cell row in address: ${address}`);
  }
  let col = 0;
  for (let i = 0; i < colLetters.length; i++) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return { row, col };
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return fallback;
  }
  return Math.min(Math.max(value, min), max);
}

function buildWaterfallSvg(options: {
  title: string;
  data: WaterfallDatum[];
  width: number;
  height: number;
}): string {
  const { title, data, width, height } = options;
  const margin = { top: 60, right: 30, bottom: 80, left: 80 };
  const chartWidth = width - margin.left - margin.right;
  const chartHeight = height - margin.top - margin.bottom;

  const runningTotals = computeRunningTotals(data);
  const minValue = runningTotals.min;
  const maxValue = runningTotals.max;
  const range = maxValue - minValue || 1;
  const paddedMin = minValue - range * 0.08;
  const paddedMax = maxValue + range * 0.08;
  const scaleY = (value: number) =>
    margin.top + (paddedMax - value) * (chartHeight / (paddedMax - paddedMin));

  const barAreaWidth = chartWidth / data.length;
  const barWidth = barAreaWidth * 0.6;

  let running = data[0]?.isTotal ? data[0].value : 0;

  const gridLines = [paddedMin, (paddedMin + paddedMax) / 2, paddedMax];
  const svgParts: string[] = [];

  svgParts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
    `<rect width="100%" height="100%" fill="${COLORS.background}" />`,
    `<text x="${width / 2}" y="32" text-anchor="middle" font-size="20" fill="${COLORS.text}" font-family="Arial">${escapeXml(
      title
    )}</text>`
  );

  for (const lineValue of gridLines) {
    const y = scaleY(lineValue);
    svgParts.push(
      `<line x1="${margin.left}" x2="${width - margin.right}" y1="${y}" y2="${y}" stroke="${COLORS.grid}" stroke-width="1" />`,
      `<text x="${margin.left - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="${COLORS.axis}" font-family="Arial">${escapeXml(
        formatCurrencyCompact(lineValue)
      )}</text>`
    );
  }

  svgParts.push(
    `<line x1="${margin.left}" x2="${margin.left}" y1="${margin.top}" y2="${height - margin.bottom}" stroke="${COLORS.axis}" />`,
    `<line x1="${margin.left}" x2="${width - margin.right}" y1="${height - margin.bottom}" y2="${height - margin.bottom}" stroke="${COLORS.axis}" />`
  );

  for (let i = 0; i < data.length; i++) {
    const item = data[i];
    const x = margin.left + i * barAreaWidth + (barAreaWidth - barWidth) / 2;

    let startValue: number;
    let endValue: number;
    if (item.isTotal) {
      startValue = paddedMin;
      endValue = item.value;
      running = item.value;
    } else {
      startValue = running;
      endValue = running + item.value;
      running = endValue;
    }

    const yTop = scaleY(Math.max(startValue, endValue));
    const yBottom = scaleY(Math.min(startValue, endValue));
    const barHeight = Math.max(yBottom - yTop, 2);
    const fill = item.isTotal ? COLORS.total : item.value >= 0 ? COLORS.positive : COLORS.negative;

    svgParts.push(
      `<rect x="${x}" y="${yTop}" width="${barWidth}" height="${barHeight}" fill="${fill}" />`
    );

    const labelY = item.value >= 0 || item.isTotal ? yTop - 6 : yBottom + 14;
    svgParts.push(
      `<text x="${x + barWidth / 2}" y="${labelY}" text-anchor="middle" font-size="11" fill="${COLORS.text}" font-family="Arial">${escapeXml(
        formatCurrencyCompact(item.value)
      )}</text>`,
      `<text x="${x + barWidth / 2}" y="${height - margin.bottom + 28}" text-anchor="middle" font-size="12" fill="${COLORS.text}" font-family="Arial">${escapeXml(
        item.label
      )}</text>`
    );
  }

  svgParts.push(`</svg>`);
  return svgParts.join('');
}

function computeRunningTotals(data: WaterfallDatum[]): { min: number; max: number } {
  let running = data[0]?.isTotal ? data[0].value : 0;
  let min = running;
  let max = running;
  for (const item of data) {
    if (item.isTotal) {
      running = item.value;
    } else {
      running += item.value;
    }
    min = Math.min(min, running);
    max = Math.max(max, running);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  return { min, max };
}

function formatCurrencyCompact(value: number): string {
  const absValue = Math.abs(value);
  if (absValue >= 1e9) {
    return `$${(value / 1e9).toFixed(1)}B`;
  }
  if (absValue >= 1e6) {
    return `$${(value / 1e6).toFixed(0)}M`;
  }
  return `$${value.toLocaleString()}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

type RunCommandResult = {
  success: boolean;
  stdout: string;
  stderr: string;
};

function runCommand(command: string, args: string[], timeoutMs = 30000): Promise<RunCommandResult> {
  return new Promise(resolve => {
    const child = spawn(command, args, withWindowsHideSpawn({ stdio: 'pipe' }));
    let stdout = '';
    let stderr = '';
    const stdoutStream = child.stdout;
    const stderrStream = child.stderr;
    if (!stdoutStream || !stderrStream) {
      resolve({ success: false, stdout, stderr: 'Process streams unavailable' });
      return;
    }

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ success: false, stdout, stderr: 'Command timed out' });
    }, timeoutMs);

    stdoutStream.on('data', data => {
      stdout += data.toString();
    });
    stderrStream.on('data', data => {
      stderr += data.toString();
    });
    child.on('error', error => {
      clearTimeout(timeout);
      resolve({ success: false, stdout, stderr: error.message });
    });
    child.on('close', code => {
      clearTimeout(timeout);
      resolve({ success: code === 0, stdout, stderr });
    });
  });
}
