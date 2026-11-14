import { execFile } from 'node:child_process';
import { readDevSwarmLocalChanges } from './dev-swarm-local-changes';
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options = { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
const shaPattern = /^[a-f0-9]{40}$/;
const pageSize = 100;

type Pull = { number: number; head: { sha: string }; base: { sha: string }; changed_files?: number };
type Commit = { sha: string; commit: { message: string; committer: { date: string } } };
type File = { filename: string; additions: number; deletions: number; patch?: string };
type Comment = { id: number; body?: string };
type Proof = { title: string; url: string; kind: 'image' | 'video' };
type Evidence = { chat_url?: string; comment_url: string; proofs: Proof[] };

async function github<T>(endpoint: string): Promise<T> {
  const { stdout } = await run('gh', ['api', '--hostname', 'github.com', endpoint], {
    ...options, cwd: homedir(), env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  return JSON.parse(stdout) as T;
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

async function readFiles(endpoint: string, singleCommit: boolean) {
  const files: File[] = [];
  const limitPatch = createPatchLimiter();
  for (let page = 1; page <= 30; page++) {
    const route = `${endpoint}?per_page=${pageSize}&page=${page}`;
    const batch = singleCommit
      ? (await github<{ files: File[] }>(route)).files
      : await github<File[]>(route);
    files.push(...batch.map(limitPatch));
    if (batch.length < pageSize) break;
  }
  return files;
}

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url;
  } catch { /* Ignore malformed comment metadata. */ }
}

function readEvidence(comments: Comment[], prUrl: string) {
  const evidence = new Map<string, Evidence>();
  for (const comment of comments) {
    for (const match of (comment.body ?? '').matchAll(/<!-- aglit-todo-proof (\{[^\r\n]{1,12000}\}) -->/g)) {
      try {
        const item = JSON.parse(match[1]);
        if (typeof item.commit !== 'string' || !shaPattern.test(item.commit)) continue;
        const proofs: Proof[] = [];
        for (const proof of Array.isArray(item.proofs) ? item.proofs.slice(0, 12) : []) {
          const url = httpsUrl(proof?.url);
          if (!url || url.hostname !== 'github.com' || !url.pathname.startsWith('/user-attachments/assets/') ||
              typeof proof.title !== 'string' || !proof.title.trim() ||
              (proof.kind !== 'image' && proof.kind !== 'video')) continue;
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

export async function readDevSwarmReview(projectPath: string, commitSha?: string) {
  const [published, local] = await Promise.all([
    readPublishedReview(projectPath, commitSha),
    readDevSwarmLocalChanges(projectPath),
  ]);
  return published ? { ...published, local_changes: local } : undefined;
}

async function readPublishedReview(projectPath: string, commitSha?: string) {
  const origin = await run('git', ['-C', projectPath, 'config', '--local', '--get', 'remote.origin.url'], options)
    .then(result => result.stdout.trim(), () => '');
  const repository = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?$/i.exec(origin)?.[1];
  if (!repository) return;
  const root = `repos/${repository}`;
  const repo = await github<{ default_branch: string }>(root);
  const pulls = await github<Pull[]>(`${root}/pulls?state=open&head=${encodeURIComponent(repository.split('/')[0] + ':dev-swarm')}&base=${encodeURIComponent(repo.default_branch)}`);
  if (!pulls.length) return readBranchReview(root, repository, repo.default_branch, commitSha);
  if (pulls.length !== 1) throw Error('More than one open dev swarm pull request.');
  const pr = pulls[0];
  const prPath = `${root}/pulls/${pr.number}`;
  const url = `https://github.com/${repository}/pull/${pr.number}`;
  const commits: Commit[] = [];
  // GitHub's PR commits endpoint caps results at 250. Refuse a partial selector.
  for (let page = 1; page <= 3; page++) {
    const batch = await github<Commit[]>(`${prPath}/commits?per_page=${pageSize}&page=${page}`);
    commits.push(...batch);
    if (batch.length < pageSize) break;
  }
  if (commits.at(-1)?.sha !== pr.head.sha) throw Error('The dev swarm PR changed or has too many commits. Refresh the review.');
  if (commitSha && !commits.some(commit => commit.sha === commitSha)) throw Error('This commit is no longer in the open dev swarm PR.');
  const [files, comments] = await Promise.all([
    readFiles(commitSha ? `${root}/commits/${commitSha}` : `${prPath}/files`, Boolean(commitSha)),
    github<Comment[]>(`${root}/issues/${pr.number}/comments?per_page=${pageSize}&sort=created&direction=desc`),
  ]);
  const latest = await github<Pull & { state: string }>(prPath);
  if (latest.state !== 'open' || latest.head.sha !== pr.head.sha || latest.base.sha !== pr.base.sha)
    throw Error('The dev swarm PR changed. Refresh the review.');
  const evidence = readEvidence(comments, url);
  return {
    number: pr.number, url, head: pr.head.sha,
    ...formatReview(commits, files, evidence),
    files_limited: commitSha ? files.length >= 3000 : (latest.changed_files ?? files.length) > files.length,
  };
}

async function readBranchReview(root: string, repository: string, defaultBranch: string, commitSha?: string) {
  const head = await github<{ commit: { sha: string } }>(`${root}/branches/dev-swarm`).catch(error => {
    if (typeof error?.stderr === 'string' && error.stderr.includes('(HTTP 404)')) return;
    throw error;
  });
  if (!head) return;
  const base = await github<{ commit: { sha: string } }>(`${root}/branches/${encodeURIComponent(defaultBranch)}`);
  const range = `${base.commit.sha}...${head.commit.sha}`;
  const endpoint = `${root}/compare/${range}?per_page=${pageSize}`;
  const comparison = await github<{ commits: Commit[]; files: File[]; total_commits: number }>(endpoint);
  const commits = comparison.commits;
  for (let page = 2; commits.length < comparison.total_commits && page <= 3; page++) {
    const batch = await github<{ commits: Commit[] }>(`${endpoint}&page=${page}`);
    commits.push(...batch.commits);
  }
  if (commits.length !== comparison.total_commits) throw Error('The dev swarm comparison has too many commits.');
  if (commitSha && !commits.some(commit => commit.sha === commitSha)) throw Error('This commit is no longer in the dev swarm comparison.');
  const files = commitSha ? await readFiles(`${root}/commits/${commitSha}`, true) : comparison.files.map(createPatchLimiter());
  return {
    url: `https://github.com/${repository}/compare/${range}`,
    head: head.commit.sha,
    ...formatReview(commits, files),
    files_limited: files.length >= (commitSha ? 3000 : 300),
  };
}

function formatReview(commits: Commit[], files: File[], evidence?: Map<string, Evidence>) {
  return {
    commits: commits.reverse().sort((a, b) => b.commit.committer.date.localeCompare(a.commit.committer.date)).map(commit => ({
      sha: commit.sha,
      title: commit.commit.message.split('\n')[0].slice(0, 300),
      date: commit.commit.committer.date,
      proofs: [],
      ...evidence?.get(commit.sha),
    })),
    files: files.map(file => ({
      path: file.filename, additions: file.additions, deletions: file.deletions,
      patch: file.patch,
    })),
  };
}
