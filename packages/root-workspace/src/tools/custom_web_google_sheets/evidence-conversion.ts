import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import type { EvidenceWorkbookInput } from './evidence-workbook';

export interface EvidenceConversionAudit {
  convertedProofsVerified: boolean;
  expectedProofCount: number;
  retainedProofCount: number;
  missingOrMovedIds: string[];
  changedImageIds: string[];
  duplicateProofIds: string[];
  renderedImagesVerified: false;
}
type RecordValue = Record<string, any>;
const list = (value: any): any[] => value === undefined ? [] : Array.isArray(value) ? value : [value];
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true,
  parseTagValue: false, processEntities: false });

/** Verify Google's converted workbook, not merely the file submitted for import.
 * Each requested row must retain exactly its original image bytes at its proof cell.
 * This proves image retention/placement, not visual rendering or portal validity.
 */
export function auditConvertedEvidence(input: EvidenceWorkbookInput, bytes: Buffer): EvidenceConversionAudit {
  if (bytes.length > 10 * 1024 * 1024) throw new Error('Converted workbook exceeds 10 MiB');
  const zip = new AdmZip(bytes);
  const entries = zip.getEntries();
  if (entries.reduce((sum, entry) => sum + entry.header.size, 0) > 80 * 1024 * 1024)
    throw new Error('Converted workbook expansion exceeds 80 MiB');
  const xml = (file: string): RecordValue => {
    const entry = zip.getEntry(file);
    if (!entry || entry.header.size > 2 * 1024 * 1024) throw new Error('Missing or oversized workbook XML');
    const text = entry.getData().toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Workbook XML declarations are unsupported');
    return parser.parse(text);
  };
  const target = (file: string, relative: string): string => {
    if (typeof relative !== 'string' || relative.includes('\\')) throw new Error('Invalid workbook relationship');
    const name = relative.startsWith('/') ? relative.slice(1) : path.posix.join(path.posix.dirname(file), relative);
    if (!name.startsWith('xl/') || name.split('/').includes('..')) throw new Error('Invalid workbook relationship scope');
    return name;
  };
  const relationships = (file: string) => {
    const relFile = path.posix.join(path.posix.dirname(file), '_rels', path.posix.basename(file) + '.rels');
    return new Map<string, string>(list(xml(relFile).Relationships?.Relationship)
      .filter(rel => !rel['@_TargetMode'] || rel['@_TargetMode'] === 'Internal')
      .map(rel => [rel['@_Id'], target(file, rel['@_Target'])]));
  };
  const sheet = list(xml('xl/workbook.xml').workbook?.sheets?.sheet).find(sheet => sheet['@_name'] === 'Evidence');
  const worksheet = relationships('xl/workbook.xml').get(sheet?.['@_id']);
  if (!worksheet) throw new Error('Converted Evidence worksheet is missing');
  const sheetXml = xml(worksheet).worksheet;
  const sheetRelations = relationships(worksheet);
  const anchors = new Map<string, Buffer[]>();
  for (const drawingRef of list(sheetXml?.drawing)) {
    const drawing = sheetRelations.get(drawingRef['@_id']);
    if (!drawing) throw new Error('Converted proof drawing is missing');
    const drawingXml = xml(drawing).wsDr;
    const media = relationships(drawing);
    for (const anchor of [...list(drawingXml?.oneCellAnchor), ...list(drawingXml?.twoCellAnchor)]) {
      const image = media.get(anchor.pic?.blipFill?.blip?.['@_embed']);
      const imageEntry = image ? zip.getEntry(image) : undefined;
      if (!imageEntry || imageEntry.header.size > 10 * 1024 * 1024) continue;
      const key = `${anchor.from?.row}:${anchor.from?.col}`;
      anchors.set(key, [...(anchors.get(key) ?? []), imageEntry.getData()]);
    }
  }
  const missingOrMovedIds: string[] = [], changedImageIds: string[] = [], duplicateProofIds: string[] = [];
  let retainedProofCount = 0;
  for (let index = 0; index < input.rows.length; index++) {
    const row = input.rows[index];
    const proof = anchors.get(`${index + 4}:${input.columns.length + 3}`) ?? [];
    if (!proof.length) missingOrMovedIds.push(row.item_id);
    else if (proof.length !== 1) duplicateProofIds.push(row.item_id);
    else if (hash(proof[0]) !== hash(fs.readFileSync(row.image_path))) changedImageIds.push(row.item_id);
    else retainedProofCount++;
  }
  return { convertedProofsVerified: retainedProofCount === input.rows.length,
    expectedProofCount: input.rows.length, retainedProofCount, missingOrMovedIds, changedImageIds,
    duplicateProofIds, renderedImagesVerified: false };
}
