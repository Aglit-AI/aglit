import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';
export interface EvidenceRow {
  item_id: string;
  outcome: 'observed' | 'blocked';
  observation: string;
  values: string[];
  image_path: string;
}
export interface EvidenceWorkbookInput {
  title?: string;
  expected_item_ids: string[];
  columns: string[];
  rows: EvidenceRow[];
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
/** Validate the complete request before any image reads or workbook writes. */
export function parseEvidenceWorkbookInput(input: unknown): EvidenceWorkbookInput {
  if (!record(input)) throw new Error('body must be an object');
  const unknown = Object.keys(input).filter(
    key => !['title', 'expected_item_ids', 'columns', 'rows'].includes(key)
  );
  if (unknown.length) throw new Error(`body has unknown fields: ${unknown.join(', ')}`);
  if (input.title !== undefined && (typeof input.title !== 'string' || input.title.length > 150))
    throw new Error('body.title must be a string of at most 150 characters');
  const { columns, rows, expected_item_ids } = input;
  if (
    !Array.isArray(expected_item_ids) ||
    expected_item_ids.length < 1 ||
    expected_item_ids.length > 100 ||
    expected_item_ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200) ||
    new Set(expected_item_ids).size !== expected_item_ids.length
  )
    throw new Error(
      'body.expected_item_ids must contain 1–100 unique original requested IDs; do not shrink scope to completed rows'
    );
  const seen = new Set<string>();
  if (
    !Array.isArray(columns) ||
    columns.length < 1 ||
    columns.length > 12 ||
    columns.some(value => typeof value !== 'string' || !value.trim() || value.length > 120)
  )
    throw new Error('body.columns must contain 1–12 nonempty headings of at most 120 characters');
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 100)
    throw new Error('body.rows must contain 1–100 evidence rows');
  const validatedRows = rows.map((row: unknown, index: number): EvidenceRow => {
    const prefix = `body.rows[${index}]`;
    if (!record(row)) throw new Error(`${prefix} must be an object`);
    if (
      Object.keys(row).some(
        key => !['item_id', 'outcome', 'observation', 'values', 'image_path'].includes(key)
      )
    )
      throw new Error(
        `${prefix} has unknown fields; use item_id, outcome, observation, values and image_path`
      );
    if (typeof row.item_id !== 'string' || !expected_item_ids.includes(row.item_id))
      throw new Error(`${prefix}.item_id must match an original expected_item_ids entry`);
    if (seen.has(row.item_id)) throw new Error(`${prefix}.item_id duplicates ${row.item_id}`);
    seen.add(row.item_id);
    if (row.outcome !== 'observed' && row.outcome !== 'blocked')
      throw new Error(
        `${prefix}.outcome must be observed or blocked; finish unattempted items before delivery`
      );
    if (
      typeof row.observation !== 'string' ||
      !row.observation.trim() ||
      row.observation.length > 4000
    )
      throw new Error(`${prefix}.observation must describe the portal result or concrete blocker`);
    if (
      !Array.isArray(row.values) ||
      row.values.length !== columns.length ||
      row.values.some(value => typeof value !== 'string' || value.length > 4000)
    )
      throw new Error(
        `${prefix}.values must contain exactly ${columns.length} strings of at most 4000 characters`
      );
    if (
      typeof row.image_path !== 'string' ||
      !path.isAbsolute(row.image_path) ||
      row.image_path.includes('\0')
    )
      throw new Error(
        `${prefix}.image_path must be a non-null absolute screenshot file path; capture evidence for this row before building the workbook`
      );
    return {
      item_id: row.item_id,
      outcome: row.outcome,
      observation: row.observation,
      values: [...row.values],
      image_path: row.image_path,
    };
  });
  const missing = expected_item_ids.filter(id => !seen.has(id));
  if (missing.length)
    throw new Error(
      `Evidence incomplete: missing IDs ${missing.join(', ')}. Capture a result or documented blocker screenshot for each before upload.`
    );
  return {
    expected_item_ids: [...expected_item_ids],
    ...(typeof input.title === 'string' ? { title: input.title } : {}),
    columns: [...columns],
    rows: validatedRows,
  };
}

const xml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
function column(n: number): string {
  let s = '';
  for (++n; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
/** Private embedded images: no public image URLs or extra Drive permissions. */
export function buildEvidenceWorkbook(rawInput: unknown): {
  filePath: string;
  rowCount: number;
  imageCount: number;
  bytes: number;
  coverage: { expected: number; observed: number; blocked: number; missing: number };
} {
  const input = parseEvidenceWorkbookInput(rawInput);
  const headers = ['Item ID', 'Outcome', 'Observation', ...input.columns];
  const rows = input.rows;
  let totalBytes = 0;
  const images = rows.map(row => {
    const stat = fs.statSync(row.image_path);
    if (
      !stat.isFile() ||
      stat.size > 10 * 1024 * 1024 ||
      (totalBytes += stat.size) > 40 * 1024 * 1024
    )
      throw new Error('Evidence images exceed the size limit');
    const data = fs.readFileSync(row.image_path);
    const png = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpg = data[0] === 255 && data[1] === 216 && data[2] === 255;
    if (!png && !jpg) throw new Error('Evidence image must be a PNG or JPEG screenshot');
    let width = png && data.length >= 24 ? data.readUInt32BE(16) : 0;
    let height = png && data.length >= 24 ? data.readUInt32BE(20) : 0;
    if (jpg) {
      for (let offset = 2; offset + 9 < data.length; ) {
        if (data[offset] !== 255) break;
        const marker = data[offset + 1],
          length = data.readUInt16BE(offset + 2);
        if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
          height = data.readUInt16BE(offset + 5);
          width = data.readUInt16BE(offset + 7);
          break;
        }
        if (length < 2) break;
        offset += 2 + length;
      }
    }
    if (!width || !height) throw new Error('Screenshot dimensions could not be read');
    const scale = Math.min(512 / width, 288 / height);
    return {
      data,
      ext: png ? 'png' : 'jpeg',
      cx: Math.round(width * scale * 9525),
      cy: Math.round(height * scale * 9525),
    };
  });
  const files: Record<string, Uint8Array> = {};
  const put = (name: string, content: string) => {
    files[name] = Buffer.from(content);
  };
  const cell = (r: number, c: number, value: string, style = 0) =>
    `<c r="${column(c)}${r}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  const title =
    typeof input.title === 'string' ? input.title.slice(0, 150) : 'Verification evidence';
  const sheetRows = [
    `<row r="2" ht="24" customHeight="1">${cell(2, 0, title, 2)}</row>`,
    `<row r="4" ht="26" customHeight="1">${[...headers, 'Screenshot proof'].map((v, c) => cell(4, c, v, 1)).join('')}</row>`,
  ];
  rows.forEach((row, i) =>
    sheetRows.push(
      `<row r="${i + 5}" ht="216" customHeight="1">${[row.item_id, row.outcome, row.observation, ...row.values].map((v, c) => cell(i + 5, c, v)).join('')}</row>`
    )
  );
  put(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`
  );
  put(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  );
  put(
    'xl/workbook.xml',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Evidence" sheetId="1" r:id="rId1"/></sheets></workbook>'
  );
  put(
    'xl/_rels/workbook.xml.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  );
  put(
    'xl/styles.xml',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="10"/><name val="Arial"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="14"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF24364B"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" horizontal="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>'
  );
  put(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane xSplit="1" ySplit="4" topLeftCell="B5" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${headers.length}" width="26" customWidth="1"/><col min="${headers.length + 1}" max="${headers.length + 1}" width="74" customWidth="1"/></cols><sheetData>${sheetRows.join('')}</sheetData><autoFilter ref="A4:${column(headers.length - 1)}${rows.length + 4}"/><drawing r:id="rId1"/></worksheet>`
  );
  put(
    'xl/worksheets/_rels/sheet1.xml.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'
  );
  const anchors = images.map((image, i) => {
    files[`xl/media/image${i + 1}.${image.ext}`] = image.data;
    return `<xdr:oneCellAnchor><xdr:from><xdr:col>${headers.length}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${i + 4}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${image.cx}" cy="${image.cy}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="Proof ${i + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${image.cx}" cy="${image.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
  });
  put(
    'xl/drawings/drawing1.xml',
    `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join('')}</xdr:wsDr>`
  );
  put(
    'xl/drawings/_rels/drawing1.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${images.map((im, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.${im.ext}"/>`).join('')}</Relationships>`
  );
  const archive = new AdmZip();
  for (const [name, data] of Object.entries(files)) archive.addFile(name, Buffer.from(data));
  const zipped = archive.toBuffer();
  const filePath = path.join(os.tmpdir(), `aglit-evidence-${randomUUID()}.xlsx`);
  fs.writeFileSync(filePath, zipped, { mode: 0o600, flag: 'wx' });
  return {
    filePath,
    rowCount: rows.length,
    imageCount: images.length,
    bytes: zipped.length,
    coverage: {
      expected: input.expected_item_ids.length,
      observed: rows.filter(row => row.outcome === 'observed').length,
      blocked: rows.filter(row => row.outcome === 'blocked').length,
      missing: 0,
    },
  };
}
