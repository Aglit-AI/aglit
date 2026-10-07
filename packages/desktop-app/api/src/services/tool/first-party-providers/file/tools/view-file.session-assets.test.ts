import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Keep this file-view boundary check independent of runtime services and credentials.
let mockUserDataRoot = '';
jest.mock('../../../../core/file-storage-manager', () => ({ FileStorageManager: class {} }), {
  virtual: true,
});
jest.mock('../../../../chat/session-path-resolver', () => ({ resolveSessionPath: jest.fn() }), {
  virtual: true,
});
jest.mock(
  '../../../../../utils/path-manager',
  () => ({
    PathManager: { getUserDataPath: () => mockUserDataRoot },
  }),
  { virtual: true }
);
jest.mock(
  '../../terminal/terminal-history-service',
  () => ({
    resolveTerminalIdSelection: (_service: unknown, options: { requestedId?: string }) =>
      options.requestedId,
  }),
  { virtual: true }
);
jest.mock('../file-editor-ui-service', () => ({ FileEditorUIService: {} }), { virtual: true });
jest.mock(
  '../../common/capture-analysis-helper',
  () => ({
    prepareImageAttachment: async (filePath: string) => ({
      base64: require('fs').readFileSync(filePath).toString('base64'),
      mimeType: 'image/png',
    }),
  }),
  { virtual: true }
);

import { persistFilePreviewAsset, normalizeInputPath } from '../file-tool-service';
import { ViewFileTool } from './view-file';

const IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABJklEQVR4nO3RsQ3CUBQEQZdDQkLiSuiAEumAchwTQ06MZL39c9oKbrZj35fq9jiWajv9ccCAAQMGDBjwEp3+OGDAgAEDBgx4iQDHAxwPcDzA8QDHAxwPcDzA8QDHAxwPcDzA8QDHAxwPcDzA8QDHAxwPcDzA8QDHAxwPcDzA8QDHAxwPcDzA8QDHqwF//rHTVQADBgwYMOB5AQYMeHKAAQOeHGDAgCcH+Bf4+ryX+gvw+3XJBBjwqAADBjw5wIABTw4wYMCTAwwY8OQAAwac7vTHAQMGDBgwYMBLBDge4HiA4wGOBzge4HiA4wGOBzge4HiA4wGOBzge4HiA4wGOBzge4HiA4wGOBzge4HiA4wGOBzge4HiA4wGOBzge4HiA4wGOBzjeF75I4PKFXJ3oAAAAAElFTkSuQmCC',
  'base64'
);

describe('task-session image references at the file-view boundary', () => {
  let asset: Awaited<ReturnType<typeof persistFilePreviewAsset>>;
  let terminal: any;
  const context = { agentId: 'manager', sessionId: 'manager-session', provider: 'codex' } as any;

  beforeEach(async () => {
    mockUserDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-image-'));
    const original = path.join(mockUserDataRoot, 'original.png');
    fs.writeFileSync(original, IMAGE);
    asset = await persistFilePreviewAsset({
      sourcePath: original,
      agentId: 'employee-one',
      sessionId: 'task-session',
      subdirectory: 'proofs',
    });
    terminal = {
      getSession: () => ({
        workingDirectory: mockUserDataRoot,
        allowedReadDirectories: [path.dirname(asset.destinationPath)],
      }),
    };
  });

  afterEach(() => fs.rmSync(mockUserDataRoot, { recursive: true, force: true }));

  it('loads the exact image from the persisted agent/session-scoped attachment URI', async () => {
    const result = await new ViewFileTool().execute(
      terminal,
      {
        file_path: asset.sessionAssetUri,
        windowId: 'test-window',
      },
      context
    );
    expect(result.isError).toBe(false);
    expect(normalizeInputPath(asset.sessionAssetUri)).toBe(asset.destinationPath);
    const readPath = (result._meta?.assetEvent as any)?.metadata?.sessionReadPath;
    expect(fs.readFileSync(readPath)).toEqual(IMAGE);
    expect((result.content[0] as any).text).toContain('view_image');
    if (process.env.AGLIT_IMAGE_PROOF_DIR) {
      fs.mkdirSync(process.env.AGLIT_IMAGE_PROOF_DIR, { recursive: true });
      fs.copyFileSync(
        readPath,
        path.join(process.env.AGLIT_IMAGE_PROOF_DIR, 'authorized-loaded.png')
      );
    }
  });

  it('returns actual pixels for providers that consume tool-result images', async () => {
    const result = await new ViewFileTool().execute(
      terminal,
      {
        file_path: asset.sessionAssetUri,
        windowId: 'test-window',
      },
      { ...context, provider: 'claude' }
    );
    expect(result.isError).toBe(false);
    const image = result.content.find((item: any) => item.type === 'image') as any;
    expect(Buffer.from(image.data, 'base64')).toEqual(IMAGE);
  });

  it('preserves the existing file read allowlist and produces no manager read link when denied', async () => {
    terminal.getSession = () => ({
      workingDirectory: mockUserDataRoot,
      allowedReadDirectories: [path.join(mockUserDataRoot, 'other-team')],
    });
    const result = await new ViewFileTool().execute(
      terminal,
      {
        file_path: asset.sessionAssetUri,
        windowId: 'test-window',
      },
      context
    );
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('Insufficient read permissions');
    expect(fs.existsSync(path.join(mockUserDataRoot, 'sessions', context.sessionId))).toBe(false);
  });

  it('does not revive removed proof assets', async () => {
    fs.unlinkSync(asset.destinationPath);
    const result = await new ViewFileTool().execute(
      terminal,
      {
        file_path: asset.sessionAssetUri,
        windowId: 'test-window',
      },
      context
    );
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('File not found');
  });

  it('does not turn an expired HTTP URL into local access or fetch it', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const result = await new ViewFileTool().execute(
        terminal,
        {
          file_path:
            'https://example.invalid/session-assets/employee-one/task-session/proof.png?expires=1&signature=expired',
          windowId: 'test-window',
        },
        context
      );
      expect(result.isError).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps legacy global assets and app-scheme references readable', () => {
    expect(normalizeInputPath('/session-assets/sessions/old-session/proofs/old.png')).toBe(
      path.join(mockUserDataRoot, 'sessions', 'old-session', 'proofs', 'old.png')
    );
    expect(
      normalizeInputPath(
        'aglit-ai://session/agents/employee-one/sessions/task-session/proofs/frame.png'
      )
    ).toBe(
      path.join(
        mockUserDataRoot,
        'agents',
        'employee-one',
        'sessions',
        'task-session',
        'proofs',
        'frame.png'
      )
    );
  });

  it('decodes encoded asset names without treating them as another session', () => {
    expect(normalizeInputPath('/session-assets/employee-one/task-session/proofs/a%20b.png')).toBe(
      path.join(
        mockUserDataRoot,
        'agents',
        'employee-one',
        'sessions',
        'task-session',
        'proofs',
        'a b.png'
      )
    );
  });
});
