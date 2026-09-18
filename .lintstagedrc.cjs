const run = cmd => `pnpm exec ${cmd}`;
const sourceChecks = files => {
  const sources = files.filter(
    file => !/\/packages\/public-api\/remote-access-(?:dev-)?dist\//.test(file)
  );
  if (sources.length === 0) return [];
  const paths = sources.map(file => "'" + file.replace(/'/g, "'\\''") + "'").join(' ');
  return [run(`eslint --quiet ${paths}`), run(`prettier --check ${paths}`)];
};

module.exports = {
  // Commit hooks must never rewrite the index. A path-limited `git commit` already owns
  // `.git/index.lock`; auto-fixing here made lint-staged wait forever while trying to stage its
  // rewrites, leaving Xcode's command-line Git helper and every later repository operation stuck.
  'packages/**/*.{ts,tsx,js,jsx}': sourceChecks,
  '*.{json,css,md}': [run('prettier --check')],
};
