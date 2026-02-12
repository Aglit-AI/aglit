/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

import { buildSessionPath } from '../file-tool-service';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
const SIMPLE_STL = `solid tiny
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 0 1 0
    endloop
  endfacet
endsolid tiny
`;

describe('p1_file view session read link', () => {
  jest.setTimeout(120000);

  let harness: TestHarness | null = null;
  let agentId = 'test-file-view-session-read-link';
  let serverAvailable = false;

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Skipping: dev server unavailable (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: agentId,
        name: 'Test File View Session Link',
        provider: 'codex',
        toolIds: ['p1_file'],
        systemPrompt: 'Test agent for file view session links.',
        hidden: true,
      });
      agentId = agent.id;
    } catch (error) {
      console.log(`Skipping: unable to create test agent (${error})`);
      serverAvailable = false;
    }
  });

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('creates a session read link for image files', async () => {
    if (!harness || !serverAvailable) {
      return;
    }

    const sessionId = `test-file-view-${Date.now().toString(36)}`;
    const tempPath = path.join(os.tmpdir(), `aglit-file-view-${Date.now().toString(36)}.png`);
    const imageBuffer = Buffer.from(PNG_BASE64, 'base64');

    fs.writeFileSync(tempPath, imageBuffer);

    try {
      const result = await harness.executeTool(
        'p1_file',
        { action: 'view', file_path: tempPath },
        agentId,
        { sessionId, reason: 'Test: view file session read link' }
      );

      if (!result.success) {
        throw new Error(result.error || 'p1_file view failed');
      }

      const meta = result.rawResult?._meta || {};
      const sessionReadPath = meta.sessionReadPath as string | undefined;
      const sessionReadLinkType = meta.sessionReadLinkType as string | undefined;

      expect(typeof sessionReadPath).toBe('string');
      expect(sessionReadPath?.length).toBeGreaterThan(0);
      expect(sessionReadLinkType).toBeTruthy();

      if (sessionReadPath) {
        const expectedBase = path.join(buildSessionPath(agentId, sessionId), 'file-reads');
        const relative = path.relative(expectedBase, sessionReadPath);
        expect(relative.startsWith('..')).toBe(false);
        expect(fs.existsSync(sessionReadPath)).toBe(true);

        const linkedBuffer = fs.readFileSync(sessionReadPath);
        expect(Buffer.compare(linkedBuffer, imageBuffer)).toBe(0);
      }
    } finally {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    }
  });

  it('preserves session read path metadata for STL previews', async () => {
    if (!harness || !serverAvailable) {
      return;
    }

    const sessionId = `test-file-view-stl-${Date.now().toString(36)}`;
    const tempPath = path.join(os.tmpdir(), `aglit-file-view-${Date.now().toString(36)}.stl`);

    fs.writeFileSync(tempPath, SIMPLE_STL, 'utf8');

    try {
      const result = await harness.executeTool(
        'p1_file',
        { action: 'view', file_path: tempPath },
        agentId,
        { sessionId, reason: 'Test: STL file session read metadata' }
      );

      if (!result.success) {
        throw new Error(result.error || 'p1_file view failed');
      }

      const meta = result.rawResult?._meta || {};
      const sessionReadPath = meta.sessionReadPath as string | undefined;
      const sessionReadLinkType = meta.sessionReadLinkType as string | undefined;
      const assetEventMetadata = meta.assetEvent?.metadata as Record<string, unknown> | undefined;
      const eventSessionReadPath =
        typeof assetEventMetadata?.sessionReadPath === 'string'
          ? assetEventMetadata.sessionReadPath
          : undefined;

      expect(typeof sessionReadPath).toBe('string');
      expect(sessionReadPath?.length).toBeGreaterThan(0);
      expect(sessionReadLinkType).toBeTruthy();
      expect(eventSessionReadPath).toBe(sessionReadPath);

      if (sessionReadPath) {
        expect(fs.existsSync(sessionReadPath)).toBe(true);
        const linkedContent = fs.readFileSync(sessionReadPath, 'utf8');
        expect(linkedContent).toContain('facet normal 0 0 1');
      }
    } finally {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    }
  });
});
