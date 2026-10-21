#!/usr/bin/env node
'use strict';
// An explicit resource-accounting action; never a publication or cleanup action.
const {recordInactive}=require('./inspect-closed-windows-package-publication.cjs');
if(require.main===module){const [id,mode,flag,sha256]=process.argv.slice(2);if(process.argv.length!==6||mode!=='--record'||flag!=='--operation-sha256'||!/^[a-f0-9]{64}$/.test(sha256))throw Error('Exact Windows stage, --record and operation SHA-256 required');recordInactive(id,sha256).then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e.message);process.exitCode=1;});}
