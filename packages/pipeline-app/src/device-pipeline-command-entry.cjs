'use strict';
// An explicit executable entry keeps require.main checks out of bundled module
// wrappers. The source module remains importable for the source-package layout.
require('./device-pipeline-command.cjs').supervise(process.argv[2]).catch(()=>{process.exitCode=1;});
