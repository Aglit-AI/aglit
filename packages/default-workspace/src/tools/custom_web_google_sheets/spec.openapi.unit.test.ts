import fs from 'node:fs';
import path from 'node:path';

const toolDir = path.resolve(
  process.cwd(),
  'packages/default-workspace/src/tools/custom_web_google_sheets'
);
const loadSpecSource = () => fs.readFileSync(path.join(toolDir, 'spec.openapi.json'), 'utf8');
const loadMainSource = () => fs.readFileSync(path.join(toolDir, 'main.ts'), 'utf8');
const loadActionSchemaSource = () =>
  fs.readFileSync(path.join(toolDir, 'action-schemas.generated.json'), 'utf8');

describe('custom_web_google_sheets spec', () => {
  it('is generated from google discovery', () => {
    const spec = loadSpecSource();

    expect(spec).toContain('"x-aglit-action-contract-source": "google-discovery"');
    expect(spec).toContain('"create_sheet"');
    expect(spec).toContain('"update_sheet"');
    expect(spec).toContain('"batch_update_values"');
    expect(spec).toContain('"update_values"');
    expect(spec).toContain('"insert_image"');
    expect(spec).toContain('"share_sheet"');
    expect(spec).toContain('"import_workbook"');
    expect(spec).toContain('"create_sheet": "sheets.spreadsheets.create"');
    expect(spec).toContain('"update_values": "sheets.spreadsheets.values.update"');
    expect(spec).toContain('"get_values": "sheets.spreadsheets.values.get"');
    expect(spec).toContain('Search Developer Metadata in a Spreadsheet');
    expect(spec).toContain('"insert_image": "custom_web_google_sheets.insert_image"');
    expect(spec).toContain('"share_sheet": "custom_web_google_sheets.share_sheet"');
    expect(spec).toContain('"import_workbook": "custom_web_google_sheets.import_workbook"');
    expect(spec).toContain('"x_aglit_ai_approval_policy": "reversible"');
    expect(spec).toContain('"x_aglit_ai_approval_policy": "sensitive"');
    expect(spec).not.toContain('"spreadsheets.values.update"');
  });

  it('exposes verbatim per-action path/body schema from discovery', () => {
    const actionSchemas = loadActionSchemaSource();
    const spec = loadSpecSource();

    expect(actionSchemas).toMatch(
      /"sheets\.spreadsheets\.values\.update"[\s\S]*?"pathParams"[\s\S]*?"required"[\s\S]*?"spreadsheetId"[\s\S]*?"range"/
    );
    expect(actionSchemas).toMatch(/"sheets\.spreadsheets\.values\.update"[\s\S]*?"body"/);
    expect(actionSchemas).toContain('"custom_web_google_sheets.insert_image"');
    expect(actionSchemas).toContain('"imagePath"');
    expect(actionSchemas).toContain('"custom_web_google_sheets.share_sheet"');
    expect(actionSchemas).toContain('"allowFileDiscovery"');
    expect(actionSchemas).toContain('"custom_web_google_sheets.import_workbook"');
    expect(actionSchemas).toContain('Creates a new private Sheet from .xlsx; returns its new URL');
    expect(spec).toContain('"actionLabel": "Create Sheet from Workbook"');
    expect(spec).toContain('Google Sheets API for scripted create, read, format, and batch updates');
  });

  it('documents the optional live browser preview as a boolean', () => {
    const spec = JSON.parse(loadSpecSource());
    const generated = JSON.parse(loadActionSchemaSource());
    expect(spec.components.schemas.GoogleSheetsWorkspaceApiInput.properties.openLiveView.type).toBe(
      'boolean'
    );
    expect(generated.inputSchema.properties.openLiveView.type).toBe('boolean');
  });

  it('requires explicit authorization before making an image anyone-readable', () => {
    const spec = JSON.parse(loadSpecSource());
    const schemas = JSON.parse(loadActionSchemaSource());
    const imageSchema = schemas.inputSchemasByAction['custom_web_google_sheets.insert_image'];
    const presentation =
      spec.components.schemas.GoogleSheetsWorkspaceApiInput.properties.action
        .x_aglit_ai_action_presentation;
    expect(imageSchema.properties.body.required).toContain('allowAnyoneWithLink');
    expect(imageSchema.properties.body.properties.allowAnyoneWithLink.const).toBe(true);
    expect(presentation.insert_image.x_aglit_ai_approval_policy).toBe('sensitive');
    expect(loadMainSource()).toContain('imageBody.allowAnyoneWithLink !== true');
    expect(loadMainSource()).toContain('For private proof, embed images in an .xlsx and call import_workbook.');
  });

  it('uses API-first implementation with live-view navigation output', () => {
    const source = fs.readFileSync(path.join(toolDir, 'actions/generated/impl.ts'), 'utf8');

    expect(source).toContain('executeGoogleWorkspaceApiAction');
    expect(source).toContain('liveViewUrl');
    expect(source).not.toContain("needsUserAction: true,\n      reason: 'sheets_live_view_failed'");
  });

  it('does not include legacy row/chart actions in the entrypoint', () => {
    const source = loadMainSource();
    expect(source).not.toContain('append_rows');
    expect(source).not.toContain('insert_rows');
    expect(source).not.toContain('delete_rows');
    expect(source).not.toContain('create_chart');
  });
});
