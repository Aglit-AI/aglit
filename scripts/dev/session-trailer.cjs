#!/usr/bin/env node
'use strict';
// Links every agent-authored commit to the chat that made it, without relying
// on the agent remembering a trailer. The environment of the shell that commits
// names the chat:
//
//   AGLIT_SESSION_ID        Aglit chat (Aglit terminals and Codex shells) -> Chat-Session-Id
//   CODEX_THREAD_ID         Codex shell with no Aglit session          -> Codex-Thread-Id
//   CLAUDE_CODE_SESSION_ID  Claude Code session                         -> Claude-Session-Id
//
// Exactly one origin claim (Codex-Thread-Id or Chat-Session-Id) is written:
// dev-swarm-review.ts parseReviewOriginClaim ignores a commit with two. A message
// that already carries a claim (replays, merges of agent commits) keeps it.
//
//   node scripts/dev/session-trailer.cjs --apply <message-file>     add trailers in place
//   node scripts/dev/session-trailer.cjs --message < in > out        same, stdin -> stdout
//   node scripts/dev/session-trailer.cjs --check-unreferenced <sha>... refuse unlinked new commits
//
// Used by scripts/git-hooks/prepare-commit-msg (git commit), commit-owned-paths.cjs
// (isolated-index commit-tree), and the reference-transaction / pre-push hooks,
// which refuse a commit-tree commit the shell made without a trailer.
// Override for one command: AGLIT_ALLOW_NO_SESSION_TRAILER=1
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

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
  if (!CLAIM.test(text)) {
    const session = clean(env.AGLIT_SESSION_ID);
    const thread = clean(env.CODEX_THREAD_ID).toLowerCase();
    if (session) trailers.push(['Chat-Session-Id', session]);
    else if (UUID.test(thread)) trailers.push(['Codex-Thread-Id', thread]);
  }
  const claude = clean(env.CLAUDE_CODE_SESSION_ID);
  if (claude && !CLAUDE.test(text)) trailers.push(['Claude-Session-Id', claude]);
  return trailers;
}

function hasSessionEnv(env = process.env) {
  return Boolean(clean(env.AGLIT_SESSION_ID) || UUID.test(clean(env.CODEX_THREAD_ID).toLowerCase()) || clean(env.CLAUDE_CODE_SESSION_ID));
}

function hasSessionTrailer(message) {
  return CLAIM.test(message) || CLAUDE.test(message);
}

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
function unlinkedUnreferenced(shas) {
  const listed = git(['rev-list', '--no-merges', ...shas, '--not', '--all']).split('\n').filter(Boolean);
  return listed.filter(sha => !hasSessionTrailer(git(['show', '-s', '--format=%B', sha])));
}

module.exports = { sessionTrailers, withSessionTrailers, hasSessionEnv, hasSessionTrailer };

if (require.main === module) {
  const [mode, ...rest] = process.argv.slice(2);
  try {
    if (mode === '--apply' && rest[0]) {
      const message = fs.readFileSync(rest[0], 'utf8');
      const updated = withSessionTrailers(message);
      if (updated !== message) fs.writeFileSync(rest[0], updated);
    } else if (mode === '--message') {
      process.stdout.write(withSessionTrailers(fs.readFileSync(0, 'utf8')));
    } else if (mode === '--check-unreferenced') {
      if (process.env.AGLIT_ALLOW_NO_SESSION_TRAILER === '1' || !hasSessionEnv()) process.exit(0);
      const shas = rest.filter(sha => /^[0-9a-f]{40,64}$/.test(sha));
      if (!shas.length) process.exit(0);
      const missing = unlinkedUnreferenced(shas);
      if (!missing.length) process.exit(0);
      const example = sessionTrailers('').map(([key, value]) => `${key}: ${value}`).join(', ');
      console.error(`aglit: ${missing.length} new commit(s) made in this chat have no session trailer (${example}):`);
      for (const sha of missing.slice(0, 10)) console.error(`  ${sha.slice(0, 12)} ${git(['show', '-s', '--format=%s', sha]).trim()}`);
      console.error('aglit: build the message through the trailer helper and re-create the commit, e.g.');
      console.error('  commit=$(node scripts/dev/session-trailer.cjs --message < message.txt | git commit-tree "$tree" -p "$parent")');
      console.error('aglit: or publish with node scripts/dev/commit-owned-paths.cjs, which adds it. Override: AGLIT_ALLOW_NO_SESSION_TRAILER=1');
      process.exit(1);
    } else {
      console.error('Usage: session-trailer.cjs --apply <file> | --message | --check-unreferenced <sha>...');
      process.exit(64);
    }
  } catch (error) {
    // A broken helper must never block a commit; it only loses the link.
    console.error(`aglit: session trailer skipped: ${error.message}`);
    process.exit(0);
  }
}
