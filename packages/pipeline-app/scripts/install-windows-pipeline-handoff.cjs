'use strict';
// Explicit existing enrolled-installer operation; ordinary startup never runs it.
const {installOriginalWindowsHandoffToGuest}=require('../src/original-windows-handoff-transfer.cjs');
async function main(){const args=process.argv.slice(2),values={};let install=false;
 for(let i=0;i<args.length;i++){const key=args[i];if(key==='--install-guest'){install=true;continue;}if(key==='--dry-run')continue;if(!['--certificate','--artifacts'].includes(key)||values[key]||!args[i+1]||args[i+1].startsWith('--'))throw Error('Closed original Windows handoff installer arguments required');values[key]=args[++i];}
 if(!install){process.stdout.write(JSON.stringify({installed:false,reason:'Explicit --install-guest is required after reviewed positive native retirement'})+'\n');return;}
 const result=await installOriginalWindowsHandoffToGuest({certificatePath:values['--certificate'],artifactDirectory:values['--artifacts']});process.stdout.write(JSON.stringify(result)+'\n');}
if(require.main===module)main().catch(()=>{console.error('Original enrolled handoff install did not complete; preserve the private source and guest staging receipts');process.exitCode=1;});
module.exports={main};
