import fs from 'node:fs';
import path from 'node:path';

const toolDir = path.resolve(
  process.cwd(),
  'packages/default-workspace/src/tools/custom_web_google_slides'
);
const loadSpecSource = () => fs.readFileSync(path.join(toolDir, 'spec.openapi.json'), 'utf8');
const loadActionSchemaSource = () =>
  fs.readFileSync(path.join(toolDir, 'action-schemas.generated.json'), 'utf8');

describe('custom_web_google_slides spec', () => {
  it('is generated from google discovery with slides methods', () => {
    const spec = loadSpecSource();

    expect(spec).toContain('"x-aglit-action-contract-source": "google-discovery"');
    expect(spec).toContain('"slides.presentations.create"');
    expect(spec).toContain('"slides.presentations.get"');
    expect(spec).toContain('"slides.presentations.batchUpdate"');
  });

  it('exposes verbatim pages.getThumbnail path/query schema from discovery', () => {
    const actionSchemas = loadActionSchemaSource();

    expect(actionSchemas).toMatch(
      /"slides\.presentations\.pages\.getThumbnail"[\s\S]*?"pathParams"[\s\S]*?"required"[\s\S]*?"presentationId"[\s\S]*?"pageObjectId"/
    );
    expect(actionSchemas).toMatch(/"slides\.presentations\.pages\.getThumbnail"[\s\S]*?"query"/);
  });

  it('uses API-first implementation with live-view navigation output', () => {
    const source = fs.readFileSync(path.join(toolDir, 'actions/generated/impl.ts'), 'utf8');

    expect(source).toContain('executeGoogleWorkspaceApiAction');
    expect(source).toContain('liveViewUrl');
  });
});
