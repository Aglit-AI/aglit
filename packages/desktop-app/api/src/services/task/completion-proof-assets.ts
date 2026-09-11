import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PathManager } from '../../utils/path-manager';
import { stripAnySessionAssetScheme } from '../../config/app-scheme';
import type { CompletionProofVerificationRequest } from './completion-proof-verifier';

const execFileAsync = promisify(execFile);

export const isPathWithin = (rootPath: string, candidatePath: string): boolean => {
  const relative = path.relative(rootPath, candidatePath);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
};

export const resolveExistingSessionFile = (
  rootPath: string,
  candidatePath: string
): string | undefined => {
  try {
    const realRoot = fs.realpathSync(rootPath);
    const realCandidate = fs.realpathSync(candidatePath);
    return isPathWithin(realRoot, realCandidate) && fs.statSync(realCandidate).isFile()
      ? realCandidate
      : undefined;
  } catch {
    return undefined;
  }
};

export const resolveCompletionProofImagePath = (
  request: Pick<
    CompletionProofVerificationRequest,
    'proofImageAssetUri' | 'sourceAgentId' | 'sourceSessionId'
  >
): string | undefined => {
  const rawAssetUri = request.proofImageAssetUri?.trim();
  const schemePath = rawAssetUri ? stripAnySessionAssetScheme(rawAssetUri) : undefined;
  const assetUri = schemePath !== undefined ? `/session-assets/${schemePath}` : rawAssetUri;
  const sessionId = request.sourceSessionId?.trim();
  if (!assetUri || !sessionId) return undefined;

  const userDataPath = PathManager.getUserDataPath();
  const agentSessionPath = path.join(
    userDataPath,
    'agents',
    request.sourceAgentId,
    'sessions',
    sessionId
  );
  const globalSessionPath = path.join(userDataPath, 'sessions', sessionId);

  if (path.isAbsolute(assetUri) && !assetUri.startsWith('/session-assets/')) {
    return (
      resolveExistingSessionFile(agentSessionPath, assetUri) ??
      resolveExistingSessionFile(globalSessionPath, assetUri)
    );
  }

  const match = assetUri.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return undefined;
  try {
    const assetAgentId = decodeURIComponent(match[1]);
    const assetSessionId = decodeURIComponent(match[2]);
    if (
      (assetAgentId !== request.sourceAgentId && assetAgentId !== 'sessions') ||
      assetSessionId !== sessionId
    ) {
      return undefined;
    }
    const segments = match[3].split('/').map(segment => decodeURIComponent(segment));
    if (
      segments.some(
        segment =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          segment.includes('/') ||
          segment.includes('\\')
      )
    ) {
      return undefined;
    }
    const rootPath = assetAgentId === 'sessions' ? globalSessionPath : agentSessionPath;
    return resolveExistingSessionFile(rootPath, path.join(rootPath, ...segments));
  } catch {
    return undefined;
  }
};

export const resolveCompletionProofVideoPath = (
  request: Pick<
    CompletionProofVerificationRequest,
    'proofVideoAssetUri' | 'sourceAgentId' | 'sourceSessionId'
  >
): string | undefined =>
  resolveCompletionProofImagePath({
    proofImageAssetUri: request.proofVideoAssetUri,
    sourceAgentId: request.sourceAgentId,
    sourceSessionId: request.sourceSessionId,
  });

export const createCompletionProofVideoContactSheet = async (
  videoPath: string
): Promise<string> => {
  const outputDirectory = path.join(path.dirname(videoPath), '.completion-proof-verifier');
  fs.mkdirSync(outputDirectory, { recursive: true });
  const stat = fs.statSync(videoPath);
  const fingerprint = createHash('sha256')
    .update(`${videoPath}:${stat.size}:${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 16);
  const outputPath = path.join(outputDirectory, `${fingerprint}-contact-sheet.jpg`);
  if (fs.existsSync(outputPath)) return outputPath;

  await execFileAsync(PathManager.getFfmpegBinaryPath(), [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    videoPath,
    '-vf',
    'fps=1/2,scale=480:-2,tile=3x2:padding=8:margin=8:color=black',
    '-frames:v',
    '1',
    '-y',
    outputPath,
  ]);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error('The proof recording did not produce a readable contact sheet.');
  }
  return outputPath;
};

export const inferProofMimeType = (filePath: string): string => {
  switch (path.extname(filePath).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'image/png';
  }
};
