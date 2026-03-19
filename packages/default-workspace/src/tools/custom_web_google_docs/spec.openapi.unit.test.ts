import fs from 'node:fs';
import path from 'node:path';

const toolDir = path.resolve(
  process.cwd(),
  'packages/default-workspace/src/tools/custom_web_google_docs'
);
const loadSpecSource = () => fs.readFileSync(path.join(toolDir, 'spec.openapi.json'), 'utf8');
const loadActionSchemaSource = () =>
  fs.readFileSync(path.join(toolDir, 'action-schemas.generated.json'), 'utf8');

describe('custom_web_google_docs spec', () => {
  it('is generated from google discovery with docs methods', () => {
    const spec = loadSpecSource();

    expect(spec).toContain('"x-aglit-action-contract-source": "google-discovery"');
    expect(spec).toContain('"docs.documents.create"');
    expect(spec).toContain('"docs.documents.get"');
    expect(spec).toContain('"docs.documents.batchUpdate"');
  });

  it('exposes verbatim docs batchUpdate path/body schema from discovery', () => {
    const actionSchemas = loadActionSchemaSource();

    expect(actionSchemas).toMatch(
      /"docs\.documents\.batchUpdate"[\s\S]*?"pathParams"[\s\S]*?"required"[\s\S]*?"documentId"/
    );
    expect(actionSchemas).toMatch(/"docs\.documents\.batchUpdate"[\s\S]*?"body"/);
  });

  it('uses API-first implementation with live-view navigation output', () => {
    const source = fs.readFileSync(path.join(toolDir, 'actions/generated/impl.ts'), 'utf8');

    expect(source).toContain('executeGoogleWorkspaceApiAction');
    expect(source).toContain('liveViewUrl');
  });
});
