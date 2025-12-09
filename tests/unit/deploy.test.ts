import { calculateSha512, correctReleaseArtifactHashes } from '../../packages/desktop-app/scripts/deploy';
import * as fs from 'fs';
import * as path from 'path';
import * as nodeCrypto from 'crypto'; // Changed to import * as nodeCrypto
import { Readable } from 'stream';

// Import actual fs for fallbacks in spies
const actualFs = jest.requireActual<typeof fs>('fs');

// Mock console functions to prevent logs during tests
const originalLog = console.log;
const originalError = console.error;
let mockConsoleLog: jest.Mock;
let mockConsoleError: jest.Mock;

beforeAll(() => {
  mockConsoleLog = console.log = jest.fn();
  mockConsoleError = console.error = jest.fn();
});
afterAll(() => {
  console.log = originalLog;
  console.error = originalError;
});

describe('calculateSha512', () => {
  test('should calculate the correct SHA512 hash for a given file', async () => {
    const filePath = '/tmp/testfile.txt';
    const content = 'This is a test string for SHA512 hashing.';
    fs.writeFileSync(filePath, content); // Create a dummy file

    const expectedHash = nodeCrypto.createHash('sha512').update(content).digest('hex');
    const actualHash = await calculateSha512(filePath);

    expect(actualHash).toBe(expectedHash);

    fs.unlinkSync(filePath); // Clean up the dummy file
  });

  test('should reject if file does not exist', async () => {
    const filePath = '/tmp/nonexistent-file.txt';
    await expect(calculateSha512(filePath)).rejects.toThrow();
  });
});

describe('correctReleaseArtifactHashes', () => {
  const mockReleaseDir = '/tmp/mock-release';
  const mockVersion = '1.0.0';
  const expectedZipName = `Aglit.AI-${mockVersion}-mac-arm64.zip`;
  const expectedBlockmapName = `${expectedZipName}.blockmap`;
  const latestYmlName = 'latest-mac.yml';

  const mockZipPath = path.join(mockReleaseDir, expectedZipName);
  const mockBlockmapPath = path.join(mockReleaseDir, expectedBlockmapName);
  const mockLatestYmlPath = path.join(mockReleaseDir, latestYmlName);

  let mockFsState: { [key: string]: string | undefined } = {}; // Object to simulate file system state

  let existsSyncSpy: jest.SpyInstance;
  let readFileSyncSpy: jest.SpyInstance;
  let writeFileSyncSpy: jest.SpyInstance;
  let createReadStreamSpy: jest.SpyInstance;
  let pathJoinSpy: jest.SpyInstance;

  beforeEach(() => {
    // Reset mock file system state
    mockFsState = {};

    const initialZipContent = 'Initial zip content';
    const initialBlockmapContent = JSON.stringify({ files: [] }); // blockmap is JSON
    const initialLatestYmlContent = `
version: ${mockVersion}
files:
  - url: ${expectedZipName}
    sha512: initial_zip_hash_in_files_array_________________________________________________________
    size: 100
  - url: ${expectedBlockmapName}
    sha512: initial_blockmap_hash_in_files_array____________________________________________________
path: ${expectedZipName}
sha512: initial_zip_hash_root____________________________________________________________________
releaseDate: '2025-01-01T00:00:00.000Z'
blockmapSha512: initial_blockmap_hash_root___________________________________________________________
`;

    // Populate mock file system with initial content
    mockFsState[mockZipPath] = initialZipContent;
    mockFsState[mockBlockmapPath] = initialBlockmapContent;
    mockFsState[mockLatestYmlPath] = initialLatestYmlContent;

    // Spy on fs methods and mock their implementations
    existsSyncSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      const filePath = p as string; // Cast to string
      if (filePath.startsWith(mockReleaseDir)) {
        return mockFsState[filePath] !== undefined;
      }
      return actualFs.existsSync(filePath); // Use actualFs here
    });

    readFileSyncSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((p: fs.PathLike, encoding) => {
      const filePath = p as string; // Cast to string
      if (mockFsState[filePath]) {
        return mockFsState[filePath];
      }
      const error: NodeJS.ErrnoException = new Error(`ENOENT: no such file or directory, readFileSync '${filePath}'`);
      error.code = 'ENOENT';
      throw error;
    });

    writeFileSyncSpy = jest.spyOn(fs, 'writeFileSync').mockImplementation((p: fs.PathLike, content, encoding) => {
      const filePath = p as string; // Cast to string
      mockFsState[filePath] = content as string;
    });

    createReadStreamSpy = jest.spyOn(fs, 'createReadStream').mockImplementation((p: fs.PathLike) => {
      const filePath = p as string; // Cast to string
      if (mockFsState[filePath]) {
        const s = new Readable();
        s.push(mockFsState[filePath]);
        s.push(null); // No more data
        // Mock on method of the stream
        s.on = jest.fn((event, cb) => {
          if (event === 'end' && cb) {
            process.nextTick(cb); // Simulate end event asynchronously
          }
          if (event === 'error' && cb) {
            // No error to simulate by default
          }
          return s;
        });
        return s;
      }
      const err: NodeJS.ErrnoException = new Error(`ENOENT: no such file or directory, createReadStream '${filePath}'`);
      err.code = 'ENOENT';
      throw err;
    });

    // Mock path.join to always return posix style paths for consistency in tests
    pathJoinSpy = jest.spyOn(path, 'join').mockImplementation((...args: string[]) => args.join('/'));

    // Clear console mocks
    mockConsoleLog.mockClear();
    mockConsoleError.mockClear();
  });

  afterEach(() => {
    // Restore original fs implementations after each test
    jest.restoreAllMocks();
  });

  // Test case for successful hash correction
  test('should correct SHA512 hashes in latest-mac.yml', async () => {
    // Need to define initial content here as well to calculate expected hash
    const initialZipContent = 'Initial zip content';
    const initialBlockmapContent = JSON.stringify({ files: [] });

    const newZipHash = nodeCrypto.createHash('sha512').update(initialZipContent).digest('hex');
    const newBlockmapHash = nodeCrypto.createHash('sha512').update(initialBlockmapContent).digest('hex');

    await correctReleaseArtifactHashes(mockVersion);

    // Verify that writeFileSync was called for latest-mac.yml
    expect(writeFileSyncSpy).toHaveBeenCalledWith(mockLatestYmlPath, expect.any(String), undefined);

    const updatedContent = writeFileSyncSpy.mock.calls.find(
      (call) => call[0] === mockLatestYmlPath
    )![1];

    // Verify root hashes
    expect(updatedContent).toContain(`sha512: ${newZipHash}`);
    expect(updatedContent).toContain(`blockmapSha512: ${newBlockmapHash}`);

    // Verify hashes in files array
    expect(updatedContent).toContain(`url: ${expectedZipName}\n    sha512: ${newZipHash}`);
    expect(updatedContent).toContain(`url: ${expectedBlockmapName}\n    sha512: ${newBlockmapHash}`);
  });

  // Test case for missing zip file
  test('should throw error if zip file is missing', async () => {
    delete mockFsState[mockZipPath]; // Simulate missing zip file
    await expect(correctReleaseArtifactHashes(mockVersion)).rejects.toThrow(
      'Zip file missing for hash correction.'
    );
  });

  // Test case for missing blockmap file
  test('should throw error if blockmap file is missing', async () => {
    delete mockFsState[mockBlockmapPath]; // Simulate missing blockmap file
    await expect(correctReleaseArtifactHashes(mockVersion)).rejects.toThrow(
      'Blockmap file missing for hash correction.'
    );
  });

  // Test case for missing latest-mac.yml
  test('should throw error if latest-mac.yml is missing', async () => {
    delete mockFsState[mockLatestYmlPath]; // Simulate missing latest-mac.yml
    await expect(correctReleaseArtifactHashes(mockVersion)).rejects.toThrow(
      'latest-mac.yml missing for hash correction.'
    );
  });
});
