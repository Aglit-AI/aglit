const path = require('node:path');
const config = require('../packages/desktop-app/api/jest.focused.config.js');
module.exports = {
  ...config,
  moduleNameMapper: {
    ...config.moduleNameMapper,
    '^@aglit-ai/types/(.*)$': path.resolve(__dirname, '../packages/types/src/$1'),
    '^@aglit-ai/types$': path.resolve(__dirname, '../packages/types/src/index.ts'),
  },
};