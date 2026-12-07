#!/usr/bin/env node
'use strict';
// Links every agent-authored commit to the chat that made it, without relying
// on the agent remembering a trailer. The environment of the shell that commits
// names the chat:
//
//   AGLIT_SESSION_ID        Aglit chat (Aglit terminals and Codex shells) -> Aglit-Chat-Id
//   CODEX_THREAD_ID         Codex shell                                -> Codex-Thread-Id
//   CLAUDE_CODE_SESSION_ID  Claude Code session                         -> Claude-Session-Id
//
// Exactly one origin claim (Codex-Thread-Id or Chat-Session-Id) is written:
// dev-swarm-review.ts parseReviewOriginClaim ignores a commit with two. A message
// that already carries a claim (replays, merges of agent commits) keeps it.
//
//   node scripts/dev/session-trailer.cjs --apply <message-file>     add trailers in place
//   node scripts/dev/session-trailer.cjs --message < in > out        same, stdin -> stdout
//   node scripts/dev/session-trailer.cjs --check-message <message-file>  refuse an unlinked Claude commit
//   node scripts/dev/session-trailer.cjs --check-unreferenced <sha>... refuse unlinked new commits
//
// A shell with no session env (a Claude Code session on SSH: SSH does not
// forward CLAUDE_CODE_SESSION_ID) is refused only for commits that declare a
// Claude Co-Authored-By trailer, so human commits are never blocked.
//
// Used by scripts/git-hooks/prepare-commit-msg (git commit), commit-owned-paths.cjs
// (isolated-index commit-tree), and the reference-transaction / pre-push hooks,
// which refuse a commit-tree commit the shell made without a trailer.
// Override for one command: AGLIT_ALLOW_NO_SESSION_TRAILER=1
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { commitTaskId } = require('./commit-guide.cjs');

const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const CLAIM = /^(?:Codex-Thread-Id|Chat-Session-Id)[ \t]*:/im;
const CLAUDE = /^Claude-Session-Id[ \t]*:/im;

function clean(value) {
  const id = String(value ?? '').trim();
  return ID.test(id) ? id : '';
}

// The trailers this shell should add to `message`, as [key, value] pairs.
function sessionTrailers(message, env = process.env) {
  const text = String(message);
  const trailers = [];
  const session = clean(env.AGLIT_SESSION_ID);
  const thread = clean(env.CODEX_THREAD_ID).toLowerCase();
  // Universal attribution is additional to the single Review origin claim.
  if (!CLAIM.test(text)) {
    if (UUID.test(thread)) trailers.push(['Codex-Thread-Id', thread]);
    else if (session) trailers.push(['Chat-Session-Id', session]);
  }
  const claude = clean(env.CLAUDE_CODE_SESSION_ID);
  if (claude && !CLAUDE.test(text)) trailers.push(['Claude-Session-Id', claude]);
  if (session && !/^Aglit-Chat-Id[ \t]*:/im.test(text)) trailers.push(['Aglit-Chat-Id', session]);
  if (!/^Aglit-Task-Id[ \t]*:/im.test(text)) {
    const taskId = commitTaskId(text, env.AGLIT_TASK_ID || undefined);
    if (taskId) trailers.push(['Aglit-Task-Id', taskId]);
  }
  return trailers;
}

function hasSessionEnv(env = process.env) {
  return Boolean(clean(env.AGLIT_SESSION_ID) || UUID.test(clean(env.CODEX_THREAD_ID).toLowerCase()) || clean(env.CLAUDE_CODE_SESSION_ID));
}

function hasSessionTrailer(message) {
  return CLAIM.test(message) || CLAUDE.test(message);
}

// An agent commit (Claude co-author trailer) whose shell names no session: a
// Claude Code session committing over SSH, which does not forward
// CLAUDE_CODE_SESSION_ID. Refused so the commit is not silently unlinked.
const AGENT_COAUTHOR = /^Co-Authored-By:[^\n]*(?:noreply@anthropic\.com|\bClaude\b)/im;
function unlinkedAgentMessage(message) {
  return AGENT_COAUTHOR.test(message) && !hasSessionTrailer(message);
}

const SSH_HINT = [
  'aglit: SSH does not forward CLAUDE_CODE_SESSION_ID. Pass your session id from your local shell',
  '  (echo $CLAUDE_CODE_SESSION_ID there), e.g.:',
  '  ssh agle "cd ~/Projects/monorepo && CLAUDE_CODE_SESSION_ID=<id> git commit ..."',
  '  ssh agle "cd ~/Projects/monorepo && CLAUDE_CODE_SESSION_ID=<id> node scripts/dev/commit-owned-paths.cjs ..."',
  'aglit: or add the trailer yourself: Claude-Session-Id: <id>. Override: AGLIT_ALLOW_NO_SESSION_TRAILER=1',
].join('\n');

// Appends the trailers with `git interpret-trailers`, which places them in the
// message's existing trailer block (or a new one) exactly as `git commit --trailer` does.
function withSessionTrailers(message, env = process.env) {
  const trailers = sessionTrailers(message, env);
  if (!trailers.length) return message;
  const args = ['interpret-trailers', '--if-exists', 'doNothing'];
  for (const [key, value] of trailers) args.push('--trailer', `${key}: ${value}`);
  const result = spawnSync('git', args, { input: message, encoding: 'utf8' });
  if (result.status !== 0) throw Error(`git interpret-trailers failed: ${String(result.stderr).trim()}`);
  return result.stdout;
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw Error(String(result.stderr).trim() || `git ${args[0]} failed`);
  return result.stdout;
}

// Commits reachable from `shas` that no ref holds yet: the ones this shell just
// made (fetched and pulled commits are already under refs/remotes). Merges are
// exempt; their parents carry the claims.
// With a session env, every such commit needs a trailer; without one, only
// commits that declare a Claude co-author (an agent on SSH).
function unlinkedUnreferenced(shas, sessionShell) {
  const listed = git(['rev-list', '--no-merges', ...shas, '--not', '--all']).split('\n').filter(Boolean);
  return listed.filter(sha => {
    const message = git(['show', '-s', '--format=%B', sha]);
    return sessionShell ? !hasSessionTrailer(message) : unlinkedAgentMessage(message);
  });
}

module.exports = { sessionTrailers, withSessionTrailers, hasSessionEnv, hasSessionTrailer, unlinkedAgentMessage };

if (require.main === module) {
  const [mode, ...rest] = process.argv.slice(2);
  try {
    if (mode === '--apply' && rest[0]) {
      const message = fs.readFileSync(rest[0], 'utf8');
      const updated = withSessionTrailers(message);
      if (updated !== message) fs.writeFileSync(rest[0], updated);
    } else if (mode === '--message') {
      process.stdout.write(withSessionTrailers(fs.readFileSync(0, 'utf8')));
    } else if (mode === '--check-message' && rest[0]) {
      // commit-msg: the final message of a `git commit` (prepare-commit-msg already
      // added what the env names).
      if (process.env.AGLIT_ALLOW_NO_SESSION_TRAILER === '1') process.exit(0);
      if (!unlinkedAgentMessage(fs.readFileSync(rest[0], 'utf8'))) process.exit(0);
      console.error('aglit: this commit has a Claude Co-Authored-By trailer but no session trailer, so it cannot be linked to its chat.');
      console.error(SSH_HINT);
      process.exit(1);
    } else if (mode === '--check-unreferenced') {
      if (process.env.AGLIT_ALLOW_NO_SESSION_TRAILER === '1') process.exit(0);
      const shas = rest.filter(sha => /^[0-9a-f]{40,64}$/.test(sha));
      if (!shas.length) process.exit(0);
      const sessionShell = hasSessionEnv();
      const missing = unlinkedUnreferenced(shas, sessionShell);
      if (!missing.length) process.exit(0);
      const example = sessionTrailers('').map(([key, value]) => `${key}: ${value}`).join(', ');
      console.error(sessionShell
        ? `aglit: ${missing.length} new commit(s) made in this chat have no session trailer (${example}):`
        : `aglit: ${missing.length} new agent commit(s) (Claude Co-Authored-By) have no session trailer:`);
      for (const sha of missing.slice(0, 10)) console.error(`  ${sha.slice(0, 12)} ${git(['show', '-s', '--format=%s', sha]).trim()}`);
      if (!sessionShell) console.error(SSH_HINT);
      console.error('aglit: build the message through the trailer helper and re-create the commit, e.g.');
      console.error('  commit=$(node scripts/dev/session-trailer.cjs --message < message.txt | git commit-tree "$tree" -p "$parent")');
      console.error('aglit: or publish with node scripts/dev/commit-owned-paths.cjs, which adds it. Override: AGLIT_ALLOW_NO_SESSION_TRAILER=1');
      process.exit(1);
    } else {
      console.error('Usage: session-trailer.cjs --apply <file> | --message | --check-message <file> | --check-unreferenced <sha>...');
      process.exit(64);
    }
  } catch (error) {
    // A broken helper must never block a commit; it only loses the link.
    console.error(`aglit: session trailer skipped: ${error.message}`);
    process.exit(0);
  }
}
