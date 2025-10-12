/**
 * GitHub CLI Wrapper Unit Tests
 * Tests the GitHub CLI command execution and release functionality
 */

import { GitHubCLIWrapper } from '../../../../packages/desktop-app/api/src/services/tool/first-party-providers/github/utils/gh-cli-wrapper';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';

// Mock child_process.spawn
jest.mock('child_process');

describe('GitHubCLIWrapper', () => {
  let ghCli: GitHubCLIWrapper;
  let mockSpawn: jest.MockedFunction<typeof spawn>;

  beforeEach(() => {
    ghCli = new GitHubCLIWrapper();
    mockSpawn = spawn as jest.MockedFunction<typeof spawn>;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('Availability Checking', () => {
    test('should detect available and authenticated GitHub CLI', async () => {
      // Create separate processes for version and auth checks
      const versionProcess = createMockProcess();
      const authProcess = createMockProcess();

      mockSpawn
        .mockReturnValueOnce(versionProcess) // For version check
        .mockReturnValueOnce(authProcess);   // For auth check

      // Mock version check
      setImmediate(() => {
        versionProcess.stdout?.emit('data', 'gh version 2.32.1');
        versionProcess.emit('close', 0);
      });

      // Mock auth check
      setImmediate(() => {
        authProcess.stderr?.emit('data', 'Logged in to github.com as username');
        authProcess.emit('close', 0);
      });

      const result = await ghCli.checkAvailability();

      expect(result.available).toBe(true);
      expect(result.authenticated).toBe(true);
      expect(result.error).toBeUndefined();
    });

    test('should detect unavailable GitHub CLI', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.stderr?.emit('data', 'command not found: gh');
        mockProcess.emit('close', 1);
      });

      const result = await ghCli.checkAvailability();

      expect(result.available).toBe(false);
      expect(result.authenticated).toBe(false);
      expect(result.error).toContain('GitHub CLI (gh) is not installed');
    });

    test('should detect unauthenticated GitHub CLI', async () => {
      const versionProcess = createMockProcess();
      const authProcess = createMockProcess();

      mockSpawn
        .mockReturnValueOnce(versionProcess)
        .mockReturnValueOnce(authProcess);

      // Version check succeeds
      setImmediate(() => {
        versionProcess.stdout?.emit('data', 'gh version 2.32.1');
        versionProcess.emit('close', 0);
      });

      // Auth check fails
      setImmediate(() => {
        authProcess.stderr?.emit('data', 'To re-authenticate, run: gh auth login');
        authProcess.emit('close', 1);
      });

      const result = await ghCli.checkAvailability();

      expect(result.available).toBe(true);
      expect(result.authenticated).toBe(false);
      expect(result.error).toContain('not authenticated');
    });
  });

  describe('Command Execution', () => {
    test('should execute commands successfully', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.stdout?.emit('data', 'command output');
        mockProcess.emit('close', 0);
      });

      const result = await ghCli.executeCommand(['--version']);

      expect(result.success).toBe(true);
      expect(result.stdout).toBe('command output');
      expect(result.exitCode).toBe(0);
      expect(mockSpawn).toHaveBeenCalledWith('gh', ['--version'], expect.any(Object));
    });

    test('should handle command failures', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.stderr?.emit('data', 'error message');
        mockProcess.emit('close', 1);
      });

      const result = await ghCli.executeCommand(['invalid-command']);

      expect(result.success).toBe(false);
      expect(result.stderr).toBe('error message');
      expect(result.exitCode).toBe(1);
    });

    test('should handle command timeouts', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      // Don't emit close event to simulate timeout
      const result = await ghCli.executeCommand(['slow-command'], { timeout: 100 });

      expect(result.success).toBe(false);
      expect(result.stderr).toContain('timed out');
      expect(result.exitCode).toBe(-1);
    });

    test('should handle process errors', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.emit('error', new Error('Process error'));
      });

      const result = await ghCli.executeCommand(['error-command']);

      expect(result.success).toBe(false);
      expect(result.stderr).toContain('Process error');
      expect(result.exitCode).toBe(-1);
    });
  });

  describe('Pull Request Operations', () => {
    test('should create pull requests with all options', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.stdout?.emit('data', 'https://github.com/owner/repo/pull/123');
        mockProcess.emit('close', 0);
      });

      const result = await ghCli.createPR({
        title: 'Test PR',
        body: 'Test body',
        base: 'main',
        head: 'feature',
        draft: true,
        assignees: ['user1', 'user2'],
        labels: ['bug', 'enhancement'],
        reviewers: ['reviewer1']
      });

      expect(result.success).toBe(true);
      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'pr', 'create',
          '--title', 'Test PR',
          '--body', 'Test body',
          '--base', 'main',
          '--head', 'feature',
          '--draft',
          '--assignee', 'user1,user2',
          '--label', 'bug,enhancement',
          '--reviewer', 'reviewer1'
        ],
        expect.any(Object)
      );
    });

    test('should edit pull requests', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.emit('close', 0);
      });

      await ghCli.editPR('123', {
        title: 'Updated title',
        addLabels: ['new-label'],
        removeAssignees: ['old-user']
      });

      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'pr', 'edit', '123',
          '--title', 'Updated title',
          '--remove-assignee', 'old-user',
          '--add-label', 'new-label'
        ],
        expect.any(Object)
      );
    });

    test('should list pull requests', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      const prData = JSON.stringify([
        { number: 1, title: 'PR 1', state: 'open' },
        { number: 2, title: 'PR 2', state: 'closed' }
      ]);

      setImmediate(() => {
        mockProcess.stdout?.emit('data', prData);
        mockProcess.emit('close', 0);
      });

      const result = await ghCli.listPRs({
        state: 'open',
        limit: 10
      });

      expect(result.success).toBe(true);
      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'pr', 'list',
          '--state', 'open',
          '--limit', '10',
          '--json', 'number,title,url,state,createdAt'
        ],
        expect.any(Object)
      );
    });
  });

  describe('Issue Operations', () => {
    test('should create issues', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.emit('close', 0);
      });

      await ghCli.createIssue({
        title: 'Bug report',
        body: 'Description',
        assignees: ['maintainer'],
        labels: ['bug']
      });

      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'issue', 'create',
          '--title', 'Bug report',
          '--body', 'Description',
          '--assignee', 'maintainer',
          '--label', 'bug'
        ],
        expect.any(Object)
      );
    });

    test('should edit issues', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.emit('close', 0);
      });

      await ghCli.editIssue('456', {
        title: 'Updated issue',
        addLabels: ['priority-high']
      });

      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'issue', 'edit', '456',
          '--title', 'Updated issue',
          '--add-label', 'priority-high'
        ],
        expect.any(Object)
      );
    });
  });

  describe('Release Operations', () => {
    test('should create releases', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.emit('close', 0);
      });

      await ghCli.createRelease({
        tag: 'v1.0.0',
        title: 'Version 1.0.0',
        notes: 'Release notes',
        draft: true,
        prerelease: true
      });

      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'release', 'create', 'v1.0.0',
          '--title', 'Version 1.0.0',
          '--notes', 'Release notes',
          '--draft',
          '--prerelease'
        ],
        expect.any(Object)
      );
    });

    test('should upload release assets', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.emit('close', 0);
      });

      await ghCli.uploadReleaseAsset({
        tag: 'v1.0.0',
        files: ['file1.zip', 'file2.tar.gz'],
        clobber: true
      });

      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        [
          'release', 'upload', 'v1.0.0',
          'file1.zip', 'file2.tar.gz',
          '--clobber'
        ],
        expect.any(Object)
      );
    });

    test('should check if release exists', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      const releaseData = JSON.stringify({
        url: 'https://github.com/owner/repo/releases/tag/v1.0.0'
      });

      setImmediate(() => {
        mockProcess.stdout?.emit('data', releaseData);
        mockProcess.emit('close', 0);
      });

      const result = await ghCli.checkReleaseExists('v1.0.0');

      expect(result.exists).toBe(true);
      expect(result.url).toBe('https://github.com/owner/repo/releases/tag/v1.0.0');
    });

    test('should handle non-existent releases', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      setImmediate(() => {
        mockProcess.stderr?.emit('data', 'release not found');
        mockProcess.emit('close', 1);
      });

      const result = await ghCli.checkReleaseExists('nonexistent');

      expect(result.exists).toBe(false);
    });
  });

  describe('Repository Operations', () => {
    test('should get repository info', async () => {
      const mockProcess = createMockProcess();
      mockSpawn.mockReturnValue(mockProcess);

      const repoData = JSON.stringify({
        name: 'test-repo',
        owner: { login: 'test-owner' },
        url: 'https://github.com/test-owner/test-repo'
      });

      setImmediate(() => {
        mockProcess.stdout?.emit('data', repoData);
        mockProcess.emit('close', 0);
      });

      const result = await ghCli.getRepoInfo();

      expect(result.success).toBe(true);
      expect(mockSpawn).toHaveBeenCalledWith(
        'gh',
        ['repo', 'view', '--json', 'name,owner,url'],
        expect.any(Object)
      );
    });
  });

  describe('Utility Methods', () => {
    test('should extract URLs from output', () => {
      const output = 'Created pull request: https://github.com/owner/repo/pull/123';
      const url = ghCli.extractUrl(output);

      expect(url).toBe('https://github.com/owner/repo/pull/123');
    });

    test('should return null for output without URLs', () => {
      const output = 'No URL in this output';
      const url = ghCli.extractUrl(output);

      expect(url).toBeNull();
    });

    test('should parse JSON output', () => {
      const jsonString = '{"name": "test", "value": 123}';
      const parsed = ghCli.parseJsonOutput(jsonString);

      expect(parsed).toEqual({ name: 'test', value: 123 });
    });

    test('should handle invalid JSON', () => {
      const invalidJson = 'not valid json';
      const parsed = ghCli.parseJsonOutput(invalidJson);

      expect(parsed).toBeNull();
    });

    test('should generate asset URLs', () => {
      const url = ghCli.generateAssetUrl(
        'https://github.com/owner/repo',
        'v1.0.0',
        'asset.zip'
      );

      expect(url).toBe('https://github.com/owner/repo/releases/download/v1.0.0/asset.zip');
    });

    test('should handle .git suffix in repo URLs', () => {
      const url = ghCli.generateAssetUrl(
        'https://github.com/owner/repo.git',
        'v1.0.0',
        'asset.zip'
      );

      expect(url).toBe('https://github.com/owner/repo/releases/download/v1.0.0/asset.zip');
    });
  });

  // Helper function to create mock process
  function createMockProcess() {
    const mockProcess = new EventEmitter() as any;
    mockProcess.stdout = new EventEmitter();
    mockProcess.stderr = new EventEmitter();
    mockProcess.kill = jest.fn();
    return mockProcess;
  }
});
