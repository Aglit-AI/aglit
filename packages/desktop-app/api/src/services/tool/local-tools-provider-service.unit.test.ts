import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  LocalToolsProviderService,
  buildActionToolSearchPaths,
  normalizeCustomPreviewPayload,
  sanitizeTopLevelFunctionSchema,
} from './local-tools-provider-service';

describe('buildActionToolSearchPaths', () => {
  const sourcePaths = ['/src/tools'];
  const editableDistPaths = ['/userdata/action-tools/tools'];
  const distPaths = ['/resources/action-tools/tools'];

  it('prefers packaged dist roots over editable overlays in normal runtime mode', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: false,
        preferTypeScriptEntry: false,
        allowSourceFallback: false,
      })
    ).toEqual(['/resources/action-tools/tools', '/userdata/action-tools/tools']);
  });

  it('keeps editable overlays first when explicitly preferred', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: true,
        preferTypeScriptEntry: false,
        allowSourceFallback: false,
      })
    ).toEqual(['/userdata/action-tools/tools', '/resources/action-tools/tools']);
  });

  it('keeps source roots first when TypeScript entry preference is enabled', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: false,
        preferTypeScriptEntry: true,
        allowSourceFallback: false,
      })
    ).toEqual(['/src/tools', '/resources/action-tools/tools', '/userdata/action-tools/tools']);
  });

  it('keeps source roots as fallback when explicitly enabled', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: false,
        preferTypeScriptEntry: false,
        allowSourceFallback: true,
      })
    ).toEqual(['/resources/action-tools/tools', '/userdata/action-tools/tools', '/src/tools']);
  });
});

describe('editable action tool startup preparation', () => {
  let root: string;
  let service: any;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'action-overlay-'));
    service = Object.create(LocalToolsProviderService.prototype);
    service.getPackagedActionToolRootsByPackage = () => ({
      tools: [root],
      'app-tools': [root],
      'device-tools': [root],
    });
    service.getEditableActionToolRoot = (id: string) => path.join(root, id);
    service.hasLoadableActionToolMetadata = (dir: string) =>
      fs.existsSync(path.join(dir, 'metadata.json'));
    service.syncActionToolsRootToEditableOverlay = jest.fn((_: string, target: string) => target);
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('does not copy packaged tools during normal startup and retains valid existing overlays', () => {
    const existing = path.join(root, 'tools');
    fs.mkdirSync(existing);
    fs.writeFileSync(path.join(existing, 'metadata.json'), '{}');
    fs.mkdirSync(path.join(root, 'app-tools'));
    expect(service.prepareEditableActionToolsDistRoots(false)).toEqual([existing]);
    expect(service.syncActionToolsRootToEditableOverlay).not.toHaveBeenCalled();
    expect(service.hasEditableActionToolsOverlay).toBe(true);
  });

  it('still seeds overlays when editable roots are explicitly preferred', () => {
    fs.writeFileSync(path.join(root, 'metadata.json'), '{}');
    service.prepareEditableActionToolsDistRoots(true);
    expect(service.syncActionToolsRootToEditableOverlay).toHaveBeenCalledTimes(3);
  });
});

describe('custom tool conditional contracts', () => {
  it('preserves nested action requirements for model-visible registration', () => {
    const schema = {
      type: 'object' as const,
      properties: { body: { type: 'object' as const } },
      oneOf: [
        {
          properties: {
            action: { enum: ['build_evidence_workbook'] },
            body: {
              type: 'object',
              required: ['rows'],
              properties: {
                rows: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['outcome'],
                    properties: { outcome: { enum: ['observed', 'blocked'] } },
                  },
                },
              },
            },
          },
        },
      ],
    };
    const actual = sanitizeTopLevelFunctionSchema(schema);
    expect(actual.oneOf).toEqual(schema.oneOf);
    expect(schema.oneOf).toHaveLength(1);
  });
});


describe('custom tool preview fields', () => {
  it('keeps safe links in authored previews and discards unsafe schemes', () => {
    const preview = normalizeCustomPreviewPayload({
      previewMode: 'message',
      text: 'Read Values',
      fields: [
        {
          name: 'url',
          type: 'link',
          label: 'Open Sheet',
          value: 'https://docs.google.com/spreadsheets/d/example/edit',
        },
        { name: 'bad', type: 'link', value: 'javascript:alert(1)' },
      ],
    });
    expect(preview?.fields).toEqual([
      {
        name: 'url',
        type: 'link',
        label: 'Open Sheet',
        value: 'https://docs.google.com/spreadsheets/d/example/edit',
      },
    ]);
  });
});
