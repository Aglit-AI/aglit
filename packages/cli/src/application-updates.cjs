'use strict';
// Retain the export so existing callers receive migration instructions.
async function applyApplication() {
  throw Error('Standalone application archives are retired. Run aglit update to install the paired Desktop release.');
}
module.exports = { applyApplication };
