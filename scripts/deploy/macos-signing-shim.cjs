"use strict";
const cp=require('node:child_process');
function main(args=process.argv.slice(2)){
 try{
  if(args.includes('--sign')||args.includes('-s'))require('./macos-signing-native.cjs').signMacCode(args);
  else{
   const shortVerify=/^-v{1,4}$/;
   if(!args.some(a=>['--verify','--display','-d','-dv'].includes(a)||shortVerify.test(a)))throw Error('Unsupported signing command');
   for(let i=0;i<args.length;i++){
    const a=args[i];
    if(['--verify','--deep','--strict','--verbose','--display','-d','-dv'].includes(a)||shortVerify.test(a)||/^--verbose=\d+$/.test(a)||/^--strict=[a-z,-]+$/.test(a))continue;
    if(a==='--entitlements'){if(![':-','-'].includes(args[++i]))throw Error('Read-only signature display required');continue;}
    if(a.startsWith('-')||i!==args.length-1)throw Error('Unsupported signature inspection');
   }
   const r=cp.spawnSync('/usr/bin/codesign',args,{stdio:'inherit'});if(r.error)throw Error('Native signature inspection failed');process.exitCode=r.status??1;
  }
 }catch(error){
  if(error?.code==='MAC_SIGNING_NATIVE_STATUS')process.stderr.write(error.message+'\n');
  process.stderr.write('Private Desktop signing failed; existing keychains preserved.\n');process.exitCode=1;
 }
}
module.exports={main};if(require.main===module)main();
