const run = cmd => `pnpm exec ${cmd}`;

module.exports = {
  // Commit hooks must never rewrite the index. A path-limited `git commit` already owns
  // `.git/index.lock`; auto-fixing here made lint-staged wait forever while trying to stage its
  // rewrites, leaving Xcode's command-line Git helper and every later repository operation stuck.
  'packages/**/*.{ts,tsx,js,jsx}': [run('eslint --quiet'), run('prettier --check')],
  '*.{json,css,md}': [run('prettier --check')],
};
