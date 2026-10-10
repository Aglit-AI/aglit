import type { components } from './generated/desktop-api-types';

export type TaskCompletionArtifact = components['schemas']['TaskCompletionArtifact'];

/** Validate without fetching URLs or treating links as completion evidence. */
export function parseTaskCompletionArtifacts(value: unknown): TaskCompletionArtifact[] {
  if (!Array.isArray(value) || value.length > 10) {
    throw new Error('Results must contain at most 10 links.');
  }
  return value.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Each result needs a title, HTTPS URL and kind.');
    }
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).some(key => !['title', 'url', 'kind'].includes(key))) {
      throw new Error('Unknown result field.');
    }
    if (
      typeof record.title !== 'string' ||
      !record.title.trim() ||
      record.title.length > 120 ||
      /[\u0000-\u001f\u007f]/.test(record.title)
    ) {
      throw new Error('Result titles must contain 1–120 characters.');
    }
    if (
      typeof record.url !== 'string' ||
      record.url.length > 2048 ||
      !record.url.startsWith('https://') ||
      /[\s\\\u0000-\u001f\u007f]/.test(record.url)
    ) {
      throw new Error('Results require an absolute HTTPS URL.');
    }
    let url: URL;
    try {
      url = new URL(record.url);
    } catch {
      throw new Error('Invalid result URL.');
    }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
      throw new Error('Result URLs must use HTTPS without embedded credentials.');
    }
    if (record.kind !== 'link' && record.kind !== 'image') {
      throw new Error('Result kind must be link or image.');
    }
    return { title: record.title.trim(), url: url.href, kind: record.kind };
  });
}
