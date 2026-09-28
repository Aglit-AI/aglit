import path from 'node:path';

import type { GeneratedActionContext, GeneratedActionResult } from './types';
import {
  buildReleaseAssetUrl,
  checkGitHubAuthStatus,
  isImageAssetPath,
  isVideoAssetPath,
  parsePrUrl,
  resolveAssetPaths,
  resolveWorkingDirectory,
  runGhCommand,
  toBoolean,
  toNonEmptyString,
  toStringArray,
} from './common';

type UploadedAsset = {
  path: string;
  fileName: string;
  kind: 'image' | 'video' | 'file';
  url: string;
};

type FailedAsset = {
  path: string;
  error: string;
};

const DEFAULT_OAUTH_URL = 'https://github.com/login/device';

const resolveReleaseTag = (input: Record<string, unknown>): string => {
  const explicit = toNonEmptyString(input.releaseTag);
  if (explicit) {
    return explicit;
  }
  const now = new Date();
  const stamp = [
    now.getUTCFullYear().toString().padStart(4, '0'),
    (now.getUTCMonth() + 1).toString().padStart(2, '0'),
    now.getUTCDate().toString().padStart(2, '0'),
    now.getUTCHours().toString().padStart(2, '0'),
    now.getUTCMinutes().toString().padStart(2, '0'),
    now.getUTCSeconds().toString().padStart(2, '0'),
  ].join('');
  return `aglit-proof-${stamp}`;
};

const parseRepoView = (raw: string): { url: string; nameWithOwner: string } | null => {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const url = toNonEmptyString(parsed.url);
    const nameWithOwner = toNonEmptyString(parsed.nameWithOwner);
    if (!url || !nameWithOwner) {
      return null;
    }
    return { url, nameWithOwner };
  } catch {
    return null;
  }
};

const ensureReleaseExists = async (
  releaseTag: string,
  releaseTitle: string,
  releaseNotes: string,
  workingDirectory: string
): Promise<void> => {
  const viewResult = await runGhCommand(['release', 'view', releaseTag, '--json', 'url'], {
    cwd: workingDirectory,
    timeoutMs: 30_000,
  });

  if (viewResult.success) {
    return;
  }

  const createResult = await runGhCommand(
    [
      'release',
      'create',
      releaseTag,
      '--title',
      releaseTitle,
      '--notes',
      releaseNotes,
      '--prerelease',
    ],
    {
      cwd: workingDirectory,
      timeoutMs: 60_000,
    }
  );

  if (!createResult.success) {
    throw new Error(
      `Failed to create release tag ${releaseTag}: ${createResult.stderr || createResult.stdout || 'unknown error'}`
    );
  }
};

const classifyAssetKind = (absolutePath: string): 'image' | 'video' | 'file' => {
  if (isImageAssetPath(absolutePath)) {
    return 'image';
  }
  if (isVideoAssetPath(absolutePath)) {
    return 'video';
  }
  return 'file';
};

const buildAssetMarkdown = (assets: UploadedAsset[]): string[] => {
  return assets.map(asset => {
    if (asset.kind === 'image') {
      return `![${asset.fileName}](${asset.url})`;
    }
    if (asset.kind === 'video') {
      return `- [${asset.fileName} (video)](${asset.url})`;
    }
    return `- [${asset.fileName}](${asset.url})`;
  });
};

const buildPrBody = (
  body: string | undefined,
  reviewMarkdown: string | undefined,
  uploadedAssets: UploadedAsset[]
): string => {
  const sections: string[] = [];

  if (body) {
    sections.push(body);
  }

  if (reviewMarkdown) {
    sections.push(`## Code Review\n\n${reviewMarkdown}`);
  }

  if (uploadedAssets.length > 0) {
    const assetLines = buildAssetMarkdown(uploadedAssets).join('\n\n');
    sections.push(`## Validation Artifacts\n\n${assetLines}`);
  }

  if (sections.length === 0) {
    sections.push('Automated PR created by custom_web_github.');
  }

  return sections.join('\n\n---\n\n');
};

export const runCreatePrWithMediaAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const input = context.input;
  const title = toNonEmptyString(input.title);
  if (!title) {
    return {
      success: false,
      error: 'title is required for create_pr_with_media.',
      response: 'Missing required input: title.',
    };
  }

  const workingDirectory = resolveWorkingDirectory(input);
  const autoInstallGh = toBoolean(input.autoInstallGh, true);
  const authStatus = await checkGitHubAuthStatus(workingDirectory, {
    autoInstallIfMissing: autoInstallGh,
  });

  if (!authStatus.cliAvailable || !authStatus.authenticated) {
    return {
      success: false,
      needsUserAction: true,
      reason: 'oauth_required',
      oauthStartUrl: DEFAULT_OAUTH_URL,
      error:
        authStatus.error ||
        'GitHub CLI is not authenticated. Run `gh auth login --web` and retry create_pr_with_media.',
      response:
        'GitHub authentication is required before creating PRs. Run action="start_oauth" or `gh auth login --web` and retry.',
      data: {
        workingDirectory,
        autoInstallGh,
        install: authStatus.install,
      },
    };
  }

  const repoResult = await runGhCommand(['repo', 'view', '--json', 'url,nameWithOwner'], {
    cwd: workingDirectory,
    timeoutMs: 30_000,
  });
  if (!repoResult.success) {
    return {
      success: false,
      error: repoResult.stderr || repoResult.stdout || 'Unable to resolve repository metadata.',
      response:
        'Unable to resolve repository metadata. Ensure workingDirectory points to a git repo with GitHub remote.',
      data: {
        workingDirectory,
        command: repoResult.command,
      },
    };
  }

  const repo = parseRepoView(repoResult.stdout);
  if (!repo) {
    return {
      success: false,
      error: 'Unable to parse repository metadata from gh repo view output.',
      response: 'GitHub repository metadata could not be parsed.',
      data: {
        workingDirectory,
      },
    };
  }

  const screenshotInputs = toStringArray(input.screenshotPaths);
  const videoInputs = toStringArray(input.videoPaths);
  const genericFileInputs = toStringArray(input.fileAssetPaths);

  const resolvedScreenshots = resolveAssetPaths(screenshotInputs, workingDirectory);
  const resolvedVideos = resolveAssetPaths(videoInputs, workingDirectory);
  const resolvedFiles = resolveAssetPaths(genericFileInputs, workingDirectory);

  const missingAssets = [
    ...resolvedScreenshots.missing,
    ...resolvedVideos.missing,
    ...resolvedFiles.missing,
  ];
  if (missingAssets.length > 0) {
    return {
      success: false,
      error: `Some media files do not exist: ${missingAssets.join(', ')}`,
      response: 'One or more screenshot/video/file paths could not be found.',
      data: {
        missingAssets,
      },
    };
  }

  const releaseTag = resolveReleaseTag(input);
  const releaseTitle =
    toNonEmptyString(input.releaseTitle) || `Aglit Validation Assets ${releaseTag}`;
  const releaseNotes =
    toNonEmptyString(input.releaseNotes) ||
    'Validation artifacts uploaded by custom_web_github create_pr_with_media.';

  const assetsToUpload = [
    ...resolvedScreenshots.resolved,
    ...resolvedVideos.resolved,
    ...resolvedFiles.resolved,
  ];

  const uploadedAssets: UploadedAsset[] = [];
  const failedAssets: FailedAsset[] = [];

  if (assetsToUpload.length > 0) {
    try {
      await ensureReleaseExists(releaseTag, releaseTitle, releaseNotes, workingDirectory);
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        response: 'Unable to prepare GitHub release for artifact uploads.',
      };
    }

    for (const assetPath of assetsToUpload) {
      const uploadResult = await runGhCommand(
        ['release', 'upload', releaseTag, assetPath, '--clobber'],
        {
          cwd: workingDirectory,
          timeoutMs: 90_000,
        }
      );

      if (!uploadResult.success) {
        failedAssets.push({
          path: assetPath,
          error: uploadResult.stderr || uploadResult.stdout || 'upload failed',
        });
        continue;
      }

      const fileName = path.basename(assetPath);
      uploadedAssets.push({
        path: assetPath,
        fileName,
        kind: classifyAssetKind(assetPath),
        url: buildReleaseAssetUrl(repo.url, releaseTag, fileName),
      });
    }
  }

  const body = toNonEmptyString(input.body);
  const reviewMarkdown =
    toNonEmptyString(input.reviewMarkdown) ||
    toNonEmptyString(input.codeReview) ||
    toNonEmptyString(input.reviewSummary);
  const prBody = buildPrBody(body, reviewMarkdown, uploadedAssets);

  const prArgs = ['pr', 'create', '--title', title, '--body', prBody];

  const base = toNonEmptyString(input.base);
  const head = toNonEmptyString(input.head);
  if (base) {
    prArgs.push('--base', base);
  }
  if (head) {
    prArgs.push('--head', head);
  }
  if (toBoolean(input.draft, false)) {
    prArgs.push('--draft');
  }

  for (const label of toStringArray(input.labels)) {
    prArgs.push('--label', label);
  }
  for (const assignee of toStringArray(input.assignees)) {
    prArgs.push('--assignee', assignee);
  }
  for (const reviewer of toStringArray(input.reviewers)) {
    prArgs.push('--reviewer', reviewer);
  }

  const prResult = await runGhCommand(prArgs, {
    cwd: workingDirectory,
    timeoutMs: 90_000,
  });

  if (!prResult.success) {
    return {
      success: false,
      error: prResult.stderr || prResult.stdout || 'Failed to create pull request.',
      response: 'GitHub PR creation failed.',
      data: {
        releaseTag,
        uploadedAssets,
        failedAssets,
        command: prResult.command,
      },
    };
  }

  const prUrl = parsePrUrl(prResult.stdout, prResult.stderr);

  return {
    success: true,
    prUrl,
    response: prUrl
      ? `Created pull request: ${prUrl}`
      : 'Created pull request successfully, but no PR URL was detected in CLI output.',
    data: {
      repository: repo.nameWithOwner,
      releaseTag,
      uploadedAssets,
      failedAssets,
      workingDirectory,
      stdout: prResult.stdout,
      stderr: prResult.stderr,
    },
  };
};
