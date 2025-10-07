module.exports = {
  'packages/**/*.{ts,tsx,js,jsx}': ['eslint --fix --quiet', 'prettier --write'],
  '*.{json,css,md}': ['prettier --write'],
};
