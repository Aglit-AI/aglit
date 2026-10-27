'use strict';
// Pipeline workers come from the verified installed Desktop generation. Keep
// the old entry fail-closed for callers until their packaged API is updated.
function createControllerSourcePreparer(){
 throw Error('Pipeline controller source builds are disabled; use the verified installed Desktop controller');
}
module.exports={createControllerSourcePreparer};
