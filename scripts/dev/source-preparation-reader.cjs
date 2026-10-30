'use strict';
// Scoped to existing cold pnpm compilation children, never Host/Electron.
require('./source-preparation.cjs').acquireSourcePreparationLease();
