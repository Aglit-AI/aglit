import * as fs from 'fs';
import * as path from 'path';
import git from 'isomorphic-git';

/**
 * Git utilities for tool versioning
 * Uses isomorphic-git to manage version control for custom tools
 */

export interface GitCommitResult {
  oid: string;
  timestamp: string;
}

/**
 * Initialize a git repository for a tool if it doesn't exist
 * @param toolPath Absolute path to the tool directory
 */
export async function initToolRepo(toolPath: string): Promise<void> {
  const gitDir = path.join(toolPath, '.git');

  if (fs.existsSync(gitDir)) {
    return; // Already initialized
  }

  await git.init({
    fs,
    dir: toolPath,
    defaultBranch: 'main',
  });

  console.log(`🔧 [tool-git] Initialized git repo for tool at: ${toolPath}`);
}

/**
 * Create a git commit for a tool version
 * @param toolPath Absolute path to the tool directory
 * @param version Version number for the commit message
 * @param message Optional custom commit message
 * @returns Commit result with OID and timestamp
 */
export async function commitToolVersion(
  toolPath: string,
  version: number,
  message?: string
): Promise<GitCommitResult> {
  // Ensure repo is initialized
  await initToolRepo(toolPath);

  // Stage all changes
  const files = await git.listFiles({ fs, dir: toolPath });

  for (const filepath of files) {
    await git.add({
      fs,
      dir: toolPath,
      filepath,
    });
  }

  // Also check for new untracked files
  const status = await git.statusMatrix({
    fs,
    dir: toolPath,
  });

  for (const [filepath, head, workdir] of status) {
    // If file exists in workdir but not in git (new file)
    if (workdir !== 0 && head === 0) {
      await git.add({
        fs,
        dir: toolPath,
        filepath,
      });
    }
  }

  // Create commit
  const commitMessage = message || `Version ${version}`;
  const timestamp = new Date().toISOString();

  // isomorphic-git does not run Git hooks. Inspect the staged blobs, including
  // untracked files just added above, without reopening working tree paths.
  const { scanText } = require('../../../../../../../scripts/dev/scan-git-content.cjs');
  scanText('commit message', commitMessage);
  await git.walk({
    fs, dir: toolPath, trees: [git.STAGE()],
    map: async (name, [entry]) => {
      if (entry && await entry.type() === 'blob') {
        const { blob } = await git.readBlob({ fs, dir: toolPath, oid: await entry.oid() });
        scanText(name, Buffer.from(blob).toString('utf8'));
      }
    },
  });

  const oid = await git.commit({
    fs,
    dir: toolPath,
    message: commitMessage,
    author: {
      name: 'Aglit Tool Builder',
      email: 'tool-builder@aglit.ai',
      timestamp: Date.now(),
    },
  });

  console.log(`📝 [tool-git] Created commit ${oid} for version ${version} at ${toolPath}`);

  return {
    oid,
    timestamp,
  };
}

/**
 * Get the current commit OID for a tool
 * @param toolPath Absolute path to the tool directory
 * @returns Current commit OID or null if no commits exist
 */
export async function getCurrentCommit(toolPath: string): Promise<string | null> {
  const gitDir = path.join(toolPath, '.git');

  if (!fs.existsSync(gitDir)) {
    return null;
  }

  try {
    const oid = await git.resolveRef({
      fs,
      dir: toolPath,
      ref: 'HEAD',
    });
    return oid;
  } catch (error) {
    // No commits yet
    return null;
  }
}

/**
 * Get commit history for a tool
 * @param toolPath Absolute path to the tool directory
 * @param depth Maximum number of commits to retrieve
 * @returns Array of commits with OID, message, and timestamp
 */
export async function getCommitHistory(
  toolPath: string,
  depth = 10
): Promise<Array<{ oid: string; message: string; timestamp: string }>> {
  const gitDir = path.join(toolPath, '.git');

  if (!fs.existsSync(gitDir)) {
    return [];
  }

  try {
    const commits = await git.log({
      fs,
      dir: toolPath,
      depth,
    });

    return commits.map(commit => ({
      oid: commit.oid,
      message: commit.commit.message,
      timestamp: new Date(commit.commit.author.timestamp * 1000).toISOString(),
    }));
  } catch (error) {
    console.error(`[tool-git] Failed to get commit history:`, error);
    return [];
  }
}

/**
 * Checkout a specific commit (for version rollback)
 * @param toolPath Absolute path to the tool directory
 * @param commitOid Commit OID to checkout
 */
export async function checkoutCommit(toolPath: string, commitOid: string): Promise<void> {
  await git.checkout({
    fs,
    dir: toolPath,
    ref: commitOid,
  });

  console.log(`🔄 [tool-git] Checked out commit ${commitOid} at ${toolPath}`);
}
