'use strict';
const {execFileSync}=require('node:child_process');
function publicWindowsDesktopResources(repo,config) {
 if(process.platform!=='win32'||process.arch!=='x64'||process.env.NODE_ENV!=='production'||process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app')
  throw Error('Native Windows Desktop builder required');
 const git=args=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1048576}).trim();
 const source=git(['rev-parse','HEAD']);
 const verifyInputs=()=>{if(git(['rev-parse','HEAD'])!==source||git(['status','--porcelain','--untracked-files=no']))throw Error('Frozen public Desktop source changed');};
 verifyInputs();
 return Object.freeze({extraResources:(config.extraResources||[]).filter(row=>!['workspaces','customer-fleet-public-keys.json'].includes(row?.to)),verifyInputs,
  verifyCopied(context){if(context.electronPlatformName!=='win32'||context.arch!==1)throw Error('Native Windows x64 package required');}});
}
module.exports={publicWindowsDesktopResources};
