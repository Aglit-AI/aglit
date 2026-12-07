#!/usr/bin/env node
'use strict';
// Checks the review guide every Aglit commit carries in its message body. The
// project Review tab (dev-swarm-review.ts readGuide) builds its feature chapters
// from it without running a model; a commit without one shows up only under
// "Files without a guide".
//
//   fix(scope): concrete change
//
//   Guide: stable-key | Feature or fix title
//
//   One or two sentences on what changed and why, for the reviewer.
//
//   * path/to/file.ts
//     What changed in this file.
//
//   More chapters in the same commit start with `## other-key | Other title`.
//   Reuse a key and title on follow-up commits for the same feature.
//
//   node scripts/dev/commit-guide.cjs --template -- <paths>   print a template
//   node scripts/dev/commit-guide.cjs --check <message-file> -- <paths>
// Used by commit-owned-paths.cjs and scripts/git-hooks/commit-msg.
const fs = require('node:fs');

const TRAILER = /^(?:Aglit-Task-Id|Aglit-Chat-Id|Codex-Thread-Id|Chat-Session-Id|Claude-Session-Id|Co-Authored-By|Signed-off-by): /m;
const TICKET_ID = /^[A-Z][A-Z0-9]*-[0-9]+$/;
const TASK_UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function commitTaskId(message, taskId) {
  if (taskId !== undefined) {
    if (!TICKET_ID.test(taskId) && !TASK_UUID.test(taskId)) throw Error('Expected a task ID or public ticket ID.');
    return taskId;
  }
  const subject = String(message).split(/\r?\n/, 1)[0];
  const ticket = /^\[([^\]]+)\]/.exec(subject)?.[1];
  return ticket && TICKET_ID.test(ticket) ? ticket : undefined;
}

function parseGuide(message) {
  // Drop git comment lines, but keep `## key | Title` chapter headings.
  const lines = String(message).replace(/\r\n/g, '\n').replace(/^#(?!#).*$/gm, '').split('\n');
  const body = lines.slice(1).join('\n');
  const match = /^Guide: ([^\n]*)\n?([\s\S]*)/m.exec(body);
  if (!match) return null;
  const content = match[2].split(TRAILER, 1)[0];
  const sections = content.split(/^## ([^\n]{1,100})[ \t]*\n?/m);
  const chapters = [];
  for (let index = 0; index < sections.length; index += 2) {
    const heading = (index === 0 ? match[1] : sections[index - 1]).trim();
    const separator = heading.indexOf(' | ');
    const text = sections[index];
    chapters.push({
      heading,
      key: separator < 0 ? '' : heading.slice(0, separator).trim(),
      title: separator < 0 ? '' : heading.slice(separator + 3).trim(),
      overview: text.split(/^\* /m, 1)[0].trim(),
      files: [...text.matchAll(/^\* ([^\n]+)/gm)].map(entry => entry[1].trim()),
    });
  }
  return chapters;
}

function template(paths) {
  return ['Guide: stable-key | Feature or fix title', '',
    'What changed and why, in one or two sentences for the reviewer.', '',
    ...paths.flatMap(file => [`* ${file}`, '  What changed in this file.'])].join('\n');
}

// Returns { problems: string[] (refuse), warnings: string[] }.
function checkGuide(message, paths = []) {
  const chapters = parseGuide(message);
  if (!chapters) return { problems: ['The message has no `Guide: stable-key | Title` line after the subject.'], warnings: [] };
  const problems = [], warnings = [];
  for (const chapter of chapters) {
    if (!chapter.key || !chapter.title) problems.push(`Guide heading "${chapter.heading}" must be \`stable-key | Title\`.`);
    // Review links chapters by key, so a key must be a plain ASCII slug (one once mixed in Arabic letters).
    else if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(chapter.key)) problems.push(`Guide key "${chapter.key}" must use only ASCII letters, digits, ".", "_", "/" or "-".`);
    else if (chapter.heading.length > 93) problems.push(`Guide heading "${chapter.heading}" is longer than 93 characters.`);
    if (chapter.title && !chapter.overview) warnings.push(`Guide chapter "${chapter.title}" has no overview.`);
  }
  const listed = new Set(chapters.flatMap(chapter => chapter.files));
  const unlisted = paths.filter(file => !listed.has(file));
  // With several chapters, Review places a file only by its `* path` entry.
  if (chapters.length > 1 && unlisted.length) problems.push(`List every path under its chapter; missing: ${unlisted.join(', ')}`);
  else if (unlisted.length) warnings.push(`Paths without a summary: ${unlisted.join(', ')}`);
  return { problems, warnings };
}

module.exports = { parseGuide, checkGuide, template, commitTaskId };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const split = argv.indexOf('--');
  const paths = split < 0 ? [] : argv.slice(split + 1).filter(Boolean);
  const options = split < 0 ? argv : argv.slice(0, split);
  if (options[0] === '--template') { console.log(template(paths)); process.exit(0); }
  if (options[0] !== '--check' || !options[1]) {
    console.error('Usage: commit-guide.cjs --template -- <paths> | --check <message-file> -- <paths>');
    process.exit(64);
  }
  const { problems, warnings } = checkGuide(fs.readFileSync(options[1], 'utf8'), paths);
  for (const warning of warnings) console.error(`aglit: guide: ${warning}`);
  if (problems.length) {
    console.error(`aglit: the commit needs a review guide for the project Review tab.\n  ${problems.join('\n  ')}`);
    console.error(`aglit: add this after the subject's blank line and fill it in:\n\n${template(paths)}\n`);
    console.error('aglit: format: scripts/dev/commit-guide.cjs; merges and reverts are exempt; AGLIT_ALLOW_NO_GUIDE=1 overrides.');
    process.exit(1);
  }
}
