#!/usr/bin/env node
'use strict';
// An explicit resource-accounting action; never a publication or cleanup action.
const {recordInactive}=require('./inspect-closed-windows-package-publication.cjs');
if(require.main===module){const [id,mode]=process.argv.slice(2);if(process.argv.length!==4||mode!=='--record')throw Error('Exact Windows stage and --record required');recordInactive(id).then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e.message);process.exitCode=1;});}
