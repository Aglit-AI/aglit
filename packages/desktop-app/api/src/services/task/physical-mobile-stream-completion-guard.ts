import fs from 'fs';
import path from 'path';
import type { Task } from '@aglit-ai/types';

type EvidenceValidator = {
  requirePhysicalMobileStreamEvidenceForRelease(input: {
    repoRoot: string;
    env?: NodeJS.ProcessEnv;
  }): { manifestPath: string; sessionId: string };
};

export type PhysicalMobileStreamCompletionEvidence = {
  required: boolean;
  valid: boolean;
  manifestPath?: string;
  sessionId?: string;
  error?: string;
};

const STREAM_PATTERN = /\b(stream|streaming|webrtc|remote desktop|remote access)\b/i;
const MOBILE_PATTERN = /\b(mobile|iphone|ios|android)\b/i;

export function taskRequiresPhysicalMobileStreamEvidence(task: Task): boolean {
  const categories = Array.isArray(task.categories)
    ? task.categories.map(category => String(category).trim().toLowerCase())
    : [];
  const categoryMatch =
    categories.some(category => category === 'mobile' || category === 'ios' || category === 'android') &&
    categories.some(
      category =>
        category === 'stream' ||
        category === 'streams' ||
        category === 'webrtc' ||
        category === 'remote-access'
    );
  const text = [task.name, task.description, ...categories].filter(Boolean).join(' ');
  return categoryMatch || (MOBILE_PATTERN.test(text) && STREAM_PATTERN.test(text));
}

function formatUnknownError(error: unknown): string {
  if (error && typeof error === 'object') {
    const failures = (error as { failures?: unknown }).failures;
    const message =
      typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error);
    if (Array.isArray(failures) && failures.length > 0) {
      return [message, ...failures.map(item => `- ${String(item)}`)].join('\n');
    }
    return message;
  }
  return String(error);
}

export function readPhysicalMobileStreamCompletionEvidence(
  task: Task,
  options: { repoRoot?: string; env?: NodeJS.ProcessEnv } = {}
): PhysicalMobileStreamCompletionEvidence {
  if (!taskRequiresPhysicalMobileStreamEvidence(task)) {
    return { required: false, valid: true };
  }

  const repoRoot = path.resolve(options.repoRoot || process.cwd());
  const validatorPath = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'scripts',
    'physical-mobile-stream-evidence.js'
  );
  if (!fs.existsSync(validatorPath)) {
    return {
      required: true,
      valid: false,
      error: `Physical mobile stream evidence validator is unavailable: ${validatorPath}`,
    };
  }

  try {
    // Runtime-loaded so the desktop task service and mobile deploy scripts share one deny-by-default
    // contract without copying its schema into two independently drifting implementations.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const validator = require(validatorPath) as EvidenceValidator;
    const evidence = validator.requirePhysicalMobileStreamEvidenceForRelease({
      repoRoot,
      env: options.env || process.env,
    });
    return {
      required: true,
      valid: true,
      manifestPath: evidence.manifestPath,
      sessionId: evidence.sessionId,
    };
  } catch (error) {
    return {
      required: true,
      valid: false,
      error: formatUnknownError(error),
    };
  }
}
