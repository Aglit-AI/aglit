/// <reference types="jest" />

import {
  createTextAssetEventMetadata,
  inferMimeTypeFromPath,
  isBinaryFilePath,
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
});
