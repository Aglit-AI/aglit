import { execFile } from 'node:child_process';
import { readDevSwarmLocalChanges } from './dev-swarm-local-changes';
const { readRepoConfig, RepoConfigError } = require('../../../../../../scripts/dev/repo-config.cjs');
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options = { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
const reviewGitOptions = { ...options, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' } };
const shaPattern = /^[a-f0-9]{40}$/;
const pageSize = 100;

type Pull = { number: number; head: { sha: string }; base: { sha: string }; changed_files?: number };
type Commit = { sha: string; parents?: { sha: string }[]; commit: { message: string; committer: { date: string } } };
const isMergeCommit = (commit: Commit) => (commit.parents?.length ?? 0) > 1;
type File = { filename: string; additions: number; deletions: number; patch?: string };
type RangeComparison = { merge_base_commit: { sha: string }; files: File[] };
type SwarmComparison = RangeComparison & { commits: Commit[]; total_commits: number };
type Comment = { id: number; body?: string; author_association?: string };
type Proof = { title: string; url: string; kind: 'image' | 'video' | 'audio' | 'artifact' };
type Evidence = { chat_url?: string; comment_url: string; proofs: Proof[] };
type GuideChapter = {
  title: string; overview: string; files: { path: string; commit: string; summary?: string }[];
  evidence_commits?: string[];
  merge_candidate?: { key: string; commits: string[] };
};

type FeedbackAnchor = { path: string; side: 'base' | 'head'; line: number };
type FeedbackReviewPin = { pullRequest: number; base: string; head: string };

export class DevSwarmReviewError extends Error {}

// Branches from the committed `.aglit/repo.yaml` (or legacy `.aglit/dev-swarm.json`)
// at HEAD; see scripts/dev/repo-config.cjs.
export async function readReviewBranches(projectPath: string) {
  try {
    const config = readRepoConfig(projectPath, 'HEAD') as { base?: string; integration: string };
    return { integrationBranch: config.integration, baseBranch: config.base };
  } catch (error) {
    throw new DevSwarmReviewError(error instanceof Error && error instanceof RepoConfigError ? `Invalid committed repository settings: ${error.message}`
      : 'Couldn’t read the repository settings.');
  }
}

export function parseReviewOriginClaim(trailers: string) {
  const claims = trailers.split('\n').filter(row => /^(?:Codex-Thread-Id|Chat-Session-Id)\s*:/i.test(row));
  if (claims.length !== 1) return;
  const match = /^(Codex-Thread-Id|Chat-Session-Id):[ \t]+([a-zA-Z0-9][a-zA-Z0-9._-]{0,199})$/.exec(claims[0]);
  if (!match) return;
  if (match[1] === 'Codex-Thread-Id') {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(match[2])) return;
    return { kind: 'codex-thread' as const, id: match[2] };
  }
  return { kind: 'chat-session' as const, id: match[2] };
}

function readReviewOriginClaim(projectPath: string, sha: string) {
  return run('git', ['-C', projectPath, 'show', '--no-notes', '-s', '--format=%(trailers:only,unfold)', sha, '--'], reviewGitOptions)
    .then(result => parseReviewOriginClaim(result.stdout), () => undefined);
}

export function resolveReviewFeedbackLine(files: readonly { path: string; patch?: string }[], anchor: FeedbackAnchor) {
  if (!Number.isSafeInteger(anchor.line) || anchor.line < 1 || (anchor.side !== 'base' && anchor.side !== 'head')) return;
  const patch = files.find(file => file.path === anchor.path)?.patch;
  if (!patch) return;

  let hunk: { base: number; head: number; baseRemaining: number; headRemaining: number; match?: { text: string } } | undefined;
  let match: { text: string } | undefined;
  for (const row of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(row);
    if (header) {
      if (hunk && (hunk.baseRemaining || hunk.headRemaining)) return;
      hunk = { base: Number(header[1]), baseRemaining: Number(header[2] ?? 1), head: Number(header[3]), headRemaining: Number(header[4] ?? 1) };
      continue;
    }
    if (!row || row === '\\ No newline at end of file') continue;
    if (!hunk) return;
    const marker = row[0];
    if (marker !== ' ' && marker !== '-' && marker !== '+') return;
    if (marker !== '+') {
      if (hunk.baseRemaining-- <= 0) return;
      if (marker === '-' && anchor.side === 'base' && hunk.base === anchor.line) hunk.match = { text: row.slice(1) };
      hunk.base++;
    }
    if (marker !== '-') {
      if (hunk.headRemaining-- <= 0) return;
      if (marker === '+' && anchor.side === 'head' && hunk.head === anchor.line) hunk.match = { text: row.slice(1) };
      hunk.head++;
    }
    if (!hunk.baseRemaining && !hunk.headRemaining && hunk.match) {
      if (match) return;
      match = hunk.match;
      hunk.match = undefined;
    }
  }
  if (hunk && (hunk.baseRemaining || hunk.headRemaining)) return;
  return match;
}

class PublicGitHubResponseError extends Error {
  constructor(readonly status: number) {
    super(status === 404
      ? 'GitHub could not find the public repository or review data. Sign in to GitHub CLI to review private repositories.'
      : 'GitHub returned HTTP ' + status + ' while reading public review data.');
  }
}

async function readPublicGitHub<T>(endpoint: string): Promise<T> {
  const base = 'https://api.github.com';
  const url = new URL(endpoint, base);
  if (url.origin !== base || !url.pathname.startsWith('/repos/')) {
    throw Error('A GitHub repository endpoint is required.');
  }

  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Aglit' },
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeout),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new PublicGitHubResponseError(response.status);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > options.maxBuffer) throw Error('GitHub review response exceeded the size limit.');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as T;
}

async function github<T>(endpoint: string): Promise<T> {
  try {
    const { stdout } = await run('gh', ['api', '--hostname', 'github.com', endpoint], {
      ...options, cwd: homedir(), env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    });
    return JSON.parse(stdout) as T;
  } catch (error) {
    const cliError = error as { code?: unknown; stderr?: unknown };
    // If the CLI could not make a request, GitHub can still serve public data.
    if (cliError.code === 'ENOENT' ||
      typeof cliError.stderr === 'string' && /^To get started with GitHub CLI, please run:\s+gh auth login\b/m.test(cliError.stderr)) {
      return readPublicGitHub<T>(endpoint);
    }
    throw error;
  }
}

async function readGitHubBranch(root: string, branch: string) {
  const result = await github<{ name: string; commit: { sha: string } }>(`${root}/branches/${encodeURIComponent(branch)}`)
    .catch(error => {
      if (error instanceof PublicGitHubResponseError && error.status === 404 ||
          typeof error?.stderr === 'string' && /HTTP 404\b/.test(error.stderr)) return;
      throw error;
    });
  return result?.name === branch ? result.commit : undefined;
}

function createPatchLimiter() {
  let patchBudget = 512_000;
  return (file: File) => {
    const length = file.patch?.length ?? 0;
    if (length > 24_000 || length > patchBudget) file.patch = undefined;
    else patchBudget -= length;
    return file;
  };
}

async function readFiles(endpoint: string) {
  const files: File[] = [];
  const limitPatch = createPatchLimiter();
  for (let page = 1; page <= 30; page++) {
    const route = `${endpoint}?per_page=${pageSize}&page=${page}`;
    const batch = await github<File[]>(route);
    files.push(...batch.map(limitPatch));
    if (batch.length < pageSize) break;
  }
  return files;
}

function parseEndpointDiff(output: string) {
  const files: File[] = [];
  let cursor = 0;
  const readField = () => {
    const end = output.indexOf('\0', cursor);
    if (end < 0) throw Error('Invalid Git diff stat');
    const field = output.slice(cursor, end);
    cursor = end + 1;
    return field;
  };
  while (cursor < output.length && !output.startsWith('diff --git ', cursor)) {
    const field = readField();
    if (!field && output.startsWith('diff --git ', cursor)) break;
    const stat = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field);
    if (!stat) throw Error('Invalid Git diff stat');
    let filename = stat[3];
    if (!filename) {
      readField();
      filename = readField();
    }
    files.push({ filename, additions: Number(stat[1]) || 0, deletions: Number(stat[2]) || 0 });
  }
  const patches = output.slice(cursor).split(/^diff --git /m).slice(1);
  if (patches.length === files.length) {
    const limitPatch = createPatchLimiter();
    for (const [index, file] of files.slice(0, 300).entries()) {
      const patch = patches[index];
      const start = patch.indexOf('\n@@ ');
      if (start !== -1) file.patch = patch.slice(start + 1);
      limitPatch(file);
    }
  }
  return { files: files.slice(0, 300), files_limited: files.length > 300 };
}

async function ensureReviewTrees(projectPath: string, ...pins: string[]) {
  if (!pins.every(pin => shaPattern.test(pin))) throw Error('Invalid comparison revisions');
  const git = ['-C', projectPath];
  const hasTree = (sha: string) => run('git', [...git, 'cat-file', '-e', `${sha}^{tree}`], reviewGitOptions)
    .then(() => true, () => false);
  const missing = (await Promise.all(pins.map(async sha => await hasTree(sha) ? undefined : sha)))
    .filter((sha): sha is string => !!sha);
  if (missing.length) {
    await run('git', [...git, 'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      '--no-auto-maintenance', '--refmap=', 'origin', ...missing], {
      ...reviewGitOptions, env: { ...reviewGitOptions.env, GIT_TERMINAL_PROMPT: '0' },
    }).catch(() => { throw new DevSwarmReviewError('The project checkout could not fetch the pinned comparison revisions.'); });
  }
}

async function readEndpointDiff(projectPath: string, base: string, head: string) {
  await ensureReviewTrees(projectPath, base, head);
  const git = ['-C', projectPath];
  const diff = [...git, 'diff', '--no-ext-diff', '--no-textconv', '--find-renames', '--no-color', '--unified=3', '--numstat', '-z'];
  const pins = [base, head, '--'];
  const { stdout } = await run('git', [...diff, '--patch', ...pins], { ...reviewGitOptions, maxBuffer: 12 * 1024 * 1024 })
    .catch((error: { code?: unknown }) => {
      if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
      return run('git', [...diff, ...pins], reviewGitOptions);
    });
  return parseEndpointDiff(stdout);
}

async function readRangeFiles(projectPath: string, root: string, base: string, head: string, comparison?: RangeComparison, pullFiles?: string) {
  const range = comparison ?? await github<RangeComparison>(`${root}/compare/${base}...${head}?per_page=1`);
  // When the base moved past the branch point, diff from the branch point (like
  // GitHub's base...head): a diff from the base tip would show the base's newer
  // commits as if the range removed them.
  if (range.merge_base_commit.sha !== base) return readEndpointDiff(projectPath, range.merge_base_commit.sha, head);
  if (pullFiles) return { files: await readFiles(pullFiles), files_limited: false, usedPullFiles: true };
  const files = range.files ?? [];
  return { files: files.map(createPatchLimiter()), files_limited: files.length >= 300 };
}

async function readSwarmComparison(root: string, base: string, head: string) {
  const endpoint = `${root}/compare/${base}...${head}?per_page=${pageSize}`;
  const comparison = await github<SwarmComparison>(endpoint);
  const commits = comparison.commits;
  const seen = new Set(commits.map(commit => commit.sha));
  for (let page = 2; commits.length < comparison.total_commits; page++) {
    const batch = await github<Pick<SwarmComparison, 'commits'>>(`${endpoint}&page=${page}`);
    if (!batch.commits.length) throw Error('The dev swarm commit list is incomplete.');
    for (const commit of batch.commits) {
      if (seen.has(commit.sha)) throw Error('The dev swarm commit list changed. Refresh the review.');
      seen.add(commit.sha);
      commits.push(commit);
    }
  }
  if (commits.length !== comparison.total_commits) throw Error('The dev swarm commit list is incomplete.');
  return comparison;
}

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url;
  } catch { /* Ignore malformed comment metadata. */ }
}

// Proof is recorded by people who can write to the repository. Agents post from their
// team member's account, so they carry the same association.
const proofAuthors = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

function readEvidence(comments: Comment[], prUrl: string) {
  const evidence = new Map<string, Evidence>();
  for (const comment of comments) {
    if (!proofAuthors.has(comment.author_association ?? '')) continue;
    for (const match of (comment.body ?? '').matchAll(/<!-- aglit-todo-proof (\{[^\r\n]{1,12000}\}) -->/g)) {
      try {
        const item = JSON.parse(match[1]);
        if (typeof item.commit !== 'string' || !shaPattern.test(item.commit)) continue;
        const proofs: Proof[] = [];
        for (const proof of Array.isArray(item.proofs) ? item.proofs.slice(0, 12) : []) {
          const url = httpsUrl(proof?.url);
          if (!url || url.hostname !== 'github.com' || !url.pathname.startsWith('/user-attachments/assets/') ||
              typeof proof.title !== 'string' || !proof.title.trim() ||
              (proof.kind !== 'image' && proof.kind !== 'video' && proof.kind !== 'audio' && proof.kind !== 'artifact')) continue;
          proofs.push({ title: proof.title.trim().slice(0, 200), url: url.href, kind: proof.kind });
        }
        const chat = httpsUrl(item.chat_url);
        const previous = evidence.get(item.commit);
        evidence.set(item.commit, {
          chat_url: previous?.chat_url ?? chat?.href,
          comment_url: previous?.comment_url ?? `${prUrl}#issuecomment-${comment.id}`,
          proofs: [...new Map([...(previous?.proofs ?? []), ...proofs].map(proof => [proof.url, proof])).values()].slice(0, 12),
        });
      } catch { /* Ignore malformed comment metadata. */ }
    }
  }
  return evidence;
}

async function readGuide(projectPath: string, root: string, base: string, head: string, commits: Commit[], files: File[]) {
  if (!shaPattern.test(base) || !shaPattern.test(head)) return;
  const chapters = new Map<string, GuideChapter>();
  const chaptersByCommit = new Map<string, { chapter: GuideChapter; summaries: Map<string, string> }[]>();
  const mixedChapters = new Set<GuideChapter>();
  for (const commit of commits) {
    if (isMergeCommit(commit)) continue;
    const body = commit.commit.message.replace(/\r\n/g, '\n').split('\n').slice(1).join('\n');
    const guide = /^Guide: ([^\n]{1,93})\n?([\s\S]*)/m.exec(body);
    if (!guide) continue;
    const content = guide[2].split(/^(?:Codex-Thread-Id: |Chat-Session-Id: |Claude-Session-Id: )/m, 1)[0];
    const sections = content.split(/^## ([^\n]{1,100})[ \t]*\n?/m);
    const entries = [];
    for (let index = 0; index < sections.length; index += 2) {
      const heading = (index === 0 ? guide[1] : sections[index - 1]).trim();
      const separator = heading.indexOf(' | ');
      const key = (separator < 0 ? heading : heading.slice(0, separator)).trim();
      const title = (separator < 0 ? heading : heading.slice(separator + 3)).trim();
      if (!key || !title) continue;
      const body = sections[index];
      const overview = body.split(/^\* /m, 1)[0].trim();
      const summaries = new Map<string, string>();
      for (const match of body.matchAll(/^\* ([^\n]+)(?:\n((?: {2,}[^\n]+(?:\n|$))+))?/gm)) {
        summaries.set(match[1].trim(), (match[2] ?? '').trim().replace(/\s+/g, ' ').slice(0, 1000));
      }
      const chapter: GuideChapter = chapters.get(key) ?? { title, overview: '', files: [], merge_candidate: { key, commits: [] } };
      if (overview && !chapter.overview.split('\n\n').includes(overview)) {
        chapter.overview = [chapter.overview, overview].filter(Boolean).join('\n\n').slice(0, 3000);
      }
      chapters.set(key, chapter);
      entries.push({ chapter, summaries });
    }
    if (sections.length === 1 && entries.length === 1 && shaPattern.test(commit.sha)) {
      (entries[0].chapter.evidence_commits ??= []).push(commit.sha);
    }
    chaptersByCommit.set(commit.sha, entries);
    for (const { chapter } of entries) {
      if (sections.length !== 1 || !guide[1].includes(' | ') || !shaPattern.test(commit.sha)) mixedChapters.add(chapter);
      else chapter.merge_candidate?.commits.push(commit.sha);
    }
  }
  for (const chapter of mixedChapters) delete chapter.merge_candidate;
  if (!chapters.size) return;
  const output = await run('git', ['-C', projectPath, 'log', '--format=%x00%H', '--topo-order', '--name-only', '-z', '--no-renames', '--diff-merges=first-parent', `${base}..${head}`], {
    ...options, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
  })
    .then(result => result.stdout, () => undefined);
  const remaining = new Set(files.map(file => file.filename));
  const mergeCommits = new Set(commits.filter(isMergeCommit).map(commit => commit.sha));
  const assign = (path: string, owner: string) => {
    if (mergeCommits.has(owner) || !remaining.delete(path)) return;
    const entries = chaptersByCommit.get(owner) ?? [];
    const explicit = entries.filter(entry => entry.summaries.has(path));
    const entry = explicit.length === 1 ? explicit[0] : entries.length === 1 ? entries[0] : undefined;
    if (entry) entry.chapter.files.push({ path, commit: owner, summary: entry.summaries.get(path) || undefined });
  };
  if (output) {
    const records = output.split('\0');
    let owner = '';
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      if (!record && shaPattern.test(records[index + 1] ?? '')) {
        owner = records[++index];
        const firstPath = records[index + 1];
        if (firstPath?.startsWith('\n')) records[index + 1] = firstPath.slice(1);
      } else if (record) {
        assign(record, owner);
      }
    }
  } else if (commits.length <= 24 && commits.every(commit => shaPattern.test(commit.sha))) {
    const newest = [...commits].reverse();
    for (let index = 0; index < newest.length && remaining.size > 0; index += 4) {
      const batch = await Promise.all(newest.slice(index, index + 4).map(async commit => ({
        sha: commit.sha,
        result: await github<{ files?: File[] }>(`${root}/commits/${commit.sha}?per_page=100`).catch(() => undefined),
      })));
      for (const { sha, result } of batch) {
        if (!result?.files || result.files.length >= 100) return;
        for (const file of result.files) assign(file.filename, sha);
      }
    }
  }
  return [...chapters.values()].filter(chapter => chapter.files.length);
}

async function readRecentlyMergedReview(projectPath: string, repository: string, base: string) {
  if (!shaPattern.test(base)) return [];
  const limit = 100;
  const commits = await run('git', ['-C', projectPath, 'log', '--no-merges', `--max-count=${limit}`,
    '-z', '--format=%H%x00%cI%x00%B', base, '--'], reviewGitOptions).then(({ stdout }) => {
    const fields = stdout.split('\0');
    const entries: Commit[] = [];
    for (let index = 0; index + 2 < fields.length; index += 3) {
      const [sha, date, message] = fields.slice(index, index + 3);
      if (shaPattern.test(sha)) entries.push({ sha, commit: { message, committer: { date } } });
    }
    return entries;
  }, () => []);
  const history = commits.length ? commits : await github<Commit[]>(
    `repos/${repository}/commits?sha=${base}&per_page=${limit}`,
  ).catch(() => []);
  return formatReview(history.filter(commit => !isMergeCommit(commit)).reverse(), []).commits;
}

export async function readDevSwarmReview(projectPath: string, commitSha?: string, includeLocalChanges = true) {
  if (commitSha === 'local') {
    if (!includeLocalChanges) throw new DevSwarmReviewError('Local review requires the selected computer’s checkout.');
    const published = await readPublishedReview(projectPath);
    if (!published) return;
    await ensureReviewTrees(projectPath, published.base);
    const [local, recently_merged] = await Promise.all([
      readDevSwarmLocalChanges(projectPath, published.base),
      readRecentlyMergedReview(projectPath, published.repository, published.base),
    ]);
    return { ...published, number: undefined, guide: [], files: local.files, files_limited: local.files_limited, local_changes: local, recently_merged };
  }
  const [published, local] = await Promise.all([
    readPublishedReview(projectPath, commitSha),
    includeLocalChanges ? readDevSwarmLocalChanges(projectPath).catch(() => undefined) : undefined,
  ]);
  if (!published) return;
  const { repository: _repository, ...review } = published;
  const recently_merged = commitSha ? undefined : await readRecentlyMergedReview(projectPath, _repository, review.base);
  return { ...review, local_changes: local, recently_merged };
}

async function resolveReviewFeedbackOrigin(
  projectPath: string,
  review: {
    number: number; head: string; base: string; repository: string; url: string;
    files: { path: string; patch?: string }[]; commits: Pick<Commit, 'sha'>[];
  },
  anchor: FeedbackAnchor,
) {
  if (anchor.side !== 'head') return;
  const line = resolveReviewFeedbackLine(review.files, anchor);
  if (!line || anchor.path.length > 4096 || /[\u0000\r\n]/.test(anchor.path)) return;

  const shallow = await run('git', ['-C', projectPath, 'rev-parse', '--is-shallow-repository'], reviewGitOptions)
    .then(result => result.stdout.trim() !== 'false', () => true);
  if (shallow) return;
  const result = await run('git', ['-C', projectPath, 'blame', '--line-porcelain', '--root', '--ignore-revs-file', '', '-L', `${anchor.line},${anchor.line}`, review.head, '--', anchor.path], reviewGitOptions)
    .catch(() => undefined);
  const records = result?.stdout.split('\n');
  const blamed = records?.[0]?.match(/^([a-f0-9]{40}) \d+ (\d+)(?: 1)?$/);
  if (!blamed || Number(blamed[2]) !== anchor.line || records?.find(record => record.startsWith('\t'))?.slice(1) !== line.text) return;
  const commit = blamed[1];
  if (!review.commits.some(candidate => candidate.sha === commit)) return;
  const outsideBase = await run('git', ['-C', projectPath, 'merge-base', '--is-ancestor', commit, review.base], reviewGitOptions)
    .then(() => false, (error: { code?: unknown }) => error.code === 1);
  if (!outsideBase) return;
  return {
    commit,
    repository: review.repository,
    originClaim: await readReviewOriginClaim(projectPath, commit),
    text: line.text,
    path: anchor.path,
    line: anchor.line,
    side: anchor.side,
    base: review.base,
    head: review.head,
    pullRequest: review.number,
    reviewUrl: review.url,
  };
}

export async function verifyReviewPublicationClaim(projectPath: string, pullRequest: number, commit: string, trustedChat: { sessionId: string; codexThreadId?: string }) {
  if (!Number.isSafeInteger(pullRequest) || pullRequest < 1 || !shaPattern.test(commit)) return;
  const claim = await readReviewOriginClaim(projectPath, commit);
  if (!claim || claim.id !== (claim.kind === 'codex-thread' ? trustedChat.codexThreadId : trustedChat.sessionId)) return;
  const { root, repository, pr, base } = await readPublishedReviewTarget(projectPath);
  if (!pr || pr.number !== pullRequest) return;
  const comparison = await readSwarmComparison(root, base, pr.head.sha);
  if (!comparison.commits.some(candidate => candidate.sha === commit)) return;
  await revalidateOpenPull(`${root}/pulls/${pullRequest}`, pr);
  return { repository: repository.toLowerCase(), pullRequest, commit };
}

export async function preparePinnedReviewFeedback(projectPath: string, pin: FeedbackReviewPin, anchor: FeedbackAnchor) {
  if (!Number.isSafeInteger(pin.pullRequest) || pin.pullRequest < 1 ||
    !shaPattern.test(pin.base) || !shaPattern.test(pin.head)) return;

  const { root, repository, pr, base } = await readPublishedReviewTarget(projectPath);
  if (!pr || pr.number !== pin.pullRequest || base !== pin.base) return;
  const comparison = await readSwarmComparison(root, base, pr.head.sha);
  if (!comparison.commits.some(candidate => candidate.sha === pin.head)) return;
  const prPath = `${root}/pulls/${pr.number}`;
  const currentRange = pin.head === pr.head.sha && base === pr.base.sha;
  const { files } = await readRangeFiles(projectPath, root, base, pin.head,
    pin.head === pr.head.sha ? comparison : undefined, currentRange ? `${prPath}/files` : undefined);
  const origin = await resolveReviewFeedbackOrigin(projectPath, {
    number: pr.number, head: pin.head, base, repository: repository.toLowerCase(),
    url: currentRange ? `https://github.com/${repository}/pull/${pr.number}` : `https://github.com/${repository}/compare/${base}..${pin.head}`,
    commits: comparison.commits,
    files: files.map(file => ({ path: file.filename, patch: file.patch })),
  }, anchor);
  await revalidateOpenPull(prPath, pr);
  return origin;
}

async function readPublishedReviewTarget(projectPath: string) {
  const checkout = await run('git', ['-C', projectPath, 'rev-parse', '--is-inside-work-tree'], reviewGitOptions)
    .then(result => result.stdout.trim() === 'true', error => {
      if (typeof error?.stderr === 'string' && error.stderr.includes('not a git repository')) return false;
      throw error;
    });
  if (!checkout) throw new DevSwarmReviewError('The selected project is not a Git checkout on this computer. Open Code on the computer with the Git checkout.');
  const origin = await run('git', ['-C', projectPath, 'config', '--local', '--get', 'remote.origin.url'], reviewGitOptions)
    .then(result => result.stdout.trim(), () => '');
  const repository = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?$/i.exec(origin)?.[1];
  if (!repository) throw new DevSwarmReviewError('The selected Git checkout does not have a GitHub origin.');
  const root = `repos/${repository}`;
  const branches = await readReviewBranches(projectPath);
  // Each `gh api` call costs a round trip (about 0.4 s), so independent calls run
  // together: the repository check, the base branch and its open PR.
  const pullsFor = (branch: string) => github<Pull[]>(`${root}/pulls?state=open&head=${encodeURIComponent(`${repository.split('/')[0]}:${branches.integrationBranch}`)}&base=${encodeURIComponent(branch)}`);
  const guessedBase = branches.baseBranch ?? 'master';
  const [repo, guessed, guessedPulls, integrationHead] = await Promise.all([
    github<{ default_branch: string }>(root).catch(error => {
      if (error?.code === 'ENOENT') throw new DevSwarmReviewError('GitHub CLI is not available to Code on this computer.');
      if (typeof error?.stderr === 'string' && /gh auth login|HTTP (401|403|404)\b/i.test(error.stderr)) {
        throw new DevSwarmReviewError('GitHub CLI cannot access this repository on the project computer.');
      }
      throw error;
    }),
    guessedBase === branches.integrationBranch ? undefined : readGitHubBranch(root, guessedBase),
    guessedBase === branches.integrationBranch ? undefined : pullsFor(guessedBase).catch(() => undefined),
    // Used when no PR is open (readBranchReview).
    readGitHubBranch(root, branches.integrationBranch).then(value => ({ value }), () => undefined),
  ]);
  const baseBranch = branches.baseBranch ?? (guessed ? 'master' : repo.default_branch);
  if (baseBranch === branches.integrationBranch) {
    throw new DevSwarmReviewError('The base and integration branches must be different. Check branches in .aglit/repo.yaml.');
  }
  const usedGuess = baseBranch === guessedBase;
  const [baseHead, pulls] = usedGuess && guessedPulls ? [guessed, guessedPulls]
    : await Promise.all([usedGuess ? guessed : readGitHubBranch(root, baseBranch), pullsFor(baseBranch)]);
  const base = baseHead?.sha;
  if (!base) throw new DevSwarmReviewError(`Could not find the base branch ${baseBranch} on GitHub. Check branches in .aglit/repo.yaml.`);
  if (pulls.length > 1) throw Error('More than one open dev swarm pull request.');
  return { root, repository, baseBranch, integrationBranch: branches.integrationBranch, base, pr: pulls[0] as Pull | undefined, integrationHead };
}

async function revalidateOpenPull(prPath: string, pr: Pull) {
  const latest = await github<Pull & { state: string }>(prPath);
  if (latest.state !== 'open' || latest.head.sha !== pr.head.sha || latest.base.sha !== pr.base.sha)
    throw Error('The dev swarm PR changed. Refresh the review.');
  return latest;
}

async function readPublishedReview(projectPath: string, commitSha?: string) {
  const { root, repository, baseBranch, integrationBranch, base, pr, integrationHead } = await readPublishedReviewTarget(projectPath);
  if (!pr) return readBranchReview(projectPath, root, repository, baseBranch, integrationBranch, base, commitSha, integrationHead);
  const prPath = `${root}/pulls/${pr.number}`;
  const url = `https://github.com/${repository}/pull/${pr.number}`;
  // Fetch independent comparison and comment reads together.
  const [comparison, comments] = await Promise.all([
    readSwarmComparison(root, base, pr.head.sha),
    github<Comment[]>(`${root}/issues/${pr.number}/comments?per_page=${pageSize}&sort=created&direction=desc`).catch(() => []),
  ]);
  const commits = comparison.commits;
  if (commitSha && !commits.some(commit => commit.sha === commitSha)) throw Error('This commit is no longer in the dev swarm comparison.');
  const selectedHead = commitSha ?? pr.head.sha;
  const partial = selectedHead !== pr.head.sha || base !== pr.base.sha;
  const range = await readRangeFiles(projectPath, root, base, selectedHead, selectedHead === pr.head.sha ? comparison : undefined, partial ? undefined : `${prPath}/files`);
  const { files } = range;
  const evidence = readEvidence(comments, url);
  const guide = await readGuide(projectPath, root, base, selectedHead, commits.slice(0, commits.findIndex(commit => commit.sha === selectedHead) + 1), files);
  // Revalidate after all paginated files and guide reads, immediately before returning.
  const latest = await revalidateOpenPull(prPath, pr);
  return {
    number: pr.number,
    repository: repository.toLowerCase(),
    url: partial ? `https://github.com/${repository}/compare/${base}..${selectedHead}` : url,
    base, base_branch: baseBranch, integration_branch: integrationBranch, head: selectedHead,
    guide,
    ...formatReview(commits, files, evidence),
    files_limited: range.files_limited || ('usedPullFiles' in range && (latest.changed_files ?? files.length) > files.length),
  };
}

async function readBranchReview(projectPath: string, root: string, repository: string, baseBranch: string, integrationBranch: string, base: string, commitSha?: string,
  known?: { value: Awaited<ReturnType<typeof readGitHubBranch>> }) {
  const head = known ? known.value : await readGitHubBranch(root, integrationBranch);
  if (!head) return {
    url: `https://github.com/${repository}/compare/${base}..${base}`,
    repository: repository.toLowerCase(),
    base, base_branch: baseBranch, integration_branch: integrationBranch, head: base,
    guide: [], commits: [], files: [], files_limited: false,
  };
  const comparison = await readSwarmComparison(root, base, head.sha);
  const commits = comparison.commits;
  if (commitSha && !commits.some(commit => commit.sha === commitSha)) throw Error('This commit is no longer in the dev swarm comparison.');
  const selectedHead = commitSha ?? head.sha;
  const { files, files_limited } = await readRangeFiles(projectPath, root, base, selectedHead,
    selectedHead === head.sha ? comparison : undefined);
  const guide = await readGuide(projectPath, root, base, selectedHead, commits.slice(0, commits.findIndex(commit => commit.sha === selectedHead) + 1), files);
  return {
    url: `https://github.com/${repository}/compare/${base}..${selectedHead}`,
    repository: repository.toLowerCase(),
    base, base_branch: baseBranch, integration_branch: integrationBranch, head: selectedHead,
    guide,
    ...formatReview(commits, files),
    files_limited,
  };
}

export function reviewTaskReference(message: string) {
  const trailers = message.trimEnd().split(/\r?\n\s*\r?\n/).at(-1) ?? '';
  const read = (pattern: RegExp) => {
    const values = [...new Set(trailers.split(/\r?\n/).flatMap(line => line.match(pattern)?.[1] ?? []))];
    return values.length === 1 ? values[0] : undefined;
  };
  return {
    task_id: read(/^Aglit-Task-Id:[ \t]*([a-z0-9][a-z0-9._-]{0,199})[ \t]*$/i),
    session_id: read(/^Aglit-Chat-Id:[ \t]*([a-z0-9][a-z0-9._-]{0,199})[ \t]*$/i)
      ?? read(/^Chat-Session-Id:[ \t]*([a-z0-9][a-z0-9._-]{0,199})[ \t]*$/i),
  };
}

function formatReview(commits: Commit[], files: File[], evidence?: Map<string, Evidence>) {
  return {
    commits: [...commits].reverse().map(commit => ({
      sha: commit.sha,
      title: commit.commit.message.split('\n')[0].slice(0, 300),
      date: commit.commit.committer.date,
      is_merge: isMergeCommit(commit),
      ...reviewTaskReference(commit.commit.message),
      proofs: [],
      ...evidence?.get(commit.sha),
    })),
    files: files.map(file => ({
      path: file.filename, additions: file.additions, deletions: file.deletions,
      patch: file.patch,
    })),
  };
}
