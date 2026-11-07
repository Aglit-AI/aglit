'use strict';
// Public resources for the normal Windows Desktop package and its guest target.
// The checked-in registry supplies only a public-key projection, never a profile.
const path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const custody=require('./customer-controller-windows-custody.cjs');
const {derivePublicFleetExclusions}=require('./customer-guest-public-fleet.cjs');
function publicWindowsDesktopResources(repo,config){
 const need=value=>{if(!value)throw Error('Frozen public Windows Desktop resources required');};
 need(process.platform==='win32'&&process.arch==='x64'&&process.env.NODE_ENV==='production'&&process.env.AGLIT_GITHUB_RELEASE==='1'&&process.env.AGLIT_GITHUB_RELEASE_PACKAGE==='desktop-app');
 const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
 const git=args=>execFileSync('git',['--no-replace-objects','-C',repo,...args],{env,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1048576});
 const source=git(['rev-parse','HEAD']).toString().trim();need(/^[a-f0-9]{40}$/.test(source));
 const input=process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS,pin=process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS_SHA256;
 need(typeof input==='string'&&path.isAbsolute(input)&&path.resolve(input).toLowerCase()===input.toLowerCase()&&typeof pin==='string'&&/^[a-f0-9]{64}$/.test(pin));
 const relative=path.relative(repo,path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(repo),'data/managed-device-registry.json')).split(path.sep).join('/');
 const registry=custody.heldBytes(path.join(repo,relative),1048576),bytes=custody.heldBytes(input,262144);
 need(crypto.createHash('sha256').update(bytes).digest('hex')===pin&&bytes.equals(derivePublicFleetExclusions(registry)));
 need(Array.isArray(config.extraResources)&&!config.extraResources.some(row=>['customer-fleet-public-keys.json','customer-host-entry.json','customer-windows-guest-baseline.json'].includes(row?.to)));
 const placeholders=config.extraResources.filter(row=>row?.to==='workspaces');
 need(placeholders.length===1&&Object.keys(placeholders[0]).sort().join(',')==='filter,from,to'&&placeholders[0].from==='resources/workspaces'&&JSON.stringify(placeholders[0].filter)==='[".keep"]');
 const placeholderPath='packages/desktop-app/resources/workspaces/.keep';
 const placeholderEntry=git(['ls-tree','-z',source,'--',placeholderPath]).toString();
 need(placeholderEntry===''||/^100644 blob [a-f0-9]{40}\t/.test(placeholderEntry)&&git(['show',source+':'+placeholderPath]).length===0);
 const verifyInputs=()=>{
  
  need(git(['rev-parse','HEAD']).toString().trim()===source&&!git(['status','--porcelain','--untracked-files=no']).toString().trim()&&git(['show',source+':'+relative]).equals(registry)&&custody.heldBytes(path.join(repo,relative),1048576).equals(registry)&&custody.heldBytes(input,262144).equals(bytes));
 };
 const verifyCopied=context=>{need(context.electronPlatformName==='win32'&&context.arch===1&&custody.heldBytes(path.join(context.appOutDir,'resources/customer-fleet-public-keys.json'),262144).equals(bytes));};
 verifyInputs();
 return Object.freeze({extraResources:[...config.extraResources.filter(row=>row!==placeholders[0]),{from:input,to:'customer-fleet-public-keys.json'}],verifyInputs,verifyCopied});
}
module.exports={publicWindowsDesktopResources};
