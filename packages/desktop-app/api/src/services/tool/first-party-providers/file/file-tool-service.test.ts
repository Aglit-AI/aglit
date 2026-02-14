/// <reference types="jest" />

import * as path from 'path';
import * as os from 'os';

import {
  createTextAssetEventMetadata,
  inferMimeTypeFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from './file-tool-service';

describe('file-tool-service 3d model detection', () => {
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
      'browser-tab_1',
      'live-stream',
      'browser',
      'browser-tab_1',
      'frame.png',
    ].join(path.sep);

    const normalized = normalizeInputPath(traversedPath);
    const expected = path.join(
      sessionRoot,
      'browsers',
      'browser-tab_1',
      'live-stream',
      'browser',
      'browser-tab_1',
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
});
