const run = cmd => `pnpm exec ${cmd}`;

module.exports = {
  'packages/**/*.{ts,tsx,js,jsx}': [run('eslint --fix --quiet'), run('prettier --write')],
  '*.{json,css,md}': [run('prettier --write')],
};
