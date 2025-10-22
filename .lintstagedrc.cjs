module.exports = {
  'packages/**/*.{ts,tsx,js,jsx}': ['npx eslint --fix --quiet', 'npx prettier --write'],
  '*.{json,css,md}': ['npx prettier --write'],
};
