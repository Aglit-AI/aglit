import type { PathManager as PathManagerType } from '../../../api/dist/utils/path-manager';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PathManager } = require('../../../api/dist/utils/path-manager') as {
  PathManager: typeof PathManagerType;
};

export { PathManager };
