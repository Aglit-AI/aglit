/// <reference types="jest" />
/**
 * asset-provider.test.ts
 *
 * Unit tests for AssetProvider session asset handling.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { SESSION_ASSET_SCHEME } from '../../../../config/app-scheme';
import type { FileStorageManager } from '../../../core/file-storage-manager';
import type { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import type { ToolExecutionContext } from '../../tool-provider-types';
import { AssetProvider } from './asset-provider';

const annotateImageMock = jest.fn();
const imageToBase64DataUrlMock = jest.fn();
const sharpMetadataMock = jest.fn();

jest.mock('../../../../utils/image-annotator', () => {
  const actual = jest.requireActual('../../../../utils/image-annotator');
  return {
    ...actual,
    ImageAnnotator: jest.fn().mockImplementation(() => ({
      annotateImage: annotateImageMock,
      imageToBase64DataUrl: imageToBase64DataUrlMock,
    })),
  };
});

jest.mock('sharp', () => {
  return jest.fn(() => ({
    metadata: sharpMetadataMock,
  }));
});

class TestStorageManager implements Pick<FileStorageManager, 'getFullFilePath'> {
  constructor(private readonly root: string) {}

  getFullFilePath(
    segments: string[],
    options: { ensureDirectory?: boolean; ensureParent?: boolean } = {}
  ): string {
    const sanitized = segments.filter(segment => typeof segment === 'string' && segment.length > 0);
    const fullPath = path.join(this.root, ...sanitized);

    if (options.ensureDirectory) {
      fs.mkdirSync(fullPath, { recursive: true });
    } else if (options.ensureParent !== false) {
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    }

    return fullPath;
  }
}

describe('AssetProvider annotateSessionAsset', () => {
  let tmpDir: string;
  let storageManager: TestStorageManager;
  let provider: AssetProvider;
  let liveStreamControllerService: jest.Mocked<LiveStreamControllerService>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-provider-'));
    storageManager = new TestStorageManager(tmpDir);
    liveStreamControllerService = {
      publishEvent: jest.fn(),
      persistStreamSnapshot: jest.fn(),
    } as any;
    provider = new AssetProvider(storageManager as any, liveStreamControllerService);
    annotateImageMock.mockReset();
    imageToBase64DataUrlMock.mockReset();
    sharpMetadataMock.mockReset();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates an annotation, streams the update, and returns metadata for valid input', async () => {
    sharpMetadataMock.mockResolvedValue({ width: 400, height: 300 });
    annotateImageMock.mockResolvedValue(undefined);
    imageToBase64DataUrlMock.mockResolvedValue('data:image/png;base64,stub');

    const agentId = 'source-verifier-agent';
    const sessionId = 'session-123';
    const assetPath = `${SESSION_ASSET_SCHEME}${agentId}/${sessionId}/artifacts/radiograph.png`;

    const assetAbsolutePath = storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'artifacts', 'radiograph.png'],
      { ensureParent: true }
    );
    fs.writeFileSync(assetAbsolutePath, 'stub image');

    const context: ToolExecutionContext = {
      agentId,
      sessionId,
      streamUpdate: jest.fn(),
    } as any;

    const boundingBox = {
      topLeft: { x: 40, y: 60 },
      topRight: { x: 160, y: 60 },
      bottomRight: { x: 160, y: 180 },
      bottomLeft: { x: 40, y: 180 },
    };

    const result = await (provider as any).annotateSessionAsset(
      {
        assetPath,
        boundingBox,
        label: 'Fracture site',
      },
      context
    );

    expect(result.isError).toBe(false);
    expect(Array.isArray(result.content)).toBe(true);
    expect(annotateImageMock).toHaveBeenCalledTimes(1);
    const [calledSource, calledBoxes, annotateOptions] = annotateImageMock.mock.calls[0];
    expect(calledSource).toBe(assetAbsolutePath);
    expect(Array.isArray(calledBoxes)).toBe(true);
    expect(calledBoxes[0]).toEqual(
      expect.objectContaining({
        x: boundingBox.topLeft.x,
        y: boundingBox.topLeft.y,
        width: boundingBox.topRight.x - boundingBox.topLeft.x,
        height: boundingBox.bottomLeft.y - boundingBox.topLeft.y,
      })
    );
    expect(annotateOptions).toEqual(
      expect.objectContaining({
        outputPath: expect.stringContaining(`${path.sep}annotations${path.sep}`),
      })
    );

    expect(context.streamUpdate).toHaveBeenCalledTimes(1);
    const [eventType, payload] = (context.streamUpdate as jest.Mock).mock.calls[0];
    expect(eventType).toBe('annotation_stream');
    expect(payload).toMatchObject({
      assetPath: expect.stringContaining(`/session-assets/${encodeURIComponent(agentId)}`),
      label: 'Fracture site',
      imageWidth: 400,
      imageHeight: 300,
      imageDataUrl: 'data:image/png;base64,stub',
    });

    const meta = (result as any)._meta;
    expect(meta?.annotatedAssetPath).toContain('/annotations/');
    expect(meta?.normalizedBoundingBox?.topLeft.x).toBeCloseTo(boundingBox.topLeft.x / 400, 5);
    expect(meta?.normalizedBoundingBox?.topLeft.y).toBeCloseTo(boundingBox.topLeft.y / 300, 5);
    expect(meta?.imageDataUrl).toBe('data:image/png;base64,stub');
  });

  it('returns an error when bounding box coordinates are invalid', async () => {
    sharpMetadataMock.mockResolvedValue({ width: 200, height: 200 });

    const agentId = 'source-verifier-agent';
    const sessionId = 'session-123';
    const assetAbsolutePath = storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'artifacts', 'radiograph.png'],
      { ensureParent: true }
    );
    fs.writeFileSync(assetAbsolutePath, 'stub image');

    const context: ToolExecutionContext = {
      agentId,
      sessionId,
      streamUpdate: jest.fn(),
    } as any;

    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await (provider as any).annotateSessionAsset(
      {
        assetPath: `${SESSION_ASSET_SCHEME}${agentId}/${sessionId}/artifacts/radiograph.png`,
        boundingBox: {
          topLeft: { x: -10, y: 20 },
          topRight: { x: 30, y: 20 },
          bottomRight: { x: 30, y: 60 },
          bottomLeft: { x: -10, y: 60 },
        },
        label: 'Invalid region',
      },
      context
    );

    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain(
      'boundingBox.topLeft coordinates must be non-negative'
    );
    expect(context.streamUpdate).not.toHaveBeenCalled();
    expect(annotateImageMock).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('normalizes session asset paths across supported prefixes', () => {
    const agentId = 'software-engineer-agent';
    const sessionId = 'session-789';
    const assetSegments = ['captures', 'screenshot.png'];
    const expectedNormalized = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${assetSegments
      .map(seg => encodeURIComponent(seg))
      .join('/')}`;

    const rawPaths = [
      `${SESSION_ASSET_SCHEME}${agentId}/${sessionId}/${assetSegments.join('/')}`,
      `/session-assets/${agentId}/${sessionId}/${assetSegments.join('/')}`,
    ];

    for (const raw of rawPaths) {
      const normalized = (provider as any).normalizeSessionAssetPath(raw, {
        agentId,
        sessionId,
      });
      expect(normalized.normalizedPath).toBe(expectedNormalized);
      expect(normalized.absolutePath).toContain(
        path.join(agentId, 'sessions', sessionId, ...assetSegments)
      );
    }
  });
});
