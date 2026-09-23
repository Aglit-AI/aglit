/// <reference types="jest" />

import 'reflect-metadata';

import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';

import {
  createTextAssetEventMetadata,
  buildSessionPath,
  inferMimeTypeFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  persistFilePreviewAsset,
  resolveAbsoluteFilePath,
  resolveSessionRelativeFilePath,
} from './file-tool-service';
import { PathManager } from '../../../../utils/path-manager';

describe('file-tool-service 3d model detection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('treats common 3d model formats as binary', () => {
    expect(isBinaryFilePath('model.glb')).toBe(true);
    expect(isBinaryFilePath('scene.GLTF')).toBe(true);
    expect(isBinaryFilePath('mesh.stl')).toBe(true);
    expect(isBinaryFilePath('character.FBX')).toBe(true);
    expect(isBinaryFilePath('asset.obj')).toBe(true);
    expect(isBinaryFilePath('preview.usdz')).toBe(true);
    expect(isBinaryFilePath('notes.txt')).toBe(false);
  });

  it('infers 3d model mime types', () => {
    expect(inferMimeTypeFromPath('model.glb')).toBe('model/gltf-binary');
    expect(inferMimeTypeFromPath('scene.gltf')).toBe('model/gltf+json');
    expect(inferMimeTypeFromPath('mesh.stl')).toBe('model/stl');
    expect(inferMimeTypeFromPath('character.fbx')).toBe('application/octet-stream');
    expect(inferMimeTypeFromPath('asset.obj')).toBe('model/obj');
    expect(inferMimeTypeFromPath('preview.usdz')).toBe('model/vnd.usdz+zip');
  });

  it('summarizes binary snapshot content for live streams', () => {
    const metadata = createTextAssetEventMetadata({
      filePath: 'model.glb',
      message: 'Read file',
      content: 'glTF\u0002\u0000\u0000\u0000binary-data',
      metadata: {
        operation: 'file_view',
        fileSize: 4096,
      },
    });

    const snapshotText = (metadata.metadata as Record<string, unknown>).snapshotText as string;
    expect(snapshotText).toBe('[Binary file: model.glb (4.00 KB)]');
  });

  it('truncates oversized text snapshot content for live streams', () => {
    const longText = 'a'.repeat(125_000);
    const metadata = createTextAssetEventMetadata({
      filePath: 'notes.txt',
      message: 'Read file',
      content: longText,
      metadata: {
        operation: 'file_view',
      },
    });

    const snapshotText = (metadata.metadata as Record<string, unknown>).snapshotText as string;
    expect(snapshotText.length).toBeLessThan(longText.length);
    expect(snapshotText).toContain('[Truncated');
  });

  it('normalizes absolute paths containing .gemini tmp traversal segments', () => {
    const sessionRoot = path.join(
      os.tmpdir(),
      'aglit-ai-test',
      'agents',
      'root-agent',
      'sessions',
      'session-123'
    );
    const traversedPath = [
      sessionRoot,
      '.gemini-home',
      '.gemini',
      'tmp',
      'hash',
      '..',
      '..',
      '..',
      '..',
      'browsers',
      '1',
      'live-stream',
      'browser',
      '1',
      'frame.png',
    ].join(path.sep);

    const normalized = normalizeInputPath(traversedPath);
    const expected = path.join(
      sessionRoot,
      'browsers',
      '1',
      'live-stream',
      'browser',
      '1',
      'frame.png'
    );

    expect(normalized).toBe(expected);
  });

  it('resolveAbsoluteFilePath collapses dot segments for absolute paths', () => {
    const absoluteWithTraversal = [os.tmpdir(), 'aglit-ai-test', 'folder', '..', 'frame.png'].join(
      path.sep
    );
    const terminalServiceStub = {
      getSession: () => undefined,
    } as any;

    const resolved = resolveAbsoluteFilePath(absoluteWithTraversal, terminalServiceStub);
    expect(resolved).toBe(path.join(os.tmpdir(), 'aglit-ai-test', 'frame.png'));
  });

  it('resolves session-relative attachment paths against the active session directory', () => {
    const sessionId = 'session-attachment-read';
    const resolved = resolveSessionRelativeFilePath('attachments/image.png', sessionId);

    expect(resolved).toBe(
      path.join(buildSessionPath('agent-1', sessionId), 'attachments', 'image.png')
    );
  });

  it('does not resolve absolute or escaping paths as session-relative paths', () => {
    expect(resolveSessionRelativeFilePath('/tmp/image.png', 'session-1')).toBeNull();
    expect(resolveSessionRelativeFilePath('../outside.png', 'session-1')).toBeNull();
    expect(resolveSessionRelativeFilePath('attachments/../../outside.png', 'session-1')).toBeNull();
  });

  it('persists preview assets under the owning agent session scope', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'file-preview-scope-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataRoot);
    const sourcePath = path.join(userDataRoot, 'source.png');
    fs.writeFileSync(sourcePath, 'image-bytes');

    const result = await persistFilePreviewAsset({
      sourcePath,
      agentId: 'agent / one',
      sessionId: 'session / one',
      subdirectory: 'file-previews',
    });

    expect(result.sessionAssetUri).toMatch(
      /^\/session-assets\/agent%20%2F%20one\/session%20%2F%20one\/file-previews\//
    );
    expect(result.destinationPath).toBe(
      path.join(
        userDataRoot,
        'agents',
        'agent / one',
        'sessions',
        'session / one',
        'file-previews',
        result.fileName
      )
    );
    expect(fs.readFileSync(result.destinationPath, 'utf8')).toBe('image-bytes');
  });
});
