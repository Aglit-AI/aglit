import type { p1_fileTools } from '@/generated/tool-client';

type Options = Parameters<typeof p1_fileTools.file>[2];
export type TextVersion = { path: string; text: string; sha: string; crlf: boolean };

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

// Preview text can omit the final newline or normalize CRLF. Accept only an
// exact reconstruction of the original bytes, never a preview as a baseline.
export async function readVersion(path: string, options: Options): Promise<TextVersion> {
  const { p1_fileTools } = await import('@/generated/tool-client');
  const result = await p1_fileTools.file(
    { action: 'view', file_path: path, max_lines: 2000 },
    'Verify complete text before editing', options);
  if (!result.success || result.deferred) throw Error(result.error || 'Waiting for file access.');
  return decodeVersion(result.raw);
}

export async function decodeVersion(value: unknown): Promise<TextVersion> {
  const raw = value as {
    content?: { type?: string; text?: string }[];
    _meta?: { continuation?: { isPartial?: boolean }; inspectionReceipt?: {
      originalFilePath?: string; originalSha256?: string; delivery?: string;
      deliveredBytes?: number; deliveredSha256?: string;
    }};
  } | undefined;
  const receipt = raw?._meta?.inspectionReceipt;
  const payload = raw?.content?.find(item => item.type === 'text')?.text;
  if (receipt?.delivery !== 'text' || !receipt.originalFilePath || typeof payload !== 'string' ||
      raw?._meta?.continuation?.isPartial !== false || typeof receipt.deliveredBytes !== 'number' ||
      !Number.isSafeInteger(receipt.deliveredBytes) || receipt.deliveredBytes < 0) {
    throw Error('Editing requires a complete, verified text file. This preview cannot be saved.');
  }
  // The broker may append an execution ID. Slice by attested UTF-8 length,
  // never by matching a suffix that could itself be part of the file.
  const bytes = new TextEncoder().encode(payload);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(bytes.subarray(0, receipt.deliveredBytes));
  if (bytes.length < receipt.deliveredBytes || await sha256(text) !== receipt.deliveredSha256 ||
      text.includes('\0') || text.includes('\r')) {
    throw Error('Incomplete or transformed text. Reopen the original file before editing.');
  }
  for (const candidate of [text, text + '\n']) {
    for (const crlf of [false, true]) {
      const sha = await sha256(crlf ? candidate.replace(/\n/g, '\r\n') : candidate);
      if (sha === receipt.originalSha256) return { path: receipt.originalFilePath, text: candidate, sha, crlf };
    }
  }
  throw Error('The preview differs from the original file. Open the original to edit it safely.');
}

export async function saveVersion(base: TextVersion, text: string, options: Options) {
  const lines = base.text ? base.text.split('\n').length - Number(base.text.endsWith('\n')) : 0;
  const expected = await sha256(base.crlf ? text.replace(/\n/g, '\r\n') : text);
  const { p1_fileTools } = await import('@/generated/tool-client');
  const result = await p1_fileTools.file({
    action: 'update', file_path: base.path, content: text,
    allow_full_file_replacement: true, expected_current_sha256: base.sha,
    expected_current_line_count: lines,
  }, 'Save the reviewed revision and verify the result', options);
  if (!result.success || result.deferred) throw Error(result.error || 'Save unconfirmed. Check the latest version.');
  const verified = await readVersion(base.path, options);
  if (verified.sha !== expected || verified.path !== base.path) {
    throw Error('Read-back differs from the draft. Compare before saving again.');
  }
  return verified;
}

// Conservatively treat each side as one changed range. Ambiguous insertions
// at the same boundary and overlapping ranges need explicit review.
export function reconcileText(original: string, mine: string, shared: string): string | null {
  if (mine === shared || original === mine) return shared;
  if (original === shared) return mine;
  const lines = original.split('\n');
  const span = (value: string) => {
    const next = value.split('\n');
    let start = 0, end = lines.length, stop = next.length;
    while (start < end && start < stop && lines[start] === next[start]) start++;
    while (end > start && stop > start && lines[end - 1] === next[stop - 1]) { end--; stop--; }
    return { start, end, insert: next.slice(start, stop) };
  };
  const [a, b] = [span(mine), span(shared)].sort((x, y) => x.start - y.start);
  if (a.end > b.start || a.start === b.start ||
      (a.end === b.start && b.start === b.end)) return null;
  return [...lines.slice(0, a.start), ...a.insert, ...lines.slice(a.end, b.start),
    ...b.insert, ...lines.slice(b.end)].join('\n');
}
