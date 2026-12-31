import { unzipSync } from 'fflate';

export type SpreadsheetPreview = {
  sheets: Array<{ name: string; rows: string[][] }>;
  truncated: boolean;
};

const MAX_ROWS = 100;
const MAX_COLUMNS = 30;
const MAX_SHEETS = 3;
const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const parseXml = (value: string): Document => {
  const document = new DOMParser().parseFromString(value, 'application/xml');
  if (document.getElementsByTagName('parsererror').length > 0) {
    throw new Error('The spreadsheet XML could not be read.');
  }
  return document;
};

const columnIndex = (reference: string): number => {
  const letters = reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? '';
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
};

const sharedStringsFrom = (file?: Uint8Array): string[] => {
  if (!file) return [];
  const document = parseXml(decode(file));
  return Array.from(document.getElementsByTagName('si')).map(item =>
    Array.from(item.getElementsByTagName('t'))
      .map(text => text.textContent ?? '')
      .join('')
  );
};

const parseWorksheet = (
  file: Uint8Array,
  sharedStrings: string[]
): { rows: string[][]; truncated: boolean } => {
  const document = parseXml(decode(file));
  const sourceRows = Array.from(
    document.getElementsByTagName('sheetData')[0]?.getElementsByTagName('row') ?? []
  );
  const rows: string[][] = [];
  let truncated = sourceRows.length > MAX_ROWS;
  for (const sourceRow of sourceRows.slice(0, MAX_ROWS)) {
    const cells = Array.from(sourceRow.getElementsByTagName('c'));
    const row: string[] = [];
    for (const [position, cell] of cells.entries()) {
      const referencedIndex = columnIndex(cell.getAttribute('r') ?? '');
      const index = referencedIndex >= 0 ? referencedIndex : position;
      if (index < 0 || index >= MAX_COLUMNS) {
        truncated = true;
        continue;
      }
      const kind = cell.getAttribute('t');
      const value = cell.getElementsByTagName('v')[0]?.textContent ?? '';
      row[index] =
        kind === 's'
          ? (sharedStrings[Number(value)] ?? '')
          : kind === 'inlineStr'
            ? Array.from(cell.getElementsByTagName('t'))
                .map(text => text.textContent ?? '')
                .join('')
            : kind === 'b'
              ? value === '1'
                ? 'TRUE'
                : 'FALSE'
              : value;
    }
    rows.push(
      Array.from({ length: Math.min(row.length, MAX_COLUMNS) }, (_, index) => row[index] ?? '')
    );
  }
  return { rows, truncated };
};

const unzipPreview = (buffer: ArrayBuffer, listing?: string[]): Record<string, Uint8Array> => {
  if (buffer.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error('This file is too large to preview. Download it to inspect the full contents.');
  }
  let remaining = MAX_ARCHIVE_BYTES;
  return unzipSync(new Uint8Array(buffer), {
    filter({ name, originalSize }) {
      // Listing filenames needs only the central directory.
      if (listing) {
        if (listing.length < 200) listing.push(name);
        return false;
      }
      if (!/^xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/i.test(name)) return false;
      remaining -= originalSize;
      if (remaining < 0) throw new Error('This spreadsheet is too large to preview.');
      return true;
    },
  });
};

export const parseXlsxPreview = (buffer: ArrayBuffer): SpreadsheetPreview => {
  const files = unzipPreview(buffer);
  const sheetPaths = Object.keys(files)
    .filter(path => /^xl\/worksheets\/sheet\d+\.xml$/i.test(path))
    .sort(
      (left, right) =>
        Number(left.match(/sheet(\d+)/i)?.[1]) - Number(right.match(/sheet(\d+)/i)?.[1])
    );
  if (sheetPaths.length === 0) throw new Error('No worksheet was found in this file.');
  const sharedStrings = sharedStringsFrom(files['xl/sharedStrings.xml']);
  const workbook = files['xl/workbook.xml'] ? parseXml(decode(files['xl/workbook.xml'])) : null;
  const sheetNames = workbook
    ? Array.from(workbook.getElementsByTagName('sheet')).map(
        sheet => sheet.getAttribute('name') ?? ''
      )
    : [];
  let truncated = sheetPaths.length > MAX_SHEETS;
  const sheets = sheetPaths.slice(0, MAX_SHEETS).map((path, index) => {
    const parsed = parseWorksheet(files[path], sharedStrings);
    truncated ||= parsed.truncated;
    return { name: sheetNames[index] || `Sheet ${index + 1}`, rows: parsed.rows };
  });
  return { sheets, truncated };
};

export const parseDelimitedPreview = (
  source: string,
  delimiter: ',' | '\t'
): SpreadsheetPreview => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let truncated = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"') {
      if (quoted && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell);
      cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell);
      cell = '';
      if (rows.length < MAX_ROWS) rows.push(row.slice(0, MAX_COLUMNS));
      else truncated = true;
      truncated ||= row.length > MAX_COLUMNS;
      row = [];
    } else {
      cell += char;
    }
  }
  if (cell || row.length > 0) {
    row.push(cell);
    if (rows.length < MAX_ROWS) rows.push(row.slice(0, MAX_COLUMNS));
    else truncated = true;
    truncated ||= row.length > MAX_COLUMNS;
  }
  return { sheets: [{ name: 'Data', rows }], truncated };
};

export const parseArchivePreview = (buffer: ArrayBuffer): string[] => {
  const listing: string[] = [];
  unzipPreview(buffer, listing);
  return listing;
};
