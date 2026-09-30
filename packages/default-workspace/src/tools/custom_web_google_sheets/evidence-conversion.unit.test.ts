import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { auditConvertedEvidence } from './evidence-conversion';
import { buildEvidenceWorkbook, type EvidenceWorkbookInput } from './evidence-workbook';

describe('converted Google evidence proof audit', () => {
  let directory: string;
  let input: EvidenceWorkbookInput;
  let file: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-conversion-test-'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1kAAAAASUVORK5CYII=', 'base64');
    const image = path.join(directory, 'proof.png'); fs.writeFileSync(image, png);
    input = { expected_item_ids: ['CO:001'], columns: ['Submitted ID'], rows: [
      { item_id: 'CO:001', outcome: 'observed', observation: 'Portal result', values: ['001'], image_path: image }
    ] };
    file = buildEvidenceWorkbook(input).filePath;
  });
  afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); fs.rmSync(file, { force: true }); });
  it('verifies actual embedded proof bytes and their matching row anchor', () => {
    expect(auditConvertedEvidence(input, fs.readFileSync(file))).toMatchObject({
      convertedProofsVerified: true, retainedProofCount: 1, renderedImagesVerified: false
    });
  });
  it('rejects missing, moved, changed, and duplicated proof even when media exists', () => {
    for (const change of ['missing', 'moved', 'changed', 'duplicate']) {
      const zip = new AdmZip(file);
      let drawing = zip.readAsText('xl/drawings/drawing1.xml');
      if (change === 'missing') drawing = drawing.replace(/<xdr:oneCellAnchor>.*?<\/xdr:oneCellAnchor>/s, '');
      if (change === 'moved') drawing = drawing.replace('<xdr:row>4</xdr:row>', '<xdr:row>5</xdr:row>');
      if (change === 'duplicate') drawing = drawing.replace('<xdr:oneCellAnchor>', '<xdr:oneCellAnchor>')
        .replace('</xdr:wsDr>', drawing.match(/<xdr:oneCellAnchor>.*?<\/xdr:oneCellAnchor>/s)![0] + '</xdr:wsDr>');
      if (change === 'changed') zip.updateFile('xl/media/image1.png', Buffer.from('different image'));
      zip.updateFile('xl/drawings/drawing1.xml', Buffer.from(drawing));
      expect(auditConvertedEvidence(input, zip.toBuffer()).convertedProofsVerified).toBe(false);
    }
  });
  it('refuses XML entity declarations and relationships leaving workbook scope', () => {
    const zip = new AdmZip(file);
    zip.updateFile('xl/workbook.xml', Buffer.from('<!DOCTYPE workbook><workbook/>'));
    expect(() => auditConvertedEvidence(input, zip.toBuffer())).toThrow('declarations');
    const escape = new AdmZip(file);
    escape.updateFile('xl/_rels/workbook.xml.rels', Buffer.from(escape.readAsText('xl/_rels/workbook.xml.rels').replace('worksheets/sheet1.xml', '../../outside.xml')));
    expect(() => auditConvertedEvidence(input, escape.toBuffer())).toThrow('scope');
  });
});
