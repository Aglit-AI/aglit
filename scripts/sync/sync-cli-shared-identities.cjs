#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const source=path.join(root,'packages/desktop-app/shared/screen-control-identity.cjs');
const output=path.join(root,'packages/cli/src/screen-control-identity.cjs');
function main(check=process.argv.includes('--check')){
 if(process.argv.slice(2).some(arg=>arg!=='--check'))throw Error('Use --check or no arguments');
 const bytes=fs.readFileSync(source);
 if(check){if(!fs.existsSync(output)||!fs.readFileSync(output).equals(bytes))throw Error('CLI Screen Control identity is stale; run node scripts/sync/sync-cli-shared-identities.cjs');}
 else fs.writeFileSync(output,bytes);
 return output;
}
module.exports={main};if(require.main===module){main();console.log('CLI Screen Control identity matches canonical shared source');}
